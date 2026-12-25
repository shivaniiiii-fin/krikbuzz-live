import { useCallback, useEffect, useState } from 'react';
import {
  fetchPredictions,
  submitPrediction,
  type PredictionBucket,
  type PredictionDTO,
  type PredictionWindow,
  type User,
} from '../api';

interface PredictionsPanelProps {
  matchId: string;
  user: User | null;
  fallbackNextOver: PredictionWindow | null;
  refreshSignal: number;
}

const BUCKETS: ReadonlyArray<{ value: PredictionBucket; label: string; hint: string }> = [
  { value: '0-5', label: '0-5', hint: 'Tight over' },
  { value: '6-10', label: '6-10', hint: 'Steady over' },
  { value: '11+', label: '11+', hint: 'Big over' },
];

function getStatusMeta(status: PredictionDTO['status']): { className: string; glyph: string; label: string } {
  if (status === 'scored') {
    return {
      className: 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30',
      glyph: '✓',
      label: 'Scored',
    };
  }
  if (status === 'locked') {
    return {
      className: 'bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/30',
      glyph: '■',
      label: 'Locked',
    };
  }
  return {
    className: 'bg-sky-500/15 text-sky-300 ring-1 ring-sky-500/30',
    glyph: '○',
    label: 'Open',
  };
}

