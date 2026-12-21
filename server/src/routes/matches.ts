import { Router } from 'express';
import type { DbClient } from '../db.js';
import { createRequireAuth, requireRole } from '../middleware/auth.js';

interface MatchRow {
  id: string;
  title: string;
  team_a: string;
  team_b: string;
  status: string;
  overs_per_innings: number;
  current_loop: number;
  current_innings: number;
  current_over: number;
  is_simulating: boolean;
}

export interface MatchesRouterOptions {
  db: DbClient;
  jwtSecret: string;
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

  // Admin-only endpoint placeholder; full simulator control lands on Day 2.
  router.post('/:id/simulate', requireAuth, requireRole('admin'), (req, res) => {
    res.status(501).json({
      error: 'Simulator control will be implemented on Day 2.',
      matchId: req.params.id,
    });
  });

  return router;
}
