/**
 * In-memory stand-in for the backend, used only by dev/mock.html (the design preview).
 * Implements the same REST contract as the real API via a custom Axios adapter, plus a fake
 * socket that simulates teammates moving cards, commenting and joining the board.
 * Never imported by the production entry point (src/main.jsx).
 */
import { AxiosError } from 'axios';
import { api } from '../src/api/axiosClient';
import { useBoardStore } from '../src/store/useBoardStore';

const STATUSES = ['BACKLOG', 'IN_PROGRESS', 'IN_REVIEW', 'DONE'];
const GAP = 1024;
const DAY = 86400000;

/* --------------------------------- Seed data --------------------------------- */

const users = {
  alice: { _id: 'u-alice', name: 'Alice Admin', email: 'alice@demo.test', avatarColor: '#6d5ef8' },
  bob: { _id: 'u-bob', name: 'Bob Builder', email: 'bob@demo.test', avatarColor: '#f59e0b' },
  carol: { _id: 'u-carol', name: 'Carol Chen', email: 'carol@demo.test', avatarColor: '#14b8a6' },
  eve: { _id: 'u-eve', name: 'Eve Park', email: 'eve@demo.test', avatarColor: '#3b82f6' },
  dave: { _id: 'u-dave', name: 'Dave Diaz', email: 'dave@demo.test', avatarColor: '#ec4899' },
};

export const DEMO_USER = { ...users.alice, createdAt: new Date(Date.now() - 40 * DAY).toISOString() };

const db = {
  workspaces: [
    {
      _id: 'ws-acme',
      name: 'Acme Product',
      description: 'Product, design and platform work for the Acme app.',
      owner: users.alice._id,
      members: [
        { user: 'u-alice', role: 'ADMIN', joinedAt: new Date(Date.now() - 40 * DAY).toISOString() },
        { user: 'u-bob', role: 'MEMBER', joinedAt: new Date(Date.now() - 30 * DAY).toISOString() },
        { user: 'u-carol', role: 'MEMBER', joinedAt: new Date(Date.now() - 22 * DAY).toISOString() },
        { user: 'u-eve', role: 'ADMIN', joinedAt: new Date(Date.now() - 9 * DAY).toISOString() },
      ],
    },
    {
      _id: 'ws-personal',
      name: "Alice's Workspace",
      description: 'Personal workspace',
      owner: users.alice._id,
      members: [{ user: 'u-alice', role: 'ADMIN', joinedAt: new Date(Date.now() - 40 * DAY).toISOString() }],
    },
  ],
  boards: [
    { _id: 'b-roadmap', workspaceId: 'ws-acme', name: 'Product Roadmap', key: 'PR', color: '#c5f53e', description: 'Customer-facing features and launches for Q4.', taskSeq: 0 },
    { _id: 'b-platform', workspaceId: 'ws-acme', name: 'Platform Engineering', key: 'PE', color: '#60a5fa', description: 'Infrastructure, reliability and developer experience.', taskSeq: 0 },
    { _id: 'b-design', workspaceId: 'ws-acme', name: 'Design System', key: 'DS', color: '#f472b6', description: 'Tokens, components and documentation.', taskSeq: 0 },
  ],
  tasks: [],
};

