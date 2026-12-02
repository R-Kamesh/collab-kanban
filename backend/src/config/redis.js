const Redis = require('ioredis');

const REDIS_URL = process.env.REDIS_URL || 'redis://redis:6379';
const BOARD_CACHE_TTL_SECONDS = Number(process.env.BOARD_CACHE_TTL_SECONDS || 300);

/**
 * Centralised key builders so every module (controllers, sockets, scripts) agrees on names.
 */
const keys = Object.freeze({
  board: (boardId) => `board:${boardId}`,
  boardGeneration: (boardId) => `boardgen:${boardId}`,
  boardWorkspace: (boardId) => `boardws:${boardId}`,
  // Sorted set of per-tab leases (see socketHandler). Named "lease" so it never collides with
  // the plain-set keys used by earlier versions, which expire on their own.
  presence: (boardId) => `presence:lease:${boardId}`,
  presenceProfiles: () => 'presence:profiles',
  membership: (workspaceId, userId) => `member:${workspaceId}:${userId}`,
  refreshToken: (jti) => `refresh:${jti}`,
  userRefreshTokens: (userId) => `user:refresh:${userId}`,
  rateLimitPrefix: (name) => `rl:${name}:`,
});

const baseOptions = {
  lazyConnect: true,
  enableReadyCheck: true,
  maxRetriesPerRequest: 3,
  retryStrategy: (times) => Math.min(times * 200, 5000),
  reconnectOnError: (err) => err.message.includes('READONLY'),
};

let appClient = null;
let pubClient = null;
let subClient = null;

function attachLogging(client, name) {
  client.on('ready', () => console.log(`[redis:${name}] ready`));
  client.on('reconnecting', (delay) => console.warn(`[redis:${name}] reconnecting in ${delay}ms`));
  client.on('end', () => console.warn(`[redis:${name}] connection ended`));
  client.on('error', (err) => console.error(`[redis:${name}] ${err.message}`));
  return client;
}

function createClient(name, overrides = {}) {
  const client = new Redis(REDIS_URL, { ...baseOptions, connectionName: name, ...overrides });
  return attachLogging(client, name);
}

function waitForReady(client) {
  if (client.status === 'ready') return Promise.resolve(client);
  if (client.status === 'wait') return client.connect().then(() => client);
  return new Promise((resolve, reject) => {
    const onReady = () => {
      cleanup();
      resolve(client);
    };
    const onEnd = () => {
      cleanup();
      reject(new Error('Redis connection ended before becoming ready'));
    };
    const cleanup = () => {
      client.off('ready', onReady);
      client.off('end', onEnd);
    };
    client.on('ready', onReady);
    client.on('end', onEnd);
  });
}

/* ------------------------------ Lua scripts ------------------------------ */

/**
 * Conditional cache fill: only write the payload if the board's generation counter is still
 * the value observed before the MongoDB read. If a task write invalidated the board in the
 * meantime (bumping the generation), the stale payload is discarded instead of cached.
 */
const WRITE_IF_FRESH_SCRIPT = `
local current = redis.call('GET', KEYS[2])
if not current then current = '0' end
if current == ARGV[1] then
  redis.call('SET', KEYS[1], ARGV[2], 'EX', tonumber(ARGV[3]))
  return 1
end
return 0
`;

function defineScripts(client) {
  if (typeof client.writeBoardCacheIfFresh !== 'function') {
    client.defineCommand('writeBoardCacheIfFresh', { numberOfKeys: 2, lua: WRITE_IF_FRESH_SCRIPT });
  }
  return client;
}

/** Shared application client (cache, presence, tokens, rate limits). */
function getRedis() {
  if (!appClient) {
    appClient = defineScripts(createClient('app'));
  }
  return appClient;
}

async function connectRedis() {
  const client = getRedis();
  await waitForReady(client);
  await client.ping();
  return client;
}

/**
 * Dedicated pub/sub connections for @socket.io/redis-adapter. A subscriber connection
 * cannot issue regular commands, so these are separate from the app client.
 * maxRetriesPerRequest: null keeps adapter commands queued during reconnects.
 */
async function createAdapterClients() {
  if (pubClient && subClient) {
    return { pubClient, subClient };
  }
  pubClient = createClient('sio-pub', { maxRetriesPerRequest: null });
  subClient = createClient('sio-sub', { maxRetriesPerRequest: null });
  await Promise.all([waitForReady(pubClient), waitForReady(subClient)]);
  return { pubClient, subClient };
}

async function disconnectRedis() {
  const clients = [appClient, pubClient, subClient].filter(Boolean);
  await Promise.allSettled(
    clients.map((client) => (client.status === 'end' ? Promise.resolve() : client.quit()))
  );
  appClient = null;
  pubClient = null;
  subClient = null;
}

function isRedisHealthy() {
  return Boolean(appClient) && appClient.status === 'ready';
}

/* ---------------------------- Cache helpers ---------------------------- */

/**
 * Payloads are stored as pre-serialised JSON strings so a cache HIT can be written
 * straight to the socket without a JSON.parse/JSON.stringify round trip.
 */
async function getCachedPayload(key) {
  return getRedis().get(key);
}

async function setCachedPayload(key, serializedJson, ttlSeconds = BOARD_CACHE_TTL_SECONDS) {
  await getRedis().set(key, serializedJson, 'EX', ttlSeconds);
}

/**
 * Read a board payload and its generation in a single round trip.
 * Returns { payload: string|null, generation: string }.
 */
async function readBoardCache(boardId) {
  const id = String(boardId);
  const [payload, generation] = await getRedis().mget(keys.board(id), keys.boardGeneration(id));
  return { payload, generation: generation || '0' };
}

/** Returns true if the payload was cached, false if it was discarded as stale. */
async function writeBoardCacheIfFresh(boardId, generation, serializedJson, ttlSeconds = BOARD_CACHE_TTL_SECONDS) {
  const id = String(boardId);
  const result = await getRedis().writeBoardCacheIfFresh(
    keys.board(id),
    keys.boardGeneration(id),
    String(generation),
    serializedJson,
    ttlSeconds
  );
  return result === 1;
}

/**
 * Invalidate a board payload. MULTI/EXEC makes "bump generation + drop payload" a single
 * atomic step: concurrent readers either see the old payload (before) or a miss with the new
 * generation (after), and any in-flight miss computed from older data cannot be cached.
 * Errors are logged rather than thrown: a failed invalidation must not fail the write,
 * and the TTL bounds staleness.
 */
async function invalidateBoardCache(boardId) {
  const id = String(boardId);
  try {
    await getRedis().multi().incr(keys.boardGeneration(id)).unlink(keys.board(id)).exec();
  } catch (err) {
    console.error(`[redis] failed to invalidate board cache ${id}: ${err.message}`);
  }
}

/** Remove every Redis key tied to a deleted board. */
async function purgeBoardKeys(boardId) {
  const id = String(boardId);
  try {
    await getRedis().unlink(
      keys.board(id),
      keys.boardGeneration(id),
      keys.boardWorkspace(id),
      keys.presence(id)
    );
  } catch (err) {
    console.error(`[redis] failed to purge keys for board ${id}: ${err.message}`);
  }
}

module.exports = {
  REDIS_URL,
  BOARD_CACHE_TTL_SECONDS,
  keys,
  getRedis,
  connectRedis,
  createAdapterClients,
  disconnectRedis,
  isRedisHealthy,
  getCachedPayload,
  setCachedPayload,
  readBoardCache,
  writeBoardCacheIfFresh,
  invalidateBoardCache,
  purgeBoardKeys,
};
