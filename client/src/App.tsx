import { useEffect, useState, type FormEvent } from 'react';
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

type HealthState =
  | { status: 'loading' }
  | { status: 'ok' }
  | { status: 'error'; message: string };

type MatchesState =
  | { status: 'loading' }
  | { status: 'loaded'; matches: MatchSummary[] }
  | { status: 'error'; message: string };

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

  useEffect(() => {
    let active = true;

    fetchHealth()
      .then((data) => {
        if (!active) return;
        setHealth(
          data.status === 'ok'
            ? { status: 'ok' }
            : { status: 'error', message: 'Unexpected health response' },
        );
      })
      .catch((err: unknown) => {
        if (!active) return;
        setHealth({
          status: 'error',
          message: err instanceof Error ? err.message : 'Unable to reach API',
        });
      });

    fetchMatches()
      .then((data) => {
        if (!active) return;
        setMatchesState({ status: 'loaded', matches: data.matches });
      })
      .catch((err: unknown) => {
        if (!active) return;
        setMatchesState({
          status: 'error',
          message: err instanceof Error ? err.message : 'Unable to load matches',
        });
      });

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
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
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
      setAuthError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setSubmitting(false);
    }
  }

  function handleLogout() {
    setStoredToken(null);
    setUser(null);
    setAuthError(null);
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800 bg-slate-900/90">
        <div className="mx-auto flex max-w-2xl items-center justify-between gap-3 px-4 py-3">
          <div>
            <h1 className="text-lg font-bold tracking-tight text-emerald-400">Krikbuzz Live</h1>
            <p className="text-xs text-slate-400">Real-time cricket companion</p>
          </div>

          <span
            aria-live="polite"
            className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
              health.status === 'ok'
                ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30'
                : health.status === 'loading'
                  ? 'bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/30'
                  : 'bg-rose-500/15 text-rose-300 ring-1 ring-rose-500/30'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                health.status === 'ok'
                  ? 'bg-emerald-400'
                  : health.status === 'loading'
                    ? 'bg-amber-400'
                    : 'bg-rose-400'
              }`}
              aria-hidden="true"
            />
            {health.status === 'ok'
              ? 'API Online'
              : health.status === 'loading'
                ? 'Checking API'
                : 'API Offline'}
          </span>
        </div>
      </header>

      <main className="mx-auto flex max-w-2xl flex-col gap-5 px-4 py-6">
        <section
          aria-labelledby="matches-heading"
          className="rounded-xl border border-slate-800 bg-slate-900 p-4"
        >
          <h2 id="matches-heading" className="text-sm font-semibold uppercase tracking-wide text-slate-300">
            Matches
          </h2>

          {matchesState.status === 'loading' && (
            <p className="mt-3 text-sm text-slate-400">Loading matches...</p>
          )}

          {matchesState.status === 'error' && (
            <p role="alert" className="mt-3 text-sm text-rose-300">
              {matchesState.message}
            </p>
          )}

          {matchesState.status === 'loaded' && matchesState.matches.length === 0 && (
            <p className="mt-3 text-sm text-slate-400">No matches available yet.</p>
          )}

          {matchesState.status === 'loaded' && matchesState.matches.length > 0 && (
            <ul className="mt-3 space-y-2.5">
              {matchesState.matches.map((match) => (
                <li
                  key={match.id}
                  className="rounded-lg border border-slate-800 bg-slate-950/70 p-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-slate-100">{match.title}</span>
                    <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-medium uppercase text-emerald-300">
                      {match.status}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-slate-400">
                    {match.team_a} vs {match.team_b} &middot; {match.overs_per_innings} overs &middot;
                    ID: <code className="text-slate-300">{match.id}</code>
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section
          aria-labelledby="account-heading"
          className="rounded-xl border border-slate-800 bg-slate-900 p-4"
        >
          <h2 id="account-heading" className="text-sm font-semibold uppercase tracking-wide text-slate-300">
            Account
          </h2>

          {authLoading ? (
            <p className="mt-3 text-sm text-slate-400">Restoring session...</p>
          ) : user ? (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-sm font-medium text-slate-100">{user.name}</p>
                <p className="text-xs text-slate-400">
                  {user.email} &middot; Role:{' '}
                  <span className="font-medium text-emerald-300">{user.role}</span>
                </p>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-sm font-medium text-slate-100 hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
              >
                Sign out
              </button>
            </div>
          ) : (
            <div className="mt-3">
              <div role="tablist" aria-label="Authentication mode" className="mb-4 flex gap-2">
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'login'}
                  onClick={() => {
                    setMode('login');
                    setAuthError(null);
                  }}
                  className={`rounded-lg px-3 py-1.5 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400 ${
                    mode === 'login'
                      ? 'bg-emerald-500 text-slate-950'
                      : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  Log in
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === 'signup'}
                  onClick={() => {
                    setMode('signup');
                    setAuthError(null);
                  }}
                  className={`rounded-lg px-3 py-1.5 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400 ${
                    mode === 'signup'
                      ? 'bg-emerald-500 text-slate-950'
                      : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  Sign up
                </button>
              </div>

              <form onSubmit={handleSubmit} className="space-y-3">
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
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400/30"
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
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400/30"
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
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-400/30"
                    placeholder={mode === 'signup' ? 'At least 8 characters' : 'Your password'}
                  />
                </div>

                {authError && (
                  <p role="alert" className="text-sm text-rose-300">
                    {authError}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="w-full rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950 hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
                >
                  {submitting
                    ? 'Please wait...'
                    : mode === 'signup'
                      ? 'Create fan account'
                      : 'Sign in'}
                </button>
              </form>
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
