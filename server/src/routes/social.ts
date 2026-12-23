import { Router } from 'express';
import { z } from 'zod';
import {
  getChatMessages,
  insertChatMessage,
  type ChatMessageDTO,
} from '../chat/chatRepo.js';
import { moderateMessage, type LlmModerationProvider } from '../chat/moderation.js';
import type { DbPool } from '../db.js';
import { getMatchById } from '../match/ballsRepo.js';
import {
  computeNextPredictionWindow,
  getLatestBallPosition,
  getLeaderboardForMatch,
  getPredictionWindowForMatch,
  getUserPredictionsForMatch,
  isOverLockedByBall,
  PREDICTION_BUCKETS,
  type PredictionBucket,
} from '../match/predictions.js';
import { SCRIPTED_DEMO_OVERS_PER_INNINGS } from '../match/scriptedMatch.js';
import { createRequireAuth } from '../middleware/auth.js';
import { createRateLimiter } from '../middleware/rateLimit.js';

export interface SocialRouterOptions {
  db: DbPool;
  jwtSecret: string;
  onChatMessage?: (message: ChatMessageDTO) => void;
  llmModerationProvider?: LlmModerationProvider;
  moderationTimeoutMs?: number;
  chatRateLimitMax?: number;
  chatRateLimitWindowMs?: number;
}

const predictionBodySchema = z.object({
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.number().int().min(0).max(50),
  bucket: z.enum(PREDICTION_BUCKETS),
});

const chatBodySchema = z.object({
  text: z
    .string()
    .trim()
    .min(1, 'Message cannot be empty.')
    .max(300, 'Message must be 300 characters or fewer.'),
});

function parseNonNegativeInt(raw: unknown, fallback: number): number | null {
  if (raw === undefined || raw === '') return fallback;
  if (typeof raw !== 'string') return null;
  if (!/^\d+$/.test(raw)) return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    (err as { code?: string }).code === '23505'
  );
}

