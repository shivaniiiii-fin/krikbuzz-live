import jwt from 'jsonwebtoken';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { MatchSimulator } from '../match/simulator.js';
import { seedAdmin } from '../seedAdmin.js';
import { createTestConfig, createTestDb, type TestDbContext } from './testDb.js';

describe('auth and roles', () => {
  let ctx: TestDbContext;
  const config = createTestConfig({
    loginRateLimitMax: 3,
    loginRateLimitWindowMs: 60_000,
  });

  beforeAll(async () => {
    ctx = await createTestDb();
  });

  afterAll(async () => {
    await ctx.close();
  });

  it('signs up a fan user, hashes password with bcrypt, and ignores role=admin in body', async () => {
    const app = createApp({ config, db: ctx.db });
    const res = await request(app).post('/api/auth/signup').send({
      email: 'Fan@Example.com',
      password: 'strong-password-123',
      name: 'Cricket Fan',
      role: 'admin',
    });

    expect(res.status).toBe(201);
    expect(typeof res.body.token).toBe('string');
    expect(res.body.user).toMatchObject({
      email: 'fan@example.com',
      name: 'Cricket Fan',
      role: 'fan',
    });
    expect(res.body.user.password_hash).toBeUndefined();

    const stored = await ctx.db.query<{ password_hash: string; role: string }>(
      `SELECT password_hash, role FROM users WHERE email = 'fan@example.com'`,
    );
    expect(stored.rows[0].role).toBe('fan');
    expect(stored.rows[0].password_hash).not.toBe('strong-password-123');
    expect(stored.rows[0].password_hash).toMatch(/^\$2[aby]\$/);
  });

  it('rejects duplicate signup email with 409', async () => {
    const app = createApp({ config, db: ctx.db });
    const res = await request(app).post('/api/auth/signup').send({
      email: 'fan@example.com',
      password: 'another-password-123',
      name: 'Duplicate',
    });

    expect(res.status).toBe(409);
  });

  it('rejects invalid signup input with 400', async () => {
    const app = createApp({ config, db: ctx.db });
    const res = await request(app).post('/api/auth/signup').send({
      email: 'not-an-email',
      password: 'short',
      name: '',
    });

    expect(res.status).toBe(400);
  });

  it('logs in with valid credentials and returns user on GET /api/auth/me', async () => {
    const app = createApp({ config, db: ctx.db });
    const loginRes = await request(app).post('/api/auth/login').send({
      email: 'fan@example.com',
      password: 'strong-password-123',
    });

    expect(loginRes.status).toBe(200);
    expect(typeof loginRes.body.token).toBe('string');
    expect(loginRes.body.user.role).toBe('fan');

    const meRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${loginRes.body.token}`);

    expect(meRes.status).toBe(200);
    expect(meRes.body.user).toMatchObject({
      email: 'fan@example.com',
      name: 'Cricket Fan',
      role: 'fan',
    });
  });

  it('returns 401 for missing, malformed, or expired Bearer token', async () => {
    const app = createApp({ config, db: ctx.db });

    const missingRes = await request(app).get('/api/auth/me');
    expect(missingRes.status).toBe(401);

    const badRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', 'Bearer not-a-real-jwt');
    expect(badRes.status).toBe(401);

    const expiredToken = jwt.sign(
      { id: '123', email: 'fan@example.com', name: 'Fan', role: 'fan' },
      config.jwtSecret,
      { expiresIn: -10 },
    );
    const expiredRes = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${expiredToken}`);
    expect(expiredRes.status).toBe(401);
  });

  it('returns 401 on wrong password and 429 after exceeding login rate limit', async () => {
    const app = createApp({ config, db: ctx.db });
    const payload = { email: 'ratelimit@example.com', password: 'wrong-password' };

    expect((await request(app).post('/api/auth/login').send(payload)).status).toBe(401);
    expect((await request(app).post('/api/auth/login').send(payload)).status).toBe(401);
    expect((await request(app).post('/api/auth/login').send(payload)).status).toBe(401);

    const limitedRes = await request(app).post('/api/auth/login').send(payload);
    expect(limitedRes.status).toBe(429);
    expect(limitedRes.headers['retry-after']).toBeDefined();
  });

  it('seeds admin from env vars and enforces admin-only access on POST /api/matches/:id/simulate', async () => {
    const simulator = new MatchSimulator({ db: ctx.db, tickIntervalMs: 60_000 });
    const app = createApp({ config, db: ctx.db, simulator });

    // No token -> 401
    const noTokenRes = await request(app).post('/api/matches/demo/simulate');
    expect(noTokenRes.status).toBe(401);

    // Fan token -> 403
    const fanLogin = await request(app).post('/api/auth/login').send({
      email: 'fan@example.com',
      password: 'strong-password-123',
    });
    const fanRes = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${fanLogin.body.token}`);
    expect(fanRes.status).toBe(403);

    // Seed admin and verify admin passes role check (returns 501 placeholder until Day 2)
    const firstSeed = await seedAdmin(ctx.db, {
      email: 'admin@krikbuzz.test',
      password: 'admin-password-123',
      name: 'Match Admin',
    });
    const secondSeed = await seedAdmin(ctx.db, {
      email: 'admin@krikbuzz.test',
      password: 'admin-password-123',
      name: 'Match Admin',
    });
    expect(firstSeed).toBe(true);
    expect(secondSeed).toBe(false);

    const adminLogin = await request(app).post('/api/auth/login').send({
      email: 'admin@krikbuzz.test',
      password: 'admin-password-123',
    });
    expect(adminLogin.status).toBe(200);
    expect(adminLogin.body.user.role).toBe('admin');

    const adminRes = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminLogin.body.token}`);
    expect(adminRes.status).toBe(200);
    expect(adminRes.body).toMatchObject({
      matchId: 'demo',
      action: 'start',
      running: true,
    });
    simulator.stopAll();
  });
});
