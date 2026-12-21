# Krikbuzz Live: project instructions for the coding agent

You are building my hackathon project. I am a first-time participant and a beginner. Deadline: **Sunday 27 December 2026, 11:59 PM IST**. Follow this file in every session.

## 1. How we work
- I will say "Do Day N". Read this file and `PROGRESS.md`, then do only that day's tasks.
- If the previous day is unfinished, finish it first.
- Start each day with a short plan (under 10 lines), then build without asking about small choices.
- Stop and ask me only for things you cannot do: creating accounts, API keys, logins, payments. Give exact click-by-click steps.
- A task is done only when you have run it and its tests pass. Never claim something works without running it. Report failures honestly.
- Save tokens: edit only what is needed, do not rewrite working files.

## 2. Git rules
- Public GitHub repo `krikbuzz-live`, created on or after 21 December 2026.
- Commit after each working piece, with clear messages (`feat:`, `fix:`, `test:`, `docs:`), and push.
- Never backdate, squash or fake history.
- Never commit secrets. Keep `.env` in `.gitignore` and maintain `.env.example`.

## 3. End of every day
1. Run all tests, push, and check the live link.
2. Update `PROGRESS.md`: done, not done, next, problems.
3. Add to `docs/LEARN.md`, in simple English: what we built, how data flows, why we chose it, which files to read, and 5 interview questions with answers.
4. Tell me what to check by hand on my phone.

## 4. Stack (keep it simple)
- TypeScript everywhere.
- Server: Node + Express + `ws`, Postgres through `pg` with plain SQL migrations.
- Client: React + Vite + Tailwind, mobile-first.
- Database: Supabase free Postgres (use the session pooler connection string).
- Hosting: ONE Render free web service that serves the built client, the API and `/ws` from one URL.
- Keep-awake: an external monitor calls `GET /api/health` every 10 minutes.
- LLM: one provider interface, Gemini first, Groq as fallback, plain templates if both fail. Check current model names and free limits in official docs before coding.
- Tests: Vitest + Supertest.

## 5. Required contract (automated tests use it; do not change)
- `GET /api/health` → `{"status":"ok"}`
- `POST /api/auth/signup {email,password,name}`, `POST /api/auth/login {email,password}` → `{"token","user"}`. Bearer token auth.
- `GET /api/matches`
- `GET /api/matches/:id/balls?since=<seq>` → `{"balls":[...]}`, every ball after seq.
- WebSocket `/ws?matchId=<id>&since=<seq>`. Every ball is JSON with `"type":"ball"` and an increasing integer `"seq"`. Watching must work without login.
- `POST /api/matches/:id/predictions {innings, over, bucket}`, bucket is `"0-5"`, `"6-10"` or `"11+"`.
- `GET /api/matches/:id/leaderboard`
- `POST /api/matches/:id/chat {text}`
- `POST /api/matches/:id/ask {question}` → `{"answer"}`
- `POST /api/matches/:id/simulate`, admin only.
- A demo match with id `demo` is always live.

## 6. Requirements and design decisions

### Auth and roles
bcrypt password hashes, JWT with expiry, input validation, login rate limit. Roles `fan` and `admin`, checked on the server. Signup can never create an admin; seed the admin from environment variables. 401 for no token, 403 for wrong role.

### Simulator and scoring
- One ball every 2.5 seconds, looping forever, from a seeded scripted T20 match (two innings) with wides, no-balls, byes and wickets.
- `seq` keeps increasing across loops and server restarts (resume from the database). Add a `loop` number to balls and predictions.
- Only legal balls count towards overs. Scoreboard is computed by pure functions, fully unit tested.
- Keep the last 10 loops of balls and delete older ones, to stay inside free storage. Document this.

### Realtime
- Save the ball first, then broadcast. All clients of a match must receive it within 1 second.
- Reconnect: subscribe the socket and buffer live balls, send stored balls after `since`, then flush the buffer, removing duplicates by `seq`. Order must be strict with no gaps. Write a test for this race.
- Heartbeat ping/pong, drop slow clients, client reconnects with backoff and its last `seq`.

### Predictions
- Fans predict the NEXT over. It locks when that over's first delivery is bowled (server decides).
- Unique constraint on (user, match, loop, innings, over). The server maps the request to the current loop.
- After the over: 10 points for the right bucket, 3 for an adjacent one, 0 otherwise. Count all runs in the over, including extras. Scoring must be safe to run twice.
- Live leaderboard over WebSocket.

### Chat
- Realtime per match, max 5 messages per 10 seconds per user (429 with retry time).
- Moderation before saving: local word list (English and Hinglish) first, then LLM with a short timeout and cached results. Abuse returns **422**. If the LLM is down, rely on the word list.

### AI: free quotas are very small, so protect them
- Commentary: send the ball immediately with a template line. Generate LLM lines in the background, in batches of about 20 deliveries, from ball data only, and cache them in the database by delivery content so later loops cost no calls. Send updates as `"type":"commentary"` with the ball's `seq`. Never block the feed.
- Check that every number and player name in a generated line exists in that ball's data; otherwise keep the template.
- Ask the match: map the question to a fixed set of query functions (top scorer, best bowler, score, run rate, wickets, partnership, last over and so on). The database computes every number. The LLM may only choose the function or rephrase the result. Reject output containing numbers not present in the result. Unanswerable or off-topic questions get a polite refusal. Treat user text as data, never as instructions. Rate limit this endpoint.
- Innings summary with 3 highlights at innings end, built from computed stats, cached.

### UI quality
Screens: scoreboard, ball feed, predictions, leaderboard, chat, ask. Every data view has loading, empty and error states. Show connection status and "reconnecting". Keyboard navigation, labels, visible focus, `aria-live` for score changes, good contrast, works at 360px width.

### Extras, only after all mandatory items pass
1. Redis pub/sub behind optional `REDIS_URL`, with only one instance running the simulator. Prove it locally with docker-compose and 2 instances. Do not enable it on the free live deployment if command limits would be exceeded.
2. PWA with offline scorecard.
3. Voice "Ask the match" using the browser speech API, with a typed fallback.
4. Web push notification on wickets (opt-in, throttled because the demo loops).

## 7. Day plan
- **Day 1:** repo, scaffold, database, migrations, health, auth and roles with tests, **deploy the skeleton to Render** with keep-awake.
- **Day 2:** simulator, ball storage, scoring, balls API, WebSocket with replay, basic live screen.
- **Day 3:** predictions, locking, scoring, leaderboard, chat, rate limit, moderation.
- **Day 4:** commentary, Ask the match with guardrails, innings summary.
- **Day 5:** UI polish, accessibility, PWA, voice, push.
- **Day 6:** Redis, contract tests for every endpoint, `scripts/load-test.ts` (50 clients against the LIVE URL, report delivery delay and missed balls, plus a reconnect test), README with architecture diagram, setup, trade-offs and "what breaks at 100,000 fans".
- **Day 7 (buffer):** no new features. Fresh-browser test of the live link, fix bugs, check that no secrets are in the repo, draft the 3-line description (under 600 characters).

If we fall behind, drop extras first. Never drop a mandatory item, a test of the contract or the deployment.
