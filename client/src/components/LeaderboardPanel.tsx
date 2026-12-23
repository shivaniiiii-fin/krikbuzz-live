import type { LeaderboardEntry, User } from '../api';

interface LeaderboardPanelProps {
  entries: LeaderboardEntry[];
  loading: boolean;
  error: string | null;
  currentUser: User | null;
}

export function LeaderboardPanel({
  entries,
  loading,
  error,
  currentUser,
}: LeaderboardPanelProps) {
  if (loading) {
    return <p className="text-sm text-slate-400">Loading leaderboard...</p>;
  }

  if (error) {
    return (
      <p role="alert" className="text-sm text-rose-300">
        {error}
      </p>
    );
  }

  if (entries.length === 0) {
    return (
      <p className="text-sm text-slate-400">
        No scored predictions yet. Rankings appear automatically as overs finish!
      </p>
    );
  }

  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="border-b border-slate-800 text-xs uppercase tracking-wide text-slate-400">
            <th className="py-2 pr-2 font-medium">Rank</th>
            <th className="py-2 pr-2 font-medium">Fan</th>
            <th className="py-2 text-right font-medium">Points</th>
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
                <td className="py-2.5 pr-2 text-slate-100">
                  <span className="font-medium">{entry.name}</span>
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
