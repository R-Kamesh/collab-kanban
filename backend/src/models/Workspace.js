const mongoose = require('mongoose');

const WORKSPACE_ROLES = Object.freeze(['ADMIN', 'MEMBER']);

const memberSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    role: {
      type: String,
      enum: WORKSPACE_ROLES,
      default: 'MEMBER',
      required: true,
    },
    joinedAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false }
);

const workspaceSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Workspace name is required'],
      trim: true,
      minlength: 1,
      maxlength: 100,
    },
    description: {
      type: String,
      trim: true,
      maxlength: 1000,
      default: '',
    },
    owner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    members: {
      type: [memberSchema],
      default: [],
      validate: {
        validator(members) {
          const ids = members.map((m) => String(m.user));
          return new Set(ids).size === ids.length;
        },
        message: 'A user can only appear once in a workspace',
      },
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

// "Which workspaces am I in?" — the dashboard query.
workspaceSchema.index({ 'members.user': 1 });
workspaceSchema.index({ owner: 1 });

workspaceSchema.methods.getMemberRole = function getMemberRole(userId) {
  const member = this.members.find((m) => String(m.user._id || m.user) === String(userId));
  return member ? member.role : null;
};

workspaceSchema.methods.adminCount = function adminCount() {
  return this.members.filter((m) => m.role === 'ADMIN').length;
};

workspaceSchema.statics.ROLES = WORKSPACE_ROLES;

const Workspace = mongoose.models.Workspace || mongoose.model('Workspace', workspaceSchema);

module.exports = Workspace;
module.exports.WORKSPACE_ROLES = WORKSPACE_ROLES;
