const mongoose = require('mongoose');

const BOARD_KEY_REGEX = /^[A-Z][A-Z0-9]{1,5}$/;

/**
 * Derive a Linear-style issue prefix ("Product Roadmap" -> "PR", "Backend" -> "BAC").
 */
function deriveBoardKey(name) {
  const words = String(name || '')
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  let key;
  if (words.length >= 2) {
    key = words
      .slice(0, 4)
      .map((w) => w[0])
      .join('');
  } else if (words.length === 1) {
    key = words[0].slice(0, 3);
  } else {
    key = 'TASK';
  }

  if (!/^[A-Z]/.test(key)) key = `B${key}`;
  key = key.slice(0, 6);
  if (key.length < 2) key = `${key}X`;
  return key;
}

const boardSchema = new mongoose.Schema(
  {
    workspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Workspace',
      required: true,
    },
    name: {
      type: String,
      required: [true, 'Board name is required'],
      trim: true,
      minlength: 1,
      maxlength: 100,
    },
    key: {
      type: String,
      trim: true,
      uppercase: true,
      match: [BOARD_KEY_REGEX, 'Board key must be 2-6 uppercase alphanumerics starting with a letter'],
    },
    description: {
      type: String,
      trim: true,
      maxlength: 2000,
      default: '',
    },
    color: {
      type: String,
      match: [/^#[0-9a-fA-F]{6}$/, 'Color must be a hex value like #6366f1'],
      default: '#6366f1',
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    // Monotonic counter used to assign human-readable task numbers (KEY-123) via atomic $inc.
    taskSeq: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform: (_doc, ret) => {
        delete ret.__v;
        return ret;
      },
    },
  }
);

boardSchema.index({ workspaceId: 1 });

boardSchema.pre('validate', function ensureKey(next) {
  if (!this.key) {
    this.key = deriveBoardKey(this.name);
  }
  next();
});

/**
 * Atomically reserve the next task number for a board.
 */
boardSchema.statics.nextTaskNumber = async function nextTaskNumber(boardId, session) {
  const board = await this.findByIdAndUpdate(
    boardId,
    { $inc: { taskSeq: 1 } },
    { new: true, projection: { taskSeq: 1 }, session }
  ).lean();
  if (!board) return null;
  return board.taskSeq;
};

/**
 * Atomically reserve a contiguous block of task numbers (used by seed/benchmark bulk inserts).
 * Returns the first number in the block.
 */
boardSchema.statics.reserveTaskNumbers = async function reserveTaskNumbers(boardId, count) {
  const board = await this.findByIdAndUpdate(
    boardId,
    { $inc: { taskSeq: count } },
    { new: true, projection: { taskSeq: 1 } }
  ).lean();
  if (!board) return null;
  return board.taskSeq - count + 1;
};

const Board = mongoose.models.Board || mongoose.model('Board', boardSchema);

module.exports = Board;
module.exports.deriveBoardKey = deriveBoardKey;
