import type { DbClient } from '../db.js';
import { SCRIPTED_DEMO_OVERS_PER_INNINGS } from './scriptedMatch.js';

export const PREDICTION_BUCKETS = ['0-5', '6-10', '11+'] as const;
export type PredictionBucket = (typeof PREDICTION_BUCKETS)[number];

export interface PredictionWindow {
  loop: number;
  innings: 1 | 2;
  over: number;
  oversPerInnings: number;
}

export type PredictionStatus = 'open' | 'locked' | 'scored';

export interface PredictionDTO {
  id: string;
  matchId: string;
  loop: number;
  innings: 1 | 2;
  over: number;
  bucket: PredictionBucket;
  actualRuns: number | null;
  points: number | null;
  status: PredictionStatus;
  scoredAt: string | null;
  createdAt: string;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  totalPoints: number;
  scoredPredictions: number;
  exactHits: number;
}

export interface ScoredOverResult {
  scoredCount: number;
  actualRuns: number;
  actualBucket: PredictionBucket;
}

/**
 * Maps total runs scored in an over (including extras) to a prediction bucket.
 */
export function runsToBucket(totalRuns: number): PredictionBucket {
  if (totalRuns <= 5) return '0-5';
  if (totalRuns <= 10) return '6-10';
  return '11+';
}

/**
 * Pure scoring rule:
 * - Exact bucket: 10 points
 * - Adjacent bucket: 3 points
 * - Otherwise: 0 points
 */
export function scorePredictionBucket(
  predicted: PredictionBucket,
  actualRuns: number,
): { points: 0 | 3 | 10; actualBucket: PredictionBucket } {
  const actualBucket = runsToBucket(actualRuns);
  const predictedIdx = PREDICTION_BUCKETS.indexOf(predicted);
  const actualIdx = PREDICTION_BUCKETS.indexOf(actualBucket);
  const distance = Math.abs(predictedIdx - actualIdx);

  if (distance === 0) return { points: 10, actualBucket };
  if (distance === 1) return { points: 3, actualBucket };
  return { points: 0, actualBucket };
}

/**
 * Purely determines the single NEXT over open for predictions given the
 * latest bowled delivery in the match. Predictions for an over lock as soon
 * as its first delivery is bowled.
 */
export function computeNextPredictionWindow(
  latestBall: { loop: number; innings: 1 | 2; over: number } | null,
  oversPerInnings: number = SCRIPTED_DEMO_OVERS_PER_INNINGS,
): PredictionWindow {
  if (!latestBall) {
    return { loop: 1, innings: 1, over: 0, oversPerInnings };
  }

  const maxOverIndex = Math.max(0, oversPerInnings - 1);

  if (latestBall.innings === 1) {
    if (latestBall.over < maxOverIndex) {
      return {
        loop: latestBall.loop,
        innings: 1,
        over: latestBall.over + 1,
        oversPerInnings,
      };
    }
    return {
      loop: latestBall.loop,
      innings: 2,
      over: 0,
      oversPerInnings,
    };
  }

  if (latestBall.over < maxOverIndex) {
    return {
      loop: latestBall.loop,
      innings: 2,
      over: latestBall.over + 1,
      oversPerInnings,
    };
  }

  // Final over of innings 2 has already started -> next open over is Loop+1, Inn 1, Over 0.
  return {
    loop: latestBall.loop + 1,
    innings: 1,
    over: 0,
    oversPerInnings,
  };
}

/**
 * Checks whether a requested (innings, over) is strictly in the past / already
 * started compared to the latest bowled ball in the same loop.
 */
export function isOverLockedByBall(
  latestBall: { innings: 1 | 2; over: number } | null,
  requestedInnings: 1 | 2,
  requestedOver: number,
): boolean {
  if (!latestBall) return false;
  if (requestedInnings < latestBall.innings) return true;
  if (requestedInnings === latestBall.innings && requestedOver <= latestBall.over) return true;
  return false;
}

interface LatestBallRow {
  loop: number;
  innings: number;
  over_num: number;
}

export async function getLatestBallPosition(
  db: DbClient,
  matchId: string,
): Promise<{ loop: number; innings: 1 | 2; over: number } | null> {
  const res = await db.query<LatestBallRow>(
    `SELECT loop, innings, over_num
     FROM balls
     WHERE match_id = $1
     ORDER BY seq DESC
     LIMIT 1`,
    [matchId],
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    loop: Number(row.loop),
    innings: Number(row.innings) === 2 ? 2 : 1,
    over: Number(row.over_num),
  };
}

export async function getPredictionWindowForMatch(
  db: DbClient,
  matchId: string,
  oversPerInnings: number = SCRIPTED_DEMO_OVERS_PER_INNINGS,
): Promise<PredictionWindow> {
  const latest = await getLatestBallPosition(db, matchId);
  return computeNextPredictionWindow(latest, oversPerInnings);
}

/**
 * Atomically and idempotently scores all unscored predictions for a completed over.
 * Safe to execute multiple times: `AND scored_at IS NULL` guarantees points are
 * never awarded twice. Counts ALL runs in the over, including extras.
 */
