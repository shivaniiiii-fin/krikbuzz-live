import { useCallback, useEffect, useRef, useState } from 'react';
import {
  fetchBalls,
  fetchChatMessages,
  fetchLeaderboard,
  fetchSummaries,
  type BallDTO,
  type ChatMessageDTO,
  type InningsSummaryDTO,
  type LeaderboardEntry,
  type MatchSummary,
  type PredictionWindow,
  type User,
} from '../api';
import { AskPanel } from './AskPanel';
import { ChatPanel } from './ChatPanel';
import { LeaderboardPanel } from './LeaderboardPanel';
import { PredictionsPanel } from './PredictionsPanel';

type ConnectionState = 'connecting' | 'live' | 'reconnecting' | 'error';
type ActiveTab = 'feed' | 'predict' | 'board' | 'chat' | 'ask';

interface LiveScoreView {
  loop: number;
  innings: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  overs: string;
  runRate: number;
  requiredRunRate: number | null;
  innings1Runs: number | null;
  innings1Wickets: number | null;
  innings1Overs: string | null;
  target: number | null;
}

interface LiveMatchProps {
  match: MatchSummary;
  user: User | null;
}

const MAX_FEED_BALLS = 24;
const MAX_CHAT_MESSAGES = 80;
const MAX_RECONNECT_DELAY_MS = 15_000;

const TABS: ReadonlyArray<{ id: ActiveTab; label: string }> = [
  { id: 'feed', label: 'Feed' },
  { id: 'predict', label: 'Predict' },
  { id: 'board', label: 'Board' },
  { id: 'chat', label: 'Chat' },
  { id: 'ask', label: 'Ask' },
];

