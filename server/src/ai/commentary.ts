import crypto from 'node:crypto';
import type { DbClient } from '../db.js';
import type { BallDTO } from '../match/types.js';
import { extractJsonObject, type LlmClient } from './provider.js';

export interface CommentaryUpdateEvent {
  type: 'commentary';
  matchId: string;
  seq: number;
  commentary: string;
  commentarySource: 'llm' | 'cache';
}

export interface CommentaryServiceOptions {
  db: DbClient;
  llm: LlmClient;
  batchSize?: number;
  timeoutMs?: number;
  onUpdate?: (event: CommentaryUpdateEvent) => void;
}

/**
 * Computes a deterministic cache key from delivery content (independent of loop/seq)
 * so repeated loops of the scripted match cost zero LLM API calls.
 */
export function buildDeliveryCacheKey(ball: Pick<
  BallDTO,
  | 'innings'
  | 'over'
  | 'ballInOver'
  | 'deliveryIndex'
  | 'batter'
  | 'bowler'
  | 'runsOffBat'
  | 'extras'
  | 'extraType'
  | 'isWicket'
  | 'wicketType'
  | 'dismissedBatter'
>): string {
  const canonical = JSON.stringify({
    innings: ball.innings,
    over: ball.over,
    ballInOver: ball.ballInOver,
    deliveryIndex: ball.deliveryIndex,
    batter: ball.batter,
    bowler: ball.bowler,
    runsOffBat: ball.runsOffBat,
    extras: ball.extras,
    extraType: ball.extraType,
    isWicket: ball.isWicket,
    wicketType: ball.wicketType,
    dismissedBatter: ball.dismissedBatter,
  });
  return `v1:${crypto.createHash('sha256').update(canonical).digest('hex')}`;
}

/**
 * Collects all numeric values explicitly allowed in a generated commentary line
 * for a single ball (prevents hallucinated runs, overs, scores, or ball numbers).
 */
export function getAllowedNumbersForBall(ball: BallDTO): Set<string> {
  const allowed = new Set<string>([
    String(ball.runsOffBat),
    String(ball.extras),
    String(ball.totalRuns),
    String(ball.over),
    String(ball.over + 1),
    String(ball.ballInOver),
    String(ball.innings),
    `${ball.over}.${ball.ballInOver}`,
    String(ball.score.runs),
    String(ball.score.wickets),
    ball.score.overs,
  ]);
  return allowed;
}

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Strictly validates that an AI-generated commentary line:
 * 1. Is non-empty and concise (<= 220 chars).
 * 2. Mentions NO number absent from that ball's data.
 * 3. Mentions at least one player surname from that ball and NO unknown player initials like "X. Name".
 * 4. Does not contradict wicket/boundary/extra events.
 */
export function validateCommentaryLine(line: string, ball: BallDTO): boolean {
  const cleaned = line.trim();
  if (!cleaned || cleaned.length > 220) return false;

  // Reject any number not present in this ball's verified data.
  const numbersInText = cleaned.match(/\d+(?:\.\d+)?/g) ?? [];
  const allowedNumbers = getAllowedNumbersForBall(ball);
  for (const num of numbersInText) {
    if (!allowedNumbers.has(num)) {
      return false;
    }
  }

  // Extract player names allowed for this delivery (both full name and surname).
  const allowedNames = [ball.batter, ball.bowler, ball.nonStriker, ball.dismissedBatter]
    .filter((name): name is string => Boolean(name))
    .map((name) => name.trim());

  const allowedSurnames = allowedNames.map((n) => {
    const parts = n.split(/\s+/);
    return parts[parts.length - 1];
  });

  // Require at least one valid player surname to anchor the line to this delivery.
  const mentionsAllowedPlayer = allowedSurnames.some((surname) =>
    new RegExp(`\\b${escapeRegex(surname)}\\b`, 'i').test(cleaned),
  );
  if (!mentionsAllowedPlayer) return false;

  // Reject hallucinated abbreviated player names (e.g., "M. Dhoni", "K. Rahul") not in this ball.
  const initialNameMatches = cleaned.match(/\b[A-Z]\.\s+[A-Z][a-z]+/g) ?? [];
  for (const mentioned of initialNameMatches) {
    const normalizedMention = mentioned.replace(/\s+/g, ' ').toLowerCase();
    const isAllowed = allowedNames.some(
      (name) => name.replace(/\s+/g, ' ').toLowerCase() === normalizedMention,
    );
    if (!isAllowed) {
      return false;
    }
  }

  // Event-consistency checks against hallucinated wickets / boundaries / extras.
  const lower = cleaned.toLowerCase();
  if (!ball.isWicket && /\b(wicket|bowled|caught out|lbw|stumped|run out|dismissed)\b/.test(lower)) {
    return false;
  }
  if (ball.runsOffBat !== 6 && /\bsix\b/.test(lower)) {
    return false;
  }
  if (ball.runsOffBat !== 4 && /\bfour\b/.test(lower)) {
    return false;
  }
  if (ball.extraType !== 'wide' && /\bwide\b/.test(lower)) {
    return false;
  }
  if (ball.extraType !== 'noball' && /\bno[\s-]?ball\b/.test(lower)) {
    return false;
  }

  return true;
}

