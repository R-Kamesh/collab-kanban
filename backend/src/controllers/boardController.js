const Board = require('../models/Board');
const Workspace = require('../models/Workspace');
const Task = require('../models/Task');
const User = require('../models/User');
const ActivityLog = require('../models/ActivityLog');
const { TASK_STATUSES } = require('../models/Task');
const { AppError, asyncHandler } = require('../middleware/errorHandler');
const { invalidateBoardWorkspaceCache } = require('../middleware/rbac');
const {
  readBoardCache,
  writeBoardCacheIfFresh,
  invalidateBoardCache,
  purgeBoardKeys,
} = require('../config/redis');
const sockets = require('../sockets/socketHandler');

const COLUMN_TITLES = Object.freeze({
  BACKLOG: 'Backlog',
  IN_PROGRESS: 'In Progress',
  IN_REVIEW: 'In Review',
  DONE: 'Done',
});

/** Fields shipped for each card in the board payload (no comment bodies / full descriptions). */
const TASK_CARD_PROJECTION = {
  boardId: 1,
  workspaceId: 1,
  number: 1,
  title: 1,
  status: 1,
  order: 1,
  priority: 1,
  assigneeId: 1,
  labels: 1,
  dueDate: 1,
  createdBy: 1,
  version: 1,
  createdAt: 1,
  updatedAt: 1,
  commentCount: { $size: { $ifNull: ['$comments', []] } },
  hasDescription: { $gt: [{ $strLenCP: { $ifNull: ['$description', ''] } }, 0] },
};

function serializeBoard(board) {
  return {
    _id: board._id,
    workspaceId: board.workspaceId,
    name: board.name,
    key: board.key,
    description: board.description,
    color: board.color,
    createdBy: board.createdBy,
    createdAt: board.createdAt,
    updatedAt: board.updatedAt,
  };
}

function elapsedMs(res) {
  const startedAt = res.locals.startedAt || process.hrtime.bigint();
  return (Number(process.hrtime.bigint() - startedAt) / 1e6).toFixed(3);
}

function sendBoardPayload(res, serialized, cacheStatus) {
  res.set('X-Cache', cacheStatus);
  res.set('X-Response-Time-Ms', elapsedMs(res));
  res.set('Cache-Control', 'private, no-store');
  res.type('application/json');
  res.send(serialized);
}

/**
 * Full board read from MongoDB. The task query is served by the
 * { boardId: 1, status: 1, order: 1 } compound index (equality on boardId, sort on status/order).
 */
async function buildBoardPayload(boardId) {
  const board = await Board.findById(boardId).lean();
  if (!board) return null;

  const [workspace, tasks] = await Promise.all([
    Workspace.findById(board.workspaceId)
      .select('name members')
      .populate('members.user', User.PUBLIC_FIELDS)
      .lean(),
    Task.aggregate([
      { $match: { boardId: board._id } },
      { $sort: { status: 1, order: 1 } },
      { $project: TASK_CARD_PROJECTION },
    ]),
  ]);

  const members = workspace
    ? workspace.members
        .filter((m) => m.user && m.user._id)
        .map((m) => ({
          _id: m.user._id,
          name: m.user.name,
          email: m.user.email,
          avatarColor: m.user.avatarColor,
          role: m.role,
        }))
    : [];

  return {
    board: serializeBoard(board),
    workspace: workspace ? { _id: workspace._id, name: workspace.name } : null,
    columns: TASK_STATUSES.map((status) => ({ status, title: COLUMN_TITLES[status] })),
    tasks,
    members,
    generatedAt: new Date().toISOString(),
  };
}

/* -------------------------------- Handlers -------------------------------- */

/**
 * GET /api/boards/:boardId — Redis cache-aside.
 *   HIT : serve the pre-serialised payload straight from Redis.
 *   MISS: build from MongoDB, then fill the cache only if no invalidation happened meanwhile.
 *   ?nocache=true bypasses Redis entirely (read and write) for benchmarking.
 */
const getBoard = asyncHandler(async (req, res) => {
  const { boardId } = req.access;
  const bypass = req.query.nocache === true;

  let generation = null;
  if (!bypass) {
    try {
      const cached = await readBoardCache(boardId);
      if (cached.payload) {
        return sendBoardPayload(res, cached.payload, 'HIT');
      }
      generation = cached.generation;
    } catch (err) {
      console.warn(`[board] cache read failed for ${boardId}: ${err.message}`);
    }
  }

  const payload = await buildBoardPayload(boardId);
  if (!payload) {
    throw new AppError('Board not found', 404, 'BOARD_NOT_FOUND');
  }
  const serialized = JSON.stringify(payload);

  if (!bypass && generation !== null) {
    writeBoardCacheIfFresh(boardId, generation, serialized).catch((err) => {
      console.warn(`[board] cache write failed for ${boardId}: ${err.message}`);
    });
  }

  return sendBoardPayload(res, serialized, 'MISS');
});

