#!/usr/bin/env node
/**
 * Demo data seed. Idempotent: removes any previous demo data before inserting.
 *
 *   docker compose exec backend node scripts/seed.js
 *
 * Seeding a hosted database from your own machine when Redis is private (e.g. Render Key Value):
 *   MONGO_URI="mongodb+srv://..." node scripts/seed.js --skip-redis
 * Skipping Redis is safe: stale cache/presence keys for replaced data expire on their own TTLs,
 * and refresh tokens of re-created users fail the user-exists check.
 */
require('dotenv').config();

const { connectDB, disconnectDB } = require('../src/config/db');
const { connectRedis, disconnectRedis, getRedis, keys, purgeBoardKeys } = require('../src/config/redis');
const User = require('../src/models/User');
const Workspace = require('../src/models/Workspace');
const Board = require('../src/models/Board');
const Task = require('../src/models/Task');
const ActivityLog = require('../src/models/ActivityLog');
const { ORDER_GAP } = require('../src/models/Task');

const DEMO_PASSWORD = 'Password123';
const SKIP_REDIS = process.argv.includes('--skip-redis');

const DEMO_USERS = [
  { key: 'alice', name: 'Alice Admin', email: 'alice@demo.test', avatarColor: '#6366f1', workspaceRole: 'ADMIN' },
  { key: 'bob', name: 'Bob Builder', email: 'bob@demo.test', avatarColor: '#f59e0b', workspaceRole: 'MEMBER' },
  { key: 'carol', name: 'Carol Chen', email: 'carol@demo.test', avatarColor: '#10b981', workspaceRole: 'MEMBER' },
  // Dave is intentionally not in the workspace so the invite flow can be demonstrated.
  { key: 'dave', name: 'Dave Diaz', email: 'dave@demo.test', avatarColor: '#ec4899', workspaceRole: null },
];

const BOARDS = [
  {
    name: 'Product Roadmap',
    key: 'PR',
    color: '#6366f1',
    description: 'Customer-facing features and launches for the quarter.',
    tasks: [
      ['Design onboarding checklist', 'BACKLOG', 'MEDIUM', ['design', 'onboarding'], 'carol'],
      ['Usage-based billing research', 'BACKLOG', 'LOW', ['billing', 'research'], null],
      ['Public API rate-limit docs', 'BACKLOG', 'LOW', ['docs'], 'bob'],
      ['Dark mode for dashboard', 'BACKLOG', 'MEDIUM', ['design', 'frontend'], 'carol'],
      ['SAML SSO for enterprise plan', 'BACKLOG', 'HIGH', ['enterprise', 'auth'], null],
      ['Keyboard shortcuts cheat sheet', 'BACKLOG', 'NONE', ['ux'], null],
      ['Real-time presence avatars', 'IN_PROGRESS', 'HIGH', ['realtime', 'frontend'], 'bob'],
      ['Drag-and-drop between columns', 'IN_PROGRESS', 'URGENT', ['frontend', 'dnd'], 'carol'],
      ['Notification preferences page', 'IN_PROGRESS', 'MEDIUM', ['settings'], 'alice'],
      ['Slack integration MVP', 'IN_PROGRESS', 'HIGH', ['integrations'], 'bob'],
      ['Task comments with mentions', 'IN_REVIEW', 'MEDIUM', ['collaboration'], 'carol'],
      ['Board activity feed', 'IN_REVIEW', 'MEDIUM', ['collaboration'], 'alice'],
      ['CSV export of issues', 'IN_REVIEW', 'LOW', ['export'], 'bob'],
      ['Workspace invitations by email', 'DONE', 'HIGH', ['auth', 'onboarding'], 'alice'],
      ['Optimistic UI for card moves', 'DONE', 'HIGH', ['frontend', 'realtime'], 'carol'],
      ['Landing page refresh', 'DONE', 'MEDIUM', ['marketing', 'design'], 'carol'],
      ['Issue identifiers (KEY-123)', 'DONE', 'LOW', ['ux'], 'bob'],
    ],
  },
  {
    name: 'Platform Engineering',
    key: 'PE',
    color: '#10b981',
    description: 'Infrastructure, reliability and developer experience.',
    tasks: [
      ['Migrate CI to GitHub Actions', 'BACKLOG', 'MEDIUM', ['ci', 'devex'], 'bob'],
      ['Add OpenTelemetry tracing', 'BACKLOG', 'HIGH', ['observability'], null],
      ['Mongo index review', 'BACKLOG', 'MEDIUM', ['database', 'performance'], 'alice'],
      ['Redis Sentinel failover drill', 'BACKLOG', 'LOW', ['redis', 'reliability'], null],
      ['Socket.io Redis adapter rollout', 'IN_PROGRESS', 'URGENT', ['realtime', 'redis'], 'bob'],
      ['Board cache-aside with TTL', 'IN_PROGRESS', 'HIGH', ['redis', 'performance'], 'alice'],
      ['Refresh-token rotation', 'IN_REVIEW', 'URGENT', ['auth', 'security'], 'alice'],
      ['Rate limiting with shared store', 'IN_REVIEW', 'HIGH', ['security'], 'bob'],
      ['Docker healthchecks', 'DONE', 'MEDIUM', ['docker'], 'bob'],
      ['Zod request validation', 'DONE', 'MEDIUM', ['api'], 'carol'],
      ['Load test WebSocket fan-out', 'DONE', 'HIGH', ['performance', 'realtime'], 'alice'],
    ],
  },
];

