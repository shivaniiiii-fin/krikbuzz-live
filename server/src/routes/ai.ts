import { Router } from 'express';
import { z } from 'zod';
import type { AskMatchService } from '../ai/askMatch.js';
import { getCachedInningsSummaries } from '../ai/summaries.js';
import type { DbClient } from '../db.js';
import { getMatchById } from '../match/ballsRepo.js';
import { createRateLimiter } from '../middleware/rateLimit.js';

export interface AiRouterOptions {
  db: DbClient;
  askService: AskMatchService;
  askRateLimitMax?: number;
  askRateLimitWindowMs?: number;
}

const askBodySchema = z.object({
  question: z
    .string()
    .trim()
    .min(2, 'Please ask a slightly longer question.')
    .max(240, 'Question must be 240 characters or fewer.'),
});

export function createAiRouter(options: AiRouterOptions): Router {
  const router = Router();

  const askLimiter = createRateLimiter({
    max: options.askRateLimitMax ?? 10,
    windowMs: options.askRateLimitWindowMs ?? 60_000,
    keyFn: (req) => `ask:${req.user?.id ?? req.ip ?? 'unknown'}`,
    message: 'Too many Ask Match questions. Please wait a moment.',
  });

  // POST /api/matches/:id/ask { question } -> { answer, intent, source }
  router.post('/:id/ask', askLimiter, async (req, res) => {
    const matchId = String(req.params.id ?? '').trim();
    if (!matchId) {
      res.status(400).json({ error: 'Invalid match id.' });
      return;
    }

    const parsed = askBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message ?? 'Invalid question input.',
      });
      return;
    }

    const response = await options.askService.ask(matchId, parsed.data.question);
    if (!response) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }

    res.json(response);
  });

  // GET /api/matches/:id/summaries (public — cached innings summaries for active loop)
  router.get('/:id/summaries', async (req, res) => {
    const matchId = String(req.params.id ?? '').trim();
    const match = await getMatchById(options.db, matchId);
    if (!match) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }

    const summaries = await getCachedInningsSummaries(
      options.db,
      matchId,
      Number(match.current_loop),
    );
    res.json({ matchId, loop: Number(match.current_loop), summaries });
  });

  return router;
}