const listBoards = asyncHandler(async (req, res) => {
  const { workspaceId } = req.access;
  const boards = await Board.find({ workspaceId }).sort({ createdAt: 1 }).lean();

  const boardIds = boards.map((b) => b._id);
  const counts = boardIds.length
    ? await Task.aggregate([
        { $match: { boardId: { $in: boardIds } } },
        { $group: { _id: { boardId: '$boardId', status: '$status' }, count: { $sum: 1 } } },
      ])
    : [];

  const byBoard = new Map();
  counts.forEach((c) => {
    const id = String(c._id.boardId);
    if (!byBoard.has(id)) byBoard.set(id, {});
    byBoard.get(id)[c._id.status] = c.count;
  });

  res.json({
    boards: boards.map((b) => {
      const statusCounts = byBoard.get(String(b._id)) || {};
      const taskCount = Object.values(statusCounts).reduce((sum, n) => sum + n, 0);
      return {
        ...serializeBoard(b),
        taskCount,
        doneCount: statusCounts.DONE || 0,
        statusCounts: TASK_STATUSES.reduce((acc, s) => ({ ...acc, [s]: statusCounts[s] || 0 }), {}),
      };
    }),
  });
});

const createBoard = asyncHandler(async (req, res) => {
  const { workspaceId } = req.access;
  const { name, description, color, key } = req.body;

  const board = await Board.create({
    workspaceId,
    name,
    description,
    color,
    key,
    createdBy: req.user.id,
  });

  void ActivityLog.record({
    workspaceId,
    boardId: board._id,
    actorId: req.user.id,
    action: 'BOARD_CREATED',
    metadata: { name: board.name, key: board.key },
  });

  const workspace = await Workspace.findById(workspaceId).select('members.user').lean();
  if (workspace) {
    sockets.emitToUsers(
      workspace.members.map((m) => String(m.user)),
      'board:created',
      { workspaceId: String(workspaceId), board: serializeBoard(board.toObject()) }
    );
  }

  res.status(201).json({
    board: { ...serializeBoard(board.toObject()), taskCount: 0, doneCount: 0 },
  });
});

const updateBoard = asyncHandler(async (req, res) => {
  const { boardId } = req.access;
  const board = await Board.findByIdAndUpdate(boardId, { $set: req.body }, { new: true, runValidators: true }).lean();
  if (!board) {
    throw new AppError('Board not found', 404, 'BOARD_NOT_FOUND');
  }

  await invalidateBoardCache(boardId);

  void ActivityLog.record({
    workspaceId: board.workspaceId,
    boardId: board._id,
    actorId: req.user.id,
    action: 'BOARD_UPDATED',
    metadata: { fields: Object.keys(req.body) },
  });

  const serialized = serializeBoard(board);
  sockets.emitToBoard(boardId, 'board:updated', {
    boardId: String(boardId),
    board: serialized,
    actor: { _id: req.user.id, name: req.user.name },
    emittedAt: Date.now(),
  });

  res.json({ board: serialized });
});

const deleteBoard = asyncHandler(async (req, res) => {
  const { boardId, workspaceId } = req.access;
  const board = await Board.findById(boardId).lean();
  if (!board) {
    throw new AppError('Board not found', 404, 'BOARD_NOT_FOUND');
  }

  const { deletedCount } = await Task.deleteMany({ boardId });
  await Board.deleteOne({ _id: boardId });

  await purgeBoardKeys(boardId);
  await invalidateBoardWorkspaceCache(boardId);

  void ActivityLog.record({
    workspaceId,
    boardId,
    actorId: req.user.id,
    action: 'BOARD_DELETED',
    metadata: { name: board.name, deletedTasks: deletedCount },
  });

  await sockets.purgeBoardRoom(boardId, { reason: 'BOARD_DELETED' });

  const workspace = await Workspace.findById(workspaceId).select('members.user').lean();
  if (workspace) {
    sockets.emitToUsers(
      workspace.members.map((m) => String(m.user)),
      'board:removed',
      { workspaceId: String(workspaceId), boardId: String(boardId) }
    );
  }

  res.status(204).end();
});

const getBoardActivity = asyncHandler(async (req, res) => {
  const { boardId } = req.access;
  const { limit } = req.query;

  const entries = await ActivityLog.find({ boardId })
    .sort({ createdAt: -1 })
    .limit(limit)
    .populate('actorId', User.PUBLIC_FIELDS)
    .lean();

  res.json({
    activity: entries.map((e) => ({
      _id: e._id,
      action: e.action,
      taskId: e.taskId,
      metadata: e.metadata,
      createdAt: e.createdAt,
      actor: e.actorId
        ? { _id: e.actorId._id, name: e.actorId.name, avatarColor: e.actorId.avatarColor }
        : null,
    })),
  });
});

module.exports = {
  COLUMN_TITLES,
  TASK_CARD_PROJECTION,
  buildBoardPayload,
  getBoard,
  listBoards,
  createBoard,
  updateBoard,
  deleteBoard,
  getBoardActivity,
};
