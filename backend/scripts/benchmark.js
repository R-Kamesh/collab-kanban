#!/usr/bin/env node
/**
 * Latency + WebSocket concurrency benchmark.
 *
 *   docker compose exec backend node scripts/benchmark.js          # seed, run, clean up
 *   docker compose exec backend node scripts/benchmark.js --keep   # keep the benchmark data
 *
 * 1. Seeds 1 workspace, 1 board, 500 tasks across BACKLOG / IN_PROGRESS / IN_REVIEW / DONE,
 *    plus 1 admin and N socket users (all workspace members).
 * 2. GET /api/boards/:boardId?nocache=true vs cached GET /api/boards/:boardId, both
 *    sequential (concurrency 1) and concurrent, reporting avg / p50 / p95 / p99 and speedup.
 * 3. N concurrent socket.io-client instances (JWT auth) join the board room; M task:move
 *    events are emitted, and delivery success rate + broadcast propagation latency are measured.
 */
require('dotenv').config();

const { performance } = require('perf_hooks');
const { io: ioClient } = require('socket.io-client');
const { connectDB, disconnectDB } = require('../src/config/db');
const { connectRedis, disconnectRedis, getRedis, keys, invalidateBoardCache, purgeBoardKeys } = require('../src/config/redis');
const { assertJwtConfig, signAccessToken } = require('../src/middleware/auth');
const User = require('../src/models/User');
const Workspace = require('../src/models/Workspace');
const Board = require('../src/models/Board');
const Task = require('../src/models/Task');
const ActivityLog = require('../src/models/ActivityLog');
const { TASK_STATUSES, TASK_PRIORITIES, ORDER_GAP } = require('../src/models/Task');

function intEnv(name, fallback) {
  const value = Number.parseInt(process.env[name], 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

const CONFIG = Object.freeze({
  baseUrl: (process.env.BENCHMARK_BASE_URL || `http://localhost:${process.env.PORT || 5000}`).replace(/\/$/, ''),
  taskCount: intEnv('BENCHMARK_TASKS', 500),
  requests: intEnv('BENCHMARK_REQUESTS', 200),
  concurrency: intEnv('BENCHMARK_CONCURRENCY', 10),
  warmup: intEnv('BENCHMARK_WARMUP', 10),
  socketClients: intEnv('BENCHMARK_SOCKET_CLIENTS', 100),
  moveEvents: intEnv('BENCHMARK_MOVE_EVENTS', 500),
  moveConcurrency: intEnv('BENCHMARK_MOVE_CONCURRENCY', 25),
  deliveryTimeoutMs: intEnv('BENCHMARK_DELIVERY_TIMEOUT_MS', 15000),
  keep: process.argv.includes('--keep'),
});

const EMAIL_DOMAIN = 'benchmark.local';
const WORKSPACE_NAME = 'Benchmark Workspace';
const LOOPBACK_IPS = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];

/* --------------------------------- Utils --------------------------------- */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function percentile(sorted, q) {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return sorted[index];
}

function stats(values) {
  const clean = values.filter((v) => Number.isFinite(v));
  const sorted = [...clean].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    count: sorted.length,
    avg: sorted.length ? sum / sorted.length : 0,
    min: sorted.length ? sorted[0] : 0,
    p50: percentile(sorted, 0.5),
    p95: percentile(sorted, 0.95),
    p99: percentile(sorted, 0.99),
    max: sorted.length ? sorted[sorted.length - 1] : 0,
  };
}

const f2 = (n) => Number(n).toFixed(2);
const pct = (fast, slow) => (slow > 0 ? (1 - fast / slow) * 100 : 0);
const factor = (fast, slow) => (fast > 0 ? slow / fast : 0);
const pad = (value, width) => String(value).padStart(width);

async function runPool(total, concurrency, worker) {
  const results = new Array(total);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, total) }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= total) return;
      results[index] = await worker(index);
    }
  });
  await Promise.all(workers);
  return results;
}

