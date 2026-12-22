import { Router } from 'express';
import { z } from 'zod';
import type { DbClient } from '../db.js';
import {
  getBallsAfterSeq,
  getCurrentScoreboard,
  getMatchById,
  type MatchRow,
} from '../match/ballsRepo.js';
import type { MatchSimulator } from '../match/simulator.js';
import { createRequireAuth, requireRole } from '../middleware/auth.js';

export interface MatchesRouterOptions {
  db: DbClient;
  jwtSecret: string;
  simulator?: MatchSimulator;
}

const simulateBodySchema = z
  .object({
    action: z.enum(['start', 'stop', 'step', 'status']).default('start'),
  })
  .optional();

function parseSinceQuery(raw: unknown): number | null {
  if (raw === undefined || raw === '') return 0;
  if (typeof raw !== 'string') return null;
  if (!/^\d+$/.test(raw)) return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

export function createMatchesRouter(options: MatchesRouterOptions): Router {
  const router = Router();
  const requireAuth = createRequireAuth(options.jwtSecret);

  router.get('/', async (_req, res) => {
    const result = await options.db.query<MatchRow>(
      `SELECT id, title, team_a, team_b, status, overs_per_innings,
              current_loop, current_innings, current_over, is_simulating
       FROM matches
       ORDER BY created_at ASC`,
    );

    res.json({ matches: result.rows });
  });

  router.get('/:id/balls', async (req, res) => {
    const matchId = String(req.params.id ?? '').trim();
    if (!matchId) {
      res.status(400).json({ error: 'Invalid match id.' });
      return;
    }

    const since = parseSinceQuery(req.query.since);
    if (since === null) {
      res.status(400).json({ error: 'since query parameter must be a non-negative integer.' });
      return;
    }

    const match = await getMatchById(options.db, matchId);
    if (!match) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }

    const [balls, scoreboard] = await Promise.all([
      getBallsAfterSeq(options.db, matchId, since),
      getCurrentScoreboard(options.db, match),
    ]);

    res.json({ balls, scoreboard });
  });

  router.post('/:id/simulate', requireAuth, requireRole('admin'), async (req, res) => {
    const matchId = String(req.params.id ?? '').trim();
    if (!matchId) {
      res.status(400).json({ error: 'Invalid match id.' });
      return;
    }

    const parsed = simulateBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'action must be one of: start, stop, step, status.' });
      return;
    }

    const action = parsed.data?.action ?? 'start';

    if (!options.simulator) {
      res.status(503).json({ error: 'Simulator is not configured.' });
      return;
    }

    const match = await getMatchById(options.db, matchId);
    if (!match) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }

    if (action === 'status') {
      res.json({
        matchId,
        action,
        running: options.simulator.isRunning(matchId),
      });
      return;
    }

    if (action === 'stop') {
      const result = await options.simulator.stop(matchId);
      res.json({ ...result, action });
      return;
    }

    if (action === 'step') {
      const ball = await options.simulator.step(matchId);
      res.json({
        matchId,
        action,
        running: options.simulator.isRunning(matchId),
        ball,
      });
      return;
    }

    const result = await options.simulator.start(matchId);
    res.json({ ...result, action });
  });

  return router;
}
