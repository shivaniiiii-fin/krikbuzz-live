import type { DbClient } from '../db.js';
import { attachScoresToBalls, computeMatchScoreboard } from './scoring.js';
import { SCRIPTED_DEMO_OVERS_PER_INNINGS } from './scriptedMatch.js';
import type { BallDTO, BallRecord, MatchScoreboard } from './types.js';

export interface MatchRow {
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

export async function getMatchById(db: DbClient, matchId: string): Promise<MatchRow | null> {
  const result = await db.query<MatchRow>(
    `SELECT id, title, team_a, team_b, status, overs_per_innings,
            current_loop, current_innings, current_over, is_simulating
     FROM matches
     WHERE id = $1`,
    [matchId],
  );
  return result.rows[0] ?? null;
}

interface PriorScoreRow {
  loop: number;
  innings: number;
  runs: number;
  wickets: number;
  legal_balls: number;
}

/**
 * Fetches all stored balls for matchId with seq > since, ordered strictly ascending,
 * with exact server-computed cumulative innings scores attached to every ball.
 */
export async function getBallsAfterSeq(
  db: DbClient,
  matchId: string,
  sinceSeq: number,
): Promise<BallDTO[]> {
  const rowsResult = await db.query<BallRecord>(
    `SELECT seq, match_id, loop, innings, over_num, ball_in_over, delivery_index,
            is_legal, runs_off_bat, extras, extra_type, is_wicket, wicket_type,
            dismissed_batter, batter, bowler, non_striker, commentary,
            commentary_source, created_at
     FROM balls
     WHERE match_id = $1 AND seq > $2
     ORDER BY seq ASC`,
    [matchId, sinceSeq],
  );

  if (rowsResult.rows.length === 0) {
    return [];
  }

  const priorCounts = new Map<string, { runs: number; wickets: number; legalBalls: number }>();

  if (sinceSeq > 0) {
    const priorResult = await db.query<PriorScoreRow>(
      `SELECT loop, innings,
              COALESCE(SUM(runs_off_bat + extras), 0)::int AS runs,
              COALESCE(SUM(CASE WHEN is_wicket THEN 1 ELSE 0 END), 0)::int AS wickets,
              COALESCE(SUM(CASE WHEN is_legal AND COALESCE(extra_type, '') NOT IN ('wide', 'noball') THEN 1 ELSE 0 END), 0)::int AS legal_balls
       FROM balls
       WHERE match_id = $1 AND seq <= $2
       GROUP BY loop, innings`,
      [matchId, sinceSeq],
    );

    for (const row of priorResult.rows) {
      priorCounts.set(`${Number(row.loop)}:${Number(row.innings)}`, {
        runs: Number(row.runs),
        wickets: Number(row.wickets),
        legalBalls: Number(row.legal_balls),
      });
    }
  }

  return attachScoresToBalls(rowsResult.rows, priorCounts);
}

export async function getCurrentScoreboard(
  db: DbClient,
  match: MatchRow,
): Promise<MatchScoreboard> {
  const loopRes = await db.query<BallRecord>(
    `SELECT seq, match_id, loop, innings, over_num, ball_in_over, delivery_index,
            is_legal, runs_off_bat, extras, extra_type, is_wicket, wicket_type,
            dismissed_batter, batter, bowler, non_striker, commentary,
            commentary_source, created_at
     FROM balls
     WHERE match_id = $1 AND loop = $2
     ORDER BY seq ASC`,
    [match.id, match.current_loop],
  );

  const balls = attachScoresToBalls(loopRes.rows);
  const oversPerInnings =
    match.id === 'demo' ? SCRIPTED_DEMO_OVERS_PER_INNINGS : Number(match.overs_per_innings);

  return computeMatchScoreboard(balls, {
    matchId: match.id,
    teamA: match.team_a,
    teamB: match.team_b,
    currentLoop: Number(match.current_loop),
    oversPerInnings,
  });
}
