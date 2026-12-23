import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createApp } from '../app.js';
import {
  computeNextPredictionWindow,
  getLeaderboardForMatch,
  isOverLockedByBall,
  runsToBucket,
  scoreCompletedOver,
  scorePredictionBucket,
  type LeaderboardEntry,
} from '../match/predictions.js';
import { MatchSimulator } from '../match/simulator.js';
import { MatchWsHub } from '../ws/hub.js';
import { createTestConfig, createTestDb } from './testDb.js';

async function signupUser(app: ReturnType<typeof createApp>, name: string, email: string) {
  const res = await request(app).post('/api/auth/signup').send({
    name,
    email,
    password: 'strong-password-123',
  });
  expect(res.status).toBe(201);
  return { token: res.body.token as string, userId: res.body.user.id as string };
}

describe('predictions engine (pure functions)', () => {
  it('maps runs to buckets and awards 10 / 3 / 0 points correctly', () => {
    expect(runsToBucket(0)).toBe('0-5');
    expect(runsToBucket(5)).toBe('0-5');
    expect(runsToBucket(6)).toBe('6-10');
    expect(runsToBucket(10)).toBe('6-10');
    expect(runsToBucket(11)).toBe('11+');
    expect(runsToBucket(24)).toBe('11+');

    expect(scorePredictionBucket('0-5', 4)).toEqual({ points: 10, actualBucket: '0-5' });
    expect(scorePredictionBucket('6-10', 8)).toEqual({ points: 10, actualBucket: '6-10' });
    expect(scorePredictionBucket('11+', 15)).toEqual({ points: 10, actualBucket: '11+' });

    // Adjacent buckets -> 3 points
    expect(scorePredictionBucket('0-5', 7).points).toBe(3);
    expect(scorePredictionBucket('6-10', 2).points).toBe(3);
    expect(scorePredictionBucket('6-10', 14).points).toBe(3);
    expect(scorePredictionBucket('11+', 9).points).toBe(3);

    // Opposite buckets -> 0 points
    expect(scorePredictionBucket('0-5', 11).points).toBe(0);
    expect(scorePredictionBucket('11+', 5).points).toBe(0);
  });

  it('computes next over across overs, innings transitions, and loop rollover', () => {
    expect(computeNextPredictionWindow(null, 3)).toEqual({
      loop: 1,
      innings: 1,
      over: 0,
      oversPerInnings: 3,
    });
    expect(computeNextPredictionWindow({ loop: 1, innings: 1, over: 0 }, 3)).toMatchObject({
      loop: 1,
      innings: 1,
      over: 1,
    });
    expect(computeNextPredictionWindow({ loop: 1, innings: 1, over: 2 }, 3)).toMatchObject({
      loop: 1,
      innings: 2,
      over: 0,
    });
    expect(computeNextPredictionWindow({ loop: 1, innings: 2, over: 1 }, 3)).toMatchObject({
      loop: 1,
      innings: 2,
      over: 2,
    });
    expect(computeNextPredictionWindow({ loop: 1, innings: 2, over: 2 }, 3)).toMatchObject({
      loop: 2,
      innings: 1,
      over: 0,
    });

    expect(isOverLockedByBall({ innings: 1, over: 1 }, 1, 0)).toBe(true);
    expect(isOverLockedByBall({ innings: 1, over: 1 }, 1, 1)).toBe(true);
    expect(isOverLockedByBall({ innings: 1, over: 1 }, 1, 2)).toBe(false);
    expect(isOverLockedByBall({ innings: 2, over: 0 }, 1, 2)).toBe(true);
  });
});

