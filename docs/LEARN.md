# Krikbuzz Live — What We Built (Learn Notes)

## Day 1: Skeleton, Database, Auth & Roles

### What we built
- A single TypeScript repository with two workspaces: `server/` (Node + Express API) and `client/` (React + Vite + Tailwind UI).
- Plain SQL database migrations creating all core tables (`users`, `matches`, `balls`, `predictions`, `chat_messages`, `moderation_cache`, `commentary_cache`, `innings_summaries`) and seeding the always-live `demo` match — applied cleanly to Supabase free Postgres via its Session Pooler.
- A transaction-safe migration runner using a dedicated `pool.connect()` client for every migration file, tracking applied files in `schema_migrations`.
- Authentication endpoints (`signup`, `login`, `me`) using bcrypt password hashes, signed JWT tokens, Zod (`4.6.7`) input validation, and login rate limiting.
- Role protection separating `fan` and `admin`, with a `POST /api/matches/:id/simulate` placeholder that rejects missing tokens (`401`) and non-admin tokens (`403`).
- Automated tests (Vitest `5.1.2` + Supertest + PGlite in-memory Postgres, 15/15 passing) verifying migrations, transaction rollback/release, unique constraints, health check, signup/login, role checks, and rate limits.

### How data flows
1. The browser loads the React app (served by Express in production, or Vite dev proxy locally).
2. On startup, the UI calls `GET /api/health` and `GET /api/matches`, and if a saved token exists in `localStorage`, calls `GET /api/auth/me` with `Authorization: Bearer <token>`.
3. On signup/login, the server validates fields with Zod, checks/hashes the password with bcrypt, queries Supabase Postgres via `pg.Pool`, signs a JWT, and returns `{ token, user }`.
4. Protected routes run `createRequireAuth` (verifies JWT → `401` on failure) and optionally `requireRole('admin')` (`403` for fans).
5. When `npm run migrate` runs, `migrate.ts` checks out one client via `pool.connect()`, executes `BEGIN`, the SQL file, `INSERT INTO schema_migrations`, and `COMMIT` (or `ROLLBACK` on error), and always releases the client in `finally`.

### Why we chose it
- **One Render web service:** Serves client static files, REST API, and (on Day 2) WebSocket `/ws` from one URL — simpler and avoids CORS headaches on free hosting.
- **Supabase Session Pooler (port `5432`):** Works reliably over IPv4 from both local dev machines and Render free tier while keeping session-level Postgres features compatible with `pg.Pool`.
- **Plain SQL migrations with `pool.connect()`:** Easy to read and debug without ORM magic. Running `BEGIN`/`COMMIT`/`ROLLBACK` on one dedicated client guarantees statements stay in the same transaction instead of hopping across pooled connections.
- **`bcryptjs`:** Pure JavaScript implementation of bcrypt so installs work reliably on Windows and Linux without native C++ build tools.
- **Hard-coded `role = 'fan'` on signup:** Even if someone tampers with the request body and sends `role: "admin"`, the server ignores it. Admins are only seeded from environment variables.
- **PGlite in tests:** Runs real PostgreSQL SQL semantics in memory so we can test constraints like `23505` (unique violation) and atomic migration rollback even without Docker or a live database.

### Files to read
- [001_initial_schema.sql](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/server/migrations/001_initial_schema.sql) — all tables and constraints.
- [db.ts](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/server/src/db.ts) — `pg.Pool` setup and `DbPool` / `PoolClientLike` interfaces.
- [migrate.ts](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/server/src/migrate.ts) — transaction-safe migration runner.
- [migrate.test.ts](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/server/src/test/migrate.test.ts) — unit and PGlite rollback tests for migrations.
- [auth.ts](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/server/src/middleware/auth.ts) — JWT verification and role guard middleware.
- [auth.ts](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/server/src/routes/auth.ts) — signup, login, and `/me` handlers.
- [app.ts](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/server/src/app.ts) — Express wiring and SPA fallback.
- [App.tsx](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/client/src/App.tsx) — Day 1 mobile-first UI shell.

### 5 Interview Questions & Answers
1. **Why store bcrypt hashes instead of plain passwords or SHA-256?**
   Bcrypt is intentionally slow and includes a unique random salt per password, making brute-force and rainbow-table attacks much harder than fast hashes like SHA-256.
2. **What is the difference between HTTP `401` and `403`?**
   `401 Unauthorized` means "we don't know who you are" (missing, invalid, or expired token). `403 Forbidden` means "we know who you are, but your role isn't allowed to do this" (e.g., a `fan` calling an `admin` route).