// [title, status, priority, labels, assignee, dueOffsetDays|null, comments]
const SEED = {
  'b-roadmap': [
    ['Onboarding checklist for new workspaces', 'BACKLOG', 'MEDIUM', ['onboarding', 'design'], 'carol', 12, 0],
    ['Usage-based billing research', 'BACKLOG', 'LOW', ['billing', 'research'], null, null, 0],
    ['SAML SSO for the enterprise plan', 'BACKLOG', 'HIGH', ['enterprise', 'auth'], 'eve', 20, 2],
    ['Keyboard shortcut cheat sheet', 'BACKLOG', 'NONE', ['ux'], null, null, 0],
    ['Public API rate-limit documentation', 'BACKLOG', 'LOW', ['docs', 'api'], 'bob', 9, 0],
    ['Real-time presence avatars on boards', 'IN_PROGRESS', 'HIGH', ['realtime', 'frontend'], 'bob', 2, 3],
    ['Drag-and-drop between columns', 'IN_PROGRESS', 'URGENT', ['frontend', 'dnd'], 'carol', 1, 4],
    ['Notification preferences page', 'IN_PROGRESS', 'MEDIUM', ['settings'], 'alice', 6, 1],
    ['Slack integration MVP', 'IN_PROGRESS', 'HIGH', ['integrations'], 'eve', -1, 2],
    ['Comments with @mentions', 'IN_REVIEW', 'MEDIUM', ['collaboration'], 'carol', 3, 2],
    ['Board activity feed', 'IN_REVIEW', 'MEDIUM', ['collaboration', 'frontend'], 'alice', 4, 0],
    ['CSV export of issues', 'IN_REVIEW', 'LOW', ['export'], 'bob', 8, 1],
    ['Workspace invitations by email', 'DONE', 'HIGH', ['auth', 'onboarding'], 'alice', null, 3],
    ['Optimistic UI for card moves', 'DONE', 'HIGH', ['frontend', 'realtime'], 'carol', null, 2],
    ['Landing page refresh', 'DONE', 'MEDIUM', ['marketing', 'design'], 'carol', null, 0],
    ['Issue identifiers (PR-123)', 'DONE', 'LOW', ['ux'], 'bob', null, 1],
  ],
  'b-platform': [
    ['Migrate CI to GitHub Actions', 'BACKLOG', 'MEDIUM', ['ci', 'devex'], 'bob', 15, 0],
    ['OpenTelemetry tracing', 'BACKLOG', 'HIGH', ['observability'], null, null, 1],
    ['Redis Sentinel failover drill', 'BACKLOG', 'LOW', ['redis', 'reliability'], null, 30, 0],
    ['Socket.io Redis adapter rollout', 'IN_PROGRESS', 'URGENT', ['realtime', 'redis'], 'eve', 0, 5],
    ['Board cache-aside with TTL', 'IN_PROGRESS', 'HIGH', ['redis', 'performance'], 'alice', 3, 2],
    ['Refresh-token rotation', 'IN_REVIEW', 'URGENT', ['auth', 'security'], 'alice', 1, 3],
    ['Shared rate-limit store', 'IN_REVIEW', 'HIGH', ['security'], 'bob', 5, 0],
    ['Docker healthchecks', 'DONE', 'MEDIUM', ['docker'], 'bob', null, 1],
    ['Zod request validation', 'DONE', 'MEDIUM', ['api'], 'carol', null, 0],
    ['Load test WebSocket fan-out', 'DONE', 'HIGH', ['performance'], 'eve', null, 2],
  ],
  'b-design': [
    ['Semantic colour tokens', 'IN_PROGRESS', 'HIGH', ['tokens'], 'carol', 2, 2],
    ['Dark theme pass', 'IN_REVIEW', 'MEDIUM', ['tokens', 'theme'], 'carol', 4, 1],
    ['Status and priority glyphs', 'DONE', 'LOW', ['icons'], 'eve', null, 0],
    ['Empty-state illustrations', 'BACKLOG', 'NONE', ['illustration'], null, null, 0],
  ],
};

const COMMENT_BODIES = [
  'I can pick this up after the current sprint.',
  'Mockups are in the design file — feedback welcome.',
  'Let’s ship this behind a feature flag first.',
  'Blocked on the API change; should be unblocked tomorrow.',
  'Looks good to me 👍',
  'Added edge cases to the acceptance criteria.',
];

let idSeq = 0;
const nextId = (prefix) => {
  idSeq += 1;
  return `${prefix}-${idSeq}`;
};

const now = Date.now();
Object.entries(SEED).forEach(([boardId, rows]) => {
  const board = db.boards.find((b) => b._id === boardId);
  const counters = {};
  rows.forEach(([title, status, priority, labels, assignee, due, commentCount], index) => {
    counters[status] = (counters[status] || 0) + 1;
    board.taskSeq += 1;
    const created = new Date(now - (rows.length - index) * DAY * 0.8).toISOString();
    const commenters = ['bob', 'carol', 'eve', 'alice'];
    db.tasks.push({
      _id: nextId('t'),
      boardId,
      workspaceId: board.workspaceId,
      number: board.taskSeq,
      title,
      description:
        index % 3 === 0
          ? `${title}.\n\nAcceptance criteria\n• Works for every workspace member\n• Covered by integration tests\n• Documented in the changelog`
          : '',
      status,
      order: counters[status] * GAP,
      priority,
      labels,
      assigneeId: assignee ? users[assignee]._id : null,
      dueDate: due === null ? null : new Date(Math.floor((now + due * DAY) / DAY) * DAY).toISOString(),
      createdBy: users.alice._id,
      version: 1 + (index % 4),
      createdAt: created,
      updatedAt: new Date(now - index * 3600000).toISOString(),
      comments: Array.from({ length: commentCount }, (_, c) => ({
        _id: nextId('c'),
        author: users[commenters[(index + c) % commenters.length]]._id,
        body: COMMENT_BODIES[(index + c) % COMMENT_BODIES.length],
        createdAt: new Date(now - (commentCount - c) * 5400000).toISOString(),
      })),
    });
  });
});

