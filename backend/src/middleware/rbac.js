const mongoose = require('mongoose');
const Workspace = require('../models/Workspace');
const Board = require('../models/Board');
const Task = require('../models/Task');
const { getRedis, keys } = require('../config/redis');
const { AppError, asyncHandler } = require('./errorHandler');

const ROLES = Object.freeze({
  ADMIN: 'ADMIN',
  MEMBER: 'MEMBER',
});

const ROLE_RANK = Object.freeze({
  [ROLES.MEMBER]: 1,
  [ROLES.ADMIN]: 2,
});

const NO_MEMBERSHIP = 'NONE';
const MEMBERSHIP_CACHE_TTL_SECONDS = 60;
// A board never changes workspace, so this mapping can be cached aggressively.
const BOARD_WORKSPACE_CACHE_TTL_SECONDS = 3600;

function hasRole(role, minimumRole) {
  return Boolean(role) && (ROLE_RANK[role] || 0) >= (ROLE_RANK[minimumRole] || Infinity);
}

/* ---------------------------- Cached lookups ---------------------------- */

async function safeRedisGet(key) {
  try {
    return await getRedis().get(key);
  } catch (err) {
    console.warn(`[rbac] redis get failed for ${key}: ${err.message}`);
    return null;
  }
}

async function safeRedisSet(key, value, ttlSeconds) {
  try {
    await getRedis().set(key, value, 'EX', ttlSeconds);
  } catch (err) {
    console.warn(`[rbac] redis set failed for ${key}: ${err.message}`);
  }
}

/**
 * Returns the user's role in the workspace ('ADMIN' | 'MEMBER') or null when the user is not a
 * member or the workspace does not exist. Results (including negatives) are cached briefly and
 * explicitly invalidated on membership changes via invalidateMembershipCache().
 */
async function getMembershipRole(workspaceId, userId) {
  if (!mongoose.isValidObjectId(workspaceId) || !mongoose.isValidObjectId(userId)) return null;

  const cacheKey = keys.membership(String(workspaceId), String(userId));
  const cached = await safeRedisGet(cacheKey);
  if (cached) {
    return cached === NO_MEMBERSHIP ? null : cached;
  }

  const workspace = await Workspace.findOne(
    { _id: workspaceId, 'members.user': userId },
    { 'members.$': 1 }
  ).lean();

  const role = workspace && workspace.members && workspace.members[0] ? workspace.members[0].role : null;
  await safeRedisSet(cacheKey, role || NO_MEMBERSHIP, MEMBERSHIP_CACHE_TTL_SECONDS);
  return role;
}

async function resolveBoardWorkspaceId(boardId) {
  if (!mongoose.isValidObjectId(boardId)) return null;

  const cacheKey = keys.boardWorkspace(String(boardId));
  const cached = await safeRedisGet(cacheKey);
  if (cached) return cached;

  const board = await Board.findById(boardId).select({ workspaceId: 1 }).lean();
  if (!board) return null;

  const workspaceId = String(board.workspaceId);
  await safeRedisSet(cacheKey, workspaceId, BOARD_WORKSPACE_CACHE_TTL_SECONDS);
  return workspaceId;
}

async function invalidateMembershipCache(workspaceId, userIds) {
  const ids = (Array.isArray(userIds) ? userIds : [userIds]).filter(Boolean).map(String);
  if (ids.length === 0) return;
  try {
    await getRedis().unlink(...ids.map((userId) => keys.membership(String(workspaceId), userId)));
  } catch (err) {
    console.warn(`[rbac] failed to invalidate membership cache: ${err.message}`);
  }
}

async function invalidateBoardWorkspaceCache(boardIds) {
  const ids = (Array.isArray(boardIds) ? boardIds : [boardIds]).filter(Boolean).map(String);
  if (ids.length === 0) return;
  try {
    await getRedis().unlink(...ids.map((id) => keys.boardWorkspace(id)));
  } catch (err) {
    console.warn(`[rbac] failed to invalidate board->workspace cache: ${err.message}`);
  }
}

/* --------------------------- Resource resolvers --------------------------- */

function boardNotFound() {
  return new AppError('Board not found', 404, 'BOARD_NOT_FOUND');
}

/**
 * Each resolver extracts the workspace (and any parent ids) that governs access to the
 * requested resource. They run after validate(), so ids are already well-formed.
 */
const RESOLVERS = {
  async workspace(req) {
    return { workspaceId: req.params.workspaceId };
  },

  async bodyWorkspace(req) {
    return { workspaceId: req.body && req.body.workspaceId };
  },

  async board(req) {
    const boardId = req.params.boardId;
    const workspaceId = await resolveBoardWorkspaceId(boardId);
    if (!workspaceId) throw boardNotFound();
    return { workspaceId, boardId: String(boardId) };
  },

  async bodyBoard(req) {
    const boardId = req.body && req.body.boardId;
    const workspaceId = await resolveBoardWorkspaceId(boardId);
    if (!workspaceId) throw boardNotFound();
    return { workspaceId, boardId: String(boardId) };
  },

  async task(req) {
    const { taskId } = req.params;
    if (!mongoose.isValidObjectId(taskId)) {
      throw new AppError('Task not found', 404, 'TASK_NOT_FOUND');
    }
    const task = await Task.findById(taskId).select({ boardId: 1, workspaceId: 1 }).lean();
    if (!task) throw new AppError('Task not found', 404, 'TASK_NOT_FOUND');
    return {
      workspaceId: String(task.workspaceId),
      boardId: String(task.boardId),
      taskId: String(task._id),
    };
  },
};

/**
 * authorize(resource, minimumRole)
 *   resource: 'workspace' | 'bodyWorkspace' | 'board' | 'bodyBoard' | 'task'
 *   minimumRole: ROLES.MEMBER (default) or ROLES.ADMIN
 *
 * Non-members get 404 (workspace existence is not leaked); members lacking the role get 403.
 * On success sets req.access = { workspaceId, boardId?, taskId?, role }.
 */
function authorize(resource, minimumRole = ROLES.MEMBER) {
  const resolver = RESOLVERS[resource];
  if (!resolver) {
    throw new Error(`authorize(): unknown resource type "${resource}"`);
  }
  if (!ROLE_RANK[minimumRole]) {
    throw new Error(`authorize(): unknown role "${minimumRole}"`);
  }

  return asyncHandler(async (req, _res, next) => {
    if (!req.user || !req.user.id) {
      throw new AppError('Authentication required', 401, 'AUTH_REQUIRED');
    }

    const context = await resolver(req);
    if (!context.workspaceId || !mongoose.isValidObjectId(context.workspaceId)) {
      throw new AppError('Workspace not found', 404, 'WORKSPACE_NOT_FOUND');
    }

    const role = await getMembershipRole(context.workspaceId, req.user.id);
    if (!role) {
      throw new AppError('Workspace not found', 404, 'WORKSPACE_NOT_FOUND');
    }

    if (!hasRole(role, minimumRole)) {
      throw new AppError(`This action requires the ${minimumRole} role`, 403, 'FORBIDDEN', {
        requiredRole: minimumRole,
        currentRole: role,
      });
    }

    req.access = { ...context, role };
    next();
  });
}

const requireAdmin = (resource) => authorize(resource, ROLES.ADMIN);
const requireMember = (resource) => authorize(resource, ROLES.MEMBER);

module.exports = {
  ROLES,
  ROLE_RANK,
  hasRole,
  authorize,
  requireAdmin,
  requireMember,
  getMembershipRole,
  resolveBoardWorkspaceId,
  invalidateMembershipCache,
  invalidateBoardWorkspaceCache,
};
