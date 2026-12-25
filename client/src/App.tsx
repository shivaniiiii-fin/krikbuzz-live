import { useCallback, useEffect, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  fetchHealth,
  fetchMatches,
  fetchMe,
  getStoredToken,
  login,
  setStoredToken,
  signup,
  type MatchSummary,
  type User,
} from './api';
import { LiveMatch } from './components/LiveMatch';

type HealthState =
  | { status: 'loading' }
  | { status: 'ok' }
  | { status: 'error'; message: string };

type MatchesState =
  | { status: 'loading' }
  | { status: 'loaded'; matches: MatchSummary[] }
  | { status: 'error'; message: string };

function MatchesSkeleton() {
  return (
    <section
      aria-labelledby="matches-heading"
      aria-busy="true"
      className="rounded-xl border border-slate-800 bg-slate-900 p-4 sm:p-5"
    >
      <h2 id="matches-heading" className="sr-only">
        Loading live match
      </h2>
      <div className="animate-pulse space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-2">
            <div className="h-5 w-48 rounded bg-slate-800" />
            <div className="h-3.5 w-28 rounded bg-slate-800/80" />
          </div>
          <div className="h-6 w-16 rounded-full bg-slate-800" />
        </div>
        <div className="h-24 rounded-lg bg-slate-950/80 ring-1 ring-slate-800" />
        <div className="h-9 rounded-lg bg-slate-950/80" />
        <div className="space-y-2">
          <div className="h-14 rounded-lg bg-slate-950/60" />
          <div className="h-14 rounded-lg bg-slate-950/60" />
        </div>
      </div>
      <span className="sr-only" role="status">
        Loading live match data...
      </span>
    </section>
  );
}

