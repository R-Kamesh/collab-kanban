const mongoose = require('mongoose');
const Workspace = require('../models/Workspace');
const Board = require('../models/Board');
const Task = require('../models/Task');
const User = require('../models/User');
const ActivityLog = require('../models/ActivityLog');
const { AppError, asyncHandler } = require('../middleware/errorHandler');
const { ROLES, invalidateMembershipCache, invalidateBoardWorkspaceCache } = require('../middleware/rbac');
const { invalidateBoardCache, purgeBoardKeys } = require('../config/redis');
const sockets = require('../sockets/socketHandler');

const { ObjectId } = mongoose.Types;

function formatMembers(members) {
  return members
    .filter((m) => m.user && m.user._id)
    .map((m) => ({
      _id: m.user._id,
      name: m.user.name,
      email: m.user.email,
      avatarColor: m.user.avatarColor,
      role: m.role,
      joinedAt: m.joinedAt,
    }));
}

function memberIds(workspace) {
  return workspace.members.map((m) => String(m.user._id || m.user));
}

async function workspaceBoardIds(workspaceId) {
  const ids = await Board.find({ workspaceId }).distinct('_id');
  return ids.map(String);
}

/** Board payloads embed the member list and workspace name, so they must be refreshed. */
async function invalidateWorkspaceBoardCaches(workspaceId) {
  const boardIds = await workspaceBoardIds(workspaceId);
  await Promise.all(boardIds.map((id) => invalidateBoardCache(id)));
  return boardIds;
}

/* -------------------------------- Handlers -------------------------------- */

const listWorkspaces = asyncHandler(async (req, res) => {
  const userId = new ObjectId(req.user.id);
  const workspaces = await Workspace.find({ 'members.user': userId }).sort({ updatedAt: -1 }).lean();

  const ids = workspaces.map((w) => w._id);
  const boardCounts = ids.length
    ? await Board.aggregate([
        { $match: { workspaceId: { $in: ids } } },
        { $group: { _id: '$workspaceId', count: { $sum: 1 } } },
      ])
    : [];
  const countMap = new Map(boardCounts.map((c) => [String(c._id), c.count]));

  res.json({
    workspaces: workspaces.map((w) => {
      const me = w.members.find((m) => String(m.user) === req.user.id);
      return {
        _id: w._id,
        name: w.name,
        description: w.description,
        owner: w.owner,
        role: me ? me.role : null,
        memberCount: w.members.length,
        boardCount: countMap.get(String(w._id)) || 0,
        createdAt: w.createdAt,
        updatedAt: w.updatedAt,
      };
    }),
  });
});

const createWorkspace = asyncHandler(async (req, res) => {
  const { name, description } = req.body;
  const workspace = await Workspace.create({
    name,
    description,
    owner: req.user.id,
    members: [{ user: req.user.id, role: ROLES.ADMIN }],
  });

  void ActivityLog.record({
    workspaceId: workspace._id,
    actorId: req.user.id,
    action: 'WORKSPACE_CREATED',
    metadata: { name: workspace.name },
  });

  res.status(201).json({
    workspace: {
      _id: workspace._id,
      name: workspace.name,
      description: workspace.description,
      owner: workspace.owner,
      role: ROLES.ADMIN,
      memberCount: 1,
      boardCount: 0,
      createdAt: workspace.createdAt,
      updatedAt: workspace.updatedAt,
    },
  });
});

const getWorkspace = asyncHandler(async (req, res) => {
  const { workspaceId, role } = req.access;

  const [workspace, boards] = await Promise.all([
    Workspace.findById(workspaceId).populate('members.user', User.PUBLIC_FIELDS).lean(),
    Board.find({ workspaceId }).sort({ createdAt: 1 }).lean(),
  ]);
  if (!workspace) {
    throw new AppError('Workspace not found', 404, 'WORKSPACE_NOT_FOUND');
  }

  const boardIds = boards.map((b) => b._id);
  const counts = boardIds.length
    ? await Task.aggregate([
        { $match: { boardId: { $in: boardIds } } },
        { $group: { _id: { boardId: '$boardId', status: '$status' }, count: { $sum: 1 } } },
      ])
    : [];
  const countMap = new Map();
  counts.forEach((c) => {
    const id = String(c._id.boardId);
    if (!countMap.has(id)) {
      countMap.set(id, { taskCount: 0, doneCount: 0, statusCounts: { BACKLOG: 0, IN_PROGRESS: 0, IN_REVIEW: 0, DONE: 0 } });
    }
    const entry = countMap.get(id);
    entry.taskCount += c.count;
    entry.statusCounts[c._id.status] = c.count;
    if (c._id.status === 'DONE') entry.doneCount = c.count;
  });

  res.json({
    workspace: {
      _id: workspace._id,
      name: workspace.name,
      description: workspace.description,
      owner: workspace.owner,
      role,
      members: formatMembers(workspace.members),
      createdAt: workspace.createdAt,
      updatedAt: workspace.updatedAt,
    },
    boards: boards.map((b) => {
      const c = countMap.get(String(b._id));
      return {
        _id: b._id,
        name: b.name,
        key: b.key,
        description: b.description,
        color: b.color,
        createdAt: b.createdAt,
        updatedAt: b.updatedAt,
        taskCount: c ? c.taskCount : 0,
        doneCount: c ? c.doneCount : 0,
        statusCounts: c ? c.statusCounts : { BACKLOG: 0, IN_PROGRESS: 0, IN_REVIEW: 0, DONE: 0 },
      };
    }),
  });
});

