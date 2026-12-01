const mongoose = require('mongoose');
const Task = require('../models/Task');
const Board = require('../models/Board');
const User = require('../models/User');
const ActivityLog = require('../models/ActivityLog');
const { AppError, asyncHandler } = require('../middleware/errorHandler');
const { getMembershipRole } = require('../middleware/rbac');
const { invalidateBoardCache } = require('../config/redis');

/**
 * socketHandler requires this module (to share performMove), so it is required lazily here
 * to avoid a circular import at load time.
 */
function sockets() {
  // eslint-disable-next-line global-require
  return require('../sockets/socketHandler');
}

/* -------------------------------- Helpers -------------------------------- */

function toClientTask(task) {
  return {
    _id: task._id,
    boardId: task.boardId,
    workspaceId: task.workspaceId,
    number: task.number,
    title: task.title,
    description: task.description || '',
    status: task.status,
    order: task.order,
    priority: task.priority,
    assigneeId: task.assigneeId || null,
    labels: task.labels || [],
    dueDate: task.dueDate || null,
    createdBy: task.createdBy,
    version: task.version,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    commentCount: Array.isArray(task.comments) ? task.comments.length : task.commentCount || 0,
    hasDescription: Boolean(task.description && task.description.length > 0),
  };
}

function actorOf(user) {
  return { _id: user.id, name: user.name };
}

function broadcast(boardId, event, data, { actor, socketId, meta } = {}) {
  sockets().emitToBoard(
    boardId,
    event,
    {
      boardId: String(boardId),
      ...data,
      actor: actor || null,
      meta: meta || null,
      emittedAt: Date.now(),
    },
    { exceptSocketId: socketId }
  );
}

async function assertAssignable(workspaceId, assigneeId) {
  if (!assigneeId) return;
  const role = await getMembershipRole(workspaceId, assigneeId);
  if (!role) {
    throw new AppError('Assignee must be a member of this workspace', 400, 'INVALID_ASSIGNEE');
  }
}

/** Distinguish "someone else changed it" (409, with the fresh copy) from "it's gone" (404). */
async function conflictOrNotFound(taskId) {
  const current = await Task.findById(taskId).lean();
  if (!current) {
    return new AppError('Task not found', 404, 'TASK_NOT_FOUND');
  }
  return new AppError('Task was modified by someone else. Reload and try again.', 409, 'VERSION_CONFLICT', {
    currentVersion: current.version,
    task: toClientTask(current),
  });
}

/**
 * Work out the order value for a card landing between prev and next in `status`.
 * Neighbours that moved or vanished since the client rendered are tolerated: we fall back
 * to the live successor/predecessor in the target column.
 */
async function resolveTargetOrder({ boardId, status, taskId, prev, next }) {
  const excludeSelf = { _id: { $ne: taskId } };

  if (prev && next && prev.order < next.order) {
    return Task.computeOrderBetween(prev.order, next.order);
  }
  if (prev) {
    const after = await Task.findOne({ boardId, status, order: { $gt: prev.order }, ...excludeSelf })
      .sort({ order: 1 })
      .select({ order: 1 })
      .lean();
    return Task.computeOrderBetween(prev.order, after ? after.order : null);
  }
  if (next) {
    const before = await Task.findOne({ boardId, status, order: { $lt: next.order }, ...excludeSelf })
      .sort({ order: -1 })
      .select({ order: 1 })
      .lean();
    return Task.computeOrderBetween(before ? before.order : null, next.order);
  }
  const last = await Task.findOne({ boardId, status, ...excludeSelf })
    .sort({ order: -1 })
    .select({ order: 1 })
    .lean();
  return Task.computeOrderBetween(last ? last.order : null, null);
}

/**
 * Shared move implementation used by PATCH /api/tasks/:taskId/move and the socket
 * `task:move` event. The caller is responsible for authorisation.
 *
 * Optimistic concurrency: the update filter includes { version }, so a stale client version
 * matches nothing and produces a 409 with the current task.
 */
