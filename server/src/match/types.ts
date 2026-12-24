export type ExtraType = 'wide' | 'noball' | 'bye' | 'legbye';

export type CommentarySource = 'template' | 'llm' | 'cache';

export interface ScriptedDelivery {
  innings: 1 | 2;
  deliveryIndex: number;
  over: number;
  ballInOver: number;
  isLegal: boolean;
  runsOffBat: number;
  extras: number;
  extraType: ExtraType | null;
  isWicket: boolean;
  wicketType: string | null;
  dismissedBatter: string | null;
  batter: string;
  bowler: string;
  nonStriker: string | null;
  commentary: string;
}

export interface BallRecord {
  seq: number;
  match_id: string;
  loop: number;
  innings: 1 | 2;
  over_num: number;
  ball_in_over: number;
  delivery_index: number;
  is_legal: boolean;
  runs_off_bat: number;
  extras: number;
  extra_type: ExtraType | null;
  is_wicket: boolean;
  wicket_type: string | null;
  dismissed_batter: string | null;
  batter: string;
  bowler: string;
  non_striker: string | null;
  commentary: string;
  commentary_source: CommentarySource;
  created_at: string | Date;
}

export interface ScoreSnapshot {
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  requiredRunRate?: number | null;
}

export interface BallDTO {
  type: 'ball';
  seq: number;
  matchId: string;
  loop: number;
  innings: 1 | 2;
  over: number;
  ballInOver: number;
  deliveryIndex: number;
  isLegal: boolean;
  runsOffBat: number;
  extras: number;
  extraType: ExtraType | null;
  totalRuns: number;
  isWicket: boolean;
  wicketType: string | null;
  dismissedBatter: string | null;
  batter: string;
  bowler: string;
  nonStriker: string | null;
  commentary: string;
  commentarySource: CommentarySource;
  createdAt: string;
  score: ScoreSnapshot;
}

export interface InningsScore {
  innings: 1 | 2;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  extras: number;
  wides: number;
  noBalls: number;
  byes: number;
  legByes: number;
  fours: number;
  sixes: number;
}

export interface MatchScoreboard {
  matchId: string;
  teamA: string;
  teamB: string;
  loop: number;
  currentInnings: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  innings1: InningsScore;
  innings2: InningsScore | null;
  target: number | null;
  requiredRuns: number | null;
  requiredRunRate: number | null;
  lastSeq: number;
  currentOver: number;
  isComplete: boolean;
}
