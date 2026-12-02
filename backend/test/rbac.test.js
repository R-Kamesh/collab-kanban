const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer, stopTestServer, registerUser, createTeam, createTask } = require('./helpers');

describe('workspace roles (RBAC)', () => {
  let server;
  let team;
  before(async () => {
    server = await startTestServer();
    team = await createTeam(server.url);
  });
  after(async () => {
    await stopTestServer(server);
  });

  it('hides a workspace from non-members with 404 (not 403)', async () => {
    const { outsider, workspaceId, boardId } = team;
    const ws = await outsider.get(`/api/workspaces/${workspaceId}`).expect(404);
    assert.equal(ws.body.error.code, 'WORKSPACE_NOT_FOUND');
    await outsider.get(`/api/boards/${boardId}`).expect(404);
    await outsider.post('/api/tasks').send({ boardId, title: 'Sneaky' }).expect(404);
  });

  it('lets members work on tasks but not delete them', async () => {
    const { member, boardId } = team;
    const task = await createTask(member, boardId, { title: 'Member task' });
    await member.patch(`/api/tasks/${task._id}`).send({ version: task.version, title: 'Edited' }).expect(200);
    await member.post(`/api/tasks/${task._id}/comments`).send({ body: 'Hello' }).expect(201);
    const del = await member.delete(`/api/tasks/${task._id}`).expect(403);
    assert.equal(del.body.error.code, 'FORBIDDEN');
  });

  it('reserves board and member management for admins', async () => {
    const { member, workspaceId, boardId } = team;
    await member.post(`/api/workspaces/${workspaceId}/boards`).send({ name: 'Nope' }).expect(403);
    await member.delete(`/api/boards/${boardId}`).expect(403);
    const someone = await registerUser(server.url);
    await member.post(`/api/workspaces/${workspaceId}/members`).send({ email: someone.email }).expect(403);
  });

  it('protects the owner and the last admin', async () => {
    const { admin, workspaceId } = team;
    const demote = await admin.patch(`/api/workspaces/${workspaceId}/members/${admin.id}`).send({ role: 'MEMBER' }).expect(409);
    assert.equal(demote.body.error.code, 'OWNER_IMMUTABLE');
    const remove = await admin.delete(`/api/workspaces/${workspaceId}/members/${admin.id}`).expect(409);
    assert.equal(remove.body.error.code, 'OWNER_IMMUTABLE');
  });

  it('applies role changes immediately, despite the membership cache', async () => {
    const { admin, workspaceId } = team;
    const temp = await registerUser(server.url);
    await admin.post(`/api/workspaces/${workspaceId}/members`).send({ email: temp.email }).expect(201);

    // Warm the membership cache as MEMBER, then promote.
    await temp.post(`/api/workspaces/${workspaceId}/boards`).send({ name: 'Too early' }).expect(403);
    await admin.patch(`/api/workspaces/${workspaceId}/members/${temp.id}`).send({ role: 'ADMIN' }).expect(200);
    await temp.post(`/api/workspaces/${workspaceId}/boards`).send({ name: 'Now allowed' }).expect(201);
  });

  it('cuts off access as soon as a member is removed, and unassigns their tasks', async () => {
    const { admin, workspaceId, boardId } = team;
    const leaver = await registerUser(server.url);
    await admin.post(`/api/workspaces/${workspaceId}/members`).send({ email: leaver.email }).expect(201);
    const task = await createTask(admin, boardId, { title: 'Assigned', assigneeId: leaver.id });
    await leaver.get(`/api/boards/${boardId}`).expect(200); // warms the cache

    await admin.delete(`/api/workspaces/${workspaceId}/members/${leaver.id}`).expect(204);

    await leaver.get(`/api/boards/${boardId}`).expect(404);
    const after = await admin.get(`/api/tasks/${task._id}`).expect(200);
    assert.equal(after.body.task.assigneeId, null);
    assert.ok(after.body.task.version > task.version, 'unassigning must bump the version');
  });

  it('refuses to assign a task to someone outside the workspace', async () => {
    const { admin, outsider, boardId } = team;
    const res = await admin.post('/api/tasks').send({ boardId, title: 'X', assigneeId: outsider.id }).expect(400);
    assert.equal(res.body.error.code, 'INVALID_ASSIGNEE');
  });
});
