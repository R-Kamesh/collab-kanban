const bcrypt = require('bcryptjs');
const User = require('../models/User');
const Workspace = require('../models/Workspace');
const ActivityLog = require('../models/ActivityLog');
const { getRedis, keys } = require('../config/redis');
const { AppError, asyncHandler } = require('../middleware/errorHandler');
const {
  ACCESS_TOKEN_TTL_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
  REFRESH_COOKIE_NAME,
  signAccessToken,
  signRefreshToken,
  verifyRefreshToken,
  refreshCookieOptions,
  clearRefreshCookieOptions,
} = require('../middleware/auth');

/**
 * After a refresh token is rotated it is kept for a short grace window marked "rotated".
 * A second presentation inside the window (two tabs refreshing at once) gets a retryable
 * 409 instead of being treated as token theft. Outside the window, reuse revokes every session.
 */
const ROTATION_GRACE_SECONDS = 15;

const CONSUME_REFRESH_SCRIPT = `
local value = redis.call('GET', KEYS[1])
if not value then return nil end
if string.sub(value, 1, 8) == 'rotated:' then return value end
redis.call('SET', KEYS[1], 'rotated:' .. value, 'EX', tonumber(ARGV[1]))
redis.call('SREM', KEYS[2], ARGV[2])
return 'active:' .. value
`;

function redisWithScripts() {
  const client = getRedis();
  if (typeof client.consumeRefreshToken !== 'function') {
    client.defineCommand('consumeRefreshToken', { numberOfKeys: 2, lua: CONSUME_REFRESH_SCRIPT });
  }
  return client;
}

// Used to equalise response time when the email does not exist (prevents user enumeration).
let dummyHashPromise = null;
function getDummyHash() {
  if (!dummyHashPromise) {
    dummyHashPromise = User.hashPassword('timing-equalisation-password-1');
  }
  return dummyHashPromise;
}

function publicUser(user) {
  return {
    _id: user._id,
    name: user.name,
    email: user.email,
    avatarColor: user.avatarColor,
    createdAt: user.createdAt,
  };
}

async function persistRefreshToken(userId, jti) {
  const setKey = keys.userRefreshTokens(String(userId));
  await getRedis()
    .multi()
    .set(keys.refreshToken(jti), String(userId), 'EX', REFRESH_TOKEN_TTL_SECONDS)
    .sadd(setKey, jti)
    .expire(setKey, REFRESH_TOKEN_TTL_SECONDS)
    .exec();
}

async function revokeAllRefreshTokens(userId) {
  const redis = getRedis();
  const setKey = keys.userRefreshTokens(String(userId));
  const jtis = await redis.smembers(setKey);
  const toDelete = [setKey, ...jtis.map((jti) => keys.refreshToken(jti))];
  await redis.unlink(...toDelete);
}

async function issueSession(res, user) {
  const accessToken = signAccessToken(user);
  const refresh = signRefreshToken(user._id);
  await persistRefreshToken(user._id, refresh.jti);
  res.cookie(REFRESH_COOKIE_NAME, refresh.token, refreshCookieOptions());
  return {
    user: publicUser(user),
    accessToken,
    expiresIn: ACCESS_TOKEN_TTL_SECONDS,
  };
}

function clearRefreshCookie(res) {
  res.clearCookie(REFRESH_COOKIE_NAME, clearRefreshCookieOptions());
}

/* -------------------------------- Handlers -------------------------------- */

const register = asyncHandler(async (req, res) => {
  const { name, email, password } = req.body;

  const exists = await User.exists({ email });
  if (exists) {
    throw new AppError('An account with this email already exists', 409, 'EMAIL_TAKEN');
  }

  const user = await User.create({ name, email, password });

  // Every new user starts with a personal workspace they administer.
  const firstName = name.split(/\s+/)[0];
  const workspace = await Workspace.create({
    name: `${firstName}'s Workspace`,
    description: 'Personal workspace',
    owner: user._id,
    members: [{ user: user._id, role: 'ADMIN' }],
  });
  void ActivityLog.record({
    workspaceId: workspace._id,
    actorId: user._id,
    action: 'WORKSPACE_CREATED',
    metadata: { name: workspace.name },
  });

  const session = await issueSession(res, user);
  res.status(201).json(session);
});

