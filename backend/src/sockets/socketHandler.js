const mongoose = require('mongoose');
const User = require('../models/User');
const Task = require('../models/Task');
const { getRedis, keys } = require('../config/redis');
const { verifyAccessToken, extractBearerToken } = require('../middleware/auth');
const { getMembershipRole, resolveBoardWorkspaceId } = require('../middleware/rbac');
const { normalizeError } = require('../middleware/errorHandler');
const { performMove } = require('../controllers/taskController');
const { schemas: taskSchemas } = require('../routes/taskRoutes');

/**
 * Socket.io event contract
 *
 * Client -> server
 *   board:join     { boardId }                       ack { ok, users } | { ok:false, error }
 *   board:leave    { boardId }                       ack { ok }
 *   task:move      { taskId, status, prevTaskId, nextTaskId, version, clientTs?, moveId? }
 *                                                     ack { ok, task, rebalanced } | { ok:false, error }
 *   auth:refresh   { token }                         ack { ok, expiresAt }
 *
 * Server -> client
 *   presence:update        { boardId, users }
 *   task:created|updated|moved|deleted|commented    { boardId, task|taskId, actor, meta, emittedAt }
 *   board:updated|deleted, board:access-revoked
 *   workspace:joined|removed|updated|deleted|role-changed|members-changed, board:created|removed
 *   auth:expired           {}  (server disconnects; client refreshes and reconnects)
 */

const boardRoom = (boardId) => `board:${boardId}`;
const userRoom = (userId) => `user:${userId}`;

const SERVER_EVENT_KICK = 'presence:kick';
const SERVER_EVENT_PURGE = 'board:purge';

// Per-socket token bucket for write events (task:move).
const BUCKET_CAPACITY = 30;
const BUCKET_REFILL_PER_SEC = 15;

/**
 * Presence is crash-safe by design. Each board has a Redis sorted set (presence:lease:{boardId})
 * whose members are "{userId}|{socketId}" (one entry per open tab) and whose scores are lease
 * expiry times in ms. Every node renews the leases of its own sockets on a heartbeat, so if a
 * node dies without cleaning up, its entries simply expire within PRESENCE_LEASE_MS and the next
 * heartbeat on a surviving node prunes them and broadcasts the corrected list.
 * A user is "present" while at least one of their tabs holds a live lease.
 */
const PRESENCE_LEASE_MS = Number(process.env.PRESENCE_LEASE_MS || 45000);
const PRESENCE_HEARTBEAT_MS = Number(process.env.PRESENCE_HEARTBEAT_MS || 15000);
const presenceMember = (userId, socketId) => `${userId}|${socketId}`;

let ioRef = null;
let heartbeatTimer = null;

function safeAck(ack) {
  return typeof ack === 'function' ? ack : () => {};
}

function errorReply(err) {
  const normalized = normalizeError(err);
  return {
    ok: false,
    error: {
      code: normalized.code,
      message: normalized.message,
      ...(normalized.details !== undefined ? { details: normalized.details } : {}),
    },
  };
}

function simpleError(code, message) {
  return { ok: false, error: { code, message } };
}

/* ------------------------------- Emitters ------------------------------- */

function getIO() {
  return ioRef;
}

function emitToBoard(boardId, event, payload, { exceptSocketId } = {}) {
  if (!ioRef) return;
  let target = ioRef.to(boardRoom(String(boardId)));
  if (exceptSocketId) target = target.except(exceptSocketId);
  target.emit(event, payload);
}

function emitToBoards(boardIds, event, payload) {
  if (!ioRef || !boardIds || boardIds.length === 0) return;
  ioRef.to(boardIds.map((id) => boardRoom(String(id)))).emit(event, payload);
}

function emitToUser(userId, event, payload) {
  if (!ioRef) return;
  ioRef.to(userRoom(String(userId))).emit(event, payload);
}

function emitToUsers(userIds, event, payload) {
  if (!ioRef || !userIds || userIds.length === 0) return;
  ioRef.to(userIds.map((id) => userRoom(String(id)))).emit(event, payload);
}

/* ------------------------------- Presence ------------------------------- */

/** Drop expired leases; returns how many were removed. */
async function prunePresence(boardId) {
  return getRedis().zremrangebyscore(keys.presence(boardId), '-inf', Date.now());
}

/** Distinct user ids holding a live lease on the board. */
async function presentUserIds(boardId) {
  const members = await getRedis().zrangebyscore(keys.presence(boardId), Date.now(), '+inf');
  return Array.from(new Set(members.map((m) => m.split('|')[0])));
}