function buildWsUrl(matchId: string, since: number): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws?matchId=${encodeURIComponent(matchId)}&since=${since}`;
}

function getBallBadge(ball: BallDTO): { label: string; ariaLabel: string; className: string } {
  if (ball.isWicket) {
    return { label: 'W', ariaLabel: 'Wicket', className: 'bg-rose-500 text-white' };
  }
  if (ball.extraType === 'wide') {
    return {
      label: `${ball.extras}WD`,
      ariaLabel: `Wide, ${ball.extras} extra${ball.extras === 1 ? '' : 's'}`,
      className: 'bg-amber-500/25 text-amber-200 ring-1 ring-amber-400/50',
    };
  }
  if (ball.extraType === 'noball') {
    return {
      label: 'NB',
      ariaLabel: 'No ball',
      className: 'bg-amber-500/25 text-amber-200 ring-1 ring-amber-400/50',
    };
  }
  if (ball.extraType === 'bye') {
    return {
      label: `${ball.extras}B`,
      ariaLabel: `Bye, ${ball.extras} extra${ball.extras === 1 ? '' : 's'}`,
      className: 'bg-sky-500/25 text-sky-200 ring-1 ring-sky-400/50',
    };
  }
  if (ball.extraType === 'legbye') {
    return {
      label: `${ball.extras}LB`,
      ariaLabel: `Leg bye, ${ball.extras} extra${ball.extras === 1 ? '' : 's'}`,
      className: 'bg-sky-500/25 text-sky-200 ring-1 ring-sky-400/50',
    };
  }
  if (ball.runsOffBat === 6) {
    return { label: '6', ariaLabel: 'Six runs', className: 'bg-emerald-500 text-slate-950' };
  }
  if (ball.runsOffBat === 4) {
    return { label: '4', ariaLabel: 'Four runs', className: 'bg-indigo-500 text-white' };
  }
  return {
    label: String(ball.runsOffBat),
    ariaLabel:
      ball.runsOffBat === 0
        ? 'Dot ball'
        : `${ball.runsOffBat} run${ball.runsOffBat === 1 ? '' : 's'}`,
    className: 'bg-slate-800 text-slate-200 ring-1 ring-slate-700',
  };
}

function getSummaryProviderLabel(provider: InningsSummaryDTO['provider']): string {
  if (provider === 'gemini') return '✓ AI · Gemini';
  if (provider === 'groq') return '✓ AI · Groq';
  return '● Stats Summary';
}

function ScoreboardSkeleton() {
  return (
    <div className="mt-4 animate-pulse space-y-4" aria-busy="true">
      <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-4">
        <div className="h-3 w-36 rounded bg-slate-800" />
        <div className="mt-2.5 h-9 w-44 rounded bg-slate-800" />
        <div className="mt-3 flex flex-wrap gap-2">
          <div className="h-6 w-20 rounded bg-slate-800" />
          <div className="h-6 w-20 rounded bg-slate-800" />
        </div>
      </div>
      <div className="grid grid-cols-5 gap-1 rounded-lg bg-slate-950/70 p-1">
        {TABS.map((t) => (
          <div key={t.id} className="h-9 rounded-md bg-slate-800/80" />
        ))}
      </div>
      <div className="space-y-2">
        <div className="h-16 rounded-lg bg-slate-950/60" />
        <div className="h-16 rounded-lg bg-slate-950/60" />
        <div className="h-16 rounded-lg bg-slate-950/60" />
      </div>
      <span className="sr-only" role="status">
        Loading live scoreboard...
      </span>
    </div>
  );
}

function deriveScoreViewFromBall(
  prev: LiveScoreView | null,
  ball: BallDTO,
  match: MatchSummary,
): LiveScoreView {
  const sameLoop = prev && prev.loop === ball.loop;
  const innings1Runs =
    ball.innings === 1 ? ball.score.runs : sameLoop ? prev.innings1Runs : null;
  const innings1Wickets =
    ball.innings === 1 ? ball.score.wickets : sameLoop ? prev.innings1Wickets : null;
  const innings1Overs =
    ball.innings === 1 ? ball.score.overs : sameLoop ? prev.innings1Overs : null;

  const target = ball.innings === 2 && innings1Runs !== null ? innings1Runs + 1 : null;

  return {
    loop: ball.loop,
    innings: ball.innings,
    battingTeam: ball.innings === 1 ? match.team_a : match.team_b,
    bowlingTeam: ball.innings === 1 ? match.team_b : match.team_a,
    runs: ball.score.runs,
    wickets: ball.score.wickets,
    overs: ball.score.overs,
    runRate: ball.score.runRate,
    requiredRunRate:
      ball.innings === 2 ? (ball.score.requiredRunRate ?? (sameLoop ? prev.requiredRunRate : null)) : null,
    innings1Runs,
    innings1Wickets,
    innings1Overs,
    target,
  };
}

export function LiveMatch({ match, user }: LiveMatchProps) {
  const [activeTab, setActiveTab] = useState<ActiveTab>('feed');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [matchRetryNonce, setMatchRetryNonce] = useState(0);
  const [connectionState, setConnectionState] = useState<ConnectionState>('connecting');
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const [balls, setBalls] = useState<BallDTO[]>([]);
  const [scoreView, setScoreView] = useState<LiveScoreView | null>(null);

  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [leaderboardLoading, setLeaderboardLoading] = useState(true);
  const [leaderboardError, setLeaderboardError] = useState<string | null>(null);
  const [nextOver, setNextOver] = useState<PredictionWindow | null>(null);
  const [predictionsRefreshSignal, setPredictionsRefreshSignal] = useState(0);

  const [chatMessages, setChatMessages] = useState<ChatMessageDTO[]>([]);
  const [chatLoading, setChatLoading] = useState(true);
  const [chatError, setChatError] = useState<string | null>(null);
  const [summaries, setSummaries] = useState<InningsSummaryDTO[]>([]);

  const lastSeqRef = useRef<number>(0);
  const lastChatSeqRef = useRef<number>(0);
  const lastBallOverKeyRef = useRef<string>('');
  const reconnectTimerRef = useRef<number | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const cancelledRef = useRef(false);
  const matchRef = useRef<MatchSummary>(match);
  const activeMatchIdRef = useRef<string>(match.id);
  const tabRefs = useRef<Record<ActiveTab, HTMLButtonElement | null>>({
    feed: null,
    predict: null,
    board: null,
    chat: null,
    ask: null,
  });

  matchRef.current = match;
  activeMatchIdRef.current = match.id;

  const appendChatMessage = useCallback((message: ChatMessageDTO) => {
    if (message.seq > lastChatSeqRef.current) {
      lastChatSeqRef.current = message.seq;
    }
    setChatMessages((prev) => {
      if (prev.some((existing) => existing.id === message.id || existing.seq === message.seq)) {
        return prev;
      }
      return [...prev, message].sort((a, b) => a.seq - b.seq).slice(-MAX_CHAT_MESSAGES);
    });
  }, []);

  const loadLeaderboard = useCallback(async () => {
    const targetMatchId = match.id;
    setLeaderboardLoading(true);
    setLeaderboardError(null);
    try {
      const lb = await fetchLeaderboard(targetMatchId);
      if (activeMatchIdRef.current !== targetMatchId) return;
      setLeaderboard(lb.leaderboard);
      setNextOver(lb.nextOver);
    } catch (err: unknown) {
      if (activeMatchIdRef.current !== targetMatchId) return;
      setLeaderboardError(err instanceof Error ? err.message : 'Unable to load leaderboard.');
    } finally {
      if (activeMatchIdRef.current === targetMatchId) {
        setLeaderboardLoading(false);
      }
    }
  }, [match.id]);

  const loadChat = useCallback(async () => {
    const targetMatchId = match.id;
    setChatLoading(true);
    setChatError(null);
    try {
      const chatRes = await fetchChatMessages(targetMatchId, 0, 50);
      if (activeMatchIdRef.current !== targetMatchId) return;
      for (const msg of chatRes.messages) {
        appendChatMessage(msg);
      }
    } catch (err: unknown) {
      if (activeMatchIdRef.current !== targetMatchId) return;
      setChatError(err instanceof Error ? err.message : 'Unable to load chat.');
    } finally {
      if (activeMatchIdRef.current === targetMatchId) {
        setChatLoading(false);
      }
    }
  }, [match.id, appendChatMessage]);

  useEffect(() => {
    lastChatSeqRef.current = 0;
    setLeaderboard([]);
    setNextOver(null);
    setChatMessages([]);
    setSummaries([]);

    void loadLeaderboard();
    void loadChat();

    const targetMatchId = match.id;
    fetchSummaries(targetMatchId)
      .then((res) => {
        if (activeMatchIdRef.current !== targetMatchId) return;
        setSummaries(res.summaries);
      })
      .catch(() => {
        // Optional enhancement; never block live feed if summary load fails.
      });
  }, [match.id, loadLeaderboard, loadChat]);

  useEffect(() => {
    cancelledRef.current = false;
    lastSeqRef.current = 0;
    lastBallOverKeyRef.current = '';
    setLoading(true);
    setLoadError(null);
    setBalls([]);
    setScoreView(null);
    setConnectionState('connecting');
    setReconnectAttempt(0);

    const matchId = match.id;

    function applyIncomingBall(ball: BallDTO) {
      if (ball.seq <= lastSeqRef.current) return;
      lastSeqRef.current = ball.seq;

      setBalls((prev) => {
        if (prev.some((existing) => existing.seq === ball.seq)) {
          return prev;
        }
        return [ball, ...prev].sort((a, b) => b.seq - a.seq).slice(0, MAX_FEED_BALLS);
      });

      setScoreView((prev) => deriveScoreViewFromBall(prev, ball, matchRef.current));

      const overKey = `${ball.loop}:${ball.innings}:${ball.over}`;
      if (overKey !== lastBallOverKeyRef.current) {
        lastBallOverKeyRef.current = overKey;
        setPredictionsRefreshSignal((n) => n + 1);
        // Refresh nextOver window from leaderboard endpoint when over/innings/loop changes.
        fetchLeaderboard(matchId)
          .then((lb) => {
            if (cancelledRef.current) return;
            setLeaderboard(lb.leaderboard);
            setNextOver(lb.nextOver);
          })
          .catch(() => {
            // Keep existing state silently on transient refresh failure.
          });
      }
    }

    function connectWebSocket(attempt: number) {
      if (cancelledRef.current) return;

      const wsUrl = buildWsUrl(matchId, lastSeqRef.current);
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        if (cancelledRef.current) {
          ws.close();
          return;
        }
        setConnectionState('live');
        setReconnectAttempt(0);

        // On reconnect, catch up missed chat messages and leaderboard state without duplicates.
        if (attempt > 0) {
          fetchChatMessages(matchId, lastChatSeqRef.current, 100)
            .then((chatRes) => {
              if (cancelledRef.current) return;
              for (const msg of chatRes.messages) {
                appendChatMessage(msg);
              }
            })
            .catch(() => {});

          fetchLeaderboard(matchId)
            .then((lb) => {
              if (cancelledRef.current) return;
              setLeaderboard(lb.leaderboard);
              setNextOver(lb.nextOver);
              setPredictionsRefreshSignal((n) => n + 1);
            })
            .catch(() => {});
        }
      };

      ws.onmessage = (event) => {
        if (cancelledRef.current) return;
        try {
          const payload = JSON.parse(String(event.data)) as {
            type?: string;
            leaderboard?: LeaderboardEntry[];
            commentary?: string;
            commentarySource?: 'llm' | 'cache';
            seq?: number;
          } & Partial<BallDTO> &
            Partial<ChatMessageDTO> &
            Partial<InningsSummaryDTO>;

          if (payload.type === 'ball' && typeof payload.seq === 'number') {
            applyIncomingBall(payload as BallDTO);
          } else if (
            payload.type === 'commentary' &&
            typeof payload.seq === 'number' &&
            typeof payload.commentary === 'string'
          ) {
            setBalls((prev) =>
              prev.map((ball) =>
                ball.seq === payload.seq
                  ? {
                      ...ball,
                      commentary: payload.commentary!,
                      commentarySource: payload.commentarySource ?? 'llm',
                    }
                  : ball,
              ),
            );
          } else if (payload.type === 'summary' && typeof payload.summaryText === 'string') {
            const incoming = payload as InningsSummaryDTO;
            setSummaries((prev) => {
              const filtered = prev.filter(
                (s) => !(s.loop === incoming.loop && s.innings === incoming.innings),
              );
              return [...filtered, incoming].sort((a, b) => a.innings - b.innings);
            });
          } else if (payload.type === 'chat' && typeof payload.id === 'string') {
            appendChatMessage(payload as ChatMessageDTO);
          } else if (payload.type === 'leaderboard' && Array.isArray(payload.leaderboard)) {
            setLeaderboard(payload.leaderboard);
            setPredictionsRefreshSignal((n) => n + 1);
          }
        } catch {
          // Ignore malformed messages safely.
        }
      };

      ws.onclose = () => {
        if (cancelledRef.current) return;
        const nextAttempt = attempt + 1;
        setConnectionState('reconnecting');
        setReconnectAttempt(nextAttempt);
        const delay = Math.min(1000 * 2 ** (nextAttempt - 1), MAX_RECONNECT_DELAY_MS);
        reconnectTimerRef.current = window.setTimeout(() => {
          connectWebSocket(nextAttempt);
        }, delay);
      };

      ws.onerror = () => {
        ws.close();
      };
    }

    // 1. Fetch historical balls first (server-computed scoreboard included).
    fetchBalls(matchId, 0)
      .then((data) => {
        if (cancelledRef.current) return;

        const sortedAsc = [...data.balls].sort((a, b) => a.seq - b.seq);
        const newest = sortedAsc[sortedAsc.length - 1];
        lastSeqRef.current = newest ? newest.seq : 0;
        if (newest) {
          lastBallOverKeyRef.current = `${newest.loop}:${newest.innings}:${newest.over}`;
        }

        setBalls([...sortedAsc].reverse().slice(0, MAX_FEED_BALLS));

        const sb = data.scoreboard;
        const activeInnings = sb.currentInnings === 2 && sb.innings2 ? sb.innings2 : sb.innings1;
        setScoreView({
          loop: sb.loop,
          innings: sb.currentInnings,
          battingTeam: sb.battingTeam,
          bowlingTeam: sb.bowlingTeam,
          runs: activeInnings.runs,
          wickets: activeInnings.wickets,
          overs: activeInnings.overs,
          runRate: activeInnings.runRate,
          requiredRunRate: sb.requiredRunRate,
          innings1Runs: sb.innings1.runs,
          innings1Wickets: sb.innings1.wickets,
          innings1Overs: sb.innings1.overs,
          target: sb.target,
        });

        setLoading(false);

        // 2. Connect WebSocket starting strictly after lastSeq so zero deliveries are lost.
        connectWebSocket(0);
      })
      .catch((err: unknown) => {
        if (cancelledRef.current) return;
        setLoadError(err instanceof Error ? err.message : 'Unable to load match feed.');
        setConnectionState('error');
        setLoading(false);
      });

    return () => {
      cancelledRef.current = true;
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
      }
      if (wsRef.current) {
        wsRef.current.onclose = null;
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [match.id, appendChatMessage, matchRetryNonce]);

  function handleTabKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, currentIndex: number) {
    let nextIndex = -1;
    if (event.key === 'ArrowRight') {
      nextIndex = (currentIndex + 1) % TABS.length;
    } else if (event.key === 'ArrowLeft') {
      nextIndex = (currentIndex - 1 + TABS.length) % TABS.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = TABS.length - 1;
    }
    if (nextIndex === -1) return;

    event.preventDefault();
    const nextTab = TABS[nextIndex];
    setActiveTab(nextTab.id);
    tabRefs.current[nextTab.id]?.focus();
  }

  const statusSymbol =
    connectionState === 'live'
      ? '●'
      : connectionState === 'reconnecting'
        ? '⟳'
        : connectionState === 'error'
          ? '▲'
          : '○';

  const statusLabel =
    connectionState === 'live'
      ? 'Live'
      : connectionState === 'reconnecting'
        ? reconnectAttempt > 1
          ? `Reconnecting (${reconnectAttempt})...`
          : 'Reconnecting...'
        : connectionState === 'error'
          ? 'Disconnected'
          : 'Connecting...';

  const currentLoopSummaries = summaries.filter((s) => s.loop === (scoreView?.loop ?? s.loop));

  return (
    <section
      aria-labelledby="scoreboard-heading"
      className="min-w-0 rounded-xl border border-slate-800 bg-slate-900 p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h2 id="scoreboard-heading" className="break-words text-base font-semibold text-slate-100 sm:text-lg">
            {match.title}
          </h2>
          <p className="mt-0.5 break-words text-xs text-slate-400">
            {match.team_a} vs {match.team_b} &middot; Loop {scoreView?.loop ?? match.current_loop}
          </p>
        </div>

        <span
          aria-live="polite"
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
            connectionState === 'live'
              ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30'
              : connectionState === 'reconnecting' || connectionState === 'connecting'
                ? 'bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/30'
                : 'bg-rose-500/15 text-rose-300 ring-1 ring-rose-500/30'
          }`}
        >
          <span aria-hidden="true" className={connectionState === 'reconnecting' ? 'inline-block animate-spin' : ''}>
            {statusSymbol}
          </span>
          {statusLabel}
        </span>
      </div>

      {!loading && !loadError && connectionState === 'reconnecting' && (
        <div
          role="status"
          aria-live="polite"
          className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
        >
          Live connection lost. Showing last saved state while reconnecting automatically
          {reconnectAttempt > 1 ? ` (attempt ${reconnectAttempt})` : ''}.
        </div>
      )}

      {!loading && !loadError && connectionState === 'error' && (
        <div
          role="alert"
          className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
        >
          <span>Live updates are disconnected.</span>
          <button
            type="button"
            onClick={() => setMatchRetryNonce((n) => n + 1)}
            className="rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-100 hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
          >
            Reconnect
          </button>
        </div>
      )}

      {loading && <ScoreboardSkeleton />}

      {!loading && loadError && (
        <div className="mt-4 rounded-lg border border-rose-500/30 bg-rose-500/10 p-4">
          <p role="alert" className="text-sm font-medium text-rose-200">
            {loadError}
          </p>
          <p className="mt-1 text-xs text-slate-300">
            Please check your connection and try loading the match again.
          </p>
          <button
            type="button"
            onClick={() => setMatchRetryNonce((n) => n + 1)}
            className="mt-3 rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
          >
            Retry
          </button>
        </div>
      )}

      {!loading && !loadError && scoreView && (
        <>
          <div
            aria-live="polite"
            aria-label={`Innings ${scoreView.innings}, ${scoreView.battingTeam} ${scoreView.runs} for ${scoreView.wickets} in ${scoreView.overs} overs, run rate ${scoreView.runRate}${scoreView.innings === 2 && scoreView.requiredRunRate !== null ? `, required run rate ${scoreView.requiredRunRate}` : ''}`}
            className="mt-4 rounded-lg border border-slate-800 bg-slate-950/80 p-4"
          >
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0">
                <p className="break-words text-xs font-semibold uppercase tracking-wide text-emerald-400">
                  Innings {scoreView.innings} &middot; {scoreView.battingTeam} batting
                </p>
                <p className="mt-1 text-3xl font-bold tabular-nums tracking-tight text-white sm:text-4xl">
                  {scoreView.runs}/{scoreView.wickets}
                  <span className="ml-2 text-base font-medium text-slate-400 sm:text-lg">
                    ({scoreView.overs} ov)
                  </span>
                </p>
              </div>

              {scoreView.innings === 2 && scoreView.target !== null && (
                <div className="rounded-md border border-slate-800 bg-slate-900/80 px-3 py-2 sm:text-right">
                  <p className="text-xs font-semibold tabular-nums text-slate-100">
                    Target {scoreView.target}
                  </p>
                  <p className="mt-0.5 break-words text-[11px] tabular-nums text-slate-400">
                    {match.team_a}: {scoreView.innings1Runs}/{scoreView.innings1Wickets} (
                    {scoreView.innings1Overs})
                  </p>
                </div>
              )}
            </div>

            <div className="mt-3 flex flex-wrap gap-2">
              <span className="inline-flex items-center rounded-md bg-slate-900 px-2.5 py-1 text-xs font-medium tabular-nums text-slate-200 ring-1 ring-slate-800">
                RR <span className="ml-1.5 font-semibold text-white">{scoreView.runRate}</span>
              </span>
              {scoreView.innings === 2 && scoreView.requiredRunRate !== null && (
                <span className="inline-flex items-center rounded-md bg-amber-500/10 px-2.5 py-1 text-xs font-medium tabular-nums text-amber-200 ring-1 ring-amber-500/30">
                  RRR <span className="ml-1.5 font-semibold text-amber-100">{scoreView.requiredRunRate}</span>
                </span>
              )}
            </div>
          </div>

          <div
            role="tablist"
            aria-label="Match sections"
            className="mt-4 grid grid-cols-5 gap-1 rounded-lg bg-slate-950/80 p-1"
          >
            {TABS.map((tab, idx) => (
              <button
                key={tab.id}
                ref={(el) => {
                  tabRefs.current[tab.id] = el;
                }}
                id={`match-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                aria-controls="match-tabpanel"
                tabIndex={activeTab === tab.id ? 0 : -1}
                onClick={() => setActiveTab(tab.id)}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
                className={`min-h-[40px] rounded-md px-1 py-2 text-xs font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400 sm:px-2 ${
                  activeTab === tab.id
                    ? 'bg-emerald-500 text-slate-950'
                    : 'text-slate-300 hover:bg-slate-800'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div
            id="match-tabpanel"
            role="tabpanel"
            aria-labelledby={`match-tab-${activeTab}`}
            className="mt-4 min-w-0"
          >
            {activeTab === 'feed' && (
              <>
                {currentLoopSummaries.length > 0 && (
                  <div className="mb-4 space-y-2.5">
                    {currentLoopSummaries.map((s) => (
                      <article
                        key={`${s.loop}:${s.innings}`}
                        className="rounded-lg border border-emerald-500/25 bg-emerald-500/5 p-3.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-emerald-300">
                            Innings {s.innings} Summary
                          </h3>
                          <span className="rounded bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-slate-200 ring-1 ring-slate-700">
                            {getSummaryProviderLabel(s.provider)}
                          </span>
                        </div>
                        <p className="mt-1.5 break-words text-sm leading-relaxed text-slate-100">
                          {s.summaryText}
                        </p>
                        {s.highlights.length > 0 && (
                          <ul className="mt-2 list-disc space-y-1 pl-4 text-xs text-slate-300">
                            {s.highlights.map((h, idx) => (
                              <li key={idx} className="break-words">
                                {h}
                              </li>
                            ))}
                          </ul>
                        )}
                      </article>
                    ))}
                  </div>
                )}

                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                  Ball-by-ball feed
                </h3>

                {balls.length === 0 ? (
                  <div className="mt-2 rounded-lg border border-slate-800 bg-slate-950/60 p-4 text-center">
                    <p className="text-sm text-slate-300">Waiting for the first delivery...</p>
                    <p className="mt-1 text-xs text-slate-400">
                      Commentary will appear here automatically as balls are bowled.
                    </p>
                  </div>
                ) : (
                  <ul aria-label="Recent deliveries and commentary" className="mt-2 space-y-2">
                    {balls.map((ball) => {
                      const badge = getBallBadge(ball);
                      const overLabel = `${ball.over}.${ball.ballInOver}`;
                      return (
                        <li
                          key={ball.seq}
                          className="flex items-start gap-3 rounded-lg border border-slate-800/80 bg-slate-950/60 p-3"
                        >
                          <span
                            role="img"
                            aria-label={badge.ariaLabel}
                            className={`mt-0.5 inline-flex h-8 w-11 shrink-0 items-center justify-center rounded-md text-xs font-bold tabular-nums ${badge.className}`}
                          >
                            {badge.label}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-xs text-slate-400">
                              <span className="break-words font-medium text-slate-300">
                                Inn {ball.innings} &middot; {overLabel} &middot; {ball.bowler} to{' '}
                                {ball.batter}
                              </span>
                              <span className="flex shrink-0 items-center gap-1.5 tabular-nums text-slate-400">
                                {ball.commentarySource !== 'template' && (
                                  <span
                                    aria-label={
                                      ball.commentarySource === 'llm'
                                        ? 'AI generated commentary'
                                        : 'Cached AI commentary'
                                    }
                                    title={
                                      ball.commentarySource === 'llm'
                                        ? 'AI generated commentary'
                                        : 'Cached AI commentary'
                                    }
                                    className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-emerald-300 ring-1 ring-emerald-500/30"
                                  >
                                    {ball.commentarySource === 'llm' ? '✓ AI' : '● AI·C'}
                                  </span>
                                )}
                                #{ball.seq}
                              </span>
                            </div>
                            <p className="mt-1 break-words text-sm leading-relaxed text-slate-200">
                              {ball.commentary}
                            </p>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </>
            )}

            {activeTab === 'predict' && (
              <PredictionsPanel
                matchId={match.id}
                user={user}
                fallbackNextOver={nextOver}
                refreshSignal={predictionsRefreshSignal}
              />
            )}

            {activeTab === 'board' && (
              <LeaderboardPanel
                entries={leaderboard}
                loading={leaderboardLoading}
                error={leaderboardError}
                currentUser={user}
                onRetry={loadLeaderboard}
              />
            )}

            {activeTab === 'chat' && (
              <ChatPanel
                matchId={match.id}
                user={user}
                messages={chatMessages}
                loading={chatLoading}
                error={chatError}
                onMessageSent={appendChatMessage}
                onRetry={loadChat}
              />
            )}

            {activeTab === 'ask' && <AskPanel matchId={match.id} />}
          </div>
        </>
      )}
    </section>
  );
}