export function PredictionsPanel({
  matchId,
  user,
  fallbackNextOver,
  refreshSignal,
}: PredictionsPanelProps) {
  const [loading, setLoading] = useState(Boolean(user));
  const [error, setError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitSuccess, setSubmitSuccess] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [predictions, setPredictions] = useState<PredictionDTO[]>([]);
  const [totalPoints, setTotalPoints] = useState(0);
  const [nextOver, setNextOver] = useState<PredictionWindow | null>(fallbackNextOver);

  const loadPredictions = useCallback(() => {
    if (!user) {
      setPredictions([]);
      setTotalPoints(0);
      setNextOver(fallbackNextOver);
      setLoading(false);
      setError(null);
      return () => {};
    }

    let active = true;
    setLoading(true);
    setError(null);
    fetchPredictions(matchId)
      .then((data) => {
        if (!active) return;
        setPredictions(data.predictions);
        setTotalPoints(data.totalPoints);
        setNextOver(data.nextOver);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : 'Unable to load predictions.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [matchId, user, fallbackNextOver]);

  useEffect(() => {
    return loadPredictions();
  }, [loadPredictions, refreshSignal]);

  const activeWindow = nextOver ?? fallbackNextOver;
  const alreadyPredictedCurrent = activeWindow
    ? predictions.some(
        (p) =>
          p.loop === activeWindow.loop &&
          p.innings === activeWindow.innings &&
          p.over === activeWindow.over,
      )
    : false;

  async function handlePredict(bucket: PredictionBucket) {
    if (!activeWindow || !user || submitting || alreadyPredictedCurrent) return;
    setSubmitting(true);
    setSubmitError(null);
    setSubmitSuccess(null);

    try {
      const res = await submitPrediction(matchId, {
        innings: activeWindow.innings,
        over: activeWindow.over,
        bucket,
      });
      setPredictions((prev) => [res.prediction, ...prev.filter((p) => p.id !== res.prediction.id)]);
      setNextOver(res.nextOver);
      setSubmitSuccess(
        `Saved "${bucket}" runs for Loop ${res.prediction.loop}, Inn ${res.prediction.innings}, Over ${res.prediction.over + 1}.`,
      );
    } catch (err: unknown) {
      setSubmitError(err instanceof Error ? err.message : 'Unable to submit prediction.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/70 p-3">
        <div className="min-w-0">
          <p className="text-[11px] font-medium uppercase tracking-wide text-slate-400">
            Next open over
          </p>
          <p className="mt-0.5 text-sm font-semibold text-slate-100">
            {activeWindow
              ? `Loop ${activeWindow.loop} · Innings ${activeWindow.innings} · Over ${activeWindow.over + 1}`
              : 'Loading over window...'}
          </p>
        </div>
        {user && (
          <span className="rounded-full bg-emerald-500/15 px-3 py-1 text-xs font-semibold tabular-nums text-emerald-300 ring-1 ring-emerald-500/30">
            Your points: {totalPoints}
          </span>
        )}
      </div>

      {!user ? (
        <p className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-sm text-slate-300">
          Sign in to predict runs in the next over (10 pts exact, 3 pts close, 0 pts miss).
        </p>
      ) : (
        <div className="space-y-2" aria-busy={submitting}>
          <fieldset disabled={submitting || !activeWindow || alreadyPredictedCurrent}>
            <legend className="mb-2 text-xs font-medium text-slate-300">
              Predict total runs (including extras) for the next over
            </legend>
            <div className="grid grid-cols-3 gap-2">
              {BUCKETS.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  aria-label={`Predict ${item.value} runs (${item.hint})`}
                  onClick={() => handlePredict(item.value)}
                  className="min-h-[56px] rounded-lg border border-slate-700 bg-slate-800 px-2 py-2.5 text-center transition hover:border-emerald-400 hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                >
                  <span className="block text-sm font-semibold text-white">
                    {submitting ? '...' : `${item.label} runs`}
                  </span>
                  <span className="block text-[11px] text-slate-400">{item.hint}</span>
                </button>
              ))}
            </div>
          </fieldset>

          {submitting && (
            <p role="status" className="text-xs text-amber-300">
              Saving your prediction...
            </p>
          )}
          {alreadyPredictedCurrent && !submitting && (
            <p className="text-xs text-emerald-300">
              Prediction saved for this over. It locks when the first delivery is bowled.
            </p>
          )}
          {submitError && (
            <p
              role="alert"
              className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
            >
              {submitError}
            </p>
          )}
          {submitSuccess && (
            <p aria-live="polite" className="text-xs text-emerald-300">
              {submitSuccess}
            </p>
          )}
        </div>
      )}

      {user && (
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
            Your predictions
          </h3>

          {loading ? (
            <div className="mt-2 animate-pulse space-y-2" aria-busy="true">
              <div className="h-14 rounded-lg bg-slate-950/60" />
              <div className="h-14 rounded-lg bg-slate-950/60" />
              <span className="sr-only" role="status">
                Loading your predictions...
              </span>
            </div>
          ) : error ? (
            <div className="mt-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3">
              <p role="alert" className="text-xs text-rose-200">
                {error}
              </p>
              <button
                type="button"
                onClick={() => {
                  loadPredictions();
                }}
                className="mt-2 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-100 hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
              >
                Retry
              </button>
            </div>
          ) : predictions.length === 0 ? (
            <p className="mt-2 rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-sm text-slate-400">
              No predictions yet. Pick a run bucket for the next over above.
            </p>
          ) : (
            <ul className="mt-2 space-y-2">
              {predictions.map((pred) => {
                const statusMeta = getStatusMeta(pred.status);
                return (
                  <li
                    key={pred.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-slate-950/60 px-3 py-2.5 text-sm"
                  >
                    <div className="min-w-0">
                      <p className="font-medium text-slate-100">
                        Inn {pred.innings} · Over {pred.over + 1}{' '}
                        <span className="text-xs font-normal text-slate-400">(Loop {pred.loop})</span>
                      </p>
                      <p className="text-xs text-slate-400">
                        Picked <span className="font-medium text-slate-200">{pred.bucket}</span>
                        {pred.actualRuns !== null && (
                          <>
                            {' '}
                            · Actual{' '}
                            <span className="font-medium text-slate-200">{pred.actualRuns} runs</span>
                          </>
                        )}
                      </p>
                    </div>

                    <div className="flex items-center gap-2">
                      {pred.points !== null && (
                        <span className="text-xs font-semibold tabular-nums text-emerald-300">
                          +{pred.points} pts
                        </span>
                      )}
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold uppercase ${statusMeta.className}`}
                      >
                        <span aria-hidden="true" className="text-[10px]">
                          {statusMeta.glyph}
                        </span>
                        {statusMeta.label}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
