const { describe, it, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const {
  startTestServer,
  stopTestServer,
  createTeam,
  createTask,
  registerUser,
  connectSocket,
  emitAck,
  waitForEvent,
  expectNoEvent,
  sleep,
} = require('./helpers');
const { getRedis, keys } = require('../src/config/redis');

describe('real-time sync over Socket.io', () => {
  let server;
  let team;
  const open = [];
  const connect = async (user) => {
    const socket = await connectSocket(server.url, user.token);
    open.push(socket);
    return socket;
  };

  before(async () => {
    server = await startTestServer();
    team = await createTeam(server.url);
  });
  afterEach(async () => {
    open.splice(0).forEach((s) => s.close());
    await sleep(100); // let disconnect handlers release presence
  });
  after(async () => {
    await stopTestServer(server);
  });

  it('rejects unauthenticated sockets', async () => {
    await assert.rejects(connectSocket(server.url, undefined), (err) => err.data && err.data.code === 'AUTH_REQUIRED');
    await assert.rejects(connectSocket(server.url, 'garbage'), (err) => err.data && err.data.code === 'TOKEN_INVALID');
  });

  it('only lets workspace members join a board room', async () => {
    const outsiderSocket = await connect(team.outsider);
    const res = await emitAck(outsiderSocket, 'board:join', { boardId: team.boardId });
    assert.equal(res.ok, false);
    assert.equal(res.error.code, 'BOARD_NOT_FOUND');
  });

  it('broadcasts presence when teammates join and leave', async () => {
    const aliceSocket = await connect(team.admin);
    const joinA = await emitAck(aliceSocket, 'board:join', { boardId: team.boardId });
    assert.equal(joinA.ok, true);
    assert.deepEqual(joinA.users.map((u) => u.name), ['Alice Admin']);

    const bobSocket = await connect(team.member);
    const seen = waitForEvent(aliceSocket, 'presence:update', (p) => p.users.length === 2);
    await emitAck(bobSocket, 'board:join', { boardId: team.boardId });
    const update = await seen;
    assert.deepEqual(update.users.map((u) => u.name).sort(), ['Alice Admin', 'Bob Member']);

    const left = waitForEvent(aliceSocket, 'presence:update', (p) => p.users.length === 1);
    bobSocket.close();
    await left;
  });

  it('keeps a user present while any of their tabs is open', async () => {
    const watcher = await connect(team.admin);
    await emitAck(watcher, 'board:join', { boardId: team.boardId });
    const tab1 = await connect(team.member);
    const tab2 = await connect(team.member);
    await emitAck(tab1, 'board:join', { boardId: team.boardId });
    await emitAck(tab2, 'board:join', { boardId: team.boardId });

    const updates = [];
    watcher.on('presence:update', (p) => updates.push(p.users.length));
    tab1.close();
    await sleep(300);
    assert.ok(updates.every((n) => n === 2), `Bob must stay present after closing one tab (saw ${updates})`);

    const gone = waitForEvent(watcher, 'presence:update', (p) => p.users.length === 1);
    tab2.close();
    await gone;
  });

  it('removes ghost users left behind by a crashed server', async () => {
    const watcher = await connect(team.admin);
    await emitAck(watcher, 'board:join', { boardId: team.boardId });

    // Simulate a node that died mid-session: it left a lease behind and never cleaned up.
    const ghostId = '000000000000000000000abc';
    await getRedis().hset(keys.presenceProfiles(), ghostId, JSON.stringify({ _id: ghostId, name: 'Ghost', avatarColor: '#000000' }));
    await getRedis().zadd(keys.presence(team.boardId), Date.now() + 300, `${ghostId}|dead-socket`);

    const listed = await emitAck(watcher, 'board:join', { boardId: team.boardId });
    assert.ok(listed.users.some((u) => u.name === 'Ghost'), 'ghost is visible while its lease is valid');

    // Lease expires (300 ms) and the next heartbeat (every 500 ms in tests) prunes and broadcasts.
    const cleaned = await waitForEvent(watcher, 'presence:update', (p) => !p.users.some((u) => u.name === 'Ghost'), 4000);
    assert.deepEqual(cleaned.users.map((u) => u.name), ['Alice Admin']);
  });

  it('keeps live users present across heartbeats', async () => {
    const socket = await connect(team.admin);
    await emitAck(socket, 'board:join', { boardId: team.boardId });
    await sleep(2500); // longer than the 1.5 s test lease: only heartbeats keep it alive
    const again = await emitAck(socket, 'board:join', { boardId: team.boardId });
    assert.deepEqual(again.users.map((u) => u.name), ['Alice Admin']);
  });

  it('delivers task events to teammates but not back to the sender', async () => {
    const aliceSocket = await connect(team.admin);
    const bobSocket = await connect(team.member);
    await emitAck(aliceSocket, 'board:join', { boardId: team.boardId });
    await emitAck(bobSocket, 'board:join', { boardId: team.boardId });

    const bobSees = waitForEvent(bobSocket, 'task:created', (p) => p.task.title === 'Broadcast me');
    const aliceSilent = expectNoEvent(aliceSocket, 'task:created');
    await team.admin
      .post('/api/tasks')
      .set('X-Socket-Id', aliceSocket.id)
      .send({ boardId: team.boardId, title: 'Broadcast me' })
      .expect(201);

    const event = await bobSees;
    assert.equal(event.actor.name, 'Alice Admin');
    assert.equal(event.boardId, team.boardId);
    await aliceSilent;
  });

  it('moves a task over the socket with an ack and a broadcast', async () => {
    const task = await createTask(team.admin, team.boardId, { title: 'Socket move' });
    const aliceSocket = await connect(team.admin);
    const bobSocket = await connect(team.member);
    await emitAck(aliceSocket, 'board:join', { boardId: team.boardId });
    await emitAck(bobSocket, 'board:join', { boardId: team.boardId });

    const bobSees = waitForEvent(bobSocket, 'task:moved', (p) => p.task._id === task._id);
    const ack = await emitAck(aliceSocket, 'task:move', { taskId: task._id, status: 'IN_PROGRESS', version: task.version, moveId: 'm-1' });
    assert.equal(ack.ok, true);
    assert.equal(ack.task.status, 'IN_PROGRESS');

    const event = await bobSees;
    assert.equal(event.fromStatus, 'BACKLOG');
    assert.equal(event.meta.moveId, 'm-1');

    const stale = await emitAck(aliceSocket, 'task:move', { taskId: task._id, status: 'DONE', version: task.version });
    assert.equal(stale.ok, false);
    assert.equal(stale.error.code, 'VERSION_CONFLICT');
  });

  it('throttles a client that floods move events', async () => {
    const task = await createTask(team.admin, team.boardId, { title: 'Flood' });
    const socket = await connect(team.admin);
    const replies = await Promise.all(
      Array.from({ length: 45 }, () => emitAck(socket, 'task:move', { taskId: task._id, status: 'DONE', version: 0 }))
    );
    assert.ok(replies.some((r) => r.error && r.error.code === 'RATE_LIMITED'));
  });

  it('kicks a removed member out of the board room immediately', async () => {
    const temp = await registerUser(server.url, { name: 'Tina Temp' });
    await team.admin.post(`/api/workspaces/${team.workspaceId}/members`).send({ email: temp.email }).expect(201);
    const tempSocket = await connect(temp);
    await emitAck(tempSocket, 'board:join', { boardId: team.boardId });

    const revoked = waitForEvent(tempSocket, 'board:access-revoked', (p) => p.boardId === team.boardId);
    const removedEvent = waitForEvent(tempSocket, 'workspace:removed');
    await team.admin.delete(`/api/workspaces/${team.workspaceId}/members/${temp.id}`).expect(204);
    await revoked;
    await removedEvent;

    // No further board traffic reaches them.
    const silent = expectNoEvent(tempSocket, 'task:created');
    await createTask(team.admin, team.boardId, { title: 'Private now' });
    await silent;
  });

  it('notifies everyone on the board when it is deleted', async () => {
    const board = await team.admin.post(`/api/workspaces/${team.workspaceId}/boards`).send({ name: 'Short-lived' }).expect(201);
    const boardId = board.body.board._id;
    const bobSocket = await connect(team.member);
    await emitAck(bobSocket, 'board:join', { boardId });

    const deleted = waitForEvent(bobSocket, 'board:deleted', (p) => p.boardId === boardId);
    await team.admin.delete(`/api/boards/${boardId}`).expect(204);
    const event = await deleted;
    assert.equal(event.reason, 'BOARD_DELETED');
    assert.equal(await getRedis().exists(keys.presence(boardId)), 0);
  });

  it('extends a live socket session with auth:refresh', async () => {
    const socket = await connect(team.admin);
    const res = await emitAck(socket, 'auth:refresh', { token: team.admin.token });
    assert.equal(res.ok, true);
    const wrongUser = await emitAck(socket, 'auth:refresh', { token: team.member.token });
    assert.equal(wrongUser.ok, false);
  });
});