async function listPresence(boardId) {
  const redis = getRedis();
  const userIds = await presentUserIds(boardId);
  if (userIds.length === 0) return [];
  const profiles = await redis.hmget(keys.presenceProfiles(), ...userIds);
  return profiles
    .map((raw, index) => {
      if (!raw) return { _id: userIds[index], name: 'Unknown', avatarColor: '#94a3b8' };
      try {
        return JSON.parse(raw);
      } catch (err) {
        return { _id: userIds[index], name: 'Unknown', avatarColor: '#94a3b8' };
      }
    })
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

async function broadcastPresence(boardId) {
  if (!ioRef) return;
  try {
    const users = await listPresence(boardId);
    ioRef.to(boardRoom(boardId)).emit('presence:update', { boardId, users });
  } catch (err) {
    console.error(`[socket] presence broadcast failed for ${boardId}: ${err.message}`);
  }
}

async function joinBoard(socket, boardId) {
  if (socket.data.boards.has(boardId)) {
    return listPresence(boardId);
  }
  const key = keys.presence(boardId);
  await getRedis()
    .multi()
    .zadd(key, Date.now() + PRESENCE_LEASE_MS, presenceMember(socket.data.user.id, socket.id))
    .pexpire(key, PRESENCE_LEASE_MS * 2)
    .exec();
  // Only mark the socket as joined once its lease exists, so a Redis failure leaves no half-state.
  socket.data.boards.add(boardId);
  await socket.join(boardRoom(boardId));
  const users = await listPresence(boardId);
  socket.to(boardRoom(boardId)).emit('presence:update', { boardId, users });
  return users;
}

async function leaveBoard(socket, boardId, { broadcast = true } = {}) {
  if (!socket.data.boards.has(boardId)) return;
  socket.data.boards.delete(boardId);
  await socket.leave(boardRoom(boardId));
  try {
    await getRedis().zrem(keys.presence(boardId), presenceMember(socket.data.user.id, socket.id));
  } catch (err) {
    console.error(`[socket] presence leave failed for ${boardId}: ${err.message}`);
  }
  if (broadcast) {
    await broadcastPresence(boardId);
  }
}

/**
 * Heartbeat: renew the lease of every (socket, board) pair on this node in one pipeline, then
 * prune expired leases on those boards. Leases left behind by a crashed node are removed here,
 * and the corrected presence list is broadcast so avatars of ghost users disappear.
 */
async function presenceHeartbeat() {
  const sockets = localSockets().filter((s) => s.data.user && s.data.boards && s.data.boards.size > 0);
  if (sockets.length === 0) return;

  const expiresAt = Date.now() + PRESENCE_LEASE_MS;
  const boards = new Set();
  const pipeline = getRedis().pipeline();
  sockets.forEach((socket) => {
    socket.data.boards.forEach((boardId) => {
      boards.add(boardId);
      // XX: only renew existing leases, never resurrect one that a kick or leave removed.
      pipeline.zadd(keys.presence(boardId), 'XX', expiresAt, presenceMember(socket.data.user.id, socket.id));
    });
  });
  boards.forEach((boardId) => pipeline.pexpire(keys.presence(boardId), PRESENCE_LEASE_MS * 2));
  await pipeline.exec();

  await Promise.all(
    Array.from(boards).map(async (boardId) => {
      const removed = await prunePresence(boardId);
      if (removed > 0) await broadcastPresence(boardId);
    })
  );
}

function startPresenceHeartbeat() {
  if (heartbeatTimer) return;
  heartbeatTimer = setInterval(() => {
    presenceHeartbeat().catch((err) => console.error(`[socket] presence heartbeat failed: ${err.message}`));
  }, PRESENCE_HEARTBEAT_MS);
  if (typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref();
}

function stopPresenceHeartbeat() {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = null;
}

/* ------------------------- Cluster-wide operations ------------------------- */

function localSockets() {
  return ioRef ? Array.from(ioRef.of('/').sockets.values()) : [];
}

async function handleKickLocally({ userId, boardIds }) {
  const targets = localSockets().filter((s) => s.data.user && s.data.user.id === userId);
  await Promise.all(
    targets.flatMap((socket) =>
      boardIds
        .filter((boardId) => socket.data.boards.has(boardId))
        .map(async (boardId) => {
          await leaveBoard(socket, boardId);
          socket.emit('board:access-revoked', { boardId });
        })
    )
  );
}

async function handlePurgeLocally({ boardId }) {
  const targets = localSockets().filter((s) => s.data.boards && s.data.boards.has(boardId));
  await Promise.all(
    targets.map(async (socket) => {
      socket.data.boards.delete(boardId);
      await socket.leave(boardRoom(boardId));
    })
  );
}

/**
 * Remove a user from board rooms on every node (used when they lose workspace access).
 * serverSideEmit reaches the other nodes via the Redis adapter; the local node is handled directly.
 */
async function kickUserFromBoards(userId, boardIds) {
  if (!ioRef || !boardIds || boardIds.length === 0) return;
  const payload = { userId: String(userId), boardIds: boardIds.map(String) };
  ioRef.serverSideEmit(SERVER_EVENT_KICK, payload);
  await handleKickLocally(payload);
}

/** Notify a deleted board's room, then detach every socket from it cluster-wide. */
async function purgeBoardRoom(boardId, { reason = 'BOARD_DELETED' } = {}) {
  if (!ioRef) return;
  const id = String(boardId);
  ioRef.to(boardRoom(id)).emit('board:deleted', { boardId: id, reason });
  ioRef.serverSideEmit(SERVER_EVENT_PURGE, { boardId: id });
  await handlePurgeLocally({ boardId: id });
}

/** Graceful shutdown: release this node's presence entries before Redis closes. */
async function cleanupLocalPresence() {
  stopPresenceHeartbeat();
  const affected = new Set();
  await Promise.all(
    localSockets().flatMap((socket) =>
      Array.from(socket.data.boards || []).map(async (boardId) => {
        affected.add(boardId);
        await leaveBoard(socket, boardId, { broadcast: false });
      })
    )
  );
  await Promise.all(Array.from(affected).map((boardId) => broadcastPresence(boardId)));
}

/* --------------------------------- Auth --------------------------------- */

function tokenFromHandshake(handshake) {
  if (handshake.auth && typeof handshake.auth.token === 'string' && handshake.auth.token) {
    return handshake.auth.token;
  }
  return extractBearerToken(handshake.headers && handshake.headers.authorization);
}

function socketError(code, message) {
  const err = new Error(message);
  err.data = { code };
  return err;
}

function scheduleExpiry(socket, expSeconds) {
  if (socket.data.expiryTimer) clearTimeout(socket.data.expiryTimer);
  const delay = Math.max(0, expSeconds * 1000 - Date.now());
  socket.data.expiryTimer = setTimeout(() => {
    socket.emit('auth:expired', {});
    socket.disconnect(true);
  }, delay);
  if (typeof socket.data.expiryTimer.unref === 'function') socket.data.expiryTimer.unref();
}

async function authenticateSocket(socket, next) {
  const token = tokenFromHandshake(socket.handshake);
  if (!token) {
    return next(socketError('AUTH_REQUIRED', 'Authentication required'));
  }

  let payload;
  try {
    payload = verifyAccessToken(token);
  } catch (err) {
    const code = err.name === 'TokenExpiredError' ? 'TOKEN_EXPIRED' : 'TOKEN_INVALID';
    return next(socketError(code, code === 'TOKEN_EXPIRED' ? 'Access token expired' : 'Invalid access token'));
  }

  try {
    const user = await User.findById(payload.sub).select(User.PUBLIC_FIELDS).lean();
    if (!user) {
      return next(socketError('USER_NOT_FOUND', 'User not found'));
    }
    socket.data.user = {
      id: String(user._id),
      name: user.name,
      email: user.email,
      avatarColor: user.avatarColor,
    };
    socket.data.tokenExp = payload.exp;
    socket.data.boards = new Set();
    socket.data.bucket = { tokens: BUCKET_CAPACITY, updatedAt: Date.now() };
    await getRedis().hset(
      keys.presenceProfiles(),
      socket.data.user.id,
      JSON.stringify({ _id: socket.data.user.id, name: user.name, avatarColor: user.avatarColor })
    );
    return next();
  } catch (err) {
    console.error(`[socket] handshake failed: ${err.message}`);
    return next(socketError('INTERNAL_ERROR', 'Unable to authenticate socket'));
  }
}

function consumeToken(socket) {
  const bucket = socket.data.bucket;
  const now = Date.now();
  const refill = ((now - bucket.updatedAt) / 1000) * BUCKET_REFILL_PER_SEC;
  bucket.tokens = Math.min(BUCKET_CAPACITY, bucket.tokens + refill);
  bucket.updatedAt = now;
  if (bucket.tokens < 1) return false;
  bucket.tokens -= 1;
  return true;
}

/* ------------------------------- Handlers ------------------------------- */

async function authorizeBoard(userId, boardId) {
  if (!mongoose.isValidObjectId(boardId)) return null;
  const workspaceId = await resolveBoardWorkspaceId(boardId);
  if (!workspaceId) return null;
  const role = await getMembershipRole(workspaceId, userId);
  return role ? { workspaceId, role } : null;
}

function registerConnectionHandlers(socket) {
  const { user } = socket.data;
  socket.join(userRoom(user.id));
  scheduleExpiry(socket, socket.data.tokenExp);

  socket.on('board:join', async (payload, ack) => {
    const reply = safeAck(ack);
    const boardId = payload && typeof payload.boardId === 'string' ? payload.boardId : null;
    if (!boardId || !mongoose.isValidObjectId(boardId)) {
      return reply(simpleError('VALIDATION_ERROR', 'boardId is required'));
    }
    try {
      const access = await authorizeBoard(user.id, boardId);
      if (!access) {
        return reply(simpleError('BOARD_NOT_FOUND', 'Board not found'));
      }
      const users = await joinBoard(socket, boardId);
      return reply({ ok: true, boardId, role: access.role, users });
    } catch (err) {
      return reply(errorReply(err));
    }
  });

  socket.on('board:leave', async (payload, ack) => {
    const reply = safeAck(ack);
    const boardId = payload && typeof payload.boardId === 'string' ? payload.boardId : null;
    if (!boardId) return reply(simpleError('VALIDATION_ERROR', 'boardId is required'));
    try {
      await leaveBoard(socket, boardId);
      return reply({ ok: true });
    } catch (err) {
      return reply(errorReply(err));
    }
  });

  socket.on('task:move', async (payload, ack) => {
    const reply = safeAck(ack);
    if (!consumeToken(socket)) {
      return reply(simpleError('RATE_LIMITED', 'Too many events, slow down'));
    }

    const parsed = taskSchemas.socketMoveSchema.safeParse(payload || {});
    if (!parsed.success) {
      return reply({
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Validation failed',
          details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        },
      });
    }
    const { taskId, status, prevTaskId, nextTaskId, version, clientTs, moveId } = parsed.data;

    try {
      const task = await Task.findById(taskId).select({ boardId: 1, workspaceId: 1 }).lean();
      if (!task) return reply(simpleError('TASK_NOT_FOUND', 'Task not found'));

      const role = await getMembershipRole(task.workspaceId, user.id);
      if (!role) return reply(simpleError('TASK_NOT_FOUND', 'Task not found'));

      const result = await performMove({
        taskId,
        boardId: String(task.boardId),
        workspaceId: String(task.workspaceId),
        actor: { _id: user.id, name: user.name },
        status,
        prevTaskId,
        nextTaskId,
        version,
        socketId: socket.id,
        meta: clientTs !== undefined || moveId !== undefined ? { clientTs, moveId } : null,
      });
      return reply({ ok: true, task: result.task, rebalanced: result.rebalanced });
    } catch (err) {
      return reply(errorReply(err));
    }
  });

  socket.on('auth:refresh', (payload, ack) => {
    const reply = safeAck(ack);
    const token = payload && typeof payload.token === 'string' ? payload.token : null;
    if (!token) return reply(simpleError('VALIDATION_ERROR', 'token is required'));
    try {
      const next = verifyAccessToken(token);
      if (next.sub !== user.id) {
        return reply(simpleError('TOKEN_INVALID', 'Token belongs to a different user'));
      }
      socket.data.tokenExp = next.exp;
      scheduleExpiry(socket, next.exp);
      return reply({ ok: true, expiresAt: next.exp * 1000 });
    } catch (err) {
      return reply(simpleError(err.name === 'TokenExpiredError' ? 'TOKEN_EXPIRED' : 'TOKEN_INVALID', 'Invalid token'));
    }
  });

  socket.on('disconnect', async () => {
    if (socket.data.expiryTimer) clearTimeout(socket.data.expiryTimer);
    const boards = Array.from(socket.data.boards || []);
    await Promise.all(boards.map((boardId) => leaveBoard(socket, boardId)));
  });
}

function registerSocketHandlers(io) {
  ioRef = io;

  io.use(authenticateSocket);
  io.on('connection', registerConnectionHandlers);
  startPresenceHeartbeat();

  // Cross-node coordination via the Redis adapter.
  io.on(SERVER_EVENT_KICK, (payload) => {
    handleKickLocally(payload).catch((err) => console.error(`[socket] kick failed: ${err.message}`));
  });
  io.on(SERVER_EVENT_PURGE, (payload) => {
    handlePurgeLocally(payload).catch((err) => console.error(`[socket] purge failed: ${err.message}`));
  });

  return io;
}

module.exports = {
  boardRoom,
  userRoom,
  registerSocketHandlers,
  getIO,
  emitToBoard,
  emitToBoards,
  emitToUser,
  emitToUsers,
  listPresence,
  presentUserIds,
  presenceHeartbeat,
  stopPresenceHeartbeat,
  broadcastPresence,
  kickUserFromBoards,
  purgeBoardRoom,
  cleanupLocalPresence,
};
