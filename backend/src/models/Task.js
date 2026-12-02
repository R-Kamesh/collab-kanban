const mongoose = require('mongoose');

const TASK_STATUSES = Object.freeze(['BACKLOG', 'IN_PROGRESS', 'IN_REVIEW', 'DONE']);
const TASK_PRIORITIES = Object.freeze(['NONE', 'LOW', 'MEDIUM', 'HIGH', 'URGENT']);

/**
 * Ordering uses sparse numeric positions (fractional indexing). A card dropped between
 * neighbours at 1000 and 2000 gets 1500, so a move touches exactly one document.
 * ORDER_GAP is the spacing used for new cards and for column rebalancing.
 */
const ORDER_GAP = 1024;
const MIN_ORDER_DELTA = 1e-6;

const commentSchema = new mongoose.Schema(
  {
    author: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    body: {
      type: String,
      required: true,
      trim: true,
      minlength: 1,
      maxlength: 5000,
    },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

const taskSchema = new mongoose.Schema(
  {
    boardId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Board',
      required: true,
    },
    // Denormalised from Board so RBAC can resolve a task's workspace in one lookup.
    workspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Workspace',
      required: true,
    },
    number: {
      type: Number,
      required: true,
      min: 1,
    },
    title: {
      type: String,
      required: [true, 'Task title is required'],
      trim: true,
      minlength: 1,
      maxlength: 200,
    },
    description: {
      type: String,
      trim: true,
      maxlength: 10000,
      default: '',
    },
    status: {
      type: String,
      enum: TASK_STATUSES,
      default: 'BACKLOG',
      required: true,
    },
    order: {
      type: Number,
      required: true,
      default: ORDER_GAP,
    },
    priority: {
      type: String,
      enum: TASK_PRIORITIES,
      default: 'NONE',
    },
    assigneeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    labels: {
      type: [{ type: String, trim: true, maxlength: 32 }],
      default: [],
      validate: {
        validator: (labels) => labels.length <= 10,
        message: 'A task can have at most 10 labels',
      },
    },
    dueDate: {
      type: Date,
      default: null,
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    comments: {
      type: [commentSchema],
      default: [],
    },
    // Optimistic concurrency token. Every successful write does $inc: { version: 1 } and is
    // conditioned on { version: clientVersion }; a mismatch yields HTTP 409.
    version: {
      type: Number,
      default: 0,
      min: 0,
      required: true,
    },
  },
  {
    timestamps: true,
    versionKey: false,
    toJSON: {
      transform: (_doc, ret) => {
        delete ret.__v;
        return ret;
      },
    },
  }
);

// Board render + column ordering: equality on boardId/status, range/sort on order.
taskSchema.index({ boardId: 1, status: 1, order: 1 });
// Human-readable identifiers (KEY-42) are unique per board.
taskSchema.index({ boardId: 1, number: 1 }, { unique: true });
taskSchema.index({ assigneeId: 1, status: 1 });

/**
 * Card-shaped projection shared by the board payload and the move endpoint: everything a card
 * renders, with comment count and "has description" computed server-side instead of shipping
 * comment bodies and full descriptions.
 */
const CARD_PROJECTION = Object.freeze({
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
});

taskSchema.statics.CARD_PROJECTION = CARD_PROJECTION;
taskSchema.statics.STATUSES = TASK_STATUSES;
taskSchema.statics.PRIORITIES = TASK_PRIORITIES;
taskSchema.statics.ORDER_GAP = ORDER_GAP;

/**
 * Order value for appending to the end of a column.
 */
taskSchema.statics.nextOrderForColumn = async function nextOrderForColumn(boardId, status) {
  const last = await this.findOne({ boardId, status })
    .sort({ order: -1, _id: -1 })
    .select({ order: 1 })
    .lean();
  return last ? last.order + ORDER_GAP : ORDER_GAP;
};

/**
 * Compute an order between two neighbours. Either neighbour may be null (start/end of column).
 * Returns { order, needsRebalance } — needsRebalance is true when floating-point space is exhausted.
 */
taskSchema.statics.computeOrderBetween = function computeOrderBetween(prevOrder, nextOrder) {
  const hasPrev = typeof prevOrder === 'number' && Number.isFinite(prevOrder);
  const hasNext = typeof nextOrder === 'number' && Number.isFinite(nextOrder);

  if (!hasPrev && !hasNext) return { order: ORDER_GAP, needsRebalance: false };
  if (!hasPrev) return { order: nextOrder - ORDER_GAP, needsRebalance: false };
  if (!hasNext) return { order: prevOrder + ORDER_GAP, needsRebalance: false };

  const order = (prevOrder + nextOrder) / 2;
  const needsRebalance = nextOrder - prevOrder < MIN_ORDER_DELTA * 2;
  return { order, needsRebalance };
};

/**
 * Re-space a column to ORDER_GAP multiples, preserving relative order. Bumps version on every
 * re-ordered task so concurrent editors holding stale versions get a 409 instead of clobbering.
 * Returns the list of { _id, order, version } that changed.
 */
taskSchema.statics.rebalanceColumn = async function rebalanceColumn(boardId, status) {
  const tasks = await this.find({ boardId, status }).sort({ order: 1, _id: 1 }).select({ order: 1, version: 1 }).lean();
  if (tasks.length === 0) return [];

  const ops = [];
  const changed = [];
  tasks.forEach((task, index) => {
    const target = (index + 1) * ORDER_GAP;
    if (task.order !== target) {
      ops.push({
        updateOne: {
          filter: { _id: task._id },
          update: { $set: { order: target }, $inc: { version: 1 } },
        },
      });
      changed.push({ _id: task._id, order: target, version: task.version + 1 });
    }
  });

  if (ops.length > 0) {
    await this.bulkWrite(ops, { ordered: false });
  }
  return changed;
};

const Task = mongoose.models.Task || mongoose.model('Task', taskSchema);

module.exports = Task;
module.exports.TASK_STATUSES = TASK_STATUSES;
module.exports.TASK_PRIORITIES = TASK_PRIORITIES;
module.exports.ORDER_GAP = ORDER_GAP;
module.exports.CARD_PROJECTION = CARD_PROJECTION;
