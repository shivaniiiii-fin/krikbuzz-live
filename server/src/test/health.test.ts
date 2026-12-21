import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { runMigrations } from '../migrate.js';
import { createTestConfig, createTestDb, type TestDbContext } from './testDb.js';

describe('health, migrations, and demo match', () => {
  let ctx: TestDbContext;

  beforeAll(async () => {
    ctx = await createTestDb();
  });

  afterAll(async () => {
    await ctx.close();
  });

  it('GET /api/health returns {"status":"ok"}', async () => {
    const app = createApp({ config: createTestConfig(), db: ctx.db });
    const res = await request(app).get('/api/health');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('runs migrations idempotently', async () => {
    const secondRun = await runMigrations(ctx.db);
    expect(secondRun).toEqual([]);
  });

  it('seeds the always-live demo match', async () => {
    const app = createApp({ config: createTestConfig(), db: ctx.db });
    const res = await request(app).get('/api/matches');

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.matches)).toBe(true);
    const demo = res.body.matches.find((m: { id: string }) => m.id === 'demo');
    expect(demo).toBeDefined();
    expect(demo.status).toBe('live');
  });

  it('enforces unique prediction constraint per (user, match, loop, innings, over)', async () => {
    const userRes = await ctx.db.query<{ id: string }>(
      `INSERT INTO users (email, name, password_hash, role)
       VALUES ('pred@example.com', 'Predictor', 'hash', 'fan')
       RETURNING id`,
    );
    const userId = userRes.rows[0].id;

    await ctx.db.query(
      `INSERT INTO predictions (user_id, match_id, loop, innings, over_num, bucket)
       VALUES ($1, 'demo', 1, 1, 2, '6-10')`,
      [userId],
    );

    await expect(
      ctx.db.query(
        `INSERT INTO predictions (user_id, match_id, loop, innings, over_num, bucket)
         VALUES ($1, 'demo', 1, 1, 2, '11+')`,
        [userId],
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });
});
