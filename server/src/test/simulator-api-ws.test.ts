import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createApp } from '../app.js';
import { MatchSimulator } from '../match/simulator.js';
import type { BallDTO, ScriptedDelivery } from '../match/types.js';
import { seedAdmin } from '../seedAdmin.js';
import { MatchWsHub } from '../ws/hub.js';
import { createTestConfig, createTestDb, type TestDbContext } from './testDb.js';

const TINY_SCRIPT: ScriptedDelivery[] = [
  {
    innings: 1,
    deliveryIndex: 0,
    over: 0,
    ballInOver: 1,
    isLegal: true,
    runsOffBat: 4,
    extras: 0,
    extraType: null,
    isWicket: false,
    wicketType: null,
    dismissedBatter: null,
    batter: 'A',
    bowler: 'B',
    nonStriker: 'C',
    commentary: 'Four!',
  },
  {
    innings: 2,
    deliveryIndex: 1,
    over: 0,
    ballInOver: 1,
    isLegal: true,
    runsOffBat: 6,
    extras: 0,
    extraType: null,
    isWicket: false,
    wicketType: null,
    dismissedBatter: null,
    batter: 'D',
    bowler: 'E',
    nonStriker: 'F',
    commentary: 'Six!',
  },
];

function waitForBalls(ws: WebSocket, count: number, timeoutMs = 4000): Promise<BallDTO[]> {
  return new Promise((resolve, reject) => {
    const received: BallDTO[] = [];
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for ${count} balls; got ${received.length}.`));
    }, timeoutMs);

    ws.on('message', (data) => {
      const msg = JSON.parse(String(data)) as BallDTO;
      received.push(msg);
      if (received.length >= count) {
        clearTimeout(timer);
        resolve(received);
      }
    });

    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function waitForClose(ws: WebSocket, timeoutMs = 4000): Promise<{ code: number; reason: string }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Timed out waiting for WebSocket close.'));
    }, timeoutMs);

    ws.once('close', (code, reason) => {
      clearTimeout(timer);
      resolve({ code, reason: reason.toString() });
    });
  });
}

describe('simulator, balls API, and WebSocket replay', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  async function setupStack(options?: {
    script?: ReadonlyArray<ScriptedDelivery>;
    retainedLoops?: number;
    heartbeatIntervalMs?: number;
    beforeReplay?: (matchId: string, since: number) => Promise<void>;
  }) {
    const ctx: TestDbContext = await createTestDb();
    const config = createTestConfig();

    let wsHub: MatchWsHub;
    const simulator = new MatchSimulator({
      db: ctx.db,
      script: options?.script,
      tickIntervalMs: 60_000,
      retainedLoops: options?.retainedLoops ?? 10,
      onBall: (ball) => {
        wsHub.broadcastBall(ball);
      },
    });

    wsHub = new MatchWsHub({
      db: ctx.db,
      heartbeatIntervalMs: options?.heartbeatIntervalMs ?? 30_000,
      beforeReplay: options?.beforeReplay,
    });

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

    return { ctx, config, app, server, wsHub, simulator, port };
  }

  it('saves balls before broadcasting, resumes seq across restarts, and keeps only last N loops', async () => {
    const ctx = await createTestDb();
    cleanups.push(() => ctx.close());

    let persistedBeforeBroadcast = false;
    const simA = new MatchSimulator({
      db: ctx.db,
      script: TINY_SCRIPT,
      retainedLoops: 3,
      onBall: (ball) => {
        // Check synchronously that ball.seq is already positive integer returned by DB.
        if (ball.seq > 0 && ball.type === 'ball') {
          persistedBeforeBroadcast = true;
        }
      },
    });

    const b1 = await simA.step('demo');
    const b2 = await simA.step('demo');
    const b3 = await simA.step('demo');
    expect(persistedBeforeBroadcast).toBe(true);
    expect([b1!.seq, b2!.seq, b3!.seq]).toEqual([1, 2, 3]);
    expect([b1!.loop, b2!.loop, b3!.loop]).toEqual([1, 1, 2]);

    // Verify duplicate start is prevented
    const start1 = await simA.start('demo');
    const start2 = await simA.start('demo');
    expect(start1.started).toBe(true);
    expect(start2.started).toBe(false);
    await simA.stop('demo');

    // Simulate server restart with a brand new MatchSimulator instance on same DB
    const simB = new MatchSimulator({
      db: ctx.db,
      script: TINY_SCRIPT,
      retainedLoops: 3,
    });

    // Step through remaining delivery of loop 2 plus loops 3, 4, 5 (7 more balls -> total 10 balls)
    const afterRestart: BallDTO[] = [];
    for (let i = 0; i < 7; i++) {
      afterRestart.push((await simB.step('demo'))!);
    }

    expect(afterRestart[0].seq).toBe(4);
    expect(afterRestart[0].loop).toBe(2);
    expect(afterRestart[0].deliveryIndex).toBe(1);
    expect(afterRestart[6].seq).toBe(10);
    expect(afterRestart[6].loop).toBe(5);

    // Retention check: with retainedLoops=3 and current loop=5, only loops 3, 4, 5 remain
    const loopsRes = await ctx.db.query<{ loop: number }>(
      `SELECT DISTINCT loop FROM balls WHERE match_id = 'demo' ORDER BY loop ASC`,
    );
    expect(loopsRes.rows.map((r) => Number(r.loop))).toEqual([3, 4, 5]);
  });

  it('GET /api/matches/:id/balls?since=<seq> validates inputs and returns cumulative scores', async () => {
    const { ctx, app, simulator } = await setupStack();
    const config = createTestConfig();

    await simulator.step('demo'); // 1 run (1)
    await simulator.step('demo'); // 4 runs (5)
    await simulator.step('demo'); // wide 1 run (6, still 0.2)

    const allRes = await request(app).get('/api/matches/demo/balls?since=0');
    expect(allRes.status).toBe(200);
    expect(allRes.body.balls).toHaveLength(3);
    expect(allRes.body.balls.map((b: BallDTO) => b.seq)).toEqual([1, 2, 3]);
    expect(allRes.body.scoreboard.innings1.runs).toBe(6);
    expect(allRes.body.scoreboard.innings1.overs).toBe('0.2');

    // Fetching strictly after seq=2 must still include exact cumulative score (6, 0.2)
    const sinceRes = await request(app).get('/api/matches/demo/balls?since=2');
    expect(sinceRes.status).toBe(200);
    expect(sinceRes.body.balls).toHaveLength(1);
    expect(sinceRes.body.balls[0].seq).toBe(3);
    expect(sinceRes.body.balls[0].score).toEqual({
      runs: 6,
      wickets: 0,
      legalBalls: 2,
      overs: '0.2',
      runRate: 18,
    });

    expect((await request(app).get('/api/matches/demo/balls?since=-1')).status).toBe(400);
    expect((await request(app).get('/api/matches/demo/balls?since=abc')).status).toBe(400);
    expect((await request(app).get('/api/matches/missing/balls?since=0')).status).toBe(404);

    // Admin simulate step/stop/unknown validation
    await seedAdmin(ctx.db, {
      email: 'simadmin@krikbuzz.test',
      password: 'admin-password-123',
      name: 'Sim Admin',
    });
    const login = await request(app).post('/api/auth/login').send({
      email: 'simadmin@krikbuzz.test',
      password: 'admin-password-123',
    });
    const token = login.body.token;
    expect(config.jwtSecret.length).toBeGreaterThanOrEqual(32);

    expect(
      (await request(app).post('/api/matches/missing/simulate').set('Authorization', `Bearer ${token}`)).status,
    ).toBe(404);

    const stepRes = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${token}`)
      .send({ action: 'step' });
    expect(stepRes.status).toBe(200);
    expect(stepRes.body.ball.seq).toBe(4);
  });

  it('delivers exact ordered unique sequence during replay/live race and reconnect', async () => {
    let injected = false;
    let simRef: MatchSimulator | null = null;

    const { simulator, port } = await setupStack({
      beforeReplay: async () => {
        if (injected || !simRef) return;
        injected = true;
        await simRef.step('demo'); // seq 3 (race window)
        await simRef.step('demo'); // seq 4 (race window)
        await simRef.step('demo'); // seq 5 (race window)
      },
    });
    simRef = simulator;

    await simulator.step('demo'); // seq 1
    await simulator.step('demo'); // seq 2

    const ws1 = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
    const firstFivePromise = waitForBalls(ws1, 5);
    const firstFive = await firstFivePromise;

    expect(firstFive.map((b) => b.type)).toEqual(['ball', 'ball', 'ball', 'ball', 'ball']);
    expect(firstFive.map((b) => b.seq)).toEqual([1, 2, 3, 4, 5]);

    // Disconnect client after seq=5, simulate balls 6, 7 while offline
    ws1.close();
    await waitForClose(ws1);

    await simulator.step('demo'); // seq 6
    await simulator.step('demo'); // seq 7

    // Reconnect passing since=5; verify seq 6, 7 arrive plus live ball 8
    const ws2 = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=5`);
    const nextThreePromise = waitForBalls(ws2, 3);
    // Allow brief moment for replay to flush, then send live ball 8
    await new Promise((r) => setTimeout(r, 50));
    await simulator.step('demo'); // seq 8

    const nextThree = await nextThreePromise;
    expect(nextThree.map((b) => b.seq)).toEqual([6, 7, 8]);
    ws2.close();
    await waitForClose(ws2);
  });

  it('rejects invalid WebSocket query params and terminates dead clients on missed pong', async () => {
    const { port } = await setupStack({ heartbeatIntervalMs: 80 });

    const missingMatch = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    expect((await waitForClose(missingMatch)).code).toBe(1008);

    const unknownMatch = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=nope&since=0`);
    expect((await waitForClose(unknownMatch)).code).toBe(1008);

    const badSince = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=abc`);
    expect((await waitForClose(badSince)).code).toBe(1008);

    // Dead client: override autoPong by disabling it in ws options so it ignores ping frames
    const silent = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`, {
      autoPong: false,
    } as never);
    const silentClosed = await waitForClose(silent, 2000);
    expect(silentClosed.code).toBe(1006);
  });
});