/* --------------------------------- Helpers --------------------------------- */

const userById = (id) => Object.values(users).find((u) => u._id === id) || null;
const publicUser = (u) => (u ? { _id: u._id, name: u.name, email: u.email, avatarColor: u.avatarColor } : null);

function cardOf(task) {
  const { comments, ...rest } = task;
  return { ...rest, commentCount: comments.length, hasDescription: Boolean(task.description) };
}

function detailOf(task) {
  return {
    ...cardOf(task),
    comments: task.comments.map((c) => {
      const author = userById(c.author);
      return { _id: c._id, body: c.body, createdAt: c.createdAt, author: author ? { _id: author._id, name: author.name, avatarColor: author.avatarColor } : null };
    }),
  };
}

function membersOf(workspace) {
  return workspace.members.map((m) => ({ ...publicUser(userById(m.user)), role: m.role, joinedAt: m.joinedAt }));
}

function boardSummary(board) {
  const tasks = db.tasks.filter((t) => t.boardId === board._id);
  const statusCounts = Object.fromEntries(STATUSES.map((s) => [s, tasks.filter((t) => t.status === s).length]));
  return { ...board, taskCount: tasks.length, doneCount: statusCounts.DONE, statusCounts };
}

function roleOf(workspace, userId) {
  const member = workspace.members.find((m) => m.user === userId);
  return member ? member.role : null;
}

function lastOrder(boardId, status, excludeId) {
  const orders = db.tasks.filter((t) => t.boardId === boardId && t.status === status && t._id !== excludeId).map((t) => t.order);
  return orders.length ? Math.max(...orders) : 0;
}

function fail(status, code, message, details) {
  return { status, data: { error: { code, message, ...(details ? { details } : {}) } } };
}

/* ------------------------------- Route table ------------------------------- */

let cacheFlip = 0;