const updateWorkspace = asyncHandler(async (req, res) => {
  const { workspaceId } = req.access;
  const workspace = await Workspace.findByIdAndUpdate(
    workspaceId,
    { $set: req.body },
    { new: true, runValidators: true }
  ).lean();
  if (!workspace) {
    throw new AppError('Workspace not found', 404, 'WORKSPACE_NOT_FOUND');
  }

  await invalidateWorkspaceBoardCaches(workspaceId);
  sockets.emitToUsers(memberIds(workspace), 'workspace:updated', {
    workspaceId: String(workspace._id),
    name: workspace.name,
    description: workspace.description,
  });

  res.json({
    workspace: {
      _id: workspace._id,
      name: workspace.name,
      description: workspace.description,
      owner: workspace.owner,
      updatedAt: workspace.updatedAt,
    },
  });
});

const deleteWorkspace = asyncHandler(async (req, res) => {
  const { workspaceId } = req.access;
  const workspace = await Workspace.findById(workspaceId).lean();
  if (!workspace) {
    throw new AppError('Workspace not found', 404, 'WORKSPACE_NOT_FOUND');
  }
  if (String(workspace.owner) !== req.user.id) {
    throw new AppError('Only the workspace owner can delete it', 403, 'FORBIDDEN');
  }

  const boardIds = await workspaceBoardIds(workspaceId);
  const users = memberIds(workspace);

  // Parent first, children after: anything created concurrently fails its parent lookup, and the
  // sweeps that follow remove whatever slipped through.
  await Workspace.deleteOne({ _id: workspaceId });
  await Board.deleteMany({ workspaceId });
  await Task.deleteMany({ workspaceId });
  await ActivityLog.deleteMany({ workspaceId });

  await Promise.all([
    ...boardIds.map((id) => purgeBoardKeys(id)),
    invalidateBoardWorkspaceCache(boardIds),
    invalidateMembershipCache(workspaceId, users),
  ]);
  await Promise.all(boardIds.map((id) => sockets.purgeBoardRoom(id, { reason: 'WORKSPACE_DELETED' })));
  sockets.emitToUsers(users, 'workspace:deleted', { workspaceId: String(workspaceId) });

  res.status(204).end();
});

const inviteMember = asyncHandler(async (req, res) => {
  const { workspaceId } = req.access;
  const { email, role } = req.body;

  const user = await User.findOne({ email }).select(User.PUBLIC_FIELDS).lean();
  if (!user) {
    throw new AppError('No account exists with that email. Ask them to register first.', 404, 'USER_NOT_FOUND');
  }

  const joinedAt = new Date();
  // Conditional push: atomic "add if not already a member".
  const result = await Workspace.updateOne(
    { _id: workspaceId, 'members.user': { $ne: user._id } },
    { $push: { members: { user: user._id, role, joinedAt } } }
  );
  if (result.matchedCount === 0) {
    const exists = await Workspace.exists({ _id: workspaceId });
    if (!exists) throw new AppError('Workspace not found', 404, 'WORKSPACE_NOT_FOUND');
    throw new AppError('User is already a member of this workspace', 409, 'ALREADY_MEMBER');
  }

  await invalidateMembershipCache(workspaceId, user._id);
  const boardIds = await invalidateWorkspaceBoardCaches(workspaceId);

  void ActivityLog.record({
    workspaceId,
    actorId: req.user.id,
    action: 'MEMBER_INVITED',
    metadata: { userId: String(user._id), email: user.email, role },
  });

  const workspace = await Workspace.findById(workspaceId).select('name').lean();
  sockets.emitToUser(user._id, 'workspace:joined', {
    workspaceId: String(workspaceId),
    name: workspace ? workspace.name : '',
    role,
  });
  sockets.emitToBoards(boardIds, 'workspace:members-changed', { workspaceId: String(workspaceId) });

  res.status(201).json({
    member: {
      _id: user._id,
      name: user.name,
      email: user.email,
      avatarColor: user.avatarColor,
      role,
      joinedAt,
    },
  });
});