3. **How do you prevent privilege escalation during signup?**
   Never trust a `role` field from the client request. Validate only allowed fields (`email`, `password`, `name`) and hard-code `'fan'` in the SQL `INSERT`.
4. **Why run `app.set('trust proxy', 1)` on Render?**
   Render sits behind a reverse proxy. Without `trust proxy`, Express sees the proxy's IP for every user, which would break per-IP rate limiting.
5. **Why use `pool.connect()` for `BEGIN` / `COMMIT` / `ROLLBACK` instead of calling `pool.query()` each time?**
   With a connection pool, separate `pool.query()` calls can be routed to different connections. Checking out one client with `pool.connect()` ensures every statement in the transaction runs on the exact same connection, and calling `release()` in `finally` prevents connection leaks (passing `true` if `ROLLBACK` fails so the broken connection is discarded).

---

## Day 2: Simulator, Scoring Engine, Balls API, WebSocket Replay & Live Screen

### What we built
- Pure TypeScript cricket scoring functions (`scoring.ts`) that compute runs, wickets, legal balls, overs, run rate, extras (wides, no-balls, byes, leg-byes), boundaries, innings transitions, and targets.
- A deterministic seeded two-innings scripted T20 match (`scriptedMatch.ts`) with 3 overs per innings (42 deliveries total per loop) including dots, boundaries, wickets, wides, no-balls, and byes.
- A persistent match simulator (`simulator.ts`) that bowls one delivery every 2.5 seconds, resumes `seq`, `loop`, and `delivery_index` from Postgres after restarts, locks the match row with `FOR UPDATE`, keeps only the latest 10 loops, and prevents duplicate timers.
- Shared database repository (`ballsRepo.ts`) and REST endpoints:
  - `GET /api/matches/:id/balls?since=<seq>` returning `{ balls, scoreboard }` with exact cumulative scores.
  - Admin-only `POST /api/matches/:id/simulate` (`start`, `stop`, `step`, `status`).
- A WebSocket hub (`hub.ts`) at `/ws?matchId=<id>&since=<seq>` with no login required to watch, race-free subscribe-buffer-replay-flush, heartbeat ping/pong, and slow-client dropping.
- A mobile-first live match scoreboard and ball-by-ball feed (`LiveMatch.tsx`) that fetches history first, then connects over WebSocket and reconnects with exponential backoff.

### How a delivery travels (Simulator → DB → WebSocket → Frontend)
1. Every 2.5 seconds, `MatchSimulator.step('demo')` opens a Postgres transaction (`pool.connect()`), locks the `matches` row (`FOR UPDATE`), and reads the latest `loop` and `delivery_index`.
2. It picks the next delivery from `SCRIPTED_DEMO_MATCH` (rolling over to `loop + 1, deliveryIndex = 0` at the end of innings 2) and inserts it into `balls`. Postgres `BIGSERIAL` assigns the next strictly increasing `seq`.
3. Inside the same transaction, it aggregates the cumulative score for `(loop, innings)`, updates `matches`, deletes loops older than the latest 10, and runs `COMMIT`.
4. **Only after `COMMIT` succeeds**, `onBall(savedBall)` calls `wsHub.broadcastBall(ball)`.
5. For every connected client on that match: if the client is still replaying history (`buffering`), the live ball goes into `client.buffer`; if it is `live` and `ball.seq > client.lastSentSeq`, the JSON `{ type: "ball", seq, ... }` is sent immediately.
6. In the browser, `LiveMatch.tsx` ignores any duplicate `seq <= lastSeq`, updates the scoreboard directly from server-computed `ball.score`, and prepends the ball to the feed. If the socket drops, it shows `Reconnecting...` and reconnects with exponential backoff passing its last `seq`.

### Why we chose these technologies & design decisions
- **Pure scoring functions on the server:** Easy to unit test every cricket edge case (wides, no-balls, byes, over transitions, innings target) and prevents the frontend from drifting out of sync or computing wrong totals.
- **Save first, then broadcast:** If the database write fails, fans never see a phantom ball that disappears on refresh.
- **Postgres `BIGSERIAL` for `seq`:** Never resets across loops, deleted old loops, or server restarts — clients can always resume with `since=<lastSeq>`.
- **10-loop retention policy:** Keeps the database well inside Supabase's free storage limit while still holding hundreds of recent balls for replay.
- **Subscribe → Buffer → Replay → Flush on WebSocket connect:** If you read the database first and subscribed afterward, a ball bowled during that gap would be lost forever. Subscribing first and deduplicating by `seq` guarantees strict order with zero gaps and zero duplicates.
- **Heartbeat ping/pong + `bufferedAmount` guard:** Cleans up dead mobile sockets (like dropped Wi-Fi) and stops slow clients from exhausting server RAM.
- **Same-origin `ws` library:** Lightweight, reliable, standard WebSocket protocol served from the same Render URL as Express and the React app.

