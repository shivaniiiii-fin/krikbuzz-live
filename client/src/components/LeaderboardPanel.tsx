import type { LeaderboardEntry, User } from '../api';

interface LeaderboardPanelProps {
  entries: LeaderboardEntry[];
  loading: boolean;
  error: string | null;
  currentUser: User | null;
  onRetry: () => void;
}

export function LeaderboardPanel({
  entries,
  loading,
  error,
  currentUser,
  onRetry,
}: LeaderboardPanelProps) {
  if (loading) {
    return (
      <div className="animate-pulse space-y-2" aria-busy="true">
        <div className="h-9 rounded-lg bg-slate-950/60" />
        <div className="h-12 rounded-lg bg-slate-950/60" />
        <div className="h-12 rounded-lg bg-slate-950/60" />
        <span className="sr-only" role="status">
          Loading leaderboard...
        </span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3">
        <p role="alert" className="text-sm text-rose-200">
          {error}
        </p>
        <button
          type="button"
          onClick={onRetry}
          className="mt-2 rounded-md border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
        >
          Retry
        </button>
      </div>
    );
  }

  if (entries.length === 0) {
    return (
      <p className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-sm text-slate-400">
        No scored predictions yet. Rankings appear automatically as overs finish.
      </p>
    );
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <caption className="sr-only">Fan prediction leaderboard</caption>
        <thead>
          <tr className="border-b border-slate-800 text-xs uppercase tracking-wide text-slate-400">
            <th scope="col" className="py-2 pr-2 font-medium">Rank</th>
            <th scope="col" className="py-2 pr-2 font-medium">Fan</th>
            <th scope="col" className="py-2 text-right font-medium">Points</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-800/70">
          {entries.map((entry) => {
            const isMe = currentUser?.id === entry.userId;
            return (
              <tr
                key={entry.userId}
                className={isMe ? 'bg-emerald-500/10' : ''}
              >
                <td className="py-2.5 pr-2 font-semibold tabular-nums text-slate-200">
                  #{entry.rank}
                </td>
                <td className="min-w-0 py-2.5 pr-2 text-slate-100">
                  <span className="break-words font-medium">{entry.name}</span>
                  {isMe && (
                    <span className="ml-1.5 rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-emerald-300">
                      You
                    </span>
                  )}
                  <span className="block text-[11px] text-slate-400">
                    {entry.scoredPredictions} scored · {entry.exactHits} exact
                  </span>
                </td>
                <td className="py-2.5 text-right font-bold tabular-nums text-emerald-300">
                  {entry.totalPoints}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