export async function scoreCompletedOver(
  db: DbClient,
  matchId: string,
  loop: number,
  innings: 1 | 2,
  overNum: number,
): Promise<ScoredOverResult> {
  const runsRes = await db.query<{ total_runs: number }>(
    `SELECT COALESCE(SUM(runs_off_bat + extras), 0)::int AS total_runs
     FROM balls
     WHERE match_id = $1
       AND loop = $2
       AND innings = $3
       AND over_num = $4`,
    [matchId, loop, innings, overNum],
  );

  const actualRuns = Number(runsRes.rows[0]?.total_runs ?? 0);
  const actualBucket = runsToBucket(actualRuns);

  const updateRes = await db.query<{ id: string }>(
    `UPDATE predictions
     SET actual_runs = $1,
         points = CASE
           WHEN bucket = $2 THEN 10
           WHEN bucket = '6-10' OR $2 = '6-10' THEN 3
           ELSE 0
         END,
         scored_at = NOW()
     WHERE match_id = $3
       AND loop = $4
       AND innings = $5
       AND over_num = $6
       AND scored_at IS NULL
     RETURNING id`,
    [actualRuns, actualBucket, matchId, loop, innings, overNum],
  );

  return {
    scoredCount: updateRes.rowCount ?? updateRes.rows.length,
    actualRuns,
    actualBucket,
  };
}

interface PredictionDbRow {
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
}

export async function getUserPredictionsForMatch(
  db: DbClient,
  matchId: string,
  userId: string,
  latestBall: { loop: number; innings: 1 | 2; over: number } | null,
): Promise<{ predictions: PredictionDTO[]; totalPoints: number }> {
  const res = await db.query<PredictionDbRow>(
    `SELECT id, match_id, loop, innings, over_num, bucket, actual_runs, points, scored_at, created_at
     FROM predictions
     WHERE match_id = $1 AND user_id = $2
     ORDER BY created_at DESC
     LIMIT 30`,
    [matchId, userId],
  );

  const totalRes = await db.query<{ total_points: number }>(
    `SELECT COALESCE(SUM(points), 0)::int AS total_points
     FROM predictions
     WHERE match_id = $1 AND user_id = $2 AND scored_at IS NOT NULL`,
    [matchId, userId],
  );

  const predictions: PredictionDTO[] = res.rows.map((row) => {
    const loop = Number(row.loop);
    const innings: 1 | 2 = Number(row.innings) === 2 ? 2 : 1;
    const over = Number(row.over_num);
    const scoredAt =
      row.scored_at instanceof Date
        ? row.scored_at.toISOString()
        : row.scored_at
          ? String(row.scored_at)
          : null;
    const createdAt =
      row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at);

    let status: PredictionStatus = 'open';
    if (scoredAt !== null) {
      status = 'scored';
    } else if (latestBall) {
      if (loop < latestBall.loop) {
        status = 'locked';
      } else if (loop === latestBall.loop && isOverLockedByBall(latestBall, innings, over)) {
        status = 'locked';
      }
    }

    return {
      id: row.id,
      matchId: row.match_id,
      loop,
      innings,
      over,
      bucket: row.bucket,
      actualRuns: row.actual_runs === null ? null : Number(row.actual_runs),
      points: row.points === null ? null : Number(row.points),
      status,
      scoredAt,
      createdAt,
    };
  });

  return {
    predictions,
    totalPoints: Number(totalRes.rows[0]?.total_points ?? 0),
  };
}

interface LeaderboardDbRow {
  rank: number;
  user_id: string;
  name: string;
  total_points: number;
  scored_predictions: number;
  exact_hits: number;
}

/**
 * Computes tie-aware leaderboard using SQL RANK() over scored prediction points.
 */
export async function getLeaderboardForMatch(
  db: DbClient,
  matchId: string,
  limit = 50,
): Promise<LeaderboardEntry[]> {
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
  const res = await db.query<LeaderboardDbRow>(
    `SELECT
       RANK() OVER (ORDER BY COALESCE(SUM(p.points), 0) DESC)::int AS rank,
       u.id AS user_id,
       u.name,
       COALESCE(SUM(p.points), 0)::int AS total_points,
       COUNT(p.id)::int AS scored_predictions,
       COALESCE(SUM(CASE WHEN p.points = 10 THEN 1 ELSE 0 END), 0)::int AS exact_hits
     FROM predictions p
     INNER JOIN users u ON u.id = p.user_id
     WHERE p.match_id = $1
       AND p.scored_at IS NOT NULL
     GROUP BY u.id, u.name
     ORDER BY total_points DESC, u.name ASC, u.id ASC
     LIMIT $2`,
    [matchId, safeLimit],
  );

  return res.rows.map((row) => ({
    rank: Number(row.rank),
    userId: row.user_id,
    name: row.name,
    totalPoints: Number(row.total_points),
    scoredPredictions: Number(row.scored_predictions),
    exactHits: Number(row.exact_hits),
  }));
}
