const express = require('express');
const { z, validate, objectId, booleanString } = require('../middleware/validate');
const { authenticate } = require('../middleware/auth');
const { requireAdmin, requireMember } = require('../middleware/rbac');
const boardController = require('../controllers/boardController');

const router = express.Router();

const boardParams = z.object({ boardId: objectId });

const boardQuery = z.object({ nocache: booleanString });

const activityQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
});

const updateBoardSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    description: z.string().trim().max(2000).optional(),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/, 'Color must be a hex value like #6366f1')
      .optional(),
  })
  .refine((body) => Object.keys(body).length > 0, { message: 'Provide at least one field to update' });

router.use(authenticate);

router.get(
  '/:boardId',
  validate({ params: boardParams, query: boardQuery }),
  requireMember('board'),
  boardController.getBoard
);
router.patch(
  '/:boardId',
  validate({ params: boardParams, body: updateBoardSchema }),
  requireAdmin('board'),
  boardController.updateBoard
);
router.delete('/:boardId', validate({ params: boardParams }), requireAdmin('board'), boardController.deleteBoard);
router.get(
  '/:boardId/activity',
  validate({ params: boardParams, query: activityQuery }),
  requireMember('board'),
  boardController.getBoardActivity
);

module.exports = router;
module.exports.schemas = { boardParams, boardQuery, activityQuery, updateBoardSchema };