export function createSocialRouter(options: SocialRouterOptions): Router {
  const router = Router();
  const requireAuth = createRequireAuth(options.jwtSecret);

  const chatLimiter = createRateLimiter({
    max: options.chatRateLimitMax ?? 5,
    windowMs: options.chatRateLimitWindowMs ?? 10_000,
    keyFn: (req) => `chat:${req.user?.id ?? req.ip ?? 'unknown'}`,
    message: 'You are sending messages too fast. Please wait a moment.',
  });

  // GET /api/matches/:id/leaderboard (public — watching works without login)
  router.get('/:id/leaderboard', async (req, res) => {
    const matchId = String(req.params.id ?? '').trim();
    const match = await getMatchById(options.db, matchId);
    if (!match) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }

    const [leaderboard, nextOver] = await Promise.all([
      getLeaderboardForMatch(options.db, matchId),
      getPredictionWindowForMatch(options.db, matchId, SCRIPTED_DEMO_OVERS_PER_INNINGS),
    ]);

    res.json({ matchId, leaderboard, nextOver });
  });

  // GET /api/matches/:id/predictions (auth required — returns caller's predictions + window)
  router.get('/:id/predictions', requireAuth, async (req, res) => {
    const matchId = String(req.params.id ?? '').trim();
    const match = await getMatchById(options.db, matchId);
    if (!match) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }

    const latestBall = await getLatestBallPosition(options.db, matchId);
    const nextOver = computeNextPredictionWindow(latestBall, SCRIPTED_DEMO_OVERS_PER_INNINGS);
    const { predictions, totalPoints } = await getUserPredictionsForMatch(
      options.db,
      matchId,
      req.user!.id,
      latestBall,
    );

    res.json({ matchId, predictions, totalPoints, nextOver });
  });

  // POST /api/matches/:id/predictions { innings, over, bucket }
  router.post('/:id/predictions', requireAuth, async (req, res) => {
    const matchId = String(req.params.id ?? '').trim();
    if (!matchId) {
      res.status(400).json({ error: 'Invalid match id.' });
      return;
    }

    const parsed = predictionBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid prediction input.',
      });
      return;
    }

    const { innings, over, bucket } = parsed.data;
    const userId = req.user!.id;

    const client = await options.db.connect();
    let discardClient = false;

    try {
      await client.query('BEGIN');

      // Lock match row to prevent racing with simulator bowling the first ball of this over.
      const matchRes = await client.query<{ id: string }>(
        `SELECT id FROM matches WHERE id = $1 FOR UPDATE`,
        [matchId],
      );
      if (matchRes.rows.length === 0) {
        await client.query('ROLLBACK');
        res.status(404).json({ error: 'Match not found.' });
        return;
      }

      const latestBall = await getLatestBallPosition(client, matchId);
      const nextOver = computeNextPredictionWindow(latestBall, SCRIPTED_DEMO_OVERS_PER_INNINGS);

      // Determine whether requested (innings, over) maps to the open next over or is locked.
      if (innings !== nextOver.innings || over !== nextOver.over) {
        if (isOverLockedByBall(latestBall, innings, over)) {
          await client.query('ROLLBACK');
          res.status(409).json({
            error: 'Predictions for this over are locked.',
            code: 'OVER_LOCKED',
            nextOver,
          });
          return;
        }

        await client.query('ROLLBACK');
        res.status(400).json({
          error: `Only the next over (Innings ${nextOver.innings}, Over ${nextOver.over + 1}) is open for predictions.`,
          code: 'NOT_NEXT_OVER',
          nextOver,
        });
        return;
      }

      const targetLoop = nextOver.loop;

      const insertRes = await client.query<{
        id: string;
        match_id: string;
        loop: number;
        innings: number;
        over_num: number;
        bucket: PredictionBucket;
        actual_runs: number | null;
        points: number | null;
        scored_at: string | Date | null;
        created_at: string | Date;
      }>(
        `INSERT INTO predictions (user_id, match_id, loop, innings, over_num, bucket)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, match_id, loop, innings, over_num, bucket, actual_runs, points, scored_at, created_at`,
        [userId, matchId, targetLoop, innings, over, bucket],
      );

      await client.query('COMMIT');
      const row = insertRes.rows[0];
      res.status(201).json({
        prediction: {
          id: row.id,
          matchId: row.match_id,
          loop: Number(row.loop),
          innings: Number(row.innings) === 2 ? 2 : 1,
          over: Number(row.over_num),
          bucket: row.bucket,
          actualRuns: null,
          points: null,
          status: 'open',
          scoredAt: null,
          createdAt:
            row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
        },
        nextOver,
      });
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        discardClient = true;
      }

      if (isUniqueViolation(err)) {
        res.status(409).json({
          error: 'You have already submitted a prediction for this over.',
          code: 'DUPLICATE_PREDICTION',
        });
        return;
      }
      throw err;
    } finally {
      if (discardClient) {
        client.release(true);
      } else {
        client.release();
      }
    }
  });

  // GET /api/matches/:id/chat?since=<seq>&limit=<n> (public — watching works without login)
  router.get('/:id/chat', async (req, res) => {
    const matchId = String(req.params.id ?? '').trim();
    const match = await getMatchById(options.db, matchId);
    if (!match) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }

    const since = parseNonNegativeInt(req.query.since, 0);
    if (since === null) {
      res.status(400).json({ error: 'since must be a non-negative integer.' });
      return;
    }

    const limit = parseNonNegativeInt(req.query.limit, 50);
    if (limit === null || limit < 1 || limit > 100) {
      res.status(400).json({ error: 'limit must be an integer between 1 and 100.' });
      return;
    }

    const messages = await getChatMessages(options.db, matchId, since, limit);
    res.json({ messages });
  });

  // POST /api/matches/:id/chat { text }
  router.post('/:id/chat', requireAuth, chatLimiter, async (req, res) => {
    const matchId = String(req.params.id ?? '').trim();
    const match = await getMatchById(options.db, matchId);
    if (!match) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }

    const parsed = chatBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid chat message.',
      });
      return;
    }

    const text = parsed.data.text;

    const moderation = await moderateMessage(text, {
      db: options.db,
      llmProvider: options.llmModerationProvider,
      llmTimeoutMs: options.moderationTimeoutMs,
    });

    if (moderation.flagged) {
      res.status(422).json({
        error: moderation.reason ?? 'Message rejected by moderation.',
        code: 'MODERATION_REJECTED',
        provider: moderation.provider,
      });
      return;
    }

    const message = await insertChatMessage(options.db, {
      matchId,
      userId: req.user!.id,
      userName: req.user!.name,
      text,
    });

    if (options.onChatMessage) {
      options.onChatMessage(message);
    }

    res.status(201).json({ message });
  });

  return router;
}
