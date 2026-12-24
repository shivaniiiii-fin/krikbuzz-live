export interface User {
  id: string;
  email: string;
  name: string;
  role: 'fan' | 'admin';
}

export interface MatchSummary {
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

export interface AuthResponse {
  token: string;
  user: User;
}

export type ExtraType = 'wide' | 'noball' | 'bye' | 'legbye';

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
  commentarySource: 'template' | 'llm' | 'cache';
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

export interface BallsResponse {
  balls: BallDTO[];
  scoreboard: MatchScoreboard;
}

export type PredictionBucket = '0-5' | '6-10' | '11+';
export type PredictionStatus = 'open' | 'locked' | 'scored';

export interface PredictionWindow {
  loop: number;
  innings: 1 | 2;
  over: number;
  oversPerInnings: number;
}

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

export interface PredictionsResponse {
  matchId: string;
  predictions: PredictionDTO[];
  totalPoints: number;
  nextOver: PredictionWindow;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  totalPoints: number;
  scoredPredictions: number;
  exactHits: number;
}

export interface LeaderboardResponse {
  matchId: string;
  leaderboard: LeaderboardEntry[];
  nextOver: PredictionWindow;
}

export interface ChatMessageDTO {
  type: 'chat';
  seq: number;
  id: string;
  matchId: string;
  userId: string;
  userName: string;
  text: string;
  createdAt: string;
}

export interface AskSnapshot {
  loop: number;
  innings: 1 | 2;
  runs: number;
  wickets: number;
  overs: string;
  runRate: number;
  requiredRunRate: number | null;
  lastSeq: number;
}

export interface AskMatchResponse {
  answer: string;
  intent: string;
  intents?: string[];
  source: 'llm' | 'template' | 'cache' | 'refusal';
  matchId: string;
  snapshot?: AskSnapshot;
}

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

export class ApiError extends Error {
  status: number;
  retryAfterSeconds?: number;
  code?: string;

  constructor(message: string, status: number, extra?: { retryAfterSeconds?: number; code?: string }) {
    super(message);
    this.status = status;
    this.retryAfterSeconds = extra?.retryAfterSeconds;
    this.code = extra?.code;
  }
}

const TOKEN_STORAGE_KEY = 'krikbuzz_auth_token';

export function getStoredToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) {
      localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors (e.g., private browsing restrictions).
  }
}

async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (!headers.has('Content-Type') && init.body) {
    headers.set('Content-Type', 'application/json');
  }

  const token = getStoredToken();
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const response = await fetch(path, { ...init, headers });
  const data = (await response.json().catch(() => ({}))) as {
    error?: string;
    retryAfterSeconds?: number;
    code?: string;
  };

  if (!response.ok) {
    throw new ApiError(
      data.error || `Request failed with status ${response.status}`,
      response.status,
      { retryAfterSeconds: data.retryAfterSeconds, code: data.code },
    );
  }

  return data as T;
}

export function fetchHealth(): Promise<{ status: string }> {
  return apiRequest('/api/health');
}

export function fetchMatches(): Promise<{ matches: MatchSummary[] }> {
  return apiRequest('/api/matches');
}

export function fetchBalls(matchId: string, since = 0): Promise<BallsResponse> {
  return apiRequest(`/api/matches/${encodeURIComponent(matchId)}/balls?since=${since}`);
}

export function fetchPredictions(matchId: string): Promise<PredictionsResponse> {
  return apiRequest(`/api/matches/${encodeURIComponent(matchId)}/predictions`);
}

export function submitPrediction(
  matchId: string,
  payload: { innings: 1 | 2; over: number; bucket: PredictionBucket },
): Promise<{ prediction: PredictionDTO; nextOver: PredictionWindow }> {
  return apiRequest(`/api/matches/${encodeURIComponent(matchId)}/predictions`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function fetchLeaderboard(matchId: string): Promise<LeaderboardResponse> {
  return apiRequest(`/api/matches/${encodeURIComponent(matchId)}/leaderboard`);
}

export function fetchChatMessages(
  matchId: string,
  since = 0,
  limit = 50,
): Promise<{ messages: ChatMessageDTO[] }> {
  return apiRequest(
    `/api/matches/${encodeURIComponent(matchId)}/chat?since=${since}&limit=${limit}`,
  );
}

export function postChatMessage(
  matchId: string,
  text: string,
): Promise<{ message: ChatMessageDTO }> {
  return apiRequest(`/api/matches/${encodeURIComponent(matchId)}/chat`, {
    method: 'POST',
    body: JSON.stringify({ text }),
  });
}

export function askMatch(matchId: string, question: string): Promise<AskMatchResponse> {
  return apiRequest(`/api/matches/${encodeURIComponent(matchId)}/ask`, {
    method: 'POST',
    body: JSON.stringify({ question }),
  });
}

export function fetchSummaries(
  matchId: string,
): Promise<{ matchId: string; loop: number; summaries: InningsSummaryDTO[] }> {
  return apiRequest(`/api/matches/${encodeURIComponent(matchId)}/summaries`);
}

export function fetchMe(): Promise<{ user: User }> {
  return apiRequest('/api/auth/me');
}

export function signup(payload: {
  name: string;
  email: string;
  password: string;
}): Promise<AuthResponse> {
  return apiRequest('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function login(payload: { email: string; password: string }): Promise<AuthResponse> {
  return apiRequest('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}