### Files to read
- [scoring.ts](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/server/src/match/scoring.ts) — pure cricket scoring functions.
- [scriptedMatch.ts](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/server/src/match/scriptedMatch.ts) — seeded two-innings demo match.
- [simulator.ts](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/server/src/match/simulator.ts) — persistent 2.5s simulator with restart resume and 10-loop retention.
- [ballsRepo.ts](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/server/src/match/ballsRepo.ts) — SQL queries for replay and cumulative scoreboard.
- [hub.ts](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/server/src/ws/hub.ts) — WebSocket rooms, race-free replay buffer, heartbeat, slow-client drop.
- [matches.ts](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/server/src/routes/matches.ts) — `GET /api/matches/:id/balls` and admin `POST /api/matches/:id/simulate`.
- [LiveMatch.tsx](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/client/src/components/LiveMatch.tsx) — live scoreboard, feed, and reconnecting WebSocket client.
- [simulator-api-ws.test.ts](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/server/src/test/simulator-api-ws.test.ts) — integration tests including the replay/live race condition.

### 5 Interview Questions & Answers
1. **Why do wides and no-balls NOT count toward the 6 balls in an over, while byes do?**
   In cricket, wides and no-balls are illegal deliveries — they award extra runs to the batting team and must be re-bowled. Byes are legal deliveries where the batter missed the ball and ran, so they both add extras and advance the over count.
2. **What is the replay/live race condition on WebSocket reconnect, and how did you fix it?**
   If a server queries historical messages first and subscribes the socket afterward, any message broadcast during the query is missed. We fixed it by subscribing immediately in `buffering` mode, reading DB rows after `since`, sending those, then synchronously sorting and flushing buffered messages with `seq > lastSentSeq` to remove duplicates before switching to `live`.
3. **Why persist each ball to Postgres before broadcasting it over WebSocket?**
   To make the database the single source of truth. If you broadcast before saving and the DB insert fails, live viewers see a ball that reconnecting viewers or page refreshes will never have.
4. **Why does `seq` continue increasing even when old loops are deleted?**
   Because `seq` uses a PostgreSQL `BIGSERIAL` sequence. Deleting old rows removes data from the table without rolling back the sequence counter, so `seq` stays strictly monotonic across deletions, loops, and server restarts.
5. **Why implement WebSocket ping/pong heartbeats and a `bufferedAmount` check?**
   TCP connections from phones can silently vanish (switching networks, sleep mode) without sending a close frame. Ping/pong finds and terminates dead connections, while checking `bufferedAmount` drops stalled slow clients before unsent messages build up in server memory.

---

## Day 3: Predictions, Leaderboard & Moderated Live Chat

### What we built
- Next-over predictions (`0-5`, `6-10`, `11+`) with server-side locking on the first delivery of that over, database uniqueness per `(user, match, loop, innings, over)`, and idempotent scoring (`10` exact, `3` adjacent, `0` miss, including all extras).
- A tie-aware leaderboard powered by SQL `RANK()` that updates automatically over WebSocket whenever predictions are scored.
- Match-specific real-time chat with public reading, authenticated posting, per-user rate limiting (`5` messages per `10s` → `429` + `Retry-After`), English/Hinglish word-list moderation (`422` on abuse), cached optional LLM moderation hook with timeout fallback, and non-destructive `seq` column (`003_chat_seq.sql`) for duplicate-free catch-up on reconnect.
- Mobile-first tabbed UI (`Feed`, `Predict`, `Board`, `Chat`) reusing the single existing WebSocket connection.

### How data flows
- **Predictions & Leaderboard:**
  1. Logged-in fan taps a run bucket → `POST /api/matches/:id/predictions { innings, over, bucket }`.
  2. Server locks the `matches` row (`FOR UPDATE`), checks the latest bowled ball, rejects locked overs (`409 OVER_LOCKED`) or duplicates (`409 DUPLICATE_PREDICTION`), and saves under the active loop.
  3. When the simulator bowls the 6th legal ball of an over (or advances over/innings/loop), `scoreCompletedOver` sums all runs including extras and updates predictions matching `AND scored_at IS NULL`.
  4. After `COMMIT`, if any row was scored, the server broadcasts `{ type: "leaderboard", matchId, leaderboard }` to every WebSocket client watching that match.