const routes = [
  ['post', /^\/auth\/logout$/, () => ({ status: 204, data: '' })],

  ['get', /^\/workspaces$/, () => ({
    data: {
      workspaces: db.workspaces
        .filter((w) => roleOf(w, DEMO_USER._id))
        .map((w) => ({
          _id: w._id,
          name: w.name,
          description: w.description,
          owner: w.owner,
          role: roleOf(w, DEMO_USER._id),
          memberCount: w.members.length,
          boardCount: db.boards.filter((b) => b.workspaceId === w._id).length,
        })),
    },
  })],

  ['post', /^\/workspaces$/, (m, body) => {
    const workspace = { _id: nextId('ws'), name: body.name, description: body.description || '', owner: DEMO_USER._id, members: [{ user: DEMO_USER._id, role: 'ADMIN', joinedAt: new Date().toISOString() }] };
    db.workspaces.push(workspace);
    return { status: 201, data: { workspace: { ...workspace, role: 'ADMIN', memberCount: 1, boardCount: 0 } } };
  }],

  ['get', /^\/workspaces\/([^/]+)$/, ([, id]) => {
    const workspace = db.workspaces.find((w) => w._id === id);
    if (!workspace) return fail(404, 'WORKSPACE_NOT_FOUND', 'Workspace not found');
    return {
      data: {
        workspace: { _id: workspace._id, name: workspace.name, description: workspace.description, owner: workspace.owner, role: roleOf(workspace, DEMO_USER._id), members: membersOf(workspace) },
        boards: db.boards.filter((b) => b.workspaceId === id).map(boardSummary),
      },
    };
  }],

  ['delete', /^\/workspaces\/([^/]+)$/, ([, id]) => {
    db.workspaces = db.workspaces.filter((w) => w._id !== id);
    const boardIds = db.boards.filter((b) => b.workspaceId === id).map((b) => b._id);
    db.boards = db.boards.filter((b) => b.workspaceId !== id);
    db.tasks = db.tasks.filter((t) => !boardIds.includes(t.boardId));
    return { status: 204, data: '' };
  }],

  ['post', /^\/workspaces\/([^/]+)\/boards$/, ([, id], body) => {
    const words = body.name.toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
    const key = (words.length > 1 ? words.map((w) => w[0]).join('') : (words[0] || 'NEW').slice(0, 3)).slice(0, 4);
    const board = { _id: nextId('b'), workspaceId: id, name: body.name, key, color: body.color || '#c5f53e', description: body.description || '', taskSeq: 0 };
    db.boards.push(board);
    return { status: 201, data: { board: boardSummary(board) } };
  }],

  ['post', /^\/workspaces\/([^/]+)\/members$/, ([, id], body) => {
    const workspace = db.workspaces.find((w) => w._id === id);
    const user = Object.values(users).find((u) => u.email === String(body.email).toLowerCase());
    if (!user) return fail(404, 'USER_NOT_FOUND', 'No account exists with that email. Ask them to register first.');
    if (workspace.members.some((m) => m.user === user._id)) return fail(409, 'ALREADY_MEMBER', 'User is already a member of this workspace');
    workspace.members.push({ user: user._id, role: body.role || 'MEMBER', joinedAt: new Date().toISOString() });
    return { status: 201, data: { member: { ...publicUser(user), role: body.role || 'MEMBER' } } };
  }],

  ['patch', /^\/workspaces\/([^/]+)\/members\/([^/]+)$/, ([, id, userId], body) => {
    const workspace = db.workspaces.find((w) => w._id === id);
    const member = workspace.members.find((m) => m.user === userId);
    if (member.role === 'ADMIN' && body.role !== 'ADMIN' && workspace.members.filter((m) => m.role === 'ADMIN').length < 2) {
      return fail(409, 'LAST_ADMIN', 'A workspace must keep at least one admin');
    }
    member.role = body.role;
    return { data: { member: { _id: userId, role: body.role } } };
  }],

  ['delete', /^\/workspaces\/([^/]+)\/members\/([^/]+)$/, ([, id, userId]) => {
    const workspace = db.workspaces.find((w) => w._id === id);
    if (workspace.owner === userId) return fail(409, 'OWNER_IMMUTABLE', 'The workspace owner cannot be removed');
    workspace.members = workspace.members.filter((m) => m.user !== userId);
    db.tasks.forEach((t) => {
      if (t.workspaceId === id && t.assigneeId === userId) {
        t.assigneeId = null;
        t.version += 1;
      }
    });
    return { status: 204, data: '' };
  }],

  ['get', /^\/boards\/([^/?]+)/, ([, id]) => {
    const board = db.boards.find((b) => b._id === id);
    if (!board) return fail(404, 'BOARD_NOT_FOUND', 'Board not found');
    const workspace = db.workspaces.find((w) => w._id === board.workspaceId);
    cacheFlip += 1;
    const hit = cacheFlip % 3 !== 1;
    return {
      headers: { 'x-cache': hit ? 'HIT' : 'MISS', 'x-response-time-ms': (hit ? 0.6 + Math.random() * 0.9 : 9 + Math.random() * 6).toFixed(3) },
      data: {
        board,
        workspace: { _id: workspace._id, name: workspace.name },
        columns: STATUSES.map((s) => ({ status: s, title: { BACKLOG: 'Backlog', IN_PROGRESS: 'In Progress', IN_REVIEW: 'In Review', DONE: 'Done' }[s] })),
        tasks: db.tasks.filter((t) => t.boardId === id).map(cardOf),
        members: membersOf(workspace),
        generatedAt: new Date().toISOString(),
      },
    };
  }],

  ['delete', /^\/boards\/([^/]+)$/, ([, id]) => {
    db.boards = db.boards.filter((b) => b._id !== id);
    db.tasks = db.tasks.filter((t) => t.boardId !== id);
    return { status: 204, data: '' };
  }],

  ['post', /^\/tasks$/, (m, body) => {
    const board = db.boards.find((b) => b._id === body.boardId);
    board.taskSeq += 1;
    const status = body.status || 'BACKLOG';
    const task = {
      _id: nextId('t'),
      boardId: board._id,
      workspaceId: board.workspaceId,
      number: board.taskSeq,
      title: body.title,
      description: body.description || '',
      status,
      order: lastOrder(board._id, status) + GAP,
      priority: body.priority || 'NONE',
      labels: body.labels || [],
      assigneeId: body.assigneeId || null,
      dueDate: body.dueDate ? new Date(body.dueDate).toISOString() : null,
      createdBy: DEMO_USER._id,
      version: 0,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      comments: [],
    };
    db.tasks.push(task);
    return { status: 201, data: { task: cardOf(task) } };
  }],

  ['get', /^\/tasks\/([^/]+)$/, ([, id]) => {
    const task = db.tasks.find((t) => t._id === id);
    return task ? { data: { task: detailOf(task) } } : fail(404, 'TASK_NOT_FOUND', 'Task not found');
  }],

  ['patch', /^\/tasks\/([^/]+)\/move$/, ([, id], body) => {
    const task = db.tasks.find((t) => t._id === id);
    if (!task) return fail(404, 'TASK_NOT_FOUND', 'Task not found');
    if (task.version !== body.version) {
      return fail(409, 'VERSION_CONFLICT', 'Task was modified by someone else. Reload and try again.', { currentVersion: task.version, task: cardOf(task) });
    }
    const prev = body.prevTaskId ? db.tasks.find((t) => t._id === body.prevTaskId) : null;
    const next = body.nextTaskId ? db.tasks.find((t) => t._id === body.nextTaskId) : null;
    let order;
    if (prev && next) order = (prev.order + next.order) / 2;
    else if (prev) order = prev.order + GAP;
    else if (next) order = next.order - GAP;
    else order = lastOrder(task.boardId, body.status, task._id) + GAP;
    const fromStatus = task.status;
    Object.assign(task, { status: body.status, order, version: task.version + 1, updatedAt: new Date().toISOString() });
    return { data: { task: cardOf(task), fromStatus, rebalanced: [] } };
  }],

  ['patch', /^\/tasks\/([^/]+)$/, ([, id], body) => {
    const task = db.tasks.find((t) => t._id === id);
    if (!task) return fail(404, 'TASK_NOT_FOUND', 'Task not found');
    if (task.version !== body.version) {
      return fail(409, 'VERSION_CONFLICT', 'Task was modified by someone else. Reload and try again.', { currentVersion: task.version, task: cardOf(task) });
    }
    const { version, ...changes } = body;
    if (changes.status && changes.status !== task.status) changes.order = lastOrder(task.boardId, changes.status, task._id) + GAP;
    if ('dueDate' in changes) changes.dueDate = changes.dueDate ? new Date(changes.dueDate).toISOString() : null;
    Object.assign(task, changes, { version: task.version + 1, updatedAt: new Date().toISOString() });
    return { data: { task: cardOf(task) } };
  }],

  ['delete', /^\/tasks\/([^/]+)$/, ([, id]) => {
    db.tasks = db.tasks.filter((t) => t._id !== id);
    return { status: 204, data: '' };
  }],

  ['post', /^\/tasks\/([^/]+)\/comments$/, ([, id], body) => {
    const task = db.tasks.find((t) => t._id === id);
    const comment = { _id: nextId('c'), author: DEMO_USER._id, body: body.body, createdAt: new Date().toISOString() };
    task.comments.push(comment);
    return {
      status: 201,
      data: { comment: { ...comment, author: { _id: DEMO_USER._id, name: DEMO_USER.name, avatarColor: DEMO_USER.avatarColor } }, commentCount: task.comments.length },
    };
  }],
];