const updateMemberRole = asyncHandler(async (req, res) => {
  const { workspaceId } = req.access;
  const { userId } = req.params;
  const { role } = req.body;

  const workspace = await Workspace.findById(workspaceId).lean();
  if (!workspace) throw new AppError('Workspace not found', 404, 'WORKSPACE_NOT_FOUND');

  const member = workspace.members.find((m) => String(m.user) === userId);
  if (!member) throw new AppError('Member not found', 404, 'MEMBER_NOT_FOUND');
  if (member.role === role) {
    return res.json({ member: { _id: member.user, role: member.role } });
  }
  if (String(workspace.owner) === userId && role !== ROLES.ADMIN) {
    throw new AppError('The workspace owner must remain an admin', 409, 'OWNER_IMMUTABLE');
  }

  const filter = { _id: workspaceId, 'members.user': new ObjectId(userId) };
  if (member.role === ROLES.ADMIN && role !== ROLES.ADMIN) {
    // Atomic last-admin guard: the update only matches if another admin still exists.
    filter.members = { $elemMatch: { user: { $ne: new ObjectId(userId) }, role: ROLES.ADMIN } };
  }

  const result = await Workspace.updateOne(filter, { $set: { 'members.$[target].role': role } }, {
    arrayFilters: [{ 'target.user': new ObjectId(userId) }],
  });
  if (result.matchedCount === 0) {
    throw new AppError('A workspace must keep at least one admin', 409, 'LAST_ADMIN');
  }

  await invalidateMembershipCache(workspaceId, userId);
  const boardIds = await invalidateWorkspaceBoardCaches(workspaceId);

  void ActivityLog.record({
    workspaceId,
    actorId: req.user.id,
    action: 'MEMBER_ROLE_CHANGED',
    metadata: { userId, from: member.role, to: role },
  });

  sockets.emitToUser(userId, 'workspace:role-changed', { workspaceId: String(workspaceId), role });
  sockets.emitToBoards(boardIds, 'workspace:members-changed', { workspaceId: String(workspaceId) });

  return res.json({ member: { _id: userId, role } });
});

const removeMember = asyncHandler(async (req, res) => {
  const { workspaceId, role: actorRole } = req.access;
  const { userId } = req.params;
  const isSelf = userId === req.user.id;

  if (!isSelf && actorRole !== ROLES.ADMIN) {
    throw new AppError('Only admins can remove other members', 403, 'FORBIDDEN', {
      requiredRole: ROLES.ADMIN,
      currentRole: actorRole,
    });
  }

  const workspace = await Workspace.findById(workspaceId).lean();
  if (!workspace) throw new AppError('Workspace not found', 404, 'WORKSPACE_NOT_FOUND');

  const member = workspace.members.find((m) => String(m.user) === userId);
  if (!member) throw new AppError('Member not found', 404, 'MEMBER_NOT_FOUND');
  if (String(workspace.owner) === userId) {
    throw new AppError('The workspace owner cannot be removed', 409, 'OWNER_IMMUTABLE');
  }

  const filter = { _id: workspaceId, 'members.user': new ObjectId(userId) };
  if (member.role === ROLES.ADMIN) {
    filter.members = { $elemMatch: { user: { $ne: new ObjectId(userId) }, role: ROLES.ADMIN } };
  }
  const result = await Workspace.updateOne(filter, { $pull: { members: { user: new ObjectId(userId) } } });
  if (result.matchedCount === 0) {
    throw new AppError('A workspace must keep at least one admin', 409, 'LAST_ADMIN');
  }

  // Unassign their tasks; bump versions so stale editors get a 409 rather than re-assigning.
  await Task.updateMany(
    { workspaceId, assigneeId: new ObjectId(userId) },
    { $set: { assigneeId: null }, $inc: { version: 1 } }
  );

  await invalidateMembershipCache(workspaceId, userId);
  const boardIds = await invalidateWorkspaceBoardCaches(workspaceId);

  void ActivityLog.record({
    workspaceId,
    actorId: req.user.id,
    action: 'MEMBER_REMOVED',
    metadata: { userId, self: isSelf },
  });

  await sockets.kickUserFromBoards(userId, boardIds);
  sockets.emitToUser(userId, 'workspace:removed', { workspaceId: String(workspaceId) });
  sockets.emitToBoards(boardIds, 'workspace:members-changed', { workspaceId: String(workspaceId) });

  res.status(204).end();
});

module.exports = {
  listWorkspaces,
  createWorkspace,
  getWorkspace,
  updateWorkspace,
  deleteWorkspace,
  inviteMember,
  updateMemberRole,
  removeMember,
  invalidateWorkspaceBoardCaches,
  formatMembers,
};
