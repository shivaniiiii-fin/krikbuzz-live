import { describe, expect, it } from 'vitest';
import {
  attachScoresToBalls,
  computeInningsScore,
  computeMatchScoreboard,
  computeRunRate,
  formatOvers,
  totalRunsForBall,
} from '../match/scoring.js';
import { SCRIPTED_DEMO_MATCH } from '../match/scriptedMatch.js';
import type { BallRecord, ExtraType } from '../match/types.js';

function makeBall(
  overrides: Partial<{
    innings: 1 | 2;
    isLegal: boolean;
    runsOffBat: number;
    extras: number;
    extraType: ExtraType | null;
    isWicket: boolean;
  }> = {},
) {
  return {
    innings: 1 as const,
    isLegal: true,
    runsOffBat: 0,
    extras: 0,
    extraType: null,
    isWicket: false,
    ...overrides,
  };
}

describe('cricket scoring pure functions', () => {
  it('formats overs and computes run rate accurately', () => {
    expect(formatOvers(0)).toBe('0.0');
    expect(formatOvers(1)).toBe('0.1');
    expect(formatOvers(5)).toBe('0.5');
    expect(formatOvers(6)).toBe('1.0');
    expect(formatOvers(7)).toBe('1.1');
    expect(formatOvers(18)).toBe('3.0');
    expect(formatOvers(-3)).toBe('0.0');

    expect(computeRunRate(0, 0)).toBe(0);
    expect(computeRunRate(12, 6)).toBe(12);
    expect(computeRunRate(10, 4)).toBe(15);
  });

  it('handles wides, no-balls, byes, leg-byes, boundaries, and wickets', () => {
    const balls = [
      makeBall({ runsOffBat: 1 }), // 1 (legal 1)
      makeBall({ runsOffBat: 4 }), // 5 (legal 2)
      makeBall({ isLegal: false, extras: 1, extraType: 'wide' }), // 6 (illegal)
      makeBall({ isLegal: false, runsOffBat: 2, extras: 1, extraType: 'noball' }), // 9 (illegal)
      makeBall({ isLegal: true, extras: 2, extraType: 'bye' }), // 11 (legal 3)
      makeBall({ isLegal: true, extras: 1, extraType: 'legbye' }), // 12 (legal 4)
      makeBall({ runsOffBat: 6 }), // 18 (legal 5)
      makeBall({ isWicket: true }), // 18/1 (legal 6 -> 1.0)
      makeBall({ isLegal: false, extras: 2, extraType: 'wide' }), // 20/1 (still 1.0!)
    ];

    expect(totalRunsForBall(balls[3])).toBe(3);

    const score = computeInningsScore(balls, 1);
    expect(score).toEqual({
      innings: 1,
      runs: 20,
      wickets: 1,
      legalBalls: 6,
      overs: '1.0',
      runRate: 20,
      extras: 7,
      wides: 3,
      noBalls: 1,
      byes: 2,
      legByes: 1,
      fours: 1,
      sixes: 1,
    });
  });

  it('guards against wides/no-balls even if caller mistakenly sets isLegal=true and caps wickets at 10', () => {
    const balls = [
      makeBall({ isLegal: true, extras: 1, extraType: 'wide' }),
      makeBall({ isLegal: true, extras: 1, extraType: 'noball' }),
      ...Array.from({ length: 12 }, () => makeBall({ isWicket: true })),
    ];

    const score = computeInningsScore(balls, 1);
    expect(score.legalBalls).toBe(12);
    expect(score.overs).toBe('2.0');
    expect(score.wickets).toBe(10);
  });

  it('attaches cumulative scores with priorCounts accurately', () => {
    const rows: BallRecord[] = [
      {
        seq: 10,
        match_id: 'demo',
        loop: 1,
        innings: 1,
        over_num: 1,
        ball_in_over: 1,
        delivery_index: 7,
        is_legal: true,
        runs_off_bat: 4,
        extras: 0,
        extra_type: null,
        is_wicket: false,
        wicket_type: null,
        dismissed_batter: null,
        batter: 'A',
        bowler: 'B',
        non_striker: 'C',
        commentary: 'FOUR!',
        commentary_source: 'template',
        created_at: '2026-12-22T00:00:00.000Z',
      },
      {
        seq: 11,
        match_id: 'demo',
        loop: 1,
        innings: 1,
        over_num: 1,
        ball_in_over: 1,
        delivery_index: 8,
        is_legal: false,
        runs_off_bat: 0,
        extras: 1,
        extra_type: 'wide',
        is_wicket: false,
        wicket_type: null,
        dismissed_batter: null,
        batter: 'A',
        bowler: 'B',
        non_striker: 'C',
        commentary: 'Wide',
        commentary_source: 'template',
        created_at: '2026-12-22T00:00:02.000Z',
      },
    ];

    const prior = new Map([['1:1', { runs: 10, wickets: 1, legalBalls: 6 }]]);
    const scored = attachScoresToBalls(rows, prior);

    expect(scored[0].score).toEqual({ runs: 14, wickets: 1, legalBalls: 7, overs: '1.1', runRate: 12 });
    expect(scored[1].score).toEqual({ runs: 15, wickets: 1, legalBalls: 7, overs: '1.1', runRate: 12.86 });
  });

  it('computes match scoreboard across innings transition and target calculation', () => {
    const records: BallRecord[] = [
      {
        seq: 1,
        match_id: 'demo',
        loop: 2,
        innings: 1,
        over_num: 0,
        ball_in_over: 1,
        delivery_index: 0,
        is_legal: true,
        runs_off_bat: 6,
        extras: 0,
        extra_type: null,
        is_wicket: false,
        wicket_type: null,
        dismissed_batter: null,
        batter: 'R. Sharma',
        bowler: 'R. Siraj',
        non_striker: 'I. Kishan',
        commentary: 'Six!',
        commentary_source: 'template',
        created_at: '2026-12-22T00:00:00.000Z',
      },
      {
        seq: 2,
        match_id: 'demo',
        loop: 2,
        innings: 2,
        over_num: 0,
        ball_in_over: 1,
        delivery_index: 1,
        is_legal: true,
        runs_off_bat: 4,
        extras: 0,
        extra_type: null,
        is_wicket: false,
        wicket_type: null,
        dismissed_batter: null,
        batter: 'V. Kohli',
        bowler: 'J. Bumrah',
        non_striker: 'F. du Plessis',
        commentary: 'Four!',
        commentary_source: 'template',
        created_at: '2026-12-22T00:00:03.000Z',
      },
    ];

    const dtos = attachScoresToBalls(records);
    const sb = computeMatchScoreboard(dtos, {
      matchId: 'demo',
      teamA: 'MUM',
      teamB: 'BLR',
      currentLoop: 2,
      oversPerInnings: 3,
    });

    expect(sb.currentInnings).toBe(2);
    expect(sb.battingTeam).toBe('BLR');
    expect(sb.bowlingTeam).toBe('MUM');
    expect(sb.innings1.runs).toBe(6);
    expect(sb.innings2?.runs).toBe(4);
    expect(sb.target).toBe(7);
    expect(sb.requiredRuns).toBe(3);
    expect(sb.lastSeq).toBe(2);
    expect(sb.isComplete).toBe(false);
  });

  it('validates the seeded scripted T20 demo match has two complete innings and all event types', () => {
    const inn1 = SCRIPTED_DEMO_MATCH.filter((d) => d.innings === 1);
    const inn2 = SCRIPTED_DEMO_MATCH.filter((d) => d.innings === 2);

    expect(inn1.length).toBeGreaterThan(18);
    expect(inn2.length).toBeGreaterThan(18);

    const inn1Score = computeInningsScore(inn1, 1);
    const inn2Score = computeInningsScore(inn2, 2);

    expect(inn1Score.overs).toBe('3.0');
    expect(inn2Score.overs).toBe('3.0');
    expect(inn1Score.wides).toBeGreaterThan(0);
    expect(inn1Score.noBalls).toBeGreaterThan(0);
    expect(inn1Score.byes).toBeGreaterThan(0);
    expect(inn1Score.wickets).toBeGreaterThan(0);
    expect(inn1Score.fours).toBeGreaterThan(0);
    expect(inn1Score.sixes).toBeGreaterThan(0);

    expect(inn2Score.wides).toBeGreaterThan(0);
    expect(inn2Score.noBalls).toBeGreaterThan(0);
    expect(inn2Score.byes).toBeGreaterThan(0);
    expect(inn2Score.wickets).toBeGreaterThan(0);
    expect(inn2Score.fours).toBeGreaterThan(0);
    expect(inn2Score.sixes).toBeGreaterThan(0);
  });
});
