import { useState, type FormEvent } from 'react';
import { ApiError, askMatch, type AskMatchResponse } from '../api';

interface AskPanelProps {
  matchId: string;
}

const SUGGESTED_QUESTIONS = [
  'What is the current score?',
  'Who is the top scorer?',
  'Who is the best bowler?',
  'What happened in the last over?',
  'What is the target?',
  'What is the current run rate?',
];

const SOURCE_META: Record<
  AskMatchResponse['source'],
  { label: string; glyph: string; className: string }
> = {
  llm: {
    label: 'AI Verified',
    glyph: '✓',
    className: 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30',
  },
  cache: {
    label: 'Cached',
    glyph: '●',
    className: 'bg-sky-500/15 text-sky-300 ring-1 ring-sky-500/30',
  },
  template: {
    label: 'Match Stats',
    glyph: '✓',
    className: 'bg-slate-800 text-slate-200 ring-1 ring-slate-700',
  },
  refusal: {
    label: 'Off-topic',
    glyph: '!',
    className: 'bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/30',
  },
};

export function AskPanel({ matchId }: AskPanelProps) {
  const [question, setQuestion] = useState('');
  const [lastFailedQuestion, setLastFailedQuestion] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [response, setResponse] = useState<AskMatchResponse | null>(null);

  async function submitQuestion(text: string) {
    const trimmed = text.trim();
    if (trimmed.length < 2 || loading) return;

    setLoading(true);
    setError(null);
    setLastFailedQuestion(null);
    setQuestion(trimmed);

    try {
      const data = await askMatch(matchId, trimmed);
      setResponse(data);
    } catch (err: unknown) {
      setLastFailedQuestion(trimmed);
      if (err instanceof ApiError && err.status === 429) {
        const wait = err.retryAfterSeconds ? ` Try again in ${err.retryAfterSeconds}s.` : '';
        setError(`${err.message}${wait}`);
      } else {
        setError(err instanceof Error ? err.message : 'Unable to answer right now.');
      }
    } finally {
      setLoading(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submitQuestion(question);
  }

  const sourceMeta = response ? SOURCE_META[response.source] : null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Suggested match questions">
        {SUGGESTED_QUESTIONS.map((item) => (
          <button
            key={item}
            type="button"
            disabled={loading}
            onClick={() => void submitQuestion(item)}
            className="rounded-full border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-left text-[11px] leading-tight text-slate-200 hover:border-emerald-400 hover:text-emerald-300 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
          >
            {item}
          </button>
        ))}
      </div>

      <form onSubmit={handleSubmit} className="space-y-2" aria-busy={loading}>
        <div className="flex gap-2">
          <label htmlFor="ask-input" className="sr-only">
            Ask a question about this match
          </label>
          <input
            id="ask-input"
            type="text"
            value={question}
            maxLength={240}
            disabled={loading}
            aria-describedby={error ? 'ask-error-msg' : undefined}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask about score, wickets, top scorer..."
            className="min-w-0 flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400/30 disabled:opacity-60"
          />
          <button
            type="submit"
            disabled={loading || question.trim().length < 2}
            className="shrink-0 rounded-lg bg-emerald-500 px-3.5 py-2 text-sm font-semibold text-slate-950 hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
          >
            {loading ? 'Asking...' : 'Ask'}
          </button>
        </div>
      </form>

      {error && (
        <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3">
          <p id="ask-error-msg" role="alert" className="text-xs text-rose-200">
            {error}
          </p>
          {lastFailedQuestion && !loading && (
            <button
              type="button"
              onClick={() => void submitQuestion(lastFailedQuestion)}
              className="mt-2 rounded-md border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-100 hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
            >
              Retry
            </button>
          )}
        </div>
      )}

      {loading && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-lg border border-slate-800 bg-slate-950/60 p-3"
        >
          <p className="text-xs font-medium text-amber-300">Checking live match stats...</p>
          <div className="mt-2 animate-pulse space-y-2">
            <div className="h-3.5 w-full rounded bg-slate-800" />
            <div className="h-3.5 w-2/3 rounded bg-slate-800/80" />
          </div>
        </div>
      )}

      {!loading && response && sourceMeta && (
        <div
          aria-live="polite"
          className="rounded-lg border border-slate-800 bg-slate-950/80 p-3"
        >
          <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-emerald-400">
              Match Answer
            </span>
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${sourceMeta.className}`}
            >
              <span aria-hidden="true">{sourceMeta.glyph}</span>
              {sourceMeta.label}
            </span>
          </div>
          <p className="break-words text-sm leading-relaxed text-slate-100">{response.answer}</p>
          {response.snapshot && (
            <p className="mt-2 border-t border-slate-800/80 pt-1.5 text-[11px] tabular-nums text-slate-400">
              Snapshot: Inn {response.snapshot.innings} · {response.snapshot.overs} ov ·{' '}
              {response.snapshot.runs}/{response.snapshot.wickets} · RR {response.snapshot.runRate}
              {response.snapshot.innings === 2 && response.snapshot.requiredRunRate !== null
                ? ` · RRR ${response.snapshot.requiredRunRate}`
                : ''}
            </p>
          )}
        </div>
      )}

      {!loading && !response && !error && (
        <p className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-xs text-slate-400">
          Ask one or multiple match questions together — every number is verified directly against the live PostgreSQL snapshot.
        </p>
      )}
    </div>
  );
}
