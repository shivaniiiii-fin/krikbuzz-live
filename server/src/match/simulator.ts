import type { DbPool } from '../db.js';
import { getMatchById } from './ballsRepo.js';
import { scoreCompletedOver } from './predictions.js';
import { computeRunRate, formatOvers } from './scoring.js';
import { SCRIPTED_DEMO_MATCH, SCRIPTED_DEMO_OVERS_PER_INNINGS } from './scriptedMatch.js';
import type { BallDTO, BallRecord, ScriptedDelivery } from './types.js';

export const DEFAULT_TICK_INTERVAL_MS = 2500;
export const DEFAULT_RETAINED_LOOPS = 10;

export interface MatchSimulatorOptions {
  db: DbPool;
  script?: ReadonlyArray<ScriptedDelivery>;
  tickIntervalMs?: number;
  retainedLoops?: number;
  onBall?: (ball: BallDTO) => void;
  onOverScored?: (matchId: string) => void | Promise<void>;
  onInningsComplete?: (matchId: string, loop: number, innings: 1 | 2) => void | Promise<void>;
  onError?: (matchId: string, err: unknown) => void;
}

interface LatestBallRow {
  loop: number;
  innings: number;
  over_num: number;
  delivery_index: number;
}

interface InningsAggregateRow {
  runs: number;
  wickets: number;
  legal_balls: number;
}

export interface SimulatorActionResult {
  matchId: string;
  running: boolean;
  started?: boolean;
  stopped?: boolean;
  lastBall?: BallDTO;
}

export class MatchSimulator {
  private readonly db: DbPool;
  private readonly script: ReadonlyArray<ScriptedDelivery>;
  private readonly tickIntervalMs: number;
  private readonly retainedLoops: number;
  private readonly onBall?: (ball: BallDTO) => void;
  private readonly onOverScored?: (matchId: string) => void | Promise<void>;
  private readonly onInningsComplete?: (
    matchId: string,
    loop: number,
    innings: 1 | 2,
  ) => void | Promise<void>;
  private readonly onError: (matchId: string, err: unknown) => void;

  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly inFlight = new Set<string>();
  private readonly starting = new Set<string>();

  constructor(options: MatchSimulatorOptions) {
    this.db = options.db;
    this.script = options.script ?? SCRIPTED_DEMO_MATCH;
    this.tickIntervalMs = options.tickIntervalMs ?? DEFAULT_TICK_INTERVAL_MS;
    this.retainedLoops = options.retainedLoops ?? DEFAULT_RETAINED_LOOPS;
    this.onBall = options.onBall;
    this.onOverScored = options.onOverScored;
    this.onInningsComplete = options.onInningsComplete;
    this.onError =
      options.onError ??
      ((matchId, err) => {
        console.error(`Simulator error for match "${matchId}":`, err);
      });

    if (this.script.length === 0) {
      throw new Error('Simulator script must contain at least one delivery.');
    }
  }

  isRunning(matchId: string): boolean {
    return this.timers.has(matchId);
  }

  /**
   * Starts the periodic simulator loop for a match. Safe to call multiple times:
   * never creates duplicate timers for the same matchId.
   */
  async start(matchId: string): Promise<SimulatorActionResult> {
    if (this.timers.has(matchId) || this.starting.has(matchId)) {
      return { matchId, running: true, started: false };
    }

    this.starting.add(matchId);
    try {
      const match = await getMatchById(this.db, matchId);
      if (!match) {
        throw new Error(`Match "${matchId}" not found.`);
      }

      if (this.timers.has(matchId)) {
        return { matchId, running: true, started: false };
      }

      await this.db.query(
        `UPDATE matches SET is_simulating = TRUE, status = 'live', updated_at = NOW() WHERE id = $1`,
        [matchId],
      );

      const timer = setInterval(() => {
        this.step(matchId).catch((err: unknown) => {
          this.onError(matchId, err);
        });
      }, this.tickIntervalMs);
      timer.unref?.();

      this.timers.set(matchId, timer);
      return { matchId, running: true, started: true };
    } finally {
      this.starting.delete(matchId);
    }
  }

  /**
   * Stops the simulator loop for a match without deleting stored balls.
   */
  async stop(matchId: string): Promise<SimulatorActionResult> {
    const timer = this.timers.get(matchId);
    if (!timer) {
      return { matchId, running: false, stopped: false };
    }

    clearInterval(timer);
    this.timers.delete(matchId);

    await this.db.query(
      `UPDATE matches SET is_simulating = FALSE, updated_at = NOW() WHERE id = $1`,
      [matchId],
    );

    return { matchId, running: false, stopped: true };
  }

