const express = require('express');
const { z, validate, objectId } = require('../middleware/validate');
const { authenticate } = require('../middleware/auth');
const { requireAdmin, requireMember } = require('../middleware/rbac');
const { TASK_STATUSES, TASK_PRIORITIES } = require('../models/Task');
const taskController = require('../controllers/taskController');

const router = express.Router();

const statusEnum = z.enum(TASK_STATUSES);
const priorityEnum = z.enum(TASK_PRIORITIES);
const nullableObjectId = objectId.nullable();
const label = z.string().trim().min(1).max(32);

/** Accepts ISO-8601 datetimes or YYYY-MM-DD (from <input type="date">), or null to clear. */
const dueDate = z
  .union([z.string().datetime({ offset: true }), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Invalid date')])
  .nullable()
  .transform((value) => (value === null ? null : new Date(value)))
  .refine((value) => value === null || !Number.isNaN(value.getTime()), { message: 'Invalid date' });

const version = z.number().int().min(0);

const taskParams = z.object({ taskId: objectId });

const createTaskSchema = z.object({
  boardId: objectId,
  title: z.string().trim().min(1, 'Title is required').max(200),
  description: z.string().max(10000).optional().default(''),
  status: statusEnum.optional().default('BACKLOG'),
  priority: priorityEnum.optional().default('NONE'),
  assigneeId: nullableObjectId.optional().default(null),
  labels: z.array(label).max(10).optional().default([]),
  dueDate: dueDate.optional().default(null),
});

const updateTaskSchema = z
  .object({
    version,
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().max(10000).optional(),
    status: statusEnum.optional(),
    priority: priorityEnum.optional(),
    assigneeId: nullableObjectId.optional(),
    labels: z.array(label).max(10).optional(),
    dueDate: dueDate.optional(),
  })
  .refine((body) => Object.keys(body).some((key) => key !== 'version' && body[key] !== undefined), {
    message: 'Provide at least one field to update',
  });

const moveTaskSchema = z.object({
  status: statusEnum,
  prevTaskId: nullableObjectId.optional().default(null),
  nextTaskId: nullableObjectId.optional().default(null),
  version,
});

/** Socket variant: carries the task id plus optional benchmark/tracing metadata. */
const socketMoveSchema = moveTaskSchema.extend({
  taskId: objectId,
  clientTs: z.number().finite().optional(),
  moveId: z.string().max(64).optional(),
});

const commentSchema = z.object({
  body: z.string().trim().min(1, 'Comment cannot be empty').max(5000),
});

router.use(authenticate);

router.post('/', validate({ body: createTaskSchema }), requireMember('bodyBoard'), taskController.createTask);
router.get('/:taskId', validate({ params: taskParams }), requireMember('task'), taskController.getTask);
router.patch(
  '/:taskId',
  validate({ params: taskParams, body: updateTaskSchema }),
  requireMember('task'),
  taskController.updateTask
);
router.patch(
  '/:taskId/move',
  validate({ params: taskParams, body: moveTaskSchema }),
  requireMember('task'),
  taskController.moveTask
);
router.delete('/:taskId', validate({ params: taskParams }), requireAdmin('task'), taskController.deleteTask);
router.post(
  '/:taskId/comments',
  validate({ params: taskParams, body: commentSchema }),
  requireMember('task'),
  taskController.addComment
);

module.exports = router;
module.exports.schemas = {
  createTaskSchema,
  updateTaskSchema,
  moveTaskSchema,
  socketMoveSchema,
  commentSchema,
};