export function App() {
  const [health, setHealth] = useState<HealthState>({ status: 'loading' });
  const [matchesState, setMatchesState] = useState<MatchesState>({ status: 'loading' });
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState<boolean>(Boolean(getStoredToken()));

  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const loadHealth = useCallback(() => {
    setHealth({ status: 'loading' });
    fetchHealth()
      .then((data) => {
        setHealth(
          data.status === 'ok'
            ? { status: 'ok' }
            : { status: 'error', message: 'Unexpected health response.' },
        );
      })
      .catch((err: unknown) => {
        setHealth({
          status: 'error',
          message: err instanceof Error ? err.message : 'Unable to reach API.',
        });
      });
  }, []);

  const loadMatches = useCallback(() => {
    setMatchesState({ status: 'loading' });
    fetchMatches()
      .then((data) => {
        setMatchesState({ status: 'loaded', matches: data.matches });
      })
      .catch((err: unknown) => {
        setMatchesState({
          status: 'error',
          message: err instanceof Error ? err.message : 'Unable to load matches.',
        });
      });
  }, []);

  useEffect(() => {
    let active = true;

    loadHealth();
    loadMatches();

    if (getStoredToken()) {
      fetchMe()
        .then((data) => {
          if (!active) return;
          setUser(data.user);
        })
        .catch(() => {
          setStoredToken(null);
          if (active) setUser(null);
        })
        .finally(() => {
          if (active) setAuthLoading(false);
        });
    }

    return () => {
      active = false;
    };
  }, [loadHealth, loadMatches]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    setAuthError(null);
    setSubmitting(true);

    try {
      const response =
        mode === 'signup'
          ? await signup({ name: name.trim(), email: email.trim(), password })
          : await login({ email: email.trim(), password });

      setStoredToken(response.token);
      setUser(response.user);
      setPassword('');
    } catch (err: unknown) {
      setAuthError(err instanceof Error ? err.message : 'Authentication failed. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  function handleLogout() {
    setStoredToken(null);
    setUser(null);
    setAuthError(null);
  }

  function handleAuthTabKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      const nextMode: 'login' | 'signup' =
        event.key === 'Home'
          ? 'login'
          : event.key === 'End'
            ? 'signup'
            : mode === 'login'
              ? 'signup'
              : 'login';
      setMode(nextMode);
      setAuthError(null);
      document.getElementById(`auth-tab-${nextMode}`)?.focus();
    }
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <a
        href="#main-content"
        className="sr-only sr-only-focusable rounded-lg bg-emerald-500 px-3 py-2 text-sm font-semibold text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
      >
        Skip to match content
      </a>

      <header className="border-b border-slate-800 bg-slate-900/95">
        <div className="mx-auto flex max-w-2xl flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-5 lg:max-w-5xl">
          <div className="min-w-0">
            <h1 className="text-lg font-bold tracking-tight text-emerald-400 sm:text-xl">
              Krikbuzz Live
            </h1>
            <p className="text-xs text-slate-400">Real-time cricket companion</p>
          </div>

          <div className="flex items-center gap-2">
            <span
              role="status"
              aria-live="polite"
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
                health.status === 'ok'
                  ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30'
                  : health.status === 'loading'
                    ? 'bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/30'
                    : 'bg-rose-500/15 text-rose-300 ring-1 ring-rose-500/30'
              }`}
            >
              <span aria-hidden="true" className="text-[11px] leading-none">
                {health.status === 'ok' ? '●' : health.status === 'loading' ? '○' : '▲'}
              </span>
              {health.status === 'ok'
                ? 'API Online'
                : health.status === 'loading'
                  ? 'Checking API'
                  : 'API Offline'}
            </span>
            {health.status === 'error' && (
              <button
                type="button"
                onClick={loadHealth}
                aria-label="Retry API health check"
                className="rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-200 hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
              >
                Retry
              </button>
            )}
          </div>
        </div>
      </header>

      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto grid max-w-2xl grid-cols-1 gap-5 px-4 py-5 focus:outline-none sm:px-5 sm:py-6 lg:max-w-5xl lg:grid-cols-[minmax(0,1fr)_320px] lg:items-start"
      >
        <div className="min-w-0">
          {matchesState.status === 'loading' && <MatchesSkeleton />}

          {matchesState.status === 'error' && (
            <section
              aria-labelledby="matches-heading"
              className="rounded-xl border border-rose-500/30 bg-slate-900 p-4 sm:p-5"
            >
              <h2 id="matches-heading" className="text-sm font-semibold uppercase tracking-wide text-slate-200">
                Live Match
              </h2>
              <p role="alert" className="mt-2 text-sm text-rose-300">
                Unable to load matches: {matchesState.message}
              </p>
              <button
                type="button"
                onClick={loadMatches}
                className="mt-3 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm font-medium text-slate-100 hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
              >
                Retry
              </button>
            </section>
          )}

          {matchesState.status === 'loaded' && matchesState.matches.length === 0 && (
            <section
              aria-labelledby="matches-heading"
              className="rounded-xl border border-slate-800 bg-slate-900 p-4 sm:p-5"
            >
              <h2 id="matches-heading" className="text-sm font-semibold uppercase tracking-wide text-slate-200">
                Live Match
              </h2>
              <p className="mt-2 text-sm text-slate-400">
                No matches are currently available. Please check back shortly.
              </p>
              <button
                type="button"
                onClick={loadMatches}
                className="mt-3 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm font-medium text-slate-100 hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
              >
                Refresh matches
              </button>
            </section>
          )}

          {matchesState.status === 'loaded' && matchesState.matches.length > 0 && (
            <LiveMatch
              match={
                matchesState.matches.find((m) => m.id === 'demo') ?? matchesState.matches[0]
              }
              user={user}
            />
          )}
        </div>

        <section
          aria-labelledby="account-heading"
          className="rounded-xl border border-slate-800 bg-slate-900 p-4 sm:p-5 lg:sticky lg:top-6"
        >
          <h2 id="account-heading" className="text-sm font-semibold uppercase tracking-wide text-slate-200">
            Account
          </h2>

          {authLoading ? (
            <div className="mt-3 animate-pulse space-y-2" aria-busy="true">
              <div className="h-4 w-32 rounded bg-slate-800" />
              <div className="h-3 w-44 rounded bg-slate-800/70" />
              <span className="sr-only" role="status">
                Restoring your session...
              </span>
            </div>
          ) : user ? (
            <div className="mt-3 space-y-3">
              <div className="min-w-0 rounded-lg border border-slate-800 bg-slate-950/60 p-3">
                <p className="truncate text-sm font-semibold text-slate-100">{user.name}</p>
                <p className="mt-0.5 truncate text-xs text-slate-400">{user.email}</p>
                <p className="mt-2 text-xs text-slate-300">
                  Role:{' '}
                  <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold uppercase text-emerald-300 ring-1 ring-emerald-500/30">
                    {user.role}
                  </span>
                </p>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm font-medium text-slate-100 hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
              >
                Sign out
              </button>
            </div>
          ) : (
            <div className="mt-3">
              <div
                role="tablist"
                aria-label="Authentication mode"
                onKeyDown={handleAuthTabKeyDown}
                className="mb-4 grid grid-cols-2 gap-1 rounded-lg bg-slate-950/80 p-1"
              >
                <button
                  id="auth-tab-login"
                  type="button"
                  role="tab"
                  aria-selected={mode === 'login'}
                  aria-controls="auth-tabpanel"
                  tabIndex={mode === 'login' ? 0 : -1}
                  onClick={() => {
                    setMode('login');
                    setAuthError(null);
                  }}
                  className={`rounded-md px-3 py-2 text-sm font-medium transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400 ${
                    mode === 'login'
                      ? 'bg-emerald-500 text-slate-950'
                      : 'text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  Log in
                </button>
                <button
                  id="auth-tab-signup"
                  type="button"
                  role="tab"
                  aria-selected={mode === 'signup'}
                  aria-controls="auth-tabpanel"
                  tabIndex={mode === 'signup' ? 0 : -1}
                  onClick={() => {
                    setMode('signup');
                    setAuthError(null);
                  }}
                  className={`rounded-md px-3 py-2 text-sm font-medium transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400 ${
                    mode === 'signup'
                      ? 'bg-emerald-500 text-slate-950'
                      : 'text-slate-300 hover:bg-slate-800'
                  }`}
                >
                  Sign up
                </button>
              </div>

              <div
                id="auth-tabpanel"
                role="tabpanel"
                aria-labelledby={`auth-tab-${mode}`}
              >
                <form onSubmit={handleSubmit} className="space-y-3" aria-busy={submitting}>
                  {mode === 'signup' && (
                    <div>
                      <label htmlFor="auth-name" className="mb-1 block text-xs font-medium text-slate-300">
                        Name
                      </label>
                      <input
                        id="auth-name"
                        name="name"
                        type="text"
                        required
                        autoComplete="name"
                        disabled={submitting}
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400/30 disabled:opacity-60"
                        placeholder="Virat Fan"
                      />
                    </div>
                  )}

                  <div>
                    <label htmlFor="auth-email" className="mb-1 block text-xs font-medium text-slate-300">
                      Email
                    </label>
                    <input
                      id="auth-email"
                      name="email"
                      type="email"
                      required
                      autoComplete="email"
                      disabled={submitting}
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400/30 disabled:opacity-60"
                      placeholder="you@example.com"
                    />
                  </div>

                  <div>
                    <label htmlFor="auth-password" className="mb-1 block text-xs font-medium text-slate-300">
                      Password
                    </label>
                    <input
                      id="auth-password"
                      name="password"
                      type="password"
                      required
                      minLength={mode === 'signup' ? 8 : 1}
                      autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                      disabled={submitting}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400/30 disabled:opacity-60"
                      placeholder={mode === 'signup' ? 'At least 8 characters' : 'Your password'}
                    />
                  </div>

                  {authError && (
                    <p
                      role="alert"
                      className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200"
                    >
                      {authError}
                    </p>
                  )}

                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full rounded-lg bg-emerald-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                  >
                    {submitting
                      ? 'Please wait...'
                      : mode === 'signup'
                        ? 'Create fan account'
                        : 'Sign in'}
                  </button>
                </form>
              </div>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