function log(message) {
  console.log(`[benchmark] ${message}`);
}

/* ------------------------------ Data set-up ------------------------------ */

async function cleanupBenchmarkData() {
  const users = await User.find({ email: new RegExp(`@${EMAIL_DOMAIN.replace('.', '\\.')}$`) }).select('_id').lean();
  const userIds = users.map((u) => u._id);
  const redis = getRedis();

  const workspaces = userIds.length
    ? await Workspace.find({ name: WORKSPACE_NAME, owner: { $in: userIds } }).select('_id members').lean()
    : [];

  for (const workspace of workspaces) {
    const boardIds = await Board.find({ workspaceId: workspace._id }).distinct('_id');
    await Task.deleteMany({ workspaceId: workspace._id });
    await Board.deleteMany({ workspaceId: workspace._id });
    await ActivityLog.deleteMany({ workspaceId: workspace._id });
    await Workspace.deleteOne({ _id: workspace._id });
    await Promise.all(boardIds.map((id) => purgeBoardKeys(id)));
    const memberKeys = workspace.members.map((m) => keys.membership(String(workspace._id), String(m.user)));
    for (let i = 0; i < memberKeys.length; i += 500) {
      await redis.unlink(...memberKeys.slice(i, i + 500));
    }
  }

  if (userIds.length) {
    const ids = userIds.map(String);
    for (let i = 0; i < ids.length; i += 500) {
      await redis.hdel(keys.presenceProfiles(), ...ids.slice(i, i + 500));
    }
    await User.deleteMany({ _id: { $in: userIds } });
  }
  return { users: userIds.length, workspaces: workspaces.length };
}

const TITLE_VERBS = ['Implement', 'Refactor', 'Fix', 'Design', 'Document', 'Optimize', 'Test', 'Migrate', 'Audit', 'Ship'];
const TITLE_NOUNS = [
  'billing webhooks', 'search indexing', 'invite flow', 'session handling', 'audit log export',
  'notification digest', 'board filters', 'mobile layout', 'API pagination', 'role permissions',
  'file uploads', 'dark mode', 'SSO login', 'activity feed', 'cache warming', 'error tracking',
];
const LABELS = ['frontend', 'backend', 'api', 'design', 'bug', 'infra', 'security', 'perf', 'docs', 'ux'];

async function seedBenchmarkData() {
  const passwordHash = await User.hashPassword('Benchmark123');

  const userDocs = [
    { name: 'Bench Admin', email: `bench-admin@${EMAIL_DOMAIN}`, password: passwordHash },
    ...Array.from({ length: CONFIG.socketClients }, (_, i) => ({
      name: `Bench User ${String(i + 1).padStart(3, '0')}`,
      email: `bench-${String(i + 1).padStart(3, '0')}@${EMAIL_DOMAIN}`,
      password: passwordHash,
    })),
  ];
  // insertMany skips the save hook, so the precomputed hash is stored as-is (no N× bcrypt cost).
  const users = await User.insertMany(userDocs, { ordered: true });
  const [admin, ...socketUsers] = users;

  const workspace = await Workspace.create({
    name: WORKSPACE_NAME,
    description: 'Created by scripts/benchmark.js',
    owner: admin._id,
    members: [
      { user: admin._id, role: 'ADMIN' },
      ...socketUsers.map((u) => ({ user: u._id, role: 'MEMBER' })),
    ],
  });

  const board = await Board.create({
    workspaceId: workspace._id,
    name: 'Benchmark Board',
    key: 'BEN',
    description: `${CONFIG.taskCount} synthetic tasks`,
    createdBy: admin._id,
    taskSeq: CONFIG.taskCount,
  });

  const columnCounters = Object.fromEntries(TASK_STATUSES.map((s) => [s, 0]));
  const taskDocs = Array.from({ length: CONFIG.taskCount }, (_, i) => {
    const status = TASK_STATUSES[i % TASK_STATUSES.length];
    columnCounters[status] += 1;
    const assignee = users[i % users.length];
    const comments =
      i % 5 === 0
        ? [
            { author: users[(i + 1) % users.length]._id, body: 'Reviewed the approach, looks good.' },
            { author: users[(i + 2) % users.length]._id, body: 'Added a follow-up for edge cases.' },
          ]
        : [];
    return {
      boardId: board._id,
      workspaceId: workspace._id,
      number: i + 1,
      title: `${TITLE_VERBS[i % TITLE_VERBS.length]} ${TITLE_NOUNS[i % TITLE_NOUNS.length]} #${i + 1}`,
      description: `Synthetic benchmark task ${i + 1}. `.repeat(4).trim(),
      status,
      order: columnCounters[status] * ORDER_GAP,
      priority: TASK_PRIORITIES[i % TASK_PRIORITIES.length],
      labels: [LABELS[i % LABELS.length], LABELS[(i + 3) % LABELS.length]],
      assigneeId: assignee._id,
      dueDate: new Date(Date.now() + ((i % 30) - 10) * 86400000),
      createdBy: admin._id,
      comments,
      version: 0,
    };
  });

  const inserted = await Task.insertMany(taskDocs, { ordered: false });
  await Task.syncIndexes();
  await Board.syncIndexes();

  return {
    admin,
    socketUsers,
    workspace,
    board,
    tasks: inserted.map((t) => ({ _id: String(t._id), status: t.status, version: t.version })),
    columnCounts: columnCounters,
  };
}

