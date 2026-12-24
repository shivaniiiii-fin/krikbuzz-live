import type {
  BallDTO,
  BallRecord,
  ExtraType,
  InningsScore,
  MatchScoreboard,
  ScoreSnapshot,
} from './types.js';

export interface ScoringBallInput {
  innings: 1 | 2;
  isLegal: boolean;
  runsOffBat: number;
  extras: number;
  extraType: ExtraType | null;
  isWicket: boolean;
}

export function totalRunsForBall(ball: Pick<ScoringBallInput, 'runsOffBat' | 'extras'>): number {
  return ball.runsOffBat + ball.extras;
}

export function formatOvers(legalBalls: number): string {
  const safeBalls = Math.max(0, Math.floor(legalBalls));
  const completedOvers = Math.floor(safeBalls / 6);
  const ballsInCurrentOver = safeBalls % 6;
  return `${completedOvers}.${ballsInCurrentOver}`;
}

export function computeRunRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  return Number(((runs * 6) / legalBalls).toFixed(2));
}

export function computeInningsScore(
  balls: ReadonlyArray<ScoringBallInput>,
  innings: 1 | 2 = 1,
): InningsScore {
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  let extras = 0;
  let wides = 0;
  let noBalls = 0;
  let byes = 0;
  let legByes = 0;
  let fours = 0;
  let sixes = 0;

  for (const ball of balls) {
    if (ball.innings !== innings) continue;

    runs += totalRunsForBall(ball);
    extras += ball.extras;

    if (ball.extraType === 'wide') wides += ball.extras;
    else if (ball.extraType === 'noball') noBalls += ball.extras;
    else if (ball.extraType === 'bye') byes += ball.extras;
    else if (ball.extraType === 'legbye') legByes += ball.extras;

    if (ball.runsOffBat === 4) fours += 1;
    if (ball.runsOffBat === 6) sixes += 1;

    if (ball.isWicket) {
      wickets = Math.min(10, wickets + 1);
    }

    // Only legal deliveries (not wides or no-balls) count toward overs.
    if (ball.isLegal && ball.extraType !== 'wide' && ball.extraType !== 'noball') {
      legalBalls += 1;
    }
  }

  return {
    innings,
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: computeRunRate(runs, legalBalls),
    extras,
    wides,
    noBalls,
    byes,
    legByes,
    fours,
    sixes,
  };
}

export function toScoreSnapshot(inningsScore: InningsScore): ScoreSnapshot {
  return {
    runs: inningsScore.runs,
    wickets: inningsScore.wickets,
    legalBalls: inningsScore.legalBalls,
    overs: inningsScore.overs,
    runRate: inningsScore.runRate,
  };
}

export function normalizeBallRow(row: BallRecord): Omit<BallDTO, 'score'> {
  const createdAt =
    row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at);

  return {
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
  };
}

/**
 * Purely converts ordered BallRecord rows into BallDTOs with cumulative
 * server-computed scores per (loop, innings).
 */
export function attachScoresToBalls(
  rows: ReadonlyArray<BallRecord>,
  priorCounts: Map<string, { runs: number; wickets: number; legalBalls: number }> = new Map(),
): BallDTO[] {
  const state = new Map<string, { runs: number; wickets: number; legalBalls: number }>();
  for (const [key, val] of priorCounts.entries()) {
    state.set(key, { ...val });
  }

  return rows.map((row) => {
    const base = normalizeBallRow(row);
    const key = `${base.loop}:${base.innings}`;
    const current = state.get(key) ?? { runs: 0, wickets: 0, legalBalls: 0 };

    current.runs += base.totalRuns;
    if (base.isWicket) {
      current.wickets = Math.min(10, current.wickets + 1);
    }
    if (base.isLegal && base.extraType !== 'wide' && base.extraType !== 'noball') {
      current.legalBalls += 1;
    }
    state.set(key, current);

    return {
      ...base,
      score: {
        runs: current.runs,
        wickets: current.wickets,
        legalBalls: current.legalBalls,
        overs: formatOvers(current.legalBalls),
        runRate: computeRunRate(current.runs, current.legalBalls),
      },
    };
  });
}

export interface ScoreboardMeta {
  matchId: string;
  teamA: string;
  teamB: string;
  currentLoop: number;
  oversPerInnings?: number;
}

/**
 * Pure scoreboard computation for a match's active loop.
 */
export function computeMatchScoreboard(
  balls: ReadonlyArray<BallDTO>,
  meta: ScoreboardMeta,
): MatchScoreboard {
  const loopBalls = balls
    .filter((ball) => ball.loop === meta.currentLoop)
    .sort((a, b) => a.seq - b.seq);

  const innings1Balls = loopBalls.filter((b) => b.innings === 1);
  const innings2Balls = loopBalls.filter((b) => b.innings === 2);

  const innings1 = computeInningsScore(innings1Balls, 1);
  const hasInnings2 = innings2Balls.length > 0;
  const innings2 = hasInnings2 ? computeInningsScore(innings2Balls, 2) : null;

  const currentInnings: 1 | 2 = hasInnings2 ? 2 : 1;
  const battingTeam = currentInnings === 1 ? meta.teamA : meta.teamB;
  const bowlingTeam = currentInnings === 1 ? meta.teamB : meta.teamA;

  const target = hasInnings2 ? innings1.runs + 1 : null;
  const requiredRuns =
    target !== null && innings2 !== null ? Math.max(0, target - innings2.runs) : null;

  const lastBall = loopBalls[loopBalls.length - 1];
  const lastSeq = lastBall ? lastBall.seq : 0;
  const currentOver = Math.floor((hasInnings2 ? innings2!.legalBalls : innings1.legalBalls) / 6);

  const maxLegalBalls = meta.oversPerInnings ? meta.oversPerInnings * 6 : null;
  const ballsRemaining =
    maxLegalBalls !== null && innings2 !== null
      ? Math.max(0, maxLegalBalls - innings2.legalBalls)
      : null;
  const requiredRunRate =
    requiredRuns !== null && ballsRemaining !== null && ballsRemaining > 0
      ? computeRunRate(requiredRuns, ballsRemaining)
      : requiredRuns === 0
        ? 0
        : null;

  const isComplete = Boolean(
    innings2 &&
      target !== null &&
      (innings2.runs >= target ||
        innings2.wickets >= 10 ||
        (maxLegalBalls !== null && innings2.legalBalls >= maxLegalBalls)),
  );

  return {
    matchId: meta.matchId,
    teamA: meta.teamA,
    teamB: meta.teamB,
    loop: meta.currentLoop,
    currentInnings,
    battingTeam,
    bowlingTeam,
    innings1,
    innings2,
    target,
    requiredRuns,
    requiredRunRate,
    lastSeq,
    currentOver,
    isComplete,
  };
}
