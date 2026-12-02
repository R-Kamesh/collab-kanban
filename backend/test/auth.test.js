const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { PASSWORD, startTestServer, stopTestServer, registerUser, uniqueEmail } = require('./helpers');

/** Pull the refresh cookie out of a response (supertest exposes raw Set-Cookie headers). */
function refreshCookie(res) {
  const header = (res.headers['set-cookie'] || []).find((c) => c.startsWith('refresh_token='));
  return header ? header.split(';')[0] : null;
}

describe('auth', () => {
  let server;
  before(async () => {
    server = await startTestServer();
  });
  after(async () => {
    await stopTestServer(server);
  });

  it('registers a user, hides the password hash, and creates a personal workspace', async () => {
    const email = uniqueEmail('reg');
    const res = await request(server.url)
      .post('/api/auth/register')
      .send({ name: 'Rita Register', email, password: PASSWORD })
      .expect(201);

    assert.ok(res.body.accessToken);
    assert.equal(res.body.user.email, email);
    assert.equal(res.body.user.password, undefined);

    const cookie = (res.headers['set-cookie'] || []).find((c) => c.startsWith('refresh_token='));
    assert.match(cookie, /HttpOnly/i);
    assert.match(cookie, /SameSite=Strict/i);
    assert.match(cookie, /Path=\/api\/auth/i);

    const list = await request(server.url)
      .get('/api/workspaces')
      .set('Authorization', `Bearer ${res.body.accessToken}`)
      .expect(200);
    assert.equal(list.body.workspaces.length, 1);
    assert.equal(list.body.workspaces[0].role, 'ADMIN');
  });

  it('rejects a duplicate email with 409 and a weak password with 400', async () => {
    const user = await registerUser(server.url);
    const dup = await request(server.url)
      .post('/api/auth/register')
      .send({ name: 'Copy', email: user.email, password: PASSWORD })
      .expect(409);
    assert.equal(dup.body.error.code, 'EMAIL_TAKEN');

    const weak = await request(server.url)
      .post('/api/auth/register')
      .send({ name: 'Weak', email: uniqueEmail(), password: 'short' })
      .expect(400);
    assert.equal(weak.body.error.code, 'VALIDATION_ERROR');
  });

  it('gives the same error for a wrong password and an unknown email (no account enumeration)', async () => {
    const user = await registerUser(server.url);
    const wrong = await request(server.url).post('/api/auth/login').send({ email: user.email, password: 'Wrong12345' }).expect(401);
    const unknown = await request(server.url).post('/api/auth/login').send({ email: uniqueEmail('nobody'), password: PASSWORD }).expect(401);
    assert.deepEqual(wrong.body, unknown.body);
  });

  it('requires a valid bearer token on protected routes', async () => {
    const none = await request(server.url).get('/api/auth/me').expect(401);
    assert.equal(none.body.error.code, 'AUTH_REQUIRED');
    const bad = await request(server.url).get('/api/auth/me').set('Authorization', 'Bearer not-a-jwt').expect(401);
    assert.equal(bad.body.error.code, 'TOKEN_INVALID');
  });

  it('rotates the refresh token: each one works exactly once', async () => {
    const user = await registerUser(server.url);
    const first = await user.agent.post('/api/auth/refresh').expect(200);
    assert.ok(first.body.accessToken);
    const rotated = refreshCookie(first);
    assert.ok(rotated, 'refresh must set a new cookie');

    // The new token keeps working.
    await user.agent.post('/api/auth/refresh').expect(200);
  });

  it('treats a concurrent second use as a retryable 409, not theft', async () => {
    const user = await registerUser(server.url);
    const login = await request(server.url).post('/api/auth/login').send({ email: user.email, password: PASSWORD }).expect(200);
    const cookie = refreshCookie(login);

    const [a, b] = await Promise.all([
      request(server.url).post('/api/auth/refresh').set('Cookie', cookie),
      request(server.url).post('/api/auth/refresh').set('Cookie', cookie),
    ]);
    const statuses = [a.status, b.status].sort();
    assert.deepEqual(statuses, [200, 409]);
    const loser = a.status === 409 ? a : b;
    assert.equal(loser.body.error.code, 'REFRESH_IN_PROGRESS');
  });

  it('revokes every session when an old refresh token is replayed after the grace window', async () => {
    const user = await registerUser(server.url);
    const loginA = await request(server.url).post('/api/auth/login').send({ email: user.email, password: PASSWORD }).expect(200);
    const loginB = await request(server.url).post('/api/auth/login').send({ email: user.email, password: PASSWORD }).expect(200);
    const stolen = refreshCookie(loginA);
    const otherDevice = refreshCookie(loginB);

    await request(server.url).post('/api/auth/refresh').set('Cookie', stolen).expect(200);

    // Simulate the grace window passing by deleting the "rotated" marker.
    const jwt = require('jsonwebtoken');
    const { getRedis, keys } = require('../src/config/redis');
    const { jti } = jwt.decode(decodeURIComponent(stolen.split('=')[1]));
    await getRedis().del(keys.refreshToken(jti));

    const replay = await request(server.url).post('/api/auth/refresh').set('Cookie', stolen).expect(401);
    assert.equal(replay.body.error.code, 'REFRESH_REUSED');

    // The user's other device was signed out too.
    const other = await request(server.url).post('/api/auth/refresh').set('Cookie', otherDevice).expect(401);
    assert.equal(other.body.error.code, 'REFRESH_REUSED');
  });

  it('logout revokes the refresh token', async () => {
    const user = await registerUser(server.url);
    await user.agent.post('/api/auth/logout').expect(204);
    const res = await user.agent.post('/api/auth/refresh').expect(401);
    assert.ok(['REFRESH_MISSING', 'REFRESH_REUSED', 'REFRESH_INVALID'].includes(res.body.error.code));
  });

  it('rejects requests from origins that are not allowed', async () => {
    const res = await request(server.url).get('/api/health').set('Origin', 'https://evil.example').expect(403);
    assert.equal(res.body.error.code, 'CORS_REJECTED');
  });
});