/* ------------------------------ HTTP phase ------------------------------ */

async function waitForServer(timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${CONFIG.baseUrl}/api/health`);
      if (res.ok) return;
      lastError = new Error(`health returned ${res.status}`);
    } catch (err) {
      lastError = err;
    }
    await sleep(500);
  }
  throw new Error(`Backend not reachable at ${CONFIG.baseUrl}: ${lastError ? lastError.message : 'timeout'}`);
}

/** The benchmark fires hundreds of requests from loopback; clear its rate-limit window between phases. */
async function resetLoopbackRateLimits() {
  await getRedis().unlink(...LOOPBACK_IPS.map((ip) => `${keys.rateLimitPrefix('api')}${ip}`));
}

async function timedFetch(url, token) {
  const started = performance.now();
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
  const body = await res.text();
  const ms = performance.now() - started;
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${url}: ${body.slice(0, 300)}`);
  }
  return {
    ms,
    cache: res.headers.get('x-cache') || 'NONE',
    serverMs: Number(res.headers.get('x-response-time-ms')),
    bytes: Buffer.byteLength(body),
  };
}

async function runHttpScenario({ label, url, token, concurrency, expectCache }) {
  await resetLoopbackRateLimits();
  for (let i = 0; i < CONFIG.warmup; i += 1) {
    await timedFetch(url, token);
  }

  const started = performance.now();
  const results = await runPool(CONFIG.requests, concurrency, () => timedFetch(url, token));
  const wallMs = performance.now() - started;

  const cacheCounts = results.reduce((acc, r) => ({ ...acc, [r.cache]: (acc[r.cache] || 0) + 1 }), {});
  const scenario = {
    label,
    concurrency,
    requests: results.length,
    client: stats(results.map((r) => r.ms)),
    server: stats(results.map((r) => r.serverMs)),
    cacheCounts,
    bytes: results[0] ? results[0].bytes : 0,
    wallMs,
    rps: results.length / (wallMs / 1000),
  };

  const expectedHits = expectCache === 'HIT' ? results.length : 0;
  if ((cacheCounts.HIT || 0) !== expectedHits) {
    log(`warning: ${label} expected ${expectedHits} HITs, observed ${JSON.stringify(cacheCounts)}`);
  }
  return scenario;
}

