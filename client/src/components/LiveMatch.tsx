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

function buildWsUrl(matchId: string, since: number): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/ws?matchId=${encodeURIComponent(matchId)}&since=${since}`;
}

function getBallBadge(ball: BallDTO): { label: string; className: string } {
  if (ball.isWicket) {
    return { label: 'W', className: 'bg-rose-500 text-white' };
  }
  if (ball.extraType === 'wide') {
    return { label: `${ball.extras}WD`, className: 'bg-amber-500/25 text-amber-200 ring-1 ring-amber-400/50' };
  }
  if (ball.extraType === 'noball') {
    return { label: 'NB', className: 'bg-amber-500/25 text-amber-200 ring-1 ring-amber-400/50' };
  }
  if (ball.extraType === 'bye') {
    return { label: `${ball.extras}B`, className: 'bg-sky-500/25 text-sky-200 ring-1 ring-sky-400/50' };
  }
  if (ball.extraType === 'legbye') {
    return { label: `${ball.extras}LB`, className: 'bg-sky-500/25 text-sky-200 ring-1 ring-sky-400/50' };
  }
  if (ball.runsOffBat === 6) {
    return { label: '6', className: 'bg-emerald-500 text-slate-950' };
  }
  if (ball.runsOffBat === 4) {
    return { label: '4', className: 'bg-indigo-500 text-white' };
  }
  return {
    label: String(ball.runsOffBat),
    className: 'bg-slate-800 text-slate-200 ring-1 ring-slate-700',
  };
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

  useEffect(() => {
    cancelledRef.current = false;
    lastSeqRef.current = 0;
    lastChatSeqRef.current = 0;
    lastBallOverKeyRef.current = '';
    setLoading(true);
    setLoadError(null);
    setBalls([]);
    setScoreView(null);
    setConnectionState('connecting');
    setReconnectAttempt(0);
    setLeaderboard([]);
    setLeaderboardLoading(true);
    setLeaderboardError(null);
    setChatMessages([]);
    setChatLoading(true);
    setChatError(null);
    setSummaries([]);

    function applyIncomingBall(ball: BallDTO) {
      if (ball.seq <= lastSeqRef.current) return;
      lastSeqRef.current = ball.seq;

      setBalls((prev) => {
        if (prev.some((existing) => existing.seq === ball.seq)) {
          return prev;
        }
        return [ball, ...prev].sort((a, b) => b.seq - a.seq).slice(0, MAX_FEED_BALLS);
      });

      setScoreView((prev) => deriveScoreViewFromBall(prev, ball, match));

      const overKey = `${ball.loop}:${ball.innings}:${ball.over}`;
      if (overKey !== lastBallOverKeyRef.current) {
        lastBallOverKeyRef.current = overKey;
        setPredictionsRefreshSignal((n) => n + 1);
        // Refresh nextOver window from leaderboard endpoint when over/innings/loop changes.
        fetchLeaderboard(match.id)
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

      const wsUrl = buildWsUrl(match.id, lastSeqRef.current);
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
          fetchChatMessages(match.id, lastChatSeqRef.current, 100)
            .then((chatRes) => {
              if (cancelledRef.current) return;
              for (const msg of chatRes.messages) {
                appendChatMessage(msg);
              }
            })
            .catch(() => {});

          fetchLeaderboard(match.id)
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

    // Load leaderboard & chat history in parallel with historical balls.
    fetchLeaderboard(match.id)
      .then((lb) => {
        if (cancelledRef.current) return;
        setLeaderboard(lb.leaderboard);
        setNextOver(lb.nextOver);
      })
      .catch((err: unknown) => {
        if (cancelledRef.current) return;
        setLeaderboardError(err instanceof Error ? err.message : 'Unable to load leaderboard.');
      })
      .finally(() => {
        if (!cancelledRef.current) setLeaderboardLoading(false);
      });

    fetchChatMessages(match.id, 0, 50)
      .then((chatRes) => {
        if (cancelledRef.current) return;
        for (const msg of chatRes.messages) {
          appendChatMessage(msg);
        }
      })
      .catch((err: unknown) => {
        if (cancelledRef.current) return;
        setChatError(err instanceof Error ? err.message : 'Unable to load chat.');
      })
      .finally(() => {
        if (!cancelledRef.current) setChatLoading(false);
      });

    fetchSummaries(match.id)
      .then((res) => {
        if (cancelledRef.current) return;
        setSummaries(res.summaries);
      })
      .catch(() => {
        // Optional enhancement; never block live feed if summary load fails.
      });

    // 1. Fetch historical balls first (server-computed scoreboard included).
    fetchBalls(match.id, 0)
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
  }, [match, appendChatMessage]);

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

  return (
    <section
      aria-labelledby="scoreboard-heading"
      className="rounded-xl border border-slate-800 bg-slate-900 p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 id="scoreboard-heading" className="text-base font-semibold text-slate-100">
            {match.title}
          </h2>
          <p className="text-xs text-slate-400">
            {match.team_a} vs {match.team_b} &middot; Loop {scoreView?.loop ?? match.current_loop}
          </p>
        </div>

        <span
          aria-live="polite"
          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
            connectionState === 'live'
              ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30'
              : connectionState === 'reconnecting' || connectionState === 'connecting'
                ? 'bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/30'
                : 'bg-rose-500/15 text-rose-300 ring-1 ring-rose-500/30'
          }`}
        >
          <span
            aria-hidden="true"
            className={`h-2 w-2 rounded-full ${
              connectionState === 'live'
                ? 'animate-pulse bg-emerald-400'
                : connectionState === 'reconnecting' || connectionState === 'connecting'
                  ? 'bg-amber-400'
                  : 'bg-rose-400'
            }`}
          />
          {statusLabel}
        </span>
      </div>

      {loading && <p className="mt-4 text-sm text-slate-400">Loading live scoreboard...</p>}

      {!loading && loadError && (
        <p role="alert" className="mt-4 text-sm text-rose-300">
          {loadError}
        </p>
      )}

      {!loading && !loadError && scoreView && (
        <>
          <div
            aria-live="polite"
            className="mt-4 rounded-lg border border-slate-800 bg-slate-950/80 p-4"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-emerald-400">
                  Innings {scoreView.innings} &middot; {scoreView.battingTeam} batting
                </p>
                <p className="mt-1 text-3xl font-bold tabular-nums tracking-tight text-white">
                  {scoreView.runs}/{scoreView.wickets}
                  <span className="ml-2 text-base font-medium text-slate-400">
                    ({scoreView.overs} ov)
                  </span>
                </p>
                <p className="mt-1 text-xs font-medium tabular-nums text-slate-300">
                  RR {scoreView.runRate}
                  {scoreView.innings === 2 && scoreView.requiredRunRate !== null && (
                    <span className="ml-2 text-amber-300">RRR {scoreView.requiredRunRate}</span>
                  )}
                </p>
              </div>

              {scoreView.innings === 2 && scoreView.target !== null && (
                <div className="text-right">
                  <p className="text-xs text-slate-400">Target {scoreView.target}</p>
                  <p className="text-xs text-slate-400">
                    {match.team_a}: {scoreView.innings1Runs}/{scoreView.innings1Wickets} (
                    {scoreView.innings1Overs})
                  </p>
                </div>
              )}
            </div>
          </div>

          <div
            role="tablist"
            aria-label="Match sections"
            className="mt-4 grid grid-cols-5 gap-1 rounded-lg bg-slate-950/80 p-1"
          >
            {(
              [
                { id: 'feed', label: 'Feed' },
                { id: 'predict', label: 'Predict' },
                { id: 'board', label: 'Board' },
                { id: 'chat', label: 'Chat' },
                { id: 'ask', label: 'Ask' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`rounded-md px-1.5 py-1.5 text-xs font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400 ${
                  activeTab === tab.id
                    ? 'bg-emerald-500 text-slate-950'
                    : 'text-slate-300 hover:bg-slate-800'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="mt-4">
            {activeTab === 'feed' && (
              <>
                {summaries.length > 0 && (
                  <div className="mb-3 space-y-2">
                    {summaries
                      .filter((s) => s.loop === (scoreView?.loop ?? s.loop))
                      .map((s) => (
                        <div
                          key={`${s.loop}:${s.innings}`}
                          className="rounded-lg border border-emerald-500/25 bg-emerald-500/5 p-3"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-300">
                              Innings {s.innings} Summary
                            </p>
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                              {s.provider}
                            </span>
                          </div>
                          <p className="mt-1 text-xs text-slate-100">{s.summaryText}</p>
                          <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[11px] text-slate-300">
                            {s.highlights.map((h, idx) => (
                              <li key={idx}>{h}</li>
                            ))}
                          </ul>
                        </div>
                      ))}
                  </div>
                )}

                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                  Ball-by-ball feed
                </h3>

                {balls.length === 0 ? (
                  <p className="mt-2 text-sm text-slate-400">
                    Waiting for the first delivery...
                  </p>
                ) : (
                  <ul className="mt-2 space-y-2">
                    {balls.map((ball) => {
                      const badge = getBallBadge(ball);
                      const overLabel = `${ball.over}.${ball.ballInOver}`;
                      return (
                        <li
                          key={ball.seq}
                          className="flex items-start gap-3 rounded-lg border border-slate-800/80 bg-slate-950/60 p-3"
                        >
                          <span
                            className={`mt-0.5 inline-flex h-8 w-10 shrink-0 items-center justify-center rounded-md text-xs font-bold ${badge.className}`}
                          >
                            {badge.label}
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-slate-400">
                              <span className="font-medium text-slate-300">
                                Inn {ball.innings} &middot; {overLabel} &middot; {ball.bowler} to{' '}
                                {ball.batter}
                              </span>
                              <span className="flex items-center gap-1.5 tabular-nums text-slate-500">
                                {ball.commentarySource !== 'template' && (
                                  <span className="rounded bg-emerald-500/15 px-1 py-0.5 text-[9px] font-semibold uppercase text-emerald-300">
                                    {ball.commentarySource === 'llm' ? 'AI' : 'AI·C'}
                                  </span>
                                )}
                                #{ball.seq}
                              </span>
                            </div>
                            <p className="mt-1 text-sm text-slate-200">{ball.commentary}</p>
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
              />
            )}

            {activeTab === 'ask' && <AskPanel matchId={match.id} />}
          </div>
        </>
      )}
    </section>
  );
}