describe('predictions API, locking, idempotent scoring, and leaderboard', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  async function setupStack() {
    const ctx = await createTestDb();
    const config = createTestConfig();
    let wsHub: MatchWsHub;

    const simulator = new MatchSimulator({
      db: ctx.db,
      tickIntervalMs: 60_000,
      onBall: (ball) => wsHub.broadcastBall(ball),
      onOverScored: async (matchId) => {
        const lb = await getLeaderboardForMatch(ctx.db, matchId);
        wsHub.broadcastLeaderboard(matchId, lb);
      },
    });

    wsHub = new MatchWsHub({ db: ctx.db });
    const app = createApp({ config, db: ctx.db, simulator });
    const server = http.createServer(app);
    wsHub.attach(server);

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;

    cleanups.push(async () => {
      simulator.stopAll();
      await wsHub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await ctx.close();
    });

    return { ctx, app, simulator, wsHub, port };
  }

  it(
    'enforces auth, validates inputs, prevents duplicates, locks on first delivery, and scores idempotently with ties',
    async () => {
    const { ctx, app, simulator, port } = await setupStack();

    // Watching leaderboard works without login; posting prediction requires auth (401)
    expect((await request(app).get('/api/matches/demo/leaderboard')).status).toBe(200);
    expect(
      (await request(app).post('/api/matches/demo/predictions').send({ innings: 1, over: 0, bucket: '6-10' })).status,
    ).toBe(401);
    expect((await request(app).get('/api/matches/demo/predictions')).status).toBe(401);

    // SQL-injection style matchId fails safely with 404
    expect((await request(app).get("/api/matches/demo' OR '1'='1/leaderboard")).status).toBe(404);

    const alice = await signupUser(app, 'Alice', 'alice@example.com');
    const bob = await signupUser(app, 'Bob', 'bob@example.com');
    const cara = await signupUser(app, 'Cara', 'cara@example.com');

    // Invalid bucket / far-future over rejected with 400
    expect(
      (
        await request(app)
          .post('/api/matches/demo/predictions')
          .set('Authorization', `Bearer ${alice.token}`)
          .send({ innings: 1, over: 0, bucket: '99+' })
      ).status,
    ).toBe(400);
    expect(
      (
        await request(app)
          .post('/api/matches/demo/predictions')
          .set('Authorization', `Bearer ${alice.token}`)
          .send({ innings: 1, over: 2, bucket: '6-10' })
      ).status,
    ).toBe(400);

    // Scripted demo match Innings 1 Over 0 has runs: 1 + 4 + 1(WD) + 0 + (1+1 NB) + W(0) + 2 + 0 = 10 runs -> bucket '6-10'!
    // Alice & Bob predict '6-10' (exact -> 10 pts, tie at rank #1)
    // Cara predicts '0-5' (adjacent -> 3 pts, rank #3)
    const aPred = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ innings: 1, over: 0, bucket: '6-10' });
    expect(aPred.status).toBe(201);
    expect(aPred.body.prediction.status).toBe('open');
    expect(aPred.body.prediction.loop).toBe(1);

    // Duplicate prediction rejected with 409 (DB unique constraint)
    const dup = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ innings: 1, over: 0, bucket: '11+' });
    expect(dup.status).toBe(409);

    expect(
      (
        await request(app)
          .post('/api/matches/demo/predictions')
          .set('Authorization', `Bearer ${bob.token}`)
          .send({ innings: 1, over: 0, bucket: '6-10' })
      ).status,
    ).toBe(201);

    expect(
      (
        await request(app)
          .post('/api/matches/demo/predictions')
          .set('Authorization', `Bearer ${cara.token}`)
          .send({ innings: 1, over: 0, bucket: '0-5' })
      ).status,
    ).toBe(201);

    // Connect WebSocket watcher (no login!) to verify live leaderboard broadcast when Over 1 finishes
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
    const leaderboardBroadcastPromise = new Promise<LeaderboardEntry[]>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for leaderboard broadcast')), 4000);
      ws.on('message', (data) => {
        const msg = JSON.parse(String(data)) as { type?: string; leaderboard?: LeaderboardEntry[] };
        if (msg.type === 'leaderboard' && Array.isArray(msg.leaderboard)) {
          clearTimeout(timer);
          resolve(msg.leaderboard);
        }
      });
    });

    // Bowl first ball of Over 1 -> Over 0 is now LOCKED
    await simulator.step('demo');

    const dave = await signupUser(app, 'Dave', 'dave@example.com');
    const lockedRes = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${dave.token}`)
      .send({ innings: 1, over: 0, bucket: '6-10' });
    expect(lockedRes.status).toBe(409);
    expect(lockedRes.body.code).toBe('OVER_LOCKED');

    // Alice's prediction now shows status = 'locked'
    const midPreds = await request(app)
      .get('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${alice.token}`);
    expect(midPreds.body.predictions[0].status).toBe('locked');

    // Bowl remaining 7 deliveries of Over 1 (total 8 deliveries: 6 legal + 1 wide + 1 noball)
    for (let i = 0; i < 7; i++) {
      await simulator.step('demo');
    }

    const broadcasted = await leaderboardBroadcastPromise;
    ws.close();

    expect(broadcasted.map((e) => ({ name: e.name, rank: e.rank, totalPoints: e.totalPoints }))).toEqual([
      { name: 'Alice', rank: 1, totalPoints: 10 },
      { name: 'Bob', rank: 1, totalPoints: 10 },
      { name: 'Cara', rank: 3, totalPoints: 3 },
    ]);

    // Verify exact total runs (including WD + NB extras = 10) and status = 'scored'
    const scoredPreds = await request(app)
      .get('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${alice.token}`);
    expect(scoredPreds.body.totalPoints).toBe(10);
    expect(scoredPreds.body.predictions[0]).toMatchObject({
      status: 'scored',
      actualRuns: 10,
      points: 10,
    });

    // Idempotency: re-running scoreCompletedOver awards 0 additional rows and keeps points identical
    const rerun = await scoreCompletedOver(ctx.db, 'demo', 1, 1, 0);
    expect(rerun.scoredCount).toBe(0);

    const lbRes = await request(app).get('/api/matches/demo/leaderboard');
    expect(lbRes.status).toBe(200);
    expect(lbRes.body.leaderboard).toEqual(broadcasted);
  }, 15_000);

  it('handles Over 3 -> Innings 2 Over 1 transition and Loop 1 -> Loop 2 rollover', async () => {
    const { app, simulator } = await setupStack();
    const fan = await signupUser(app, 'Fan', 'fan@example.com');

    // Advance simulator through Innings 1 Over 0 (8 balls) + Over 1 (6 balls) + first ball of Over 2 (1 ball) = 15 balls
    for (let i = 0; i < 15; i++) {
      await simulator.step('demo');
    }

    // Next open over should now be Innings 2, Over 0 (display Over 1)
    const winRes = await request(app)
      .get('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`);
    expect(winRes.body.nextOver).toMatchObject({ loop: 1, innings: 2, over: 0 });

    const inn2Pred = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings: 2, over: 0, bucket: '6-10' });
    expect(inn2Pred.status).toBe(201);

    // Advance to final over of Innings 2 (total 21 inn1 + 14 inn2 + 1 ball of over 2 = 36 balls)
    for (let i = 0; i < 21; i++) {
      await simulator.step('demo');
    }

    // Locked over in loop 1 returns 409 OVER_LOCKED
    const lockedLast = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings: 2, over: 2, bucket: '11+' });
    expect(lockedLast.status).toBe(409);
    expect(lockedLast.body.code).toBe('OVER_LOCKED');

    // Next open over rolls cleanly to Loop 2, Innings 1, Over 0
    const nextLoopPred = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${fan.token}`)
      .send({ innings: 1, over: 0, bucket: '11+' });
    expect(nextLoopPred.status).toBe(201);
    expect(nextLoopPred.body.prediction.loop).toBe(2);
  });
});
