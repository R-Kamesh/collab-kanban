const mongoose = require('mongoose');
const { ZodError } = require('zod');

/**
 * Operational error with an HTTP status and a stable machine-readable code.
 * Response shape everywhere: { error: { code, message, details? } }
 */
class AppError extends Error {
  constructor(message, statusCode = 500, code = 'INTERNAL_ERROR', details = undefined) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    this.isOperational = true;
    Error.captureStackTrace(this, AppError);
  }
}

/** Wrap async route handlers so rejected promises reach the error middleware. */
const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

function formatZodIssues(error, location) {
  return error.issues.map((issue) => ({
    location,
    path: issue.path.join('.'),
    message: issue.message,
    code: issue.code,
  }));
}

function normalizeError(err) {
  if (err instanceof AppError) return err;

  if (err instanceof ZodError) {
    return new AppError('Validation failed', 400, 'VALIDATION_ERROR', formatZodIssues(err));
  }

  if (err instanceof mongoose.Error.CastError) {
    return new AppError(`Invalid value for ${err.path}`, 400, 'INVALID_ID', { path: err.path });
  }

  if (err instanceof mongoose.Error.ValidationError) {
    const details = Object.values(err.errors).map((e) => ({ path: e.path, message: e.message }));
    return new AppError('Validation failed', 400, 'VALIDATION_ERROR', details);
  }

  if (err && err.code === 11000) {
    const fields = Object.keys(err.keyValue || err.keyPattern || {});
    const message = fields.includes('email') ? 'An account with this email already exists' : 'Duplicate value';
    return new AppError(message, 409, 'DUPLICATE_KEY', { fields });
  }

  if (err && err.name === 'TokenExpiredError') {
    return new AppError('Token expired', 401, 'TOKEN_EXPIRED');
  }

  if (err && (err.name === 'JsonWebTokenError' || err.name === 'NotBeforeError')) {
    return new AppError('Invalid token', 401, 'TOKEN_INVALID');
  }

  if (err && err.type === 'entity.parse.failed') {
    return new AppError('Malformed JSON body', 400, 'INVALID_JSON');
  }

  if (err && err.type === 'entity.too.large') {
    return new AppError('Request body too large', 413, 'PAYLOAD_TOO_LARGE');
  }

  const exposeMessage = process.env.NODE_ENV !== 'production';
  const wrapped = new AppError(
    exposeMessage && err && err.message ? err.message : 'Internal server error',
    500,
    'INTERNAL_ERROR'
  );
  wrapped.isOperational = false;
  return wrapped;
}

function notFound(req, _res, next) {
  next(new AppError(`Route not found: ${req.method} ${req.originalUrl}`, 404, 'NOT_FOUND'));
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  if (res.headersSent) {
    return next(err);
  }

  const normalized = normalizeError(err);

  if (normalized.statusCode >= 500) {
    console.error(`[error] ${req.method} ${req.originalUrl}`, err && err.stack ? err.stack : err);
  }

  const body = {
    error: {
      code: normalized.code,
      message: normalized.message,
    },
  };
  if (normalized.details !== undefined) {
    body.error.details = normalized.details;
  }

  return res.status(normalized.statusCode).json(body);
}

module.exports = {
  AppError,
  asyncHandler,
  formatZodIssues,
  normalizeError,
  notFound,
  errorHandler,
};