async function performMove({ taskId, boardId, workspaceId, actor, status, prevTaskId, nextTaskId, version, socketId, meta }) {
  const id = String(taskId);
  if ((prevTaskId && String(prevTaskId) === id) || (nextTaskId && String(nextTaskId) === id)) {
    throw new AppError('A task cannot be positioned relative to itself', 400, 'INVALID_MOVE');
  }

  const boardObjectId = new mongoose.Types.ObjectId(String(boardId));
  const neighborIds = [prevTaskId, nextTaskId].filter(Boolean);
  const neighbors = neighborIds.length
    ? await Task.find({ _id: { $in: neighborIds }, boardId: boardObjectId, status }).select({ order: 1 }).lean()
    : [];
  const prev = prevTaskId ? neighbors.find((n) => String(n._id) === String(prevTaskId)) : null;
  const next = nextTaskId ? neighbors.find((n) => String(n._id) === String(nextTaskId)) : null;

  const { order, needsRebalance } = await resolveTargetOrder({
    boardId: boardObjectId,
    status,
    taskId: id,
    prev,
    next,
  });

  const before = await Task.findOneAndUpdate(
    { _id: id, boardId: boardObjectId, version },
    { $set: { status, order }, $inc: { version: 1 } },
    { new: false, projection: { comments: 0 } }
  ).lean();

  if (!before) {
    throw await conflictOrNotFound(id);
  }

  const task = toClientTask({
    ...before,
    status,
    order,
    version: before.version + 1,
    updatedAt: new Date(),
    commentCount: undefined,
  });

  let rebalanced = [];
  if (needsRebalance) {
    rebalanced = await Task.rebalanceColumn(boardObjectId, status);
    const self = rebalanced.find((r) => String(r._id) === id);
    if (self) {
      task.order = self.order;
      task.version = self.version;
    }
  }

  // Comment count is needed by cards; fetch cheaply rather than shipping all comments.
  const [countDoc] = await Task.aggregate([
    { $match: { _id: new mongoose.Types.ObjectId(id) } },
    { $project: { commentCount: { $size: { $ifNull: ['$comments', []] } } } },
  ]);
  task.commentCount = countDoc ? countDoc.commentCount : 0;

  await invalidateBoardCache(boardId);

  void ActivityLog.record({
    workspaceId: workspaceId || before.workspaceId,
    boardId,
    taskId: id,
    actorId: actor._id,
    action: 'TASK_MOVED',
    metadata: { from: before.status, to: status, number: before.number },
  });

  broadcast(boardId, 'task:moved', { task, fromStatus: before.status, rebalanced }, { actor, socketId, meta });

  return { task, fromStatus: before.status, rebalanced };
}

/* -------------------------------- Handlers -------------------------------- */

const createTask = asyncHandler(async (req, res) => {
  const { boardId, workspaceId } = req.access;
  const { title, description, status, priority, assigneeId, labels, dueDate } = req.body;

  await assertAssignable(workspaceId, assigneeId);

  const [number, order] = await Promise.all([
    Board.nextTaskNumber(boardId),
    Task.nextOrderForColumn(boardId, status),
  ]);
  if (number === null) {
    throw new AppError('Board not found', 404, 'BOARD_NOT_FOUND');
  }

  const created = await Task.create({
    boardId,
    workspaceId,
    number,
    title,
    description,
    status,
    order,
    priority,
    assigneeId,
    labels,
    dueDate,
    createdBy: req.user.id,
  });
  const task = toClientTask(created.toObject());

  await invalidateBoardCache(boardId);

  void ActivityLog.record({
    workspaceId,
    boardId,
    taskId: created._id,
    actorId: req.user.id,
    action: 'TASK_CREATED',
    metadata: { number, title },
  });

  broadcast(boardId, 'task:created', { task }, { actor: actorOf(req.user), socketId: req.get('x-socket-id') });

  res.status(201).json({ task });
});

const getTask = asyncHandler(async (req, res) => {
  const task = await Task.findById(req.access.taskId).populate('comments.author', User.PUBLIC_FIELDS).lean();
  if (!task) {
    throw new AppError('Task not found', 404, 'TASK_NOT_FOUND');
  }

  res.json({
    task: {
      ...toClientTask(task),
      comments: task.comments.map((c) => ({
        _id: c._id,
        body: c.body,
        createdAt: c.createdAt,
        author: c.author
          ? { _id: c.author._id, name: c.author.name, avatarColor: c.author.avatarColor }
          : null,
      })),
    },
  });
});