function mockAdapter(config) {
  const method = (config.method || 'get').toLowerCase();
  const url = (config.url || '').replace(/^https?:\/\/[^/]+/, '').replace(/^\/api/, '');
  const body = typeof config.data === 'string' && config.data ? JSON.parse(config.data) : config.data || {};

  const route = routes.find(([m, pattern]) => m === method && pattern.test(url));
  const result = route ? route[2](url.match(route[1]), body) : fail(404, 'NOT_FOUND', `Mock route not found: ${method.toUpperCase()} ${url}`);
  const status = result.status || 200;
  const response = { data: result.data, status, statusText: String(status), headers: result.headers || {}, config, request: {} };

  return new Promise((resolve, reject) => {
    setTimeout(
      () => {
        if (status >= 400) reject(new AxiosError(result.data.error.message, AxiosError.ERR_BAD_REQUEST, config, {}, response));
        else resolve(response);
      },
      80 + Math.random() * 120
    );
  });
}

/* -------------------------- Fake socket + teammates -------------------------- */

const presence = {};
let simulationTimer = null;
let simulationTick = 0;

function presenceFor(boardId) {
  if (!presence[boardId]) presence[boardId] = ['u-alice', 'u-bob', 'u-carol'];
  return presence[boardId].map((id) => publicUser(userById(id)));
}

