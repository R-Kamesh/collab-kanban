const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { startTestServer, stopTestServer, createTeam, createTask } = require('./helpers');

async function columnTitles(user, boardId, status) {
  const res = await user.get(`/api/boards/${boardId}?nocache=true`).expect(200);
  return res.body.tasks.filter((t) => t.status === status).map((t) => t.title);
}

describe('tasks, ordering and optimistic concurrency', () => {
  let server;
  let team;
  before(async () => {
    server = await startTestServer();
    team = await createTeam(server.url);
  });
  after(async () => {
    await stopTestServer(server);
  });

  it('numbers tasks per board (RM-1, RM-2, ...) even when created concurrently', async () => {
    const { admin, boardId } = team;
    const created = await Promise.all(
      Array.from({ length: 10 }, (_, i) => createTask(admin, boardId, { title: `Parallel ${i}` }))
    );
    const numbers = created.map((t) => t.number).sort((a, b) => a - b);
    assert.equal(new Set(numbers).size, 10, 'numbers must be unique');
  });

  it('returns 409 VERSION_CONFLICT with the current task when an edit is stale', async () => {
    const { admin, member, boardId } = team;
    const task = await createTask(admin, boardId, { title: 'Contested' });

    await admin.patch(`/api/tasks/${task._id}`).send({ version: task.version, title: 'Alice wins' }).expect(200);
    const stale = await member.patch(`/api/tasks/${task._id}`).send({ version: task.version, title: 'Bob loses' }).expect(409);

    assert.equal(stale.body.error.code, 'VERSION_CONFLICT');
    assert.equal(stale.body.error.details.task.title, 'Alice wins');
    assert.equal(stale.body.error.details.currentVersion, task.version + 1);
  });

  it('lets exactly one of two simultaneous edits win', async () => {
    const { admin, member, boardId } = team;
    const task = await createTask(admin, boardId, { title: 'Race' });
    const results = await Promise.all([
      admin.patch(`/api/tasks/${task._id}`).send({ version: task.version, title: 'A' }),
      member.patch(`/api/tasks/${task._id}`).send({ version: task.version, title: 'B' }),
    ]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
  });

  it('places a moved card between its new neighbours and writes only that card', async () => {
    const { admin, boardId } = team;
    const a = await createTask(admin, boardId, { title: 'A', status: 'IN_REVIEW' });
    const b = await createTask(admin, boardId, { title: 'B', status: 'IN_REVIEW' });
    const c = await createTask(admin, boardId, { title: 'C', status: 'IN_REVIEW' });

    const res = await admin
      .patch(`/api/tasks/${c._id}/move`)
      .send({ status: 'IN_REVIEW', prevTaskId: a._id, nextTaskId: b._id, version: c.version })
      .expect(200);

    assert.deepEqual(await columnTitles(admin, boardId, 'IN_REVIEW'), ['A', 'C', 'B']);
    assert.equal(res.body.task.order, (a.order + b.order) / 2);
    assert.equal(res.body.task.version, c.version + 1);
    assert.deepEqual(res.body.rebalanced, []);

    const untouched = await admin.get(`/api/tasks/${a._id}`).expect(200);
    assert.equal(untouched.body.task.version, a.version, 'neighbours are not rewritten');
  });

  it('rebalances a column when two neighbours get too close to split', async () => {
    const { admin, boardId } = team;
    const Task = mongoose.model('Task');
    const left = await createTask(admin, boardId, { title: 'L', status: 'DONE' });
    const right = await createTask(admin, boardId, { title: 'R', status: 'DONE' });
    const mover = await createTask(admin, boardId, { title: 'M', status: 'BACKLOG' });
    // Squeeze the gap below what a float midpoint can safely split.
    await Task.updateOne({ _id: right._id }, { $set: { order: left.order + 1e-7 } });

    const res = await admin
      .patch(`/api/tasks/${mover._id}/move`)
      .send({ status: 'DONE', prevTaskId: left._id, nextTaskId: right._id, version: mover.version })
      .expect(200);

    assert.ok(res.body.rebalanced.length >= 2, 'column must be re-spaced');
    assert.deepEqual(await columnTitles(admin, boardId, 'DONE'), ['L', 'M', 'R']);
    const orders = (await admin.get(`/api/boards/${boardId}?nocache=true`)).body.tasks
      .filter((t) => t.status === 'DONE')
      .map((t) => t.order);
    assert.deepEqual(orders, [1024, 2048, 3072]);
  });

  it('rejects a stale move with 409 and keeps the card where the winner put it', async () => {
    const { admin, member, boardId } = team;
    const task = await createTask(admin, boardId, { title: 'Contested move' });
    await admin.patch(`/api/tasks/${task._id}/move`).send({ status: 'IN_PROGRESS', version: task.version }).expect(200);
    const stale = await member.patch(`/api/tasks/${task._id}/move`).send({ status: 'DONE', version: task.version }).expect(409);
    assert.equal(stale.body.error.details.task.status, 'IN_PROGRESS');
  });

  it('includes the comment count in move responses', async () => {
    const { admin, boardId } = team;
    const task = await createTask(admin, boardId, { title: 'Chatty', description: 'has text' });
    await admin.post(`/api/tasks/${task._id}/comments`).send({ body: 'one' }).expect(201);
    await admin.post(`/api/tasks/${task._id}/comments`).send({ body: 'two' }).expect(201);
    const res = await admin.patch(`/api/tasks/${task._id}/move`).send({ status: 'DONE', version: task.version }).expect(200);
    assert.equal(res.body.task.commentCount, 2);
    assert.equal(res.body.task.hasDescription, true);
  });

  it('does not bump the version on comments, so commenting never causes edit conflicts', async () => {
    const { admin, member, boardId } = team;
    const task = await createTask(admin, boardId, { title: 'Discussed' });
    await member.post(`/api/tasks/${task._id}/comments`).send({ body: 'Looks good' }).expect(201);
    await admin.patch(`/api/tasks/${task._id}`).send({ version: task.version, priority: 'HIGH' }).expect(200);
  });

  it('validates input and refuses moves relative to the card itself', async () => {
    const { admin, boardId } = team;
    const task = await createTask(admin, boardId, { title: 'Self' });
    const self = await admin
      .patch(`/api/tasks/${task._id}/move`)
      .send({ status: 'DONE', prevTaskId: task._id, version: task.version })
      .expect(400);
    assert.equal(self.body.error.code, 'INVALID_MOVE');
    await admin.post('/api/tasks').send({ boardId, title: '' }).expect(400);
    await admin.post('/api/tasks').send({ boardId, title: 'Bad', status: 'NOPE' }).expect(400);
    await admin.patch(`/api/tasks/${task._id}`).send({ version: task.version }).expect(400);
    await admin.get('/api/tasks/not-an-id').expect(400);
  });

  it('deleting a board removes its tasks', async () => {
    const { admin, workspaceId } = team;
    const board = await admin.post(`/api/workspaces/${workspaceId}/boards`).send({ name: 'Temp' }).expect(201);
    const id = board.body.board._id;
    const task = await createTask(admin, id, { title: 'Doomed' });
    await admin.delete(`/api/boards/${id}`).expect(204);
    await admin.get(`/api/tasks/${task._id}`).expect(404);
    assert.equal(await mongoose.model('Task').countDocuments({ boardId: id }), 0);
  });
});
