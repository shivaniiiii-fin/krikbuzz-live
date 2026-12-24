import type { DbClient } from '../db.js';
import { getMatchById } from '../match/ballsRepo.js';
import { computeInningsScore, formatOvers } from '../match/scoring.js';
import type { BallRecord } from '../match/types.js';
import { computeBestBowler, computeTopScorer, verifyGroundedNumbers } from './askMatch.js';
import { extractJsonObject, type LlmClient } from './provider.js';

export interface InningsSummaryDTO {
  type: 'summary';
  matchId: string;
  loop: number;
  innings: 1 | 2;
  summaryText: string;
  highlights: string[];
  provider: string;
  createdAt: string;
}

interface SummaryDbRow {
  match_id: string;
  loop: number;
  innings: number;
  summary_text: string;
  highlights: string[] | string;
  provider: string;
  created_at: string | Date;
}

function toSummaryDto(row: SummaryDbRow): InningsSummaryDTO {
  const highlights = Array.isArray(row.highlights)
    ? row.highlights.filter((h): h is string => typeof h === 'string')
    : [];

  return {
    type: 'summary',
    matchId: row.match_id,
    loop: Number(row.loop),
    innings: Number(row.innings) === 2 ? 2 : 1,
    summaryText: row.summary_text,
    highlights,
    provider: row.provider,
    createdAt:
      row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

export async function getCachedInningsSummaries(
  db: DbClient,
  matchId: string,
  loop: number,
): Promise<InningsSummaryDTO[]> {
  const res = await db.query<SummaryDbRow>(
    `SELECT match_id, loop, innings, summary_text, highlights, provider, created_at
     FROM innings_summaries
     WHERE match_id = $1 AND loop = $2
     ORDER BY innings ASC`,
    [matchId, loop],
  );
  return res.rows.map(toSummaryDto);
}

/**
 * Generates (or returns cached) innings summary with exactly 3 highlights.
 * All numbers are calculated from PostgreSQL rows and verified against AI output.
 * Falls back cleanly to a deterministic template when AI is unavailable or inaccurate.
 */
export async function generateInningsSummary(
  db: DbClient,
  llm: LlmClient,
  input: { matchId: string; loop: number; innings: 1 | 2; timeoutMs?: number },
): Promise<InningsSummaryDTO | null> {
  const { matchId, loop, innings, timeoutMs = 5000 } = input;

  // 1. Check DB cache first (0 LLM calls if already generated).
  const cachedRes = await db.query<SummaryDbRow>(
    `SELECT match_id, loop, innings, summary_text, highlights, provider, created_at
     FROM innings_summaries
     WHERE match_id = $1 AND loop = $2 AND innings = $3`,
    [matchId, loop, innings],
  );
  if (cachedRes.rows[0]) {
    return toSummaryDto(cachedRes.rows[0]);
  }

  const match = await getMatchById(db, matchId);
  if (!match) return null;

  const ballsRes = await db.query<BallRecord>(
    `SELECT seq, match_id, loop, innings, over_num, ball_in_over, delivery_index,
            is_legal, runs_off_bat, extras, extra_type, is_wicket, wicket_type,
            dismissed_batter, batter, bowler, non_striker, commentary,
            commentary_source, created_at
     FROM balls
     WHERE match_id = $1 AND loop = $2 AND innings = $3
     ORDER BY seq ASC`,
    [matchId, loop, innings],
  );

  if (ballsRes.rows.length === 0) return null;

  const battingTeam = innings === 1 ? match.team_a : match.team_b;
  const scoring = computeInningsScore(
    ballsRes.rows.map((r) => ({
      innings,
      isLegal: Boolean(r.is_legal),
      runsOffBat: Number(r.runs_off_bat),
      extras: Number(r.extras),
      extraType: r.extra_type ?? null,
      isWicket: Boolean(r.is_wicket),
    })),
    innings,
  );
  const topScorer = computeTopScorer(ballsRes.rows, innings);
  const bestBowler = computeBestBowler(ballsRes.rows, innings);
  const bowlerOvers = bestBowler ? formatOvers(bestBowler.legalBalls) : '0.0';

  const templateSummary = `${battingTeam} posted ${scoring.runs}/${scoring.wickets} in ${scoring.overs} overs (RR ${scoring.runRate}).`;
  const templateHighlights = [
    topScorer
      ? `Top scorer: ${topScorer.name} with ${topScorer.runs} runs off ${topScorer.balls} balls.`
      : `Team total: ${scoring.runs} runs in ${scoring.overs} overs.`,
    bestBowler
      ? `Best bowler: ${bestBowler.name} with ${bestBowler.wickets} wicket(s) for ${bestBowler.runs} runs in ${bowlerOvers} overs.`
      : `${scoring.wickets} wicket(s) fell during the innings.`,
    `Boundaries & extras: ${scoring.fours} four(s), ${scoring.sixes} six(es), and ${scoring.extras} extra(s).`,
  ];

  const allowedNumbers = new Set<string>([
    String(innings),
    String(loop),
    String(scoring.runs),
    String(scoring.wickets),
    scoring.overs,
    String(scoring.runRate),
    String(scoring.extras),
    String(scoring.fours),
    String(scoring.sixes),
    ...(topScorer ? [String(topScorer.runs), String(topScorer.balls), String(topScorer.fours), String(topScorer.sixes)] : []),
    ...(bestBowler ? [String(bestBowler.wickets), String(bestBowler.runs), bowlerOvers] : []),
  ]);

  let summaryText = templateSummary;
  let highlights = templateHighlights;
  let provider = 'template';

  const llmRes = await llm.generate({
    systemInstruction:
      'Summarize the completed cricket innings using ONLY the verified JSON stats provided. ' +
      'Return strictly JSON: {"summary": string, "highlights": [string, string, string]} with EXACTLY 3 concise highlights. ' +
      'Never invent numbers, names, or events absent from the stats.',
    userPrompt: JSON.stringify({
      team: battingTeam,
      innings,
      runs: scoring.runs,
      wickets: scoring.wickets,
      overs: scoring.overs,
      runRate: scoring.runRate,
      fours: scoring.fours,
      sixes: scoring.sixes,
      extras: scoring.extras,
      topScorer,
      bestBowler: bestBowler ? { ...bestBowler, overs: bowlerOvers } : null,
    }),
    jsonMode: true,
    timeoutMs,
    maxOutputTokens: 320,
  });

  if (llmRes) {
    const parsed = extractJsonObject<{ summary?: unknown; highlights?: unknown }>(llmRes.text);
    const candidateSummary = typeof parsed?.summary === 'string' ? parsed.summary.trim() : '';
    const candidateHighlights = Array.isArray(parsed?.highlights)
      ? parsed.highlights.filter((h): h is string => typeof h === 'string' && h.trim().length > 0).map((h) => h.trim())
      : [];

    const valid =
      candidateSummary.length > 0 &&
      candidateSummary.length <= 280 &&
      candidateHighlights.length === 3 &&
      candidateHighlights.every((h) => h.length <= 200) &&
      verifyGroundedNumbers(candidateSummary, allowedNumbers) &&
      candidateHighlights.every((h) => verifyGroundedNumbers(h, allowedNumbers));

    if (valid) {
      summaryText = candidateSummary;
      highlights = candidateHighlights;
      provider = llmRes.provider;
    }
  }

  await db.query(
    `INSERT INTO innings_summaries (match_id, loop, innings, summary_text, highlights, provider)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6)
     ON CONFLICT (match_id, loop, innings) DO NOTHING`,
    [matchId, loop, innings, summaryText, JSON.stringify(highlights), provider],
  );

  const savedRes = await db.query<SummaryDbRow>(
    `SELECT match_id, loop, innings, summary_text, highlights, provider, created_at
     FROM innings_summaries
     WHERE match_id = $1 AND loop = $2 AND innings = $3`,
    [matchId, loop, innings],
  );

  return savedRes.rows[0] ? toSummaryDto(savedRes.rows[0]) : null;
}
