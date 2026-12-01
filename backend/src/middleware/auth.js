const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const { AppError } = require('./errorHandler');

const ACCESS_TOKEN_TTL_SECONDS = Number(process.env.JWT_ACCESS_TTL_SECONDS || 15 * 60);
const REFRESH_TOKEN_TTL_SECONDS = Number(process.env.JWT_REFRESH_TTL_SECONDS || 7 * 24 * 60 * 60);
const JWT_ISSUER = 'collab-kanban-api';
const JWT_AUDIENCE = 'collab-kanban-client';
const JWT_ALGORITHM = 'HS256';
const REFRESH_COOKIE_NAME = 'refresh_token';
const REFRESH_COOKIE_PATH = '/api/auth';

function getSecret(envName) {
  const value = process.env[envName];
  if (!value || value.length < 32) {
    throw new Error(`${envName} must be set and at least 32 characters long`);
  }
  return value;
}

/** Fail fast at boot if secrets are missing or weak. */
function assertJwtConfig() {
  const access = getSecret('JWT_ACCESS_SECRET');
  const refresh = getSecret('JWT_REFRESH_SECRET');
  if (access === refresh) {
    throw new Error('JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be different');
  }
}

function signAccessToken(user) {
  const payload = {
    sub: String(user._id || user.id),
    email: user.email,
    name: user.name,
    typ: 'access',
  };
  return jwt.sign(payload, getSecret('JWT_ACCESS_SECRET'), {
    algorithm: JWT_ALGORITHM,
    expiresIn: ACCESS_TOKEN_TTL_SECONDS,
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
  });
}

/**
 * Refresh tokens carry a unique jti. The jti is stored in Redis (authController) so each
 * refresh token is single-use: rotation deletes the old jti and issues a new one.
 */
function signRefreshToken(userId) {
  const jti = crypto.randomUUID();
  const token = jwt.sign({ sub: String(userId), typ: 'refresh' }, getSecret('JWT_REFRESH_SECRET'), {
    algorithm: JWT_ALGORITHM,
    expiresIn: REFRESH_TOKEN_TTL_SECONDS,
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
    jwtid: jti,
  });
  return {
    token,
    jti,
    expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_SECONDS * 1000),
  };
}

function verifyToken(token, secretEnv, expectedType) {
  const payload = jwt.verify(token, getSecret(secretEnv), {
    algorithms: [JWT_ALGORITHM],
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
  });
  if (payload.typ !== expectedType) {
    const err = new jwt.JsonWebTokenError(`Expected ${expectedType} token`);
    throw err;
  }
  return payload;
}

function verifyAccessToken(token) {
  return verifyToken(token, 'JWT_ACCESS_SECRET', 'access');
}

function verifyRefreshToken(token) {
  return verifyToken(token, 'JWT_REFRESH_SECRET', 'refresh');
}

function refreshCookieOptions() {
  const sameSite = (process.env.COOKIE_SAMESITE || 'strict').toLowerCase();
  const secure = process.env.COOKIE_SECURE === 'true' || sameSite === 'none';
  return {
    httpOnly: true,
    secure,
    sameSite,
    path: REFRESH_COOKIE_PATH,
    maxAge: REFRESH_TOKEN_TTL_SECONDS * 1000,
  };
}

function clearRefreshCookieOptions() {
  const { maxAge, ...rest } = refreshCookieOptions();
  return rest;
}

function extractBearerToken(headerValue) {
  if (!headerValue || typeof headerValue !== 'string') return null;
  const [scheme, token] = headerValue.trim().split(/\s+/);
  if (!scheme || scheme.toLowerCase() !== 'bearer' || !token) return null;
  return token;
}

function userFromPayload(payload) {
  return {
    id: payload.sub,
    email: payload.email,
    name: payload.name,
  };
}

/**
 * Require a valid access token. Expired tokens return code TOKEN_EXPIRED, which the
 * frontend Axios interceptor uses to trigger a silent refresh + single retry.
 */
function authenticate(req, _res, next) {
  const token = extractBearerToken(req.headers.authorization);
  if (!token) {
    return next(new AppError('Authentication required', 401, 'AUTH_REQUIRED'));
  }
  try {
    const payload = verifyAccessToken(token);
    req.user = userFromPayload(payload);
    return next();
  } catch (err) {
    if (err.name === 'TokenExpiredError') {
      return next(new AppError('Access token expired', 401, 'TOKEN_EXPIRED'));
    }
    return next(new AppError('Invalid access token', 401, 'TOKEN_INVALID'));
  }
}

module.exports = {
  ACCESS_TOKEN_TTL_SECONDS,
  REFRESH_TOKEN_TTL_SECONDS,
  REFRESH_COOKIE_NAME,
  REFRESH_COOKIE_PATH,
  assertJwtConfig,
  signAccessToken,
  signRefreshToken,
  verifyAccessToken,
  verifyRefreshToken,
  refreshCookieOptions,
  clearRefreshCookieOptions,
  extractBearerToken,
  userFromPayload,
  authenticate,
};