async function primeCache(boardId, url, token) {
  await invalidateBoardCache(boardId);
  const first = await timedFetch(url, token);
  if (first.cache !== 'MISS') {
    log(`warning: priming request returned X-Cache: ${first.cache}`);
  }
  // The cache fill is fire-and-forget on the server; wait until it lands.
  for (let i = 0; i < 50; i += 1) {
    const exists = await getRedis().exists(keys.board(String(boardId)));
    if (exists) return;
    await sleep(20);
  }
  throw new Error('Board payload never appeared in Redis after priming');
}

async function runHttpBenchmark(boardId, token) {
  const nocacheUrl = `${CONFIG.baseUrl}/api/boards/${boardId}?nocache=true`;
  const cachedUrl = `${CONFIG.baseUrl}/api/boards/${boardId}`;

  log(`HTTP: ${CONFIG.requests} requests per scenario, warm-up ${CONFIG.warmup}`);

  const nocacheSeq = await runHttpScenario({ label: 'MongoDB (nocache) sequential', url: nocacheUrl, token, concurrency: 1, expectCache: 'MISS' });
  await primeCache(boardId, cachedUrl, token);
  const cachedSeq = await runHttpScenario({ label: 'Redis (cached) sequential', url: cachedUrl, token, concurrency: 1, expectCache: 'HIT' });

  const nocacheConc = await runHttpScenario({
    label: `MongoDB (nocache) concurrent`,
    url: nocacheUrl,
    token,
    concurrency: CONFIG.concurrency,
    expectCache: 'MISS',
  });
  await primeCache(boardId, cachedUrl, token);
  const cachedConc = await runHttpScenario({
    label: `Redis (cached) concurrent`,
    url: cachedUrl,
    token,
    concurrency: CONFIG.concurrency,
    expectCache: 'HIT',
  });

  await resetLoopbackRateLimits();
  return { nocacheSeq, cachedSeq, nocacheConc, cachedConc };
}

/* ----------------------------- Socket phase ----------------------------- */

function connectSocket(token) {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const socket = ioClient(CONFIG.baseUrl, {
      auth: { token },
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      timeout: 10000,
    });
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error('socket connect timeout'));
    }, 15000);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve({ socket, connectMs: performance.now() - started });
    });
    socket.once('connect_error', (err) => {
      clearTimeout(timer);
      socket.close();
      reject(new Error(`connect_error: ${err.message}${err.data ? ` ${JSON.stringify(err.data)}` : ''}`));
    });
  });
}

