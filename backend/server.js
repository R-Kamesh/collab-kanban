require('dotenv').config();

const http = require('http');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const { Server } = require('socket.io');
const { createAdapter } = require('@socket.io/redis-adapter');

const { connectDB, disconnectDB, isDBHealthy } = require('./src/config/db');
const { connectRedis, createAdapterClients, disconnectRedis, isRedisHealthy } = require('./src/config/redis');
const { assertJwtConfig } = require('./src/middleware/auth');
const { apiLimiter } = require('./src/middleware/rateLimiter');
const { AppError, notFound, errorHandler } = require('./src/middleware/errorHandler');
const authRoutes = require('./src/routes/authRoutes');
const workspaceRoutes = require('./src/routes/workspaceRoutes');
const boardRoutes = require('./src/routes/boardRoutes');
const taskRoutes = require('./src/routes/taskRoutes');
const { registerSocketHandlers, cleanupLocalPresence } = require('./src/sockets/socketHandler');

const PORT = Number(process.env.PORT || 5000);
const SHUTDOWN_TIMEOUT_MS = 10000;

function parseOrigins() {
  return (process.env.CLIENT_ORIGIN || 'http://localhost:3000,http://localhost:5173')
    .split(',')
    .map((o) => o.trim().replace(/\/$/, ''))
    .filter(Boolean)
    // Accept bare hostnames ("my-app.onrender.com") and assume HTTPS for them.
    .map((o) => (/^https?:\/\//i.test(o) ? o : `https://${o}`));
}

function parseTrustProxy() {
  const raw = process.env.TRUST_PROXY;
  if (raw === undefined || raw === '') return 1;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  const asNumber = Number(raw);
  return Number.isInteger(asNumber) ? asNumber : raw;
}

function buildApp(allowedOrigins) {
  const app = express();

  app.disable('x-powered-by');
  // ETags on 100KB+ board payloads cost a hash per response and fight the Redis cache.
  app.set('etag', false);
  app.set('trust proxy', parseTrustProxy());

  // Start the clock as early as possible so X-Response-Time-Ms covers the whole chain.
  app.use((req, res, next) => {
    res.locals.startedAt = process.hrtime.bigint();
    next();
  });

  app.use(helmet());
  const corsBase = {
    credentials: true,
    exposedHeaders: ['X-Cache', 'X-Response-Time-Ms', 'RateLimit', 'RateLimit-Policy', 'Retry-After'],
    maxAge: 600,
  };
  app.use(
    cors((req, callback) => {
      const { origin } = req.headers;
      // No Origin: server-to-server / same-origin GET. Allow-listed: cross-origin dev clients.
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, { ...corsBase, origin: true });
      }
      // Same-origin through the nginx/Vite proxy (which forwards the browser's Host header):
      // browsers still send Origin on POST/PATCH, and it matches the requested host.
      try {
        if (new URL(origin).host === req.headers.host) {
          return callback(null, { ...corsBase, origin: true });
        }
      } catch (err) {
        // Malformed Origin header falls through to rejection.
      }
      return callback(new AppError(`Origin ${origin} is not allowed`, 403, 'CORS_REJECTED'));
    })
  );
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  // Health endpoint sits before the rate limiter so Docker healthchecks never consume quota.
  app.get('/api/health', (req, res) => {
    const mongo = isDBHealthy();
    const redis = isRedisHealthy();
    const healthy = mongo && redis;
    res.status(healthy ? 200 : 503).json({
      status: healthy ? 'ok' : 'degraded',
      mongo,
      redis,
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
      // The address rate limits are keyed on. Behind proxies this must be YOUR public IP;
      // if it shows a private/proxy address instead, adjust TRUST_PROXY.
      clientIp: req.ip,
    });
  });

  app.use('/api', apiLimiter);
  app.use('/api/auth', authRoutes);
  app.use('/api/workspaces', workspaceRoutes);
  app.use('/api/boards', boardRoutes);
  app.use('/api/tasks', taskRoutes);

  app.use(notFound);
  app.use(errorHandler);

  return app;
}

/**
 * Connect to MongoDB and Redis and assemble the HTTP + Socket.io server without listening.
 * Used by start() and by the integration tests (which listen on a random port).
 */
async function createServer({ allowedOrigins = parseOrigins() } = {}) {
  assertJwtConfig();
  await connectDB();
  await connectRedis();

  const app = buildApp(allowedOrigins);
  const server = http.createServer(app);

  // Keep-alive slightly above typical LB idle timeouts to avoid 502s on reused sockets.
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;

  const io = new Server(server, {
    cors: { origin: allowedOrigins, credentials: true },
    transports: ['websocket', 'polling'],
    pingInterval: 25000,
    pingTimeout: 20000,
    maxHttpBufferSize: 1e6,
  });

  const { pubClient, subClient } = await createAdapterClients();
  io.adapter(createAdapter(pubClient, subClient, { key: 'socket.io' }));
  registerSocketHandlers(io);
  app.set('io', io);

  return { app, server, io, allowedOrigins };
}

/** Close everything opened by createServer (tests and graceful shutdown share this order). */
async function closeServer({ server, io }) {
  server.close();
  await cleanupLocalPresence();
  await new Promise((resolve) => io.close(() => resolve()));
  await disconnectRedis();
  await disconnectDB();
}

async function start() {
  const instance = await createServer();
  const { server, allowedOrigins } = instance;

  await new Promise((resolve) => server.listen(PORT, '0.0.0.0', resolve));
  console.log(`[server] listening on :${PORT} (${process.env.NODE_ENV || 'development'})`);
  console.log(`[server] allowed origins: ${allowedOrigins.join(', ')}`);

  let shuttingDown = false;
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[server] ${signal} received, shutting down gracefully`);

    const forceExit = setTimeout(() => {
      console.error('[server] shutdown timed out, forcing exit');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    forceExit.unref();

    try {
      await closeServer(instance);
      console.log('[server] shutdown complete');
      process.exit(0);
    } catch (err) {
      console.error(`[server] error during shutdown: ${err.message}`);
      process.exit(1);
    }
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

process.on('unhandledRejection', (reason) => {
  console.error('[server] unhandled promise rejection:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('[server] uncaught exception:', err);
  process.exit(1);
});

if (require.main === module) {
  start().catch((err) => {
    console.error(`[server] failed to start: ${err.message}`);
    process.exit(1);
  });
}

module.exports = { buildApp, createServer, closeServer, start };
