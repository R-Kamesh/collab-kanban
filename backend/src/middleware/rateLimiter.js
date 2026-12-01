const { rateLimit } = require('express-rate-limit');
const { getRedis, keys } = require('../config/redis');

/**
 * Atomic fixed-window counter. INCR + PEXPIRE in one Lua script means the counter can never be
 * left without a TTL (which would lock a client out forever), even under concurrency.
 * Returns [hits, remainingWindowMs].
 */
const INCREMENT_SCRIPT = `
local hits = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return { hits, ttl }
`;

const DECREMENT_SCRIPT = `
local exists = redis.call('EXISTS', KEYS[1])
if exists == 1 then
  local hits = redis.call('DECR', KEYS[1])
  if hits < 0 then redis.call('SET', KEYS[1], 0, 'KEEPTTL') end
end
return exists
`;

function ensureCommands(client) {
  if (typeof client.rateLimitIncrement !== 'function') {
    client.defineCommand('rateLimitIncrement', { numberOfKeys: 1, lua: INCREMENT_SCRIPT });
  }
  if (typeof client.rateLimitDecrement !== 'function') {
    client.defineCommand('rateLimitDecrement', { numberOfKeys: 1, lua: DECREMENT_SCRIPT });
  }
  return client;
}

/**
 * Redis-backed store implementing the express-rate-limit v7 Store interface, so limits are
 * shared across every backend replica instead of being per-process.
 */
class RedisRateLimitStore {
  constructor({ prefix }) {
    this.prefix = prefix;
    this.windowMs = 60 * 1000;
    this.localKeys = false;
  }

  init(options) {
    this.windowMs = options.windowMs;
  }

  prefixed(key) {
    return `${this.prefix}${key}`;
  }

  async get(key) {
    const client = getRedis();
    const [[, hits], [, ttl]] = await client.multi().get(this.prefixed(key)).pttl(this.prefixed(key)).exec();
    if (hits === null) return undefined;
    return {
      totalHits: Number(hits),
      resetTime: new Date(Date.now() + (ttl > 0 ? ttl : this.windowMs)),
    };
  }

  async increment(key) {
    const client = ensureCommands(getRedis());
    const [hits, ttl] = await client.rateLimitIncrement(this.prefixed(key), this.windowMs);
    return {
      totalHits: Number(hits),
      resetTime: new Date(Date.now() + Number(ttl)),
    };
  }

  async decrement(key) {
    const client = ensureCommands(getRedis());
    await client.rateLimitDecrement(this.prefixed(key));
  }

  async resetKey(key) {
    await getRedis().del(this.prefixed(key));
  }
}

function rateLimitedHandler(message) {
  return (req, res, _next, options) => {
    const resetTime = req.rateLimit && req.rateLimit.resetTime;
    const retryAfterSeconds = resetTime
      ? Math.max(1, Math.ceil((resetTime.getTime() - Date.now()) / 1000))
      : Math.ceil(options.windowMs / 1000);
    res.setHeader('Retry-After', String(retryAfterSeconds));
    res.status(options.statusCode).json({
      error: {
        code: 'RATE_LIMITED',
        message,
        details: { retryAfterSeconds },
      },
    });
  };
}

function createLimiter({ name, windowMs, limit, message, skipSuccessfulRequests = false }) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skipSuccessfulRequests,
    // Fail open: if Redis is unavailable, serve traffic rather than reject every request.
    passOnStoreError: true,
    store: new RedisRateLimitStore({ prefix: keys.rateLimitPrefix(name) }),
    handler: rateLimitedHandler(message),
  });
}

/** General API limiter: applied to every /api route. */
const apiLimiter = createLimiter({
  name: 'api',
  windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS || 60 * 1000),
  limit: Number(process.env.RATE_LIMIT_MAX || 1000),
  message: 'Too many requests, please slow down.',
});

/** Login/register brute-force protection: only failed attempts count toward the limit. */
const authLimiter = createLimiter({
  name: 'auth',
  windowMs: Number(process.env.AUTH_RATE_LIMIT_WINDOW_MS || 15 * 60 * 1000),
  limit: Number(process.env.AUTH_RATE_LIMIT_MAX || 20),
  message: 'Too many authentication attempts, please try again later.',
  skipSuccessfulRequests: true,
});

/** Token refresh limiter: tolerant of many tabs but blocks refresh-token grinding. */
const refreshLimiter = createLimiter({
  name: 'refresh',
  windowMs: 60 * 1000,
  limit: Number(process.env.REFRESH_RATE_LIMIT_MAX || 60),
  message: 'Too many token refresh attempts.',
});

module.exports = {
  RedisRateLimitStore,
  createLimiter,
  apiLimiter,
  authLimiter,
  refreshLimiter,
};
