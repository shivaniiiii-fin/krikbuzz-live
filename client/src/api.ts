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
  lastSeq: number;
  currentOver: number;
  isComplete: boolean;
}

export interface BallsResponse {
  balls: BallDTO[];
  scoreboard: MatchScoreboard;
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
  const data = (await response.json().catch(() => ({}))) as { error?: string };

  if (!response.ok) {
    throw new Error(data.error || `Request failed with status ${response.status}`);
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