- **Chat & Moderation:**
  1. Logged-in fan submits a message → `POST /api/matches/:id/chat { text }`.
  2. `requireAuth` checks JWT (`401`); `chatLimiter` allows max 5 messages per 10s per `user.id` (`429` with `Retry-After`).
  3. `moderateMessage` runs local English/Hinglish word-list checks first, then checks `moderation_cache`, then calls the optional LLM hook (with timeout fallback). If flagged → returns `422` without saving or broadcasting.
  4. Clean messages are inserted into `chat_messages` (parameterized SQL) with a `BIGSERIAL` `seq` and broadcast over WebSocket as `{ type: "chat", ... }`. On reconnect, clients fetch `GET /api/matches/:id/chat?since=<lastChatSeq>` and deduplicate by `id`/`seq`.

### Important files to read
- [003_chat_seq.sql](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/server/migrations/003_chat_seq.sql) — additive `seq` column and index on `chat_messages`.
- [predictions.ts](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/server/src/match/predictions.ts) — bucket scoring, next-over window, locking, idempotent scoring, and `RANK()` leaderboard.
- [moderation.ts](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/server/src/chat/moderation.ts) — English/Hinglish word list, normalization, `moderation_cache`, and LLM fallback timeout.
- [social.ts](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/server/src/routes/social.ts) — predictions, leaderboard, and chat REST endpoints.
- [PredictionsPanel.tsx](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/client/src/components/PredictionsPanel.tsx), [LeaderboardPanel.tsx](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/client/src/components/LeaderboardPanel.tsx), [ChatPanel.tsx](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/client/src/components/ChatPanel.tsx) — Day 3 UI panels.

### 5 Interview Questions & Answers
1. **How do you guarantee prediction scoring is idempotent (never awards points twice)?**
   The `UPDATE predictions ... WHERE ... AND scored_at IS NULL` statement checks and sets `scored_at` atomically in PostgreSQL. Running it again updates 0 rows.
2. **How do you stop a user from sneaking in a prediction right as an over's first ball is bowled?**
   Both `POST /predictions` and `simulator.step()` lock the same `matches` row with `SELECT id FROM matches WHERE id = $1 FOR UPDATE` inside a transaction, forcing them to serialize cleanly.
3. **Why enforce uniqueness in PostgreSQL instead of only checking with a `SELECT` in JS?**
   Two concurrent requests can both pass a `SELECT` check before either inserts. A database `UNIQUE (user_id, match_id, loop, innings, over_num)` constraint atomically rejects the second insert with error `23505`.
4. **Why use SQL `RANK()` instead of `ROW_NUMBER()` for the leaderboard?**
   With `ROW_NUMBER()`, tied fans get different ranks (1 and 2). With `RANK()`, tied fans share rank 1 and the next fan gets rank 3 (`1, 1, 3`).
5. **Why run local word-list moderation before calling an LLM, and return HTTP `422`?**
   The local word list is instant, free, and keeps working if the LLM quota runs out or times out. HTTP `422 Unprocessable Entity` clearly separates valid-syntax content rejected by policy from malformed requests (`400`) or rate limits (`429`).

---

## Day 4: AI Provider, Batched Commentary, Ask Match, AI Moderation & Innings Summaries

### Simple explanation of the AI integration
We added **one reusable backend LLM layer** (`FallbackLlmClient`) that tries **Google Gemini** first, falls back to **Groq** if Gemini fails/rate-limits/times out, and falls back to **plain deterministic templates** if both fail or have no API keys. The browser never sees any API key, and the live match feed never waits for AI.

### Data flow
- **AI Commentary (non-blocking):**
  1. Ball is saved to Postgres and broadcast immediately with its template line.
  2. `BackgroundCommentaryService.enqueue(ball)` checks `commentary_cache` by canonical delivery content. On a hit (like Loop 2+), it updates the ball instantly with **zero LLM calls**.
  3. On a cache miss, balls batch up (20 per call), go to Gemini → Groq, pass strict validation (no invented numbers, unknown players, or contradicted events), save to `commentary_cache`, update `balls`, and push `{ type: "commentary", seq, commentary }` over WebSocket to patch the feed in place.
