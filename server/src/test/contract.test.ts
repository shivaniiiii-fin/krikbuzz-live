import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { AskMatchService } from '../ai/askMatch.js';
import { FallbackLlmClient } from '../ai/provider.js';
import { createApp } from '../app.js';
import { getLeaderboardForMatch } from '../match/predictions.js';
import { MatchSimulator } from '../match/simulator.js';
import { seedAdmin } from '../seedAdmin.js';
import { MatchWsHub } from '../ws/hub.js';
import { createTestConfig, createTestDb, type TestDbContext } from './testDb.js';

interface WsPayload {
  type?: string;
  seq?: number;
  text?: string;
  [key: string]: unknown;
}

function connectWs(url: string): Promise<{ ws: WebSocket; messages: WsPayload[] }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages: WsPayload[] = [];
    ws.on('message', (data) => {
      try {
        messages.push(JSON.parse(String(data)) as WsPayload);
      } catch {
        // Ignore non-JSON frames in contract helper.
      }
    });
    ws.once('open', () => resolve({ ws, messages }));
    ws.once('error', reject);
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition.`);
}

describe('AGENTS.md required contract (integrated end-to-end)', () => {
  let ctx: TestDbContext;
  let server: http.Server;
  let wsHub: MatchWsHub;
  let simulator: MatchSimulator;
  let baseUrl: string;
  let wsBaseUrl: string;

  const adminEmail = 'contract-admin@example.com';
  const adminPassword = 'ContractAdminPassword123!';

  beforeAll(async () => {
    ctx = await createTestDb();
    const config = createTestConfig({
      ADMIN_EMAIL: adminEmail,
      ADMIN_PASSWORD: adminPassword,
      ADMIN_NAME: 'Contract Admin',
      LOGIN_RATE_LIMIT_MAX: '50',
      ASK_RATE_LIMIT_MAX: '50',
    });

    await seedAdmin(ctx.db, {
      email: adminEmail,
      password: adminPassword,
      name: 'Contract Admin',
    });

    wsHub = new MatchWsHub({ db: ctx.db, heartbeatIntervalMs: 30_000 });
    simulator = new MatchSimulator({
      db: ctx.db,
      tickIntervalMs: 60_000,
      onBall: (ball) => wsHub.broadcastBall(ball),
      onOverScored: async (matchId) => {
        const leaderboard = await getLeaderboardForMatch(ctx.db, matchId);
        wsHub.broadcastLeaderboard(matchId, leaderboard);
      },
    });
    const askService = new AskMatchService({
      db: ctx.db,
      llm: new FallbackLlmClient({}),
      timeoutMs: 2000,
    });

    const app = createApp({
      config,
      db: ctx.db,
      simulator,
      onChatMessage: (msg) => wsHub.broadcastChat(msg),
      askService,
      chatRateLimitMax: 50,
      askRateLimitMax: 50,
    });

    server = http.createServer(app);
    wsHub.attach(server);

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const { port } = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;
    wsBaseUrl = `ws://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    simulator.stopAll();
    await wsHub.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await ctx.close();
  });

  it('satisfies every required HTTP, Auth/RBAC, and WebSocket contract', async () => {
    // 1. GET /api/health -> {"status":"ok"}
    const health = await request(baseUrl).get('/api/health');
    expect(health.status).toBe(200);
    expect(health.body).toEqual({ status: 'ok' });

    // 2. GET /api/matches includes always-live "demo" match
    const matchesRes = await request(baseUrl).get('/api/matches');
    expect(matchesRes.status).toBe(200);
    const demo = matchesRes.body.matches.find((m: { id: string; status: string }) => m.id === 'demo');
    expect(demo).toBeDefined();
    expect(demo.status).toBe('live');

    // 3. Auth contract: signup (never creates admin) & login -> {"token","user"}
    const fanEmail = 'contract-fan@example.com';
    const fanPassword = 'FanPassword123!';
    const signupRes = await request(baseUrl).post('/api/auth/signup').send({
      email: fanEmail,
      password: fanPassword,
      name: 'Contract Fan',
      role: 'admin',
    });
    expect(signupRes.status).toBe(201);
    expect(typeof signupRes.body.token).toBe('string');
    expect(signupRes.body.user).toMatchObject({ email: fanEmail, name: 'Contract Fan', role: 'fan' });

    const fanLogin = await request(baseUrl).post('/api/auth/login').send({
      email: fanEmail,
      password: fanPassword,
    });
    expect(fanLogin.status).toBe(200);
    expect(typeof fanLogin.body.token).toBe('string');
    expect(fanLogin.body.user.role).toBe('fan');
    const fanToken = fanLogin.body.token as string;

    const adminLogin = await request(baseUrl).post('/api/auth/login').send({
      email: adminEmail,
      password: adminPassword,
    });
    expect(adminLogin.status).toBe(200);
    const adminToken = adminLogin.body.token as string;

    // 4. POST /api/matches/:id/simulate is admin-only (401 no token, 403 fan, 200 admin)
    expect((await request(baseUrl).post('/api/matches/demo/simulate').send({ action: 'step' })).status).toBe(401);
    expect(
      (
        await request(baseUrl)
          .post('/api/matches/demo/simulate')
          .set('Authorization', `Bearer ${fanToken}`)
          .send({ action: 'step' })
      ).status,
    ).toBe(403);

    const step1 = await request(baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'step' });
    expect(step1.status).toBe(200);

    const step2 = await request(baseUrl)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'step' });
    expect(step2.status).toBe(200);

    // 5. GET /api/matches/:id/balls?since=<seq> returns strictly balls after seq
    const allBallsRes = await request(baseUrl).get('/api/matches/demo/balls?since=0');
    expect(allBallsRes.status).toBe(200);
    expect(Array.isArray(allBallsRes.body.balls)).toBe(true);
    expect(allBallsRes.body.balls).toHaveLength(2);
    const firstSeq = allBallsRes.body.balls[0].seq as number;
    const secondSeq = allBallsRes.body.balls[1].seq as number;
    expect(secondSeq).toBeGreaterThan(firstSeq);

    const afterFirstRes = await request(baseUrl).get(`/api/matches/demo/balls?since=${firstSeq}`);
    expect(afterFirstRes.status).toBe(200);
    expect(afterFirstRes.body.balls.map((b: { seq: number }) => b.seq)).toEqual([secondSeq]);

    // 6. WebSocket /ws?matchId=demo&since=<seq> works WITHOUT login, replays and streams live balls
    const { ws, messages } = await connectWs(`${wsBaseUrl}/ws?matchId=demo&since=${firstSeq}`);
    try {
      await waitFor(() => messages.some((m) => m.type === 'ball' && m.seq === secondSeq));

      const step3 = await request(baseUrl)
        .post('/api/matches/demo/simulate')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ action: 'step' });
      expect(step3.status).toBe(200);

      await waitFor(() => messages.filter((m) => m.type === 'ball').length >= 2);
      const ballSeqs = messages
        .filter((m) => m.type === 'ball')
        .map((m) => m.seq as number);
      expect(ballSeqs[0]).toBe(secondSeq);
      expect(ballSeqs[1]).toBeGreaterThan(ballSeqs[0]);
      for (const s of ballSeqs) {
        expect(Number.isInteger(s)).toBe(true);
      }

      // 7. GET /api/matches/:id/leaderboard works publicly and exposes next open over
      const lbRes = await request(baseUrl).get('/api/matches/demo/leaderboard');
      expect(lbRes.status).toBe(200);
      expect(Array.isArray(lbRes.body.leaderboard)).toBe(true);
      const nextOver = lbRes.body.nextOver as { innings: 1 | 2; over: number };
      expect(nextOver).toBeDefined();

      // 8. POST /api/matches/:id/predictions requires auth, validates bucket, accepts next open over
      expect(
        (
          await request(baseUrl)
            .post('/api/matches/demo/predictions')
            .send({ innings: nextOver.innings, over: nextOver.over, bucket: '6-10' })
        ).status,
      ).toBe(401);

      expect(
        (
          await request(baseUrl)
            .post('/api/matches/demo/predictions')
            .set('Authorization', `Bearer ${fanToken}`)
            .send({ innings: nextOver.innings, over: nextOver.over, bucket: '99+' })
        ).status,
      ).toBe(400);

      const predRes = await request(baseUrl)
        .post('/api/matches/demo/predictions')
        .set('Authorization', `Bearer ${fanToken}`)
        .send({ innings: nextOver.innings, over: nextOver.over, bucket: '6-10' });
      expect(predRes.status).toBe(201);
      expect(predRes.body.prediction.bucket).toBe('6-10');

      // 9. POST /api/matches/:id/chat requires auth, rejects abuse with 422, broadcasts accepted message
      expect(
        (await request(baseUrl).post('/api/matches/demo/chat').send({ text: 'Hello' })).status,
      ).toBe(401);

      expect(
        (
          await request(baseUrl)
            .post('/api/matches/demo/chat')
            .set('Authorization', `Bearer ${fanToken}`)
            .send({ text: 'idiot chutiya' })
        ).status,
      ).toBe(422);

      const chatRes = await request(baseUrl)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fanToken}`)
        .send({ text: 'Great match!' });
      expect(chatRes.status).toBe(201);
      await waitFor(() => messages.some((m) => m.type === 'chat' && m.text === 'Great match!'));

      // 10. POST /api/matches/:id/ask returns {"answer": string}
      const askRes = await request(baseUrl)
        .post('/api/matches/demo/ask')
        .send({ question: 'What is the current score?' });
      expect(askRes.status).toBe(200);
      expect(typeof askRes.body.answer).toBe('string');
      expect(askRes.body.answer.length).toBeGreaterThan(0);
    } finally {
      ws.close();
    }
  });
});