const updateTask = asyncHandler(async (req, res) => {
  const { taskId, boardId, workspaceId } = req.access;
  const { version, ...changes } = req.body;

  if (Object.prototype.hasOwnProperty.call(changes, 'assigneeId')) {
    await assertAssignable(workspaceId, changes.assigneeId);
  }

  let fromStatus = null;
  if (changes.status) {
    const current = await Task.findById(taskId).select({ status: 1 }).lean();
    if (!current) throw new AppError('Task not found', 404, 'TASK_NOT_FOUND');
    if (current.status === changes.status) {
      delete changes.status;
    } else {
      fromStatus = current.status;
      changes.order = await Task.nextOrderForColumn(boardId, changes.status);
    }
  }

  const updated = await Task.findOneAndUpdate(
    { _id: taskId, version },
    { $set: changes, $inc: { version: 1 } },
    { new: true, runValidators: true }
  ).lean();

  if (!updated) {
    throw await conflictOrNotFound(taskId);
  }

  const task = toClientTask(updated);
  await invalidateBoardCache(boardId);

  void ActivityLog.record({
    workspaceId,
    boardId,
    taskId,
    actorId: req.user.id,
    action: fromStatus ? 'TASK_MOVED' : 'TASK_UPDATED',
    metadata: fromStatus
      ? { from: fromStatus, to: task.status, number: task.number, fields: Object.keys(changes) }
      : { number: task.number, fields: Object.keys(changes) },
  });

  broadcast(
    boardId,
    'task:updated',
    { task, fromStatus },
    { actor: actorOf(req.user), socketId: req.get('x-socket-id') }
  );

  res.json({ task });
});

const moveTask = asyncHandler(async (req, res) => {
  const { taskId, boardId, workspaceId } = req.access;
  const { status, prevTaskId, nextTaskId, version } = req.body;

  const result = await performMove({
    taskId,
    boardId,
    workspaceId,
    actor: actorOf(req.user),
    status,
    prevTaskId,
    nextTaskId,
    version,
    socketId: req.get('x-socket-id'),
    meta: null,
  });

  res.json(result);
});

const deleteTask = asyncHandler(async (req, res) => {
  const { taskId, boardId, workspaceId } = req.access;

  const deleted = await Task.findOneAndDelete({ _id: taskId }).select({ status: 1, number: 1, title: 1 }).lean();
  if (!deleted) {
    throw new AppError('Task not found', 404, 'TASK_NOT_FOUND');
  }

  await invalidateBoardCache(boardId);

  void ActivityLog.record({
    workspaceId,
    boardId,
    taskId,
    actorId: req.user.id,
    action: 'TASK_DELETED',
    metadata: { number: deleted.number, title: deleted.title },
  });

  broadcast(
    boardId,
    'task:deleted',
    { taskId: String(taskId), status: deleted.status },
    { actor: actorOf(req.user), socketId: req.get('x-socket-id') }
  );

  res.status(204).end();
});

const addComment = asyncHandler(async (req, res) => {
  const { taskId, boardId, workspaceId } = req.access;
  const { body } = req.body;

  // Comments are additive and do not bump `version`, so commenting never causes edit conflicts.
  const updated = await Task.findByIdAndUpdate(
    taskId,
    { $push: { comments: { author: req.user.id, body } } },
    { new: true, runValidators: true, projection: { comments: 1, number: 1 } }
  ).lean();
  if (!updated) {
    throw new AppError('Task not found', 404, 'TASK_NOT_FOUND');
  }

  const raw = updated.comments[updated.comments.length - 1];
  const author = await User.findById(req.user.id).select(User.PUBLIC_FIELDS).lean();
  const comment = {
    _id: raw._id,
    body: raw.body,
    createdAt: raw.createdAt,
    author: author ? { _id: author._id, name: author.name, avatarColor: author.avatarColor } : null,
  };
  const commentCount = updated.comments.length;

  await invalidateBoardCache(boardId);

  void ActivityLog.record({
    workspaceId,
    boardId,
    taskId,
    actorId: req.user.id,
    action: 'COMMENT_ADDED',
    metadata: { number: updated.number, commentId: String(raw._id) },
  });

  broadcast(
    boardId,
    'task:commented',
    { taskId: String(taskId), comment, commentCount },
    { actor: actorOf(req.user), socketId: req.get('x-socket-id') }
  );

  res.status(201).json({ comment, commentCount });
});

module.exports = {
  toClientTask,
  performMove,
  createTask,
  getTask,
  updateTask,
  moveTask,
  deleteTask,
  addComment,
};
