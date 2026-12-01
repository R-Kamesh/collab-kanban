const mongoose = require('mongoose');

const ACTIVITY_ACTIONS = Object.freeze([
  'WORKSPACE_CREATED',
  'MEMBER_INVITED',
  'MEMBER_ROLE_CHANGED',
  'MEMBER_REMOVED',
  'BOARD_CREATED',
  'BOARD_UPDATED',
  'BOARD_DELETED',
  'TASK_CREATED',
  'TASK_UPDATED',
  'TASK_MOVED',
  'TASK_DELETED',
  'COMMENT_ADDED',
]);

const RETENTION_SECONDS = 90 * 24 * 60 * 60;

const activityLogSchema = new mongoose.Schema(
  {
    workspaceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Workspace',
      required: true,
    },
    boardId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Board',
      default: null,
    },
    taskId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Task',
      default: null,
    },
    actorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    action: {
      type: String,
      enum: ACTIVITY_ACTIONS,
      required: true,
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false },
    versionKey: false,
  }
);

activityLogSchema.index({ boardId: 1, createdAt: -1 });
activityLogSchema.index({ workspaceId: 1, createdAt: -1 });
activityLogSchema.index({ taskId: 1, createdAt: -1 });
// Automatic retention: MongoDB's TTL monitor removes entries older than 90 days.
activityLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: RETENTION_SECONDS });

/**
 * Fire-and-forget audit write. Audit logging must never fail the user's request,
 * so errors are logged and swallowed.
 */
activityLogSchema.statics.record = async function record(entry) {
  try {
    return await this.create(entry);
  } catch (err) {
    console.error(`[activity] failed to record ${entry && entry.action}: ${err.message}`);
    return null;
  }
};

const ActivityLog = mongoose.models.ActivityLog || mongoose.model('ActivityLog', activityLogSchema);

module.exports = ActivityLog;
module.exports.ACTIVITY_ACTIONS = ACTIVITY_ACTIONS;