  /**
   * Immediately halts the local interval timer without querying Postgres.
   * Used when the process loses its advisory leader lock or its DB connection.
   */
  stopLocal(matchId: string): boolean {
    const timer = this.timers.get(matchId);
    if (!timer) return false;
    clearInterval(timer);
    this.timers.delete(matchId);
    return true;
  }

  stopAll(): void {
    for (const timer of this.timers.values()) {
      clearInterval(timer);
    }
    this.timers.clear();
  }

  /**
   * Persists the next delivery in a single transaction (resuming loop and
   * delivery_index from Postgres so restarts continue seamlessly), prunes loops
   * older than `retainedLoops`, and broadcasts ONLY after the DB commit succeeds.
   */
  async step(matchId: string): Promise<BallDTO | null> {
    if (this.inFlight.has(matchId)) {
      return null;
    }

    this.inFlight.add(matchId);
    let savedBall: BallDTO | null = null;
    let scoredAnyPrediction = false;
    let completedInnings: { loop: number; innings: 1 | 2 } | null = null;

    try {
      const client = await this.db.connect();
      let discardClient = false;

      try {
        await client.query('BEGIN');

        // Lock the match row so concurrent instances/calls cannot double-insert out of order.
        const matchRes = await client.query<{ id: string }>(
          `SELECT id FROM matches WHERE id = $1 FOR UPDATE`,
          [matchId],
        );
        if (matchRes.rows.length === 0) {
          throw new Error(`Match "${matchId}" not found.`);
        }

        const latestRes = await client.query<LatestBallRow>(
          `SELECT loop, innings, over_num, delivery_index
           FROM balls
           WHERE match_id = $1
           ORDER BY seq DESC
           LIMIT 1`,
          [matchId],
        );

        let loop = 1;
        let deliveryIndex = 0;

        const latest = latestRes.rows[0];
        if (latest) {
          const nextIdx = Number(latest.delivery_index) + 1;
          if (nextIdx < this.script.length) {
            loop = Number(latest.loop);
            deliveryIndex = nextIdx;
          } else {
            loop = Number(latest.loop) + 1;
            deliveryIndex = 0;
          }
        }

        const delivery = this.script[deliveryIndex];
        const nextDelivery = this.script[deliveryIndex + 1];
        if (!nextDelivery || nextDelivery.innings !== delivery.innings) {
          completedInnings = { loop, innings: delivery.innings };
        }

        const insertRes = await client.query<BallRecord>(
          `INSERT INTO balls (
             match_id, loop, innings, over_num, ball_in_over, delivery_index,
             is_legal, runs_off_bat, extras, extra_type, is_wicket, wicket_type,
             dismissed_batter, batter, bowler, non_striker, commentary, commentary_source
           ) VALUES (
             $1, $2, $3, $4, $5, $6,
             $7, $8, $9, $10, $11, $12,
             $13, $14, $15, $16, $17, 'template'
           )
           RETURNING seq, match_id, loop, innings, over_num, ball_in_over, delivery_index,
                     is_legal, runs_off_bat, extras, extra_type, is_wicket, wicket_type,
                     dismissed_batter, batter, bowler, non_striker, commentary,
                     commentary_source, created_at`,
          [
            matchId,
            loop,
            delivery.innings,
            delivery.over,
            delivery.ballInOver,
            deliveryIndex,
            delivery.isLegal,
            delivery.runsOffBat,
            delivery.extras,
            delivery.extraType,
            delivery.isWicket,
            delivery.wicketType,
            delivery.dismissedBatter,
            delivery.batter,
            delivery.bowler,
            delivery.nonStriker,
            delivery.commentary,
          ],
        );

        const row = insertRes.rows[0];

        // Compute authoritative cumulative innings score right after inserting this ball.
        const aggRes = await client.query<InningsAggregateRow>(
          `SELECT
             COALESCE(SUM(runs_off_bat + extras), 0)::int AS runs,
             COALESCE(SUM(CASE WHEN is_wicket THEN 1 ELSE 0 END), 0)::int AS wickets,
             COALESCE(SUM(CASE WHEN is_legal AND COALESCE(extra_type, '') NOT IN ('wide', 'noball') THEN 1 ELSE 0 END), 0)::int AS legal_balls
           FROM balls
           WHERE match_id = $1 AND loop = $2 AND innings = $3`,
          [matchId, loop, delivery.innings],
        );

        const agg = aggRes.rows[0] ?? { runs: 0, wickets: 0, legal_balls: 0 };
        const legalBalls = Number(agg.legal_balls);
        const currentOver = Math.floor(legalBalls / 6);

        let requiredRunRate: number | null = null;
        if (delivery.innings === 2) {
          const inn1Res = await client.query<{ runs: number }>(
            `SELECT COALESCE(SUM(runs_off_bat + extras), 0)::int AS runs
             FROM balls
             WHERE match_id = $1 AND loop = $2 AND innings = 1`,
            [matchId, loop],
          );
          const target = Number(inn1Res.rows[0]?.runs ?? 0) + 1;
          const runsNeeded = Math.max(0, target - Number(agg.runs));
          const maxLegalBalls = SCRIPTED_DEMO_OVERS_PER_INNINGS * 6;
          const ballsLeft = Math.max(0, maxLegalBalls - legalBalls);
          requiredRunRate =
            runsNeeded === 0 ? 0 : ballsLeft > 0 ? computeRunRate(runsNeeded, ballsLeft) : null;
        }

        await client.query(
          `UPDATE matches
           SET current_loop = $2,
               current_innings = $3,
               current_over = $4,
               status = 'live',
               updated_at = NOW()
           WHERE id = $1`,
          [matchId, loop, delivery.innings, currentOver],
        );

        // Idempotent prediction scoring: score the over when its 6th legal ball finishes
        // (and safely double-check the previous over whenever over/innings/loop advances).
        if (latest) {
          const prevLoop = Number(latest.loop);
          const prevInnings: 1 | 2 = Number(latest.innings) === 2 ? 2 : 1;
          const prevOver = Number(latest.over_num);
          if (
            prevLoop !== loop ||
            prevInnings !== delivery.innings ||
            prevOver !== delivery.over
          ) {
            const prevScore = await scoreCompletedOver(
              client,
              matchId,
              prevLoop,
              prevInnings,
              prevOver,
            );
            if (prevScore.scoredCount > 0) {
              scoredAnyPrediction = true;
            }
          }
        }

        if (delivery.isLegal && legalBalls > 0 && legalBalls % 6 === 0) {
          const curScore = await scoreCompletedOver(
            client,
            matchId,
            loop,
            delivery.innings,
            delivery.over,
          );
          if (curScore.scoredCount > 0) {
            scoredAnyPrediction = true;
          }
        }

        // Retention policy: keep only the most recent `retainedLoops` loops (default 10).
        if (deliveryIndex === 0 && loop > this.retainedLoops) {
          const minKeepLoop = loop - this.retainedLoops + 1;
          await client.query(
            `DELETE FROM balls WHERE match_id = $1 AND loop < $2`,
            [matchId, minKeepLoop],
          );
        }

        await client.query('COMMIT');

        const createdAt =
          row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at);

        savedBall = {
          type: 'ball',
          seq: Number(row.seq),
          matchId: row.match_id,
          loop: Number(row.loop),
          innings: row.innings === 2 ? 2 : 1,
          over: Number(row.over_num),
          ballInOver: Number(row.ball_in_over),
          deliveryIndex: Number(row.delivery_index),
          isLegal: Boolean(row.is_legal),
          runsOffBat: Number(row.runs_off_bat),
          extras: Number(row.extras),
          extraType: row.extra_type ?? null,
          totalRuns: Number(row.runs_off_bat) + Number(row.extras),
          isWicket: Boolean(row.is_wicket),
          wicketType: row.wicket_type ?? null,
          dismissedBatter: row.dismissed_batter ?? null,
          batter: row.batter,
          bowler: row.bowler,
          nonStriker: row.non_striker ?? null,
          commentary: row.commentary,
          commentarySource: row.commentary_source,
          createdAt,
          score: {
            runs: Number(agg.runs),
            wickets: Math.min(10, Number(agg.wickets)),
            legalBalls,
            overs: formatOvers(legalBalls),
            runRate: computeRunRate(Number(agg.runs), legalBalls),
            requiredRunRate,
          },
        };
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch {
          discardClient = true;
        }
        throw err;
      } finally {
        if (discardClient) {
          client.release(true);
        } else {
          client.release();
        }
      }

      // Broadcast strictly AFTER commit succeeds.
      if (savedBall && this.onBall) {
        this.onBall(savedBall);
      }

      if (scoredAnyPrediction && this.onOverScored) {
        Promise.resolve(this.onOverScored(matchId)).catch((err: unknown) => {
          this.onError(matchId, err);
        });
      }

      if (completedInnings && this.onInningsComplete) {
        Promise.resolve(
          this.onInningsComplete(matchId, completedInnings.loop, completedInnings.innings),
        ).catch((err: unknown) => {
          this.onError(matchId, err);
        });
      }

      return savedBall;
    } finally {
      this.inFlight.delete(matchId);
    }
  }
}