/**
 * Background commentary generator:
 * - Never blocks simulation, DB ball inserts, or live WebSocket delivery.
 * - Immediately reuses cached DB commentary for repeated loops (0 LLM calls).
 * - Batches uncached deliveries (~20 per LLM request) to protect free quotas.
 * - Validates every generated line and keeps the original template if invalid.
 */
export class BackgroundCommentaryService {
  private readonly db: DbClient;
  private readonly llm: LlmClient;
  private readonly batchSize: number;
  private readonly timeoutMs: number;
  private readonly onUpdate?: (event: CommentaryUpdateEvent) => void;

  private queue: BallDTO[] = [];
  private flushing = false;

  constructor(options: CommentaryServiceOptions) {
    this.db = options.db;
    this.llm = options.llm;
    this.batchSize = Math.max(1, options.batchSize ?? 20);
    this.timeoutMs = options.timeoutMs ?? 6000;
    this.onUpdate = options.onUpdate;
  }

  /**
   * Non-blocking enqueue called AFTER the ball is saved and broadcast.
   * Immediately checks `commentary_cache` in the background; queues uncached balls.
   */
  enqueue(ball: BallDTO): void {
    void this.handleEnqueuedBall(ball).catch(() => {
      // Never propagate commentary errors into the simulator.
    });
  }

  getQueueLength(): number {
    return this.queue.length;
  }

  private async handleEnqueuedBall(ball: BallDTO): Promise<void> {
    const cacheKey = buildDeliveryCacheKey(ball);
    const cached = await this.db.query<{ commentary: string }>(
      `SELECT commentary FROM commentary_cache WHERE cache_key = $1`,
      [cacheKey],
    );

    if (cached.rows[0]?.commentary) {
      const line = cached.rows[0].commentary;
      if (validateCommentaryLine(line, ball)) {
        await this.applyCommentaryUpdate(ball.matchId, ball.seq, line, 'cache');
        return;
      }
    }

    this.queue.push(ball);
    if (this.queue.length >= this.batchSize) {
      await this.flushBatch();
    }
  }

  /**
   * Processes queued deliveries in a single batched LLM call. Safe to call directly in tests.
   */
  async flushBatch(): Promise<number> {
    if (this.flushing || this.queue.length === 0) return 0;
    this.flushing = true;

    const batch = this.queue.splice(0, this.batchSize);
    let updatedCount = 0;

    try {
      const items = batch.map((ball, idx) => ({
        id: idx,
        innings: ball.innings,
        overBall: `${ball.over}.${ball.ballInOver}`,
        batter: ball.batter,
        bowler: ball.bowler,
        runsOffBat: ball.runsOffBat,
        extras: ball.extras,
        extraType: ball.extraType,
        isWicket: ball.isWicket,
        wicketType: ball.wicketType,
        dismissedBatter: ball.dismissedBatter,
      }));

      const response = await this.llm.generate({
        systemInstruction:
          'You are a crisp T20 cricket commentator. For each delivery JSON object, write ONE vivid commentary sentence (max 20 words). ' +
          'ONLY use the player names, numbers, and events explicitly present in that delivery object. ' +
          'Never invent scores, wickets, boundaries, extras, or players. ' +
          'Return strictly JSON: {"lines": [{"id": number, "commentary": string}]}.',
        userPrompt: JSON.stringify({ deliveries: items }),
        jsonMode: true,
        timeoutMs: this.timeoutMs,
        maxOutputTokens: 1200,
      });

      if (!response) {
        return 0;
      }

      const parsed = extractJsonObject<{
        lines?: Array<{ id?: unknown; commentary?: unknown }>;
      }>(response.text);
      if (!parsed || !Array.isArray(parsed.lines)) {
        return 0;
      }

      for (const item of parsed.lines) {
        if (typeof item.id !== 'number' || typeof item.commentary !== 'string') continue;
        const ball = batch[item.id];
        if (!ball) continue;

        const candidate = item.commentary.trim();
        if (!validateCommentaryLine(candidate, ball)) {
          continue; // Reject inaccurate/hallucinated commentary; keep template.
        }

        const cacheKey = buildDeliveryCacheKey(ball);
        await this.db.query(
          `INSERT INTO commentary_cache (cache_key, commentary, provider)
           VALUES ($1, $2, $3)
           ON CONFLICT (cache_key) DO NOTHING`,
          [cacheKey, candidate, response.provider],
        );

        await this.applyCommentaryUpdate(ball.matchId, ball.seq, candidate, 'llm');
        updatedCount += 1;
      }

      return updatedCount;
    } catch {
      // Any LLM/DB error keeps original template lines intact.
      return 0;
    } finally {
      this.flushing = false;
    }
  }

  private async applyCommentaryUpdate(
    matchId: string,
    seq: number,
    commentary: string,
    source: 'llm' | 'cache',
  ): Promise<void> {
    await this.db.query(
      `UPDATE balls SET commentary = $1, commentary_source = $2 WHERE match_id = $3 AND seq = $4`,
      [commentary, source, matchId, seq],
    );

    if (this.onUpdate) {
      this.onUpdate({
        type: 'commentary',
        matchId,
        seq,
        commentary,
        commentarySource: source,
      });
    }
  }
}