function emitRealtime(event, payload) {
  useBoardStore.getState().applyRealtime(event, { emittedAt: Date.now(), ...payload });
}

function simulateTeammate(boardId) {
  simulationTick += 1;
  const store = useBoardStore.getState();
  if (store.boardId !== boardId) return;

  const teammates = presence[boardId].filter((id) => id !== DEMO_USER._id).map(userById);
  if (teammates.length === 0) return;
  const actor = teammates[simulationTick % teammates.length];

  // Every 4th tick someone joins or leaves, every 3rd someone comments, otherwise a card moves.
  if (simulationTick % 4 === 0) {
    const list = presence[boardId];
    presence[boardId] = list.includes('u-eve') ? list.filter((id) => id !== 'u-eve') : [...list, 'u-eve'];
    emitRealtime('presence:update', { boardId, users: presenceFor(boardId) });
    return;
  }

  const candidates = db.tasks.filter((t) => t.boardId === boardId && t._id !== store.openTaskId);
  if (candidates.length === 0) return;
  const task = candidates[(simulationTick * 7) % candidates.length];

  if (simulationTick % 3 === 0) {
    const comment = { _id: nextId('c'), author: actor._id, body: COMMENT_BODIES[simulationTick % COMMENT_BODIES.length], createdAt: new Date().toISOString() };
    task.comments.push(comment);
    emitRealtime('task:commented', {
      boardId,
      taskId: task._id,
      comment: { ...comment, author: { _id: actor._id, name: actor.name, avatarColor: actor.avatarColor } },
      commentCount: task.comments.length,
      actor: { _id: actor._id, name: actor.name },
    });
    return;
  }

  const fromStatus = task.status;
  const nextStatus = STATUSES[(STATUSES.indexOf(task.status) + 1) % STATUSES.length];
  Object.assign(task, {
    status: nextStatus,
    order: lastOrder(boardId, nextStatus, task._id) + GAP,
    version: task.version + 1,
    updatedAt: new Date().toISOString(),
  });
  emitRealtime('task:moved', { boardId, task: cardOf(task), fromStatus, rebalanced: [], actor: { _id: actor._id, name: actor.name } });
}

function createMockSocket() {
  const listeners = new Map();
  const socket = {
    id: 'mock-socket',
    connected: true,
    active: true,
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
      return socket;
    },
    off(event, fn) {
      if (listeners.has(event)) listeners.get(event).delete(fn);
      return socket;
    },
    emit(event, payload, ack) {
      if (event === 'board:join') {
        clearInterval(simulationTimer);
        simulationTimer = setInterval(() => simulateTeammate(payload.boardId), 4200);
        setTimeout(() => ack && ack({ ok: true, boardId: payload.boardId, role: 'ADMIN', users: presenceFor(payload.boardId) }), 60);
      } else if (event === 'board:leave') {
        clearInterval(simulationTimer);
        simulationTimer = null;
        if (ack) ack({ ok: true });
      } else if (ack) {
        ack({ ok: true });
      }
      return socket;
    },
    timeout() {
      return socket;
    },
    connect() {
      return socket;
    },
    disconnect() {
      clearInterval(simulationTimer);
      return socket;
    },
    removeAllListeners() {
      listeners.clear();
      return socket;
    },
    io: { on() {}, removeAllListeners() {} },
  };
  return socket;
}

/** Wire the mock backend into the real API client and socket module. Call before rendering. */
export function installMockBackend() {
  api.defaults.adapter = mockAdapter;
  window.__CK_MOCK_SOCKET__ = createMockSocket();
}
