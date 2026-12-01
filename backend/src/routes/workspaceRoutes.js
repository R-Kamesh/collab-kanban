const express = require('express');
const { z, validate, objectId, email } = require('../middleware/validate');
const { authenticate } = require('../middleware/auth');
const { ROLES, requireAdmin, requireMember } = require('../middleware/rbac');
const workspaceController = require('../controllers/workspaceController');
const boardController = require('../controllers/boardController');

const router = express.Router();

const roleEnum = z.enum([ROLES.ADMIN, ROLES.MEMBER]);
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Color must be a hex value like #6366f1');

const workspaceParams = z.object({ workspaceId: objectId });
const memberParams = z.object({ workspaceId: objectId, userId: objectId });

const createWorkspaceSchema = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(1000).optional().default(''),
});

const updateWorkspaceSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    description: z.string().trim().max(1000).optional(),
  })
  .refine((body) => Object.keys(body).length > 0, { message: 'Provide at least one field to update' });

const inviteSchema = z.object({
  email,
  role: roleEnum.optional().default(ROLES.MEMBER),
});

const roleSchema = z.object({ role: roleEnum });

const createBoardSchema = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(2000).optional().default(''),
  color: hexColor.optional(),
  key: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z][A-Z0-9]{1,5}$/, 'Key must be 2-6 letters/digits starting with a letter')
    .optional(),
});

router.use(authenticate);

router.get('/', workspaceController.listWorkspaces);
router.post('/', validate({ body: createWorkspaceSchema }), workspaceController.createWorkspace);

router.get('/:workspaceId', validate({ params: workspaceParams }), requireMember('workspace'), workspaceController.getWorkspace);
router.patch(
  '/:workspaceId',
  validate({ params: workspaceParams, body: updateWorkspaceSchema }),
  requireAdmin('workspace'),
  workspaceController.updateWorkspace
);
router.delete('/:workspaceId', validate({ params: workspaceParams }), requireAdmin('workspace'), workspaceController.deleteWorkspace);

// Boards within a workspace
router.get('/:workspaceId/boards', validate({ params: workspaceParams }), requireMember('workspace'), boardController.listBoards);
router.post(
  '/:workspaceId/boards',
  validate({ params: workspaceParams, body: createBoardSchema }),
  requireAdmin('workspace'),
  boardController.createBoard
);

// Membership management
router.post(
  '/:workspaceId/members',
  validate({ params: workspaceParams, body: inviteSchema }),
  requireAdmin('workspace'),
  workspaceController.inviteMember
);
router.patch(
  '/:workspaceId/members/:userId',
  validate({ params: memberParams, body: roleSchema }),
  requireAdmin('workspace'),
  workspaceController.updateMemberRole
);
// Members may remove themselves (leave); removing others is checked for ADMIN in the controller.
router.delete(
  '/:workspaceId/members/:userId',
  validate({ params: memberParams }),
  requireMember('workspace'),
  workspaceController.removeMember
);

module.exports = router;
module.exports.schemas = { createWorkspaceSchema, updateWorkspaceSchema, inviteSchema, roleSchema, createBoardSchema };
