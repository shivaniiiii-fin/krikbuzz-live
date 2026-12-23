import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { createApp } from '../app.js';
import type { ChatMessageDTO } from '../chat/chatRepo.js';
import { checkWordList, moderateMessage, type LlmModerationProvider } from '../chat/moderation.js';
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

describe('local English/Hinglish moderation', () => {
  it('flags abusive English, Hinglish, and obfuscated terms without false positives', () => {
    expect(checkWordList('what a classic match, pass the ball!').flagged).toBe(false);
    expect(checkWordList('hello fans, let us go MUM!').flagged).toBe(false);

    expect(checkWordList('you are such an idiot').flagged).toBe(true);
    expect(checkWordList('f*u*c*k this umpire').flagged).toBe(true);
    expect(checkWordList('f.u.c.k this').flagged).toBe(true);
    expect(checkWordList('what the fuck').flagged).toBe(true);
    expect(checkWordList('b@stard bowler').flagged).toBe(true);
    expect(checkWordList('kya bakwas bowling hai').flagged).toBe(true);
    expect(checkWordList('chutiya shot').flagged).toBe(true);
    expect(checkWordList('abe bc kya tha ye').flagged).toBe(true);
  });

  it('uses LLM fallback with caching and degrades safely when LLM fails or times out', async () => {
    const ctx = await createTestDb();
    try {
      const checkFn = vi.fn(async (text: string) => ({
        flagged: text.includes('secret-slur'),
        reason: text.includes('secret-slur') ? 'Flagged by LLM' : null,
      }));
      const provider: LlmModerationProvider = { check: checkFn };

      const first = await moderateMessage('this has secret-slur inside', {
        db: ctx.db,
        llmProvider: provider,
      });
      expect(first).toEqual({
        flagged: true,
        reason: 'Flagged by LLM',
        provider: 'llm',
      });

      // Second identical check hits Postgres moderation_cache (0 extra LLM calls!)
      const second = await moderateMessage('this has secret-slur inside', {
        db: ctx.db,
        llmProvider: provider,
      });
      expect(second.provider).toBe('cache');
      expect(second.flagged).toBe(true);
      expect(checkFn).toHaveBeenCalledTimes(1);

      // Timeout / failure falls back safely to local word list
      const slowProvider: LlmModerationProvider = {
        check: () => new Promise(() => {}),
      };
      const timedOut = await moderateMessage('great six by surya!', {
        db: ctx.db,
        llmProvider: slowProvider,
        llmTimeoutMs: 30,
      });
      expect(timedOut).toEqual({ flagged: false, reason: null, provider: 'fallback' });
    } finally {
      await ctx.close();
    }
  });
});

describe('chat API, rate limit, moderation 422, and WebSocket broadcast', () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  async function setupStack(options?: { chatRateLimitMax?: number; chatRateLimitWindowMs?: number }) {
    const ctx = await createTestDb();
    const config = createTestConfig();
    const wsHub = new MatchWsHub({ db: ctx.db });

    const app = createApp({
      config,
      db: ctx.db,
      chatRateLimitMax: options?.chatRateLimitMax ?? 5,
      chatRateLimitWindowMs: options?.chatRateLimitWindowMs ?? 10_000,
      onChatMessage: (message) => wsHub.broadcastChat(message),
    });

    const server = http.createServer(app);
    wsHub.attach(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const { port } = server.address() as AddressInfo;

    cleanups.push(async () => {
      await wsHub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await ctx.close();
    });

    return { ctx, app, wsHub, port };
  }

  it('requires auth to send, allows public reading, rejects abuse with 422, persists SQL-safe text, and broadcasts live', async () => {
    const { app, port } = await setupStack();

    // Reading chat works without login; posting requires auth (401)
    expect((await request(app).get('/api/matches/demo/chat')).status).toBe(200);
    expect((await request(app).post('/api/matches/demo/chat').send({ text: 'hello' })).status).toBe(401);

    const user = await signupUser(app, 'Rohit Fan', 'rohit@example.com');

    // Validation: empty / too long -> 400
    expect(
      (await request(app).post('/api/matches/demo/chat').set('Authorization', `Bearer ${user.token}`).send({ text: '   ' })).status,
    ).toBe(400);
    expect(
      (await request(app).post('/api/matches/demo/chat').set('Authorization', `Bearer ${user.token}`).send({ text: 'a'.repeat(301) })).status,
    ).toBe(400);

    // Connect WebSocket watcher WITHOUT login
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=0`);
    const receivedChat: ChatMessageDTO[] = [];
    const waitForFirstChat = new Promise<ChatMessageDTO>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for chat broadcast')), 4000);
      ws.on('message', (data) => {
        const msg = JSON.parse(String(data)) as ChatMessageDTO;
        if (msg.type === 'chat') {
          receivedChat.push(msg);
          clearTimeout(timer);
          resolve(msg);
        }
      });
    });

    // Abusive message -> 422, NOT persisted, NOT broadcast
    const abuseRes = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ text: 'what a chutiya drop' });
    expect(abuseRes.status).toBe(422);

    // Clean message with SQL-injection text is stored safely as literal text and broadcast
    const sqlText = "Nice shot! '); DROP TABLE chat_messages; --";
    const okRes = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${user.token}`)
      .send({ text: sqlText });
    expect(okRes.status).toBe(201);
    expect(okRes.body.message.text).toBe(sqlText);

    const broadcasted = await waitForFirstChat;
    expect(broadcasted.id).toBe(okRes.body.message.id);
    expect(broadcasted.text).toBe(sqlText);
    expect(receivedChat).toHaveLength(1);
    ws.close();

    // Only the clean message was persisted; catch-up with since=<seq> returns only newer messages
    const history = await request(app).get('/api/matches/demo/chat?since=0');
    expect(history.body.messages).toHaveLength(1);
    const catchup = await request(app).get(
      `/api/matches/demo/chat?since=${history.body.messages[0].seq}`,
    );
    expect(catchup.body.messages).toHaveLength(0);
  });

  it('enforces max 5 messages per 10 seconds per user with HTTP 429 and Retry-After', async () => {
    const { app } = await setupStack({ chatRateLimitMax: 5, chatRateLimitWindowMs: 10_000 });
    const alice = await signupUser(app, 'Alice', 'chat-alice@example.com');
    const bob = await signupUser(app, 'Bob', 'chat-bob@example.com');

    for (let i = 1; i <= 5; i++) {
      const res = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${alice.token}`)
        .send({ text: `Cheer number ${i}!` });
      expect(res.status).toBe(201);
    }

    const sixth = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${alice.token}`)
      .send({ text: 'One too many!' });
    expect(sixth.status).toBe(429);
    expect(sixth.headers['retry-after']).toBeDefined();
    expect(sixth.body.retryAfterSeconds).toBeGreaterThanOrEqual(1);

    // Bob has his own independent rate limit bucket and can still send
    const bobRes = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${bob.token}`)
      .send({ text: 'Go BLR!' });
    expect(bobRes.status).toBe(201);
  });
});