async function runSocketBenchmark({ boardId, socketUsers, tasks }) {
  log(`Sockets: connecting ${socketUsers.length} authenticated clients`);

  const connectStarted = performance.now();
  const connections = await Promise.allSettled(socketUsers.map((u) => connectSocket(signAccessToken(u))));
  const connectWallMs = performance.now() - connectStarted;
  const clients = connections.filter((c) => c.status === 'fulfilled').map((c) => c.value);
  const connectFailures = connections.filter((c) => c.status === 'rejected').map((c) => c.reason.message);
  if (clients.length < 2) {
    throw new Error(`Only ${clients.length} sockets connected: ${connectFailures.slice(0, 3).join('; ')}`);
  }

  const joinResults = await Promise.allSettled(
    clients.map(({ socket }) => socket.timeout(10000).emitWithAck('board:join', { boardId: String(boardId) }))
  );
  const joined = clients.filter((_, i) => joinResults[i].status === 'fulfilled' && joinResults[i].value && joinResults[i].value.ok);
  if (joined.length < 2) {
    throw new Error(`Only ${joined.length} sockets joined the board room`);
  }
  await sleep(250);
  const presenceSize = await getRedis().zcard(keys.presence(String(boardId)));
  log(`Sockets: ${joined.length}/${socketUsers.length} joined room board:${boardId} (presence set size ${presenceSize})`);

  // Delivery tracking -------------------------------------------------------
  const moves = new Map();
  const propagation = [];
  let delivered = 0;
  let duplicates = 0;
  let selfEchoes = 0;

  joined.forEach(({ socket }, clientIndex) => {
    socket.on('task:moved', (event) => {
      const receivedAt = Date.now();
      const moveId = event && event.meta && event.meta.moveId;
      const entry = moveId ? moves.get(moveId) : null;
      if (!entry) return;
      if (entry.senderIndex === clientIndex) {
        selfEchoes += 1;
        return;
      }
      if (entry.receivedBy.has(clientIndex)) {
        duplicates += 1;
        return;
      }
      entry.receivedBy.add(clientIndex);
      delivered += 1;
      propagation.push(receivedAt - event.meta.clientTs);
    });
  });

  // Emit moves --------------------------------------------------------------
  const receiversPerMove = joined.length - 1;
  const ackLatencies = [];
  const failures = {};
  let accepted = 0;
  let expected = 0;

  log(`Sockets: emitting ${CONFIG.moveEvents} task:move events (${CONFIG.moveConcurrency} in flight)`);
  const movesStarted = performance.now();

  await runPool(CONFIG.moveEvents, CONFIG.moveConcurrency, async (i) => {
    const task = tasks[i % tasks.length];
    const senderIndex = i % joined.length;
    const { socket } = joined[senderIndex];
    const nextStatus = TASK_STATUSES[(TASK_STATUSES.indexOf(task.status) + 1) % TASK_STATUSES.length];
    const moveId = `move-${i}`;
    const clientTs = Date.now();
    moves.set(moveId, { senderIndex, receivedBy: new Set() });

    const started = performance.now();
    try {
      const ack = await socket.timeout(10000).emitWithAck('task:move', {
        taskId: task._id,
        status: nextStatus,
        prevTaskId: null,
        nextTaskId: null,
        version: task.version,
        clientTs,
        moveId,
      });
      ackLatencies.push(performance.now() - started);
      if (ack && ack.ok) {
        accepted += 1;
        expected += receiversPerMove;
        task.status = ack.task.status;
        task.version = ack.task.version;
      } else {
        const code = (ack && ack.error && ack.error.code) || 'UNKNOWN';
        failures[code] = (failures[code] || 0) + 1;
        moves.delete(moveId);
      }
    } catch (err) {
      failures.ACK_TIMEOUT = (failures.ACK_TIMEOUT || 0) + 1;
      moves.delete(moveId);
    }
  });

  const deadline = Date.now() + CONFIG.deliveryTimeoutMs;
  while (delivered < expected && Date.now() < deadline) {
    await sleep(25);
  }
  const movesWallMs = performance.now() - movesStarted;

  // Teardown ----------------------------------------------------------------
  clients.forEach(({ socket }) => socket.disconnect());
  await sleep(1000);
  const presenceAfter = await getRedis().zcard(keys.presence(String(boardId)));

  return {
    clientsRequested: socketUsers.length,
    clientsConnected: clients.length,
    clientsJoined: joined.length,
    connectFailures,
    connect: stats(clients.map((c) => c.connectMs)),
    connectWallMs,
    presenceSize,
    presenceAfter,
    movesEmitted: CONFIG.moveEvents,
    movesAccepted: accepted,
    moveFailures: failures,
    receiversPerMove,
    expectedDeliveries: expected,
    delivered,
    duplicates,
    selfEchoes,
    deliveryRate: expected > 0 ? (delivered / expected) * 100 : 0,
    propagation: stats(propagation),
    ack: stats(ackLatencies),
    movesWallMs,
    movesPerSecond: accepted / (movesWallMs / 1000),
    messagesPerSecond: delivered / (movesWallMs / 1000),
  };
}

/* -------------------------------- Report -------------------------------- */

