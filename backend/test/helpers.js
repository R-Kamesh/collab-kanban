/**
 * Shared harness for the integration tests. Every test file runs in its own process
 * (node --test), boots a real server on a random port against real MongoDB + Redis, and wipes
 * a dedicated test database (collab_kanban_test) and Redis logical DB 15 before starting.
 *
 * Requirements: MongoDB and Redis reachable at TEST_MONGO_URI / TEST_REDIS_URL
 * (defaults: localhost). CI provides them as service containers.
 */
const crypto = require('crypto');

// Must be set before any application module is required (they read env at load time).
process.env.NODE_ENV = 'test';
process.env.MONGO_URI = process.env.TEST_MONGO_URI || 'mongodb://127.0.0.1:27017/collab_kanban_test';
process.env.REDIS_URL = process.env.TEST_REDIS_URL || 'redis://127.0.0.1:6379/15';
process.env.JWT_ACCESS_SECRET = crypto.randomBytes(32).toString('hex');
process.env.JWT_REFRESH_SECRET = crypto.randomBytes(32).toString('hex');
process.env.CLIENT_ORIGIN = 'http://localhost:5173';
process.env.COOKIE_SECURE = 'false';
process.env.RATE_LIMIT_MAX = process.env.RATE_LIMIT_MAX || '100000';
process.env.AUTH_RATE_LIMIT_MAX = process.env.AUTH_RATE_LIMIT_MAX || '100000';
process.env.REFRESH_RATE_LIMIT_MAX = process.env.REFRESH_RATE_LIMIT_MAX || '100000';
// Short presence leases so the crash-recovery test runs in about a second.
process.env.PRESENCE_LEASE_MS = process.env.PRESENCE_LEASE_MS || '1500';
process.env.PRESENCE_HEARTBEAT_MS = process.env.PRESENCE_HEARTBEAT_MS || '500';

const mongoose = require('mongoose');
const request = require('supertest');
const { io: ioClient } = require('socket.io-client');
const { createServer, closeServer } = require('../server');
const { getRedis } = require('../src/config/redis');

const PASSWORD = 'Password123';
let counter = 0;

async function startTestServer() {
  const instance = await createServer({ allowedOrigins: ['http://localhost:5173'] });
  await mongoose.connection.db.dropDatabase();
  await getRedis().flushdb();
  // Indexes are built lazily; make sure the unique ones exist before tests rely on them.
  await Promise.all(Object.values(mongoose.models).map((model) => model.syncIndexes()));
  await new Promise((resolve) => instance.server.listen(0, '127.0.0.1', resolve));
  const { port } = instance.server.address();
  return { ...instance, url: `http://127.0.0.1:${port}` };
}

async function stopTestServer(instance) {
  if (instance) await closeServer(instance);
}

function uniqueEmail(prefix = 'user') {
  counter += 1;
  return `${prefix}.${process.pid}.${Date.now()}.${counter}@test.dev`;
}

/**
 * Register a fresh user and return a supertest agent (keeps the refresh cookie) plus helpers
 * that attach the Bearer token.
 */
async function registerUser(target, { name = 'Test User', email = uniqueEmail() } = {}) {
  const agent = request.agent(target);
  const res = await agent.post('/api/auth/register').send({ name, email, password: PASSWORD }).expect(201);
  const user = {
    agent,
    id: String(res.body.user._id),
    name,
    email,
    token: res.body.accessToken,
  };
  const auth = (req) => req.set('Authorization', `Bearer ${user.token}`);
  user.get = (path) => auth(agent.get(path));
  user.post = (path) => auth(agent.post(path));
  user.patch = (path) => auth(agent.patch(path));
  user.delete = (path) => auth(agent.delete(path));
  return user;
}

/** Admin with a workspace + board, plus a regular member and an outsider. */
async function createTeam(target) {
  const admin = await registerUser(target, { name: 'Alice Admin' });
  const member = await registerUser(target, { name: 'Bob Member' });
  const outsider = await registerUser(target, { name: 'Olive Outsider' });

  const ws = await admin.post('/api/workspaces').send({ name: 'Team' }).expect(201);
  const workspaceId = String(ws.body.workspace._id);
  await admin.post(`/api/workspaces/${workspaceId}/members`).send({ email: member.email, role: 'MEMBER' }).expect(201);
  const board = await admin.post(`/api/workspaces/${workspaceId}/boards`).send({ name: 'Roadmap', key: 'RM' }).expect(201);

  return { admin, member, outsider, workspaceId, boardId: String(board.body.board._id) };
}

async function createTask(user, boardId, fields = {}) {
  const res = await user.post('/api/tasks').send({ boardId, title: 'Task', ...fields }).expect(201);
  return res.body.task;
}

/** Connected, authenticated socket.io client. */
function connectSocket(url, token) {
  return new Promise((resolve, reject) => {
    const socket = ioClient(url, { transports: ['websocket'], auth: { token }, forceNew: true, reconnection: false });
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', (err) => {
      socket.close();
      reject(err);
    });
  });
}

function emitAck(socket, event, payload, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    socket.timeout(timeoutMs).emit(event, payload, (err, response) => (err ? reject(err) : resolve(response)));
  });
}

/** Resolve with the next `event` payload matching `predicate`, or reject after a timeout. */
function waitForEvent(socket, event, predicate = () => true, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`Timed out waiting for "${event}"`));
    }, timeoutMs);
    function handler(payload) {
      if (!predicate(payload)) return;
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(payload);
    }
    socket.on(event, handler);
  });
}

/** Assert that `event` does NOT arrive within `ms`. */
function expectNoEvent(socket, event, ms = 400) {
  return new Promise((resolve, reject) => {
    const handler = (payload) => {
      clearTimeout(timer);
      socket.off(event, handler);
      reject(new Error(`Unexpected "${event}": ${JSON.stringify(payload).slice(0, 200)}`));
    };
    const timer = setTimeout(() => {
      socket.off(event, handler);
      resolve();
    }, ms);
    socket.on(event, handler);
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

module.exports = {
  PASSWORD,
  startTestServer,
  stopTestServer,
  registerUser,
  uniqueEmail,
  createTeam,
  createTask,
  connectSocket,
  emitAck,
  waitForEvent,
  expectNoEvent,
  sleep,
};
