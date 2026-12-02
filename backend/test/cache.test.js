const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { startTestServer, stopTestServer, createTeam, createTask } = require('./helpers');
const { getRedis, keys, readBoardCache, writeBoardCacheIfFresh, invalidateBoardCache } = require('../src/config/redis');

describe('Redis cache-aside for boards', () => {
  let server;
  let team;
  before(async () => {
    server = await startTestServer();
    team = await createTeam(server.url);
  });
  after(async () => {
    await stopTestServer(server);
  });

  it('misses first, then hits, with telemetry headers', async () => {
    const { admin, boardId } = team;
    await getRedis().del(keys.board(boardId));
    const first = await admin.get(`/api/boards/${boardId}`).expect(200);
    assert.equal(first.headers['x-cache'], 'MISS');
    assert.ok(Number(first.headers['x-response-time-ms']) >= 0);

    const second = await admin.get(`/api/boards/${boardId}`).expect(200);
    assert.equal(second.headers['x-cache'], 'HIT');
    assert.deepEqual(second.body, first.body, 'a HIT must return the same payload');
  });

  it('?nocache=true bypasses Redis completely', async () => {
    const { admin, boardId } = team;
    await getRedis().del(keys.board(boardId));
    const res = await admin.get(`/api/boards/${boardId}?nocache=true`).expect(200);
    assert.equal(res.headers['x-cache'], 'MISS');
    assert.equal(await getRedis().exists(keys.board(boardId)), 0, 'a bypassed read must not fill the cache');
  });

  it('invalidates on every write, so readers never see stale data', async () => {
    const { admin, member, boardId } = team;
    await admin.get(`/api/boards/${boardId}`); // fill
    const task = await createTask(member, boardId, { title: 'Fresh' });

    const afterCreate = await admin.get(`/api/boards/${boardId}`).expect(200);
    assert.equal(afterCreate.headers['x-cache'], 'MISS');
    assert.ok(afterCreate.body.tasks.some((t) => t._id === task._id));

    await admin.get(`/api/boards/${boardId}`).expect(200); // fill again
    await member.patch(`/api/tasks/${task._id}/move`).send({ status: 'DONE', version: task.version }).expect(200);
    const afterMove = await admin.get(`/api/boards/${boardId}`).expect(200);
    assert.equal(afterMove.body.tasks.find((t) => t._id === task._id).status, 'DONE');

    await member.post(`/api/tasks/${task._id}/comments`).send({ body: 'hi' }).expect(201);
    const afterComment = await admin.get(`/api/boards/${boardId}`).expect(200);
    assert.equal(afterComment.body.tasks.find((t) => t._id === task._id).commentCount, 1);
  });

  it('never caches a payload that was built before a concurrent write (generation check)', async () => {
    const { boardId } = team;
    // A slow reader starts: it reads the generation, then (slowly) builds from MongoDB.
    const { generation } = await readBoardCache(boardId);
    // Meanwhile a writer invalidates.
    await invalidateBoardCache(boardId);
    // The slow reader now tries to cache what it built from the old data.
    const stored = await writeBoardCacheIfFresh(boardId, generation, '{"stale":true}');
    assert.equal(stored, false);
    assert.equal(await getRedis().get(keys.board(boardId)), null);

    // A reader that started after the write may fill.
    const fresh = await readBoardCache(boardId);
    assert.equal(await writeBoardCacheIfFresh(boardId, fresh.generation, '{"fresh":true}'), true);
    await invalidateBoardCache(boardId);
  });

  it('refreshes the cached member list when membership changes', async () => {
    const { admin, workspaceId, boardId } = team;
    const before = await admin.get(`/api/boards/${boardId}`).expect(200);
    const { registerUser } = require('./helpers');
    const newcomer = await registerUser(server.url, { name: 'Nina New' });
    await admin.post(`/api/workspaces/${workspaceId}/members`).send({ email: newcomer.email }).expect(201);

    const after = await admin.get(`/api/boards/${boardId}`).expect(200);
    assert.equal(after.headers['x-cache'], 'MISS');
    assert.equal(after.body.members.length, before.body.members.length + 1);
  });
});