- **Ask Match (grounded Q&A):**
  1. Fan asks a question (`POST /api/matches/:id/ask`).
  2. Rate limiter checks quota (`429` if exceeded); local keyword matcher picks a fixed DB query intent (saving quota), falling back to the LLM classifier only when ambiguous.
  3. Postgres computes every number via fixed parameterized queries (zero LLM-generated SQL).
  4. The LLM may only rephrase the verified JSON facts. A numeric guardrail (`verifyGroundedNumbers`) rejects any invented number and keeps the exact template answer instead.
- **AI Moderation:** Existing English/Hinglish word list runs first → `moderation_cache` → Gemini/Groq adapter with short timeout → safe fallback to word list.
- **Innings Summaries:** Generated asynchronously when an innings finishes, validated for exact numeric accuracy and 3 highlights, cached permanently per `(match_id, loop, innings)` in `innings_summaries`, and broadcast as `{ type: "summary", ... }`.

### Why Gemini and Groq?
- **Gemini (`gemini-3.5-flash-lite`):** Official free tier with no credit card required, fast structured JSON support, and ideal for high-volume short tasks (batch commentary, classification, summaries). We pass the key in the `x-goog-api-key` header and omit deprecated sampling params (`temperature`/`top_p`/`top_k`).
- **Groq (`openai/gpt-oss-20b`):** Very fast OpenAI-compatible fallback endpoint with its own separate free-tier quota (~10 RPM / 100 RPD), so if Gemini hits a `429` or outage, Krikbuzz Live keeps working smoothly.

### How fallback and caching work
- **Fallback chain:** `Gemini → Groq → Deterministic Template` (every feature still gives accurate, useful output even with zero API keys!).
- **Caching layers:**
  - `commentary_cache` (by delivery content) → repeated demo loops cost **0** AI calls.
  - `moderation_cache` (by SHA-256 of normalized text) → repeated chat phrases cost **0** AI calls.
  - `innings_summaries` (by `match_id, loop, innings`) → each innings summary is computed once.
  - Short 60s in-memory Ask cache (by `matchId, latestSeq, question`) → identical questions on the same ball cost **0** AI calls.

### Important files to read
- [provider.ts](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/server/src/ai/provider.ts) — `FallbackLlmClient`, `callGemini`, `callGroq`, timeout & retry rules.
- [commentary.ts](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/server/src/ai/commentary.ts) — batching, `commentary_cache`, and hallucination validator.
- [askMatch.ts](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/server/src/ai/askMatch.ts) — fixed DB query intents, prompt-injection framing, and numeric grounding check.
- [moderationAdapter.ts](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/server/src/ai/moderationAdapter.ts) — connects `FallbackLlmClient` to Day 3 moderation.
- [summaries.ts](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/server/src/ai/summaries.ts) — cached 3-highlight innings summaries.
- [ai.ts](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/server/src/routes/ai.ts) — `POST /api/matches/:id/ask` and `GET /api/matches/:id/summaries`.
- [AskPanel.tsx](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/client/src/components/AskPanel.tsx) — mobile Ask Match UI tab.

### 5 Interview Questions & Answers
1. **Why never let an LLM write SQL or calculate cricket scores directly?**
   LLMs can hallucinate math or be tricked via prompt injection into running destructive queries. Having fixed parameterized DB queries calculate every fact guarantees 100% accuracy and prevents SQL injection.
2. **How do you stop an AI commentary generator from slowing down a live sports feed?**
   Broadcast the ball immediately with a fast template line, enqueue the ball into a background batch queue (`~20` deliveries), and push a separate `{ type: "commentary", seq }` patch later.
3. **Why cache AI commentary by delivery content instead of by `seq`?**
   In our looping demo match, `seq` changes every loop, but the scripted delivery content repeats. Keying by content lets Loop 2+ reuse cached lines with zero extra API calls.
4. **How do you defend against prompt injection in Ask Match and Chat Moderation?**
   Wrap user text in delimiters (`<user_question>`, `<user_message>`), instruct the model to treat it strictly as data (not instructions), restrict output to a strict JSON schema / allow-listed enum, and verify every number against DB facts before returning.
5. **Why fail fast on HTTP `429` instead of retrying the same LLM provider?**
   A `429` means your rate-limit quota is temporarily exhausted — retrying immediately wastes time and worsens throttling. Falling straight through to Groq (or the template fallback) keeps latency low and availability high.