function printReport({ dataset, http, sockets }) {
  const line = '═'.repeat(96);
  const thin = '─'.repeat(96);
  const row = (s) =>
    `${s.label.padEnd(34)}${pad(s.concurrency, 5)}${pad(f2(s.client.avg), 10)}${pad(f2(s.client.p50), 9)}${pad(
      f2(s.client.p95),
      9
    )}${pad(f2(s.client.p99), 9)}${pad(f2(s.server.avg), 11)}${pad(Math.round(s.rps), 8)}   ${Object.entries(s.cacheCounts)
      .map(([k, v]) => `${k}:${v}`)
      .join(' ')}`;

  const seqAvg = pct(http.cachedSeq.client.avg, http.nocacheSeq.client.avg);
  const seqP95 = pct(http.cachedSeq.client.p95, http.nocacheSeq.client.p95);
  const concAvg = pct(http.cachedConc.client.avg, http.nocacheConc.client.avg);
  const concP95 = pct(http.cachedConc.client.p95, http.nocacheConc.client.p95);

  console.log(`\n${line}`);
  console.log(' COLLAB KANBAN — PERFORMANCE BENCHMARK');
  console.log(line);
  console.log(` Target      : ${CONFIG.baseUrl}`);
  console.log(
    ` Dataset     : 1 workspace · 1 board · ${dataset.tasks} tasks (${TASK_STATUSES.map((s) => `${s} ${dataset.columnCounts[s]}`).join(' / ')})`
  );
  console.log(` Users       : ${dataset.users} workspace members · board payload ${(http.cachedSeq.bytes / 1024).toFixed(1)} KB`);

  console.log(`\n GET /api/boards/:boardId — ${CONFIG.requests} requests per scenario (latency in ms, client-observed)`);
  console.log(thin);
  console.log(
    `${'Scenario'.padEnd(34)}${pad('Conc', 5)}${pad('Avg', 10)}${pad('p50', 9)}${pad('p95', 9)}${pad('p99', 9)}${pad(
      'Server avg',
      11
    )}${pad('Req/s', 8)}   X-Cache`
  );
  console.log(thin);
  [http.nocacheSeq, http.cachedSeq, http.nocacheConc, http.cachedConc].forEach((s) => console.log(row(s)));
  console.log(thin);
  console.log(
    ` Speedup (sequential): avg ${f2(seqAvg)}% faster (${f2(factor(http.cachedSeq.client.avg, http.nocacheSeq.client.avg))}x) · p95 ${f2(seqP95)}% faster`
  );
  console.log(
    ` Speedup (concurrent): avg ${f2(concAvg)}% faster (${f2(factor(http.cachedConc.client.avg, http.nocacheConc.client.avg))}x) · p95 ${f2(concP95)}% faster`
  );
  console.log(
    ` Server-side (X-Response-Time-Ms) avg: ${f2(http.nocacheSeq.server.avg)} ms -> ${f2(http.cachedSeq.server.avg)} ms (${f2(
      pct(http.cachedSeq.server.avg, http.nocacheSeq.server.avg)
    )}% faster)`
  );

  console.log(`\n WebSocket fan-out — socket.io + @socket.io/redis-adapter`);
  console.log(thin);
  console.log(` Clients connected / joined room : ${sockets.clientsConnected} / ${sockets.clientsJoined} of ${sockets.clientsRequested}`);
  console.log(` Connect latency (avg / p95)     : ${f2(sockets.connect.avg)} ms / ${f2(sockets.connect.p95)} ms`);
  console.log(` Presence set size (joined/after): ${sockets.presenceSize} / ${sockets.presenceAfter}`);
  console.log(
    ` task:move events accepted       : ${sockets.movesAccepted} / ${sockets.movesEmitted}${
      Object.keys(sockets.moveFailures).length ? `  failures ${JSON.stringify(sockets.moveFailures)}` : ''
    }`
  );
  console.log(` Broadcast messages delivered    : ${sockets.delivered} / ${sockets.expectedDeliveries} (${sockets.receiversPerMove} peers per move)`);
  console.log(` Delivery success rate           : ${f2(sockets.deliveryRate)} %`);
  console.log(
    ` Propagation latency (emit→peer) : avg ${f2(sockets.propagation.avg)} ms · p50 ${f2(sockets.propagation.p50)} · p95 ${f2(
      sockets.propagation.p95
    )} · p99 ${f2(sockets.propagation.p99)} · max ${f2(sockets.propagation.max)}`
  );
  console.log(` Move ack round-trip (avg / p95) : ${f2(sockets.ack.avg)} ms / ${f2(sockets.ack.p95)} ms`);
  console.log(
    ` Throughput                      : ${f2(sockets.movesPerSecond)} moves/s · ${Math.round(sockets.messagesPerSecond)} messages/s`
  );
  if (sockets.duplicates || sockets.selfEchoes) {
    console.log(` Anomalies                       : ${sockets.duplicates} duplicates · ${sockets.selfEchoes} self-echoes`);
  }

  console.log(`\n Resume-ready summary`);
  console.log(thin);
  console.log(
    ` • Cut board-load latency on a ${dataset.tasks}-task Kanban board from ${f2(http.nocacheSeq.client.avg)} ms to ${f2(
      http.cachedSeq.client.avg
    )} ms average (${f2(seqAvg)}% faster, ${f2(factor(http.cachedSeq.client.avg, http.nocacheSeq.client.avg))}x) and p95 from ${f2(
      http.nocacheSeq.client.p95
    )} ms to ${f2(http.cachedSeq.client.p95)} ms using a Redis cache-aside layer with atomic invalidation.`
  );
  console.log(
    ` • Under ${CONFIG.concurrency} concurrent clients, cached board reads sustained ${Math.round(
      http.cachedConc.rps
    )} req/s vs ${Math.round(http.nocacheConc.rps)} req/s uncached (p95 ${f2(http.cachedConc.client.p95)} ms vs ${f2(
      http.nocacheConc.client.p95
    )} ms).`
  );
  console.log(
    ` • Broadcast ${sockets.movesAccepted} real-time task moves to ${sockets.clientsJoined} concurrent JWT-authenticated WebSocket clients ` +
      `(${sockets.delivered.toLocaleString()} messages) with ${f2(sockets.deliveryRate)}% delivery and ${f2(
        sockets.propagation.avg
      )} ms average end-to-end propagation latency (p95 ${f2(sockets.propagation.p95)} ms).`
  );
  console.log(`${line}\n`);
}

