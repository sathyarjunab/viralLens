import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { ORIGIN, adminQuery, buildTestApp, resetDb, signedInAgent } from './helpers.js';

const app = buildTestApp();

describe('auth', () => {
  beforeEach(resetDb);

  it('signs up, sets an httpOnly session cookie and returns the user', async () => {
    const res = await request(app)
      .post('/api/auth/signup')
      .set('origin', ORIGIN)
      .send({ email: '  Alice@Example.COM ', password: 'a-long-test-password' })
      .expect(201);

    expect(res.body.user.email).toBe('alice@example.com');
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/dc_session=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
  });

  it('stores only a hash of the session token and an argon2id password hash', async () => {
    const res = await request(app)
      .post('/api/auth/signup')
      .set('origin', ORIGIN)
      .send({ email: 'bob@example.com', password: 'a-long-test-password' });
    const token = /dc_session=([^;]+)/.exec(String(res.headers['set-cookie']))![1]!;

    const [session] = await adminQuery<{ id: string }>('select id from sessions');
    expect(session!.id).not.toBe(token);
    const [user] = await adminQuery<{ password_hash: string }>('select password_hash from users');
    expect(user!.password_hash).toMatch(/^\$argon2id\$/);
  });

  it('rejects duplicate emails case-insensitively', async () => {
    await signedInAgent(app, 'carol@example.com');
    const res = await request(app)
      .post('/api/auth/signup')
      .set('origin', ORIGIN)
      .send({ email: 'CAROL@example.com', password: 'a-long-test-password' })
      .expect(409);
    expect(res.body.error.code).toBe('email_taken');
  });

  it('validates input with field errors', async () => {
    const res = await request(app)
      .post('/api/auth/signup')
      .set('origin', ORIGIN)
      .send({ email: 'not-an-email', password: 'short' })
      .expect(422);
    expect(res.body.error.details.email).toBeDefined();
    expect(res.body.error.details.password).toBeDefined();
  });

  it('logs in with the right password and gives one generic error otherwise', async () => {
    await signedInAgent(app, 'dan@example.com');
    await request(app)
      .post('/api/auth/login')
      .set('origin', ORIGIN)
      .send({ email: 'dan@example.com', password: 'a-long-test-password' })
      .expect(200);

    const wrongPw = await request(app)
      .post('/api/auth/login')
      .set('origin', ORIGIN)
      .send({ email: 'dan@example.com', password: 'nope-nope-nope' })
      .expect(401);
    const noUser = await request(app)
      .post('/api/auth/login')
      .set('origin', ORIGIN)
      .send({ email: 'ghost@example.com', password: 'nope-nope-nope' })
      .expect(401);
    expect(wrongPw.body.error.message).toBe(noUser.body.error.message);
  });

  it('logout revokes the session server-side', async () => {
    const { agent } = await signedInAgent(app);
    await agent.get('/api/auth/me').expect(200);
    await agent.post('/api/auth/logout').set('origin', ORIGIN).expect(204);
    await agent.get('/api/auth/me').expect(401);
    expect(await adminQuery('select * from sessions')).toHaveLength(0);
  });

  it('blocks state-changing requests from other origins (CSRF)', async () => {
    await request(app)
      .post('/api/auth/login')
      .set('origin', 'https://evil.example')
      .send({ email: 'a@b.co', password: 'whatever-long' })
      .expect(403);
  });

  it('requires a session for /me', async () => {
    await request(app).get('/api/auth/me').expect(401);
    await request(app)
      .get('/api/auth/me')
      .set('cookie', 'dc_session=forged-token-value-xxxxxxxxxxxx')
      .expect(401);
  });
});