const login = asyncHandler(async (req, res) => {
  const { email, password } = req.body;

  const user = await User.findOne({ email }).select('+password');
  if (!user) {
    await bcrypt.compare(password, await getDummyHash());
    throw new AppError('Invalid email or password', 401, 'INVALID_CREDENTIALS');
  }

  const valid = await user.comparePassword(password);
  if (!valid) {
    throw new AppError('Invalid email or password', 401, 'INVALID_CREDENTIALS');
  }

  await User.updateOne({ _id: user._id }, { $set: { lastLoginAt: new Date() } });
  const session = await issueSession(res, user);
  res.json(session);
});

const refresh = asyncHandler(async (req, res) => {
  const token = req.cookies && req.cookies[REFRESH_COOKIE_NAME];
  if (!token) {
    throw new AppError('Refresh token missing', 401, 'REFRESH_MISSING');
  }

  let payload;
  try {
    payload = verifyRefreshToken(token);
  } catch (err) {
    clearRefreshCookie(res);
    throw new AppError('Refresh token invalid or expired', 401, 'REFRESH_INVALID');
  }

  const result = await redisWithScripts().consumeRefreshToken(
    keys.refreshToken(payload.jti),
    keys.userRefreshTokens(payload.sub),
    ROTATION_GRACE_SECONDS,
    payload.jti
  );

  if (result === null) {
    // Unknown jti with a valid signature: the token was already rotated long ago or revoked.
    // Treat as a stolen token replay and kill every session for this user.
    await revokeAllRefreshTokens(payload.sub);
    clearRefreshCookie(res);
    throw new AppError('Session expired or revoked, please sign in again', 401, 'REFRESH_REUSED');
  }

  if (result.startsWith('rotated:')) {
    // Another request (e.g. a second tab) rotated this token moments ago. The browser will
    // receive the new cookie from that response; the client should retry shortly.
    throw new AppError('Token refresh already in progress, retry shortly', 409, 'REFRESH_IN_PROGRESS');
  }

  const userId = result.slice('active:'.length);
  if (userId !== payload.sub) {
    await revokeAllRefreshTokens(payload.sub);
    clearRefreshCookie(res);
    throw new AppError('Refresh token subject mismatch', 401, 'REFRESH_INVALID');
  }

  const user = await User.findById(userId).lean();
  if (!user) {
    await revokeAllRefreshTokens(userId);
    clearRefreshCookie(res);
    throw new AppError('User no longer exists', 401, 'USER_NOT_FOUND');
  }

  const session = await issueSession(res, user);
  res.json(session);
});

const logout = asyncHandler(async (req, res) => {
  const token = req.cookies && req.cookies[REFRESH_COOKIE_NAME];
  if (token) {
    try {
      const payload = verifyRefreshToken(token);
      await getRedis()
        .multi()
        .unlink(keys.refreshToken(payload.jti))
        .srem(keys.userRefreshTokens(payload.sub), payload.jti)
        .exec();
    } catch (err) {
      // An invalid/expired token has nothing to revoke; logout still succeeds.
    }
  }
  clearRefreshCookie(res);
  res.status(204).end();
});

const logoutAll = asyncHandler(async (req, res) => {
  await revokeAllRefreshTokens(req.user.id);
  clearRefreshCookie(res);
  res.status(204).end();
});

const me = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user.id).lean();
  if (!user) {
    throw new AppError('User not found', 404, 'USER_NOT_FOUND');
  }
  res.json({ user: publicUser(user) });
});

module.exports = {
  register,
  login,
  refresh,
  logout,
  logoutAll,
  me,
  revokeAllRefreshTokens,
  publicUser,
};