/* --------------------------------- Main --------------------------------- */

async function main() {
  let exitCode = 0;
  let seeded = null;

  try {
    assertJwtConfig();
    await connectDB();
    await connectRedis();
    await waitForServer();

    const removed = await cleanupBenchmarkData();
    if (removed.users || removed.workspaces) {
      log(`removed previous benchmark data (${removed.users} users, ${removed.workspaces} workspaces)`);
    }

    log(`seeding 1 workspace, 1 board, ${CONFIG.taskCount} tasks, ${CONFIG.socketClients + 1} users`);
    seeded = await seedBenchmarkData();
    const boardId = String(seeded.board._id);
    const adminToken = signAccessToken(seeded.admin);

    const http = await runHttpBenchmark(boardId, adminToken);
    const sockets = await runSocketBenchmark({
      boardId,
      socketUsers: seeded.socketUsers,
      tasks: seeded.tasks,
    });

    const report = {
      generatedAt: new Date().toISOString(),
      config: CONFIG,
      dataset: {
        tasks: seeded.tasks.length,
        users: seeded.socketUsers.length + 1,
        columnCounts: seeded.columnCounts,
      },
      http,
      sockets,
    };

    printReport(report);
    console.log('JSON results:');
    console.log(JSON.stringify(report, null, 2));
  } catch (err) {
    console.error('[benchmark] failed:', err);
    exitCode = 1;
  } finally {
    try {
      if (!CONFIG.keep) {
        await cleanupBenchmarkData();
        log('benchmark data cleaned up (pass --keep to retain it)');
      } else if (seeded) {
        log(`kept benchmark data: board ${seeded.board._id}`);
      }
    } catch (err) {
      console.error('[benchmark] cleanup failed:', err.message);
    }
    await disconnectRedis();
    await disconnectDB();
  }
  process.exit(exitCode);
}

main();