const COMMENTS = [
  ['bob', 'I can pick this up after the current sprint.'],
  ['carol', 'Mockups are in the design folder — feedback welcome.'],
  ['alice', 'Let’s make sure this ships behind a feature flag.'],
  ['bob', 'Blocked on the API change; should be unblocked tomorrow.'],
  ['carol', 'Looks good to me 👍'],
];

async function removePreviousDemoData() {
  const emails = DEMO_USERS.map((u) => u.email);
  const users = await User.find({ email: { $in: emails } }).select('_id').lean();
  const userIds = users.map((u) => u._id);
  if (userIds.length === 0) return;

  const workspaces = await Workspace.find({ owner: { $in: userIds } }).select('_id members').lean();
  const redis = SKIP_REDIS ? null : getRedis();

  for (const workspace of workspaces) {
    const boardIds = await Board.find({ workspaceId: workspace._id }).distinct('_id');
    await Task.deleteMany({ workspaceId: workspace._id });
    await Board.deleteMany({ workspaceId: workspace._id });
    await ActivityLog.deleteMany({ workspaceId: workspace._id });
    await Workspace.deleteOne({ _id: workspace._id });
    if (redis) {
      await Promise.all(boardIds.map((id) => purgeBoardKeys(id)));
      const memberKeys = workspace.members.map((m) => keys.membership(String(workspace._id), String(m.user)));
      if (memberKeys.length) await redis.unlink(...memberKeys);
    }
  }

  // Also drop these users from any other workspace they were invited into.
  await Workspace.updateMany({}, { $pull: { members: { user: { $in: userIds } } } });

  if (redis) {
    for (const id of userIds) {
      const setKey = keys.userRefreshTokens(String(id));
      const jtis = await redis.smembers(setKey);
      await redis.unlink(setKey, ...jtis.map((jti) => keys.refreshToken(jti)));
    }
    await redis.hdel(keys.presenceProfiles(), ...userIds.map(String));
  }
  await User.deleteMany({ _id: { $in: userIds } });

  console.log(`[seed] removed previous demo data (${userIds.length} users, ${workspaces.length} workspaces)`);
}

async function seed() {
  await removePreviousDemoData();

  const users = {};
  for (const u of DEMO_USERS) {
    // User.create runs the bcrypt pre-save hook.
    users[u.key] = await User.create({
      name: u.name,
      email: u.email,
      password: DEMO_PASSWORD,
      avatarColor: u.avatarColor,
    });
  }

  const workspace = await Workspace.create({
    name: 'Acme Product Team',
    description: 'Demo workspace seeded by scripts/seed.js',
    owner: users.alice._id,
    members: DEMO_USERS.filter((u) => u.workspaceRole).map((u) => ({
      user: users[u.key]._id,
      role: u.workspaceRole,
    })),
  });

  await ActivityLog.record({
    workspaceId: workspace._id,
    actorId: users.alice._id,
    action: 'WORKSPACE_CREATED',
    metadata: { name: workspace.name },
  });

  let commentCursor = 0;
  const summary = [];

  for (const boardDef of BOARDS) {
    const board = await Board.create({
      workspaceId: workspace._id,
      name: boardDef.name,
      key: boardDef.key,
      color: boardDef.color,
      description: boardDef.description,
      createdBy: users.alice._id,
      taskSeq: boardDef.tasks.length,
    });

    const columnCounters = {};
    const docs = boardDef.tasks.map(([title, status, priority, labels, assigneeKey], index) => {
      columnCounters[status] = (columnCounters[status] || 0) + 1;
      const comments = [];
      if (index % 3 === 0) {
        for (let c = 0; c < 2; c += 1) {
          const [authorKey, body] = COMMENTS[commentCursor % COMMENTS.length];
          commentCursor += 1;
          comments.push({ author: users[authorKey]._id, body });
        }
      }
      const due = new Date();
      due.setDate(due.getDate() + ((index * 3) % 21) - 5);
      return {
        boardId: board._id,
        workspaceId: workspace._id,
        number: index + 1,
        title,
        description: `${title}.\n\nAcceptance criteria:\n- Works for all workspace members\n- Covered by tests\n- Documented in the changelog`,
        status,
        order: columnCounters[status] * ORDER_GAP,
        priority,
        labels,
        assigneeId: assigneeKey ? users[assigneeKey]._id : null,
        dueDate: status === 'DONE' ? null : due,
        createdBy: users.alice._id,
        comments,
        version: 0,
      };
    });

    await Task.insertMany(docs);

    await ActivityLog.record({
      workspaceId: workspace._id,
      boardId: board._id,
      actorId: users.alice._id,
      action: 'BOARD_CREATED',
      metadata: { name: board.name, key: board.key },
    });

    summary.push({ board: board.name, key: board.key, tasks: docs.length, id: String(board._id) });
  }

  await Promise.all([User.syncIndexes(), Workspace.syncIndexes(), Board.syncIndexes(), Task.syncIndexes()]);

  console.log('\n[seed] demo data created\n');
  console.table(summary);
  console.log('\nDemo accounts (password for all: %s)', DEMO_PASSWORD);
  console.table(
    DEMO_USERS.map((u) => ({
      name: u.name,
      email: u.email,
      role: u.workspaceRole || '(not a member — try inviting)',
    }))
  );
  console.log(`Workspace: ${workspace.name} (${workspace._id})\n`);
}

async function main() {
  let exitCode = 0;
  try {
    await connectDB();
    if (SKIP_REDIS) {
      console.log('[seed] --skip-redis: seeding MongoDB only');
    } else {
      await connectRedis();
    }
    await seed();
  } catch (err) {
    console.error('[seed] failed:', err);
    exitCode = 1;
  } finally {
    await disconnectRedis();
    await disconnectDB();
  }
  process.exit(exitCode);
}

main();
