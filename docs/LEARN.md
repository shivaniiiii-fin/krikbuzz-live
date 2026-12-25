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


---

## Day 5 — Responsive Frontend, UX Polish & Accessibility

### What we built
We polished the entire React frontend without touching backend logic, database tables, or API contracts. Every screen now fits cleanly from `360px` phones up to desktop monitors, shows clear loading skeletons and isolated error/retry states, handles WebSocket drops gracefully, and supports full keyboard navigation and accessible announcements.

### Key concepts in simple English

1. **Responsive design and overflow prevention**
   - Mobile-first means the layout starts as a single clean vertical column (ideal for `360px` and `390px` phones) and expands into a two-column layout on wide screens (`lg:grid-cols-[minmax(0,1fr)_320px]`): live match on the left, sticky `Account` card on the right.
   - Flex and grid children can quietly push past their container width unless you tell them to shrink (`min-w-0`), wrap (`flex-wrap`), or break long words (`break-words` / `truncate`). Adding `overflow-x: clip` on `body` prevents accidental sideways scrolling while still keeping `position: sticky` working (unlike `overflow-x: hidden`).

2. **Loading skeletons**
   - Instead of showing blank screens or jumping layouts with a single spinner, a **skeleton** renders soft gray placeholder bars shaped like the real content (`animate-pulse`, `aria-busy="true"`, and a screen-reader-only `role="status"` message).
   - While a form or question is submitting, we disable inputs, buttons, and chips (`<fieldset disabled={...}>`, `"Sending..."`, `"Asking..."`) so double-taps cannot accidentally send duplicate requests.

3. **Component-level retries**
   - If the Leaderboard API fails once, the whole scoreboard should not break! Each section (`health`, `matches`, `balls/WS`, `predictions`, `leaderboard`, `chat`, `ask`) owns its own loading state, error alert, and **Retry** button.
   - In `LiveMatch.tsx`, `loadLeaderboard` and `loadChat` are independent `useCallback` loaders. Clicking **Retry** re-fetches only that panel while the live WebSocket keeps streaming balls uninterrupted.
   - We also key the WebSocket `useEffect` on `match.id` (storing `match` in a ref) so refreshing the matches list never tears down a healthy live connection.

4. **WebSocket reconnection and missed-ball recovery**
   - Phones switch networks and Wi-Fi drops all the time. When the socket closes, the client immediately keeps showing the last saved score, displays an amber **reconnecting banner**, and schedules automatic retries with exponential backoff (`1s, 2s, 4s ...` capped at `15s`).
   - Because the client remembers its last seen ball number (`lastSeqRef.current`), reconnecting to `/ws?matchId=demo&since=<lastSeq>` triggers the server to replay every missed delivery in order, deduplicated by `seq` — zero gaps and zero manual page refreshes. It also catches up missed chat messages and leaderboard state.

5. **Accessible tabs and skip-to-content links**
   - **Skip-to-content link:** Keyboard users would otherwise have to press `Tab` through the whole header on every visit. A hidden `<a href="#main-content">` appears at the top-left corner on the very first `Tab`, and pressing `Enter` jumps focus straight to `<main id="main-content" tabIndex={-1}>`.
   - **Tailwind v4 gotcha we caught and fixed:** Tailwind v4's `.sr-only` hides elements using `clip-path: inset(50%)` (not just the older `clip: rect(...)`). Our `.sr-only-focusable:focus` rule originally only reset `clip: auto`, so the link stayed invisible! Adding `clip-path: none;` and explicit `padding: 0.5rem 0.75rem;` made it appear crisply on focus.
   - **Accessible tabs:** Both tab bars (`Log in / Sign up` and `Feed / Predict / Board / Chat / Ask`) use `role="tablist"`, `role="tab"`, `role="tabpanel"`, `aria-selected`, `aria-controls`, `aria-labelledby`, and roving `tabIndex` (only the active tab sits in the `Tab` order; **Arrow Left/Right**, **Home**, and **End** move between tabs).

6. **`aria-live`, `role="status"`, and non-color indicators**
   - Visual updates (like a score changing or an error popping up) can be missed by screen-reader users.
     - `aria-live="polite"` announces calm updates (score changes, API pill, reconnecting banner) when the user pauses.
     - `role="status"` wraps loading/progress updates (`"Checking live match stats..."`, `"Saving your prediction..."`).
     - `role="alert"` announces urgent errors immediately (`422` chat block, `500` API failures).
   - Never rely on color alone: every status badge pairs color with a distinct symbol + word (`● Live`, `⟳ Reconnecting...`, `▲ Disconnected`, `✓ Scored`, `■ Locked`, `○ Open`, `✓ AI Verified`, `● Cached`, `✓ Match Stats`, `! Off-topic`).

### Files to read
- `client/src/index.css` — `overflow-x: clip` and the fixed `.sr-only-focusable:focus` rule
- `client/src/App.tsx` — skip link, responsive two-column desktop layout, sticky Account card, Login/Signup keyboard tabs
- `client/src/components/LiveMatch.tsx` — scoreboard skeleton, `RR`/`RRR` chips, reconnecting banner, independent retry loaders, Match keyboard tabs, accessible ball badges
- `client/src/components/PredictionsPanel.tsx` — `<fieldset disabled>` submit guard, non-color status badges, retry
- `client/src/components/LeaderboardPanel.tsx` — skeleton, error retry, accessible table `<caption className="sr-only">` and `scope="col"`
- `client/src/components/ChatPanel.tsx` — auto-scroll, `x/300` counter, inline `422`/`429` error alert, retry
- `client/src/components/AskPanel.tsx` — loading skeleton, duplicate-submit guard, source badges, error retry, snapshot footer

### 5 Interview Questions & Answers

1. **Why is `overflow-x: clip` often better than `overflow-x: hidden` on `body`?**
   `overflow-x: hidden` creates a scroll container that breaks `position: sticky` on descendant elements (like our desktop `Account` sidebar). `overflow-x: clip` prevents horizontal overflow without breaking sticky positioning.

2. **How do you make a custom tab bar properly keyboard-accessible (ARIA Authoring Practices)?**
   Use `role="tablist"`, `role="tab"`, and `role="tabpanel"` linked with `aria-controls` / `aria-labelledby`, expose `aria-selected`, use roving `tabIndex` (`0` for active, `-1` for inactive), and handle `ArrowLeft`, `ArrowRight`, `Home`, and `End` keys so users switch tabs without tabbing through every button.

3. **Why did the skip-to-content link stay invisible in Tailwind v4 even after setting `clip: auto`?**
   Tailwind v4 implements `.sr-only` with `clip-path: inset(50%)` instead of legacy `clip: rect(0, 0, 0, 0)`. Resetting only `clip: auto` leaves `clip-path` active, so you must also set `clip-path: none` on `:focus` (and add `tabIndex={-1}` on `<main id="main-content">` so `Enter` reliably moves focus).

4. **What is the difference between `role="status"` / `aria-live="polite"` and `role="alert"`?**
   `role="status"` (implicit `aria-live="polite"`) waits for the screen reader to finish its current sentence before reading updates like `"Checking live match stats..."` or a live score change. `role="alert"` (implicit `aria-live="assertive"`) interrupts immediately for urgent errors like a failed API request or rejected chat message.

5. **How does isolating retry handlers improve real-time app reliability?**
   If Leaderboard or Chat fails to load, isolating its state and retry callback ensures only that panel shows an error and re-fetches on retry — the scoreboard, ball feed, and WebSocket connection stay live and uninterrupted instead of triggering a full-page reload.


---

## Day 6 — Hardening, Contract Tests, Load Testing & Scaling Notes

### What we built
We hardened the PostgreSQL pool against idle disconnects, added a single consolidated end-to-end contract test covering all 11 required API/WebSocket rules in `AGENTS.md` §5, built a zero-dependency read-only 50-client load & reconnect tester (`scripts/load-test.ts`), ran it safely against an isolated local server, and wrote a complete `README.md` with architecture diagram, setup, retention policy, trade-offs, and `"What breaks at 100,000 fans"`. Optional Redis pub/sub + Docker Compose was intentionally deferred since Docker is not installed locally and free-tier single-instance hosting doesn't need it.

### Key concepts in simple English

1. **Idle database pool error handling (`pool.on('error')`)**
   - A Postgres pool keeps a few connections open and reused. If Supabase or a network firewall closes an *idle* connection, `pg.Pool` emits an `'error'` event.
   - In Node.js, an EventEmitter `'error'` with no listener crashes the entire server! Attaching `pool.on('error', ...)` logs the event safely and lets `pg` replace the broken connection on the next query.

2. **Contract tests vs unit tests**
   - Unit tests check one small function in isolation (like cricket scoring math).
   - A **contract test** tests the exact public promise your app makes to automated graders and frontends: URL paths, HTTP status codes (`200`, `201`, `400`, `401`, `403`, `422`), JSON fields, auth rules, and WebSocket message shapes — all running together against one real HTTP + WS + Postgres stack.

3. **Delivery spread vs end-to-end latency**
   - **End-to-end latency** is the time from when the server decides to send a ball until a user's screen receives it. Measuring it across two different computers is tricky because their clocks might differ by tens or hundreds of milliseconds (clock skew).
   - **Delivery spread** is measured on *one* machine using `performance.now()`: for each ball `seq`, subtract the earliest client's receipt time from every other client's receipt time. It cleanly proves how tightly a broadcast fans out across 50 clients without lying about clock sync.

4. **Staggered connection waves & read-only load testing**
   - Connecting 50 WebSocket clients in the exact same millisecond creates a burst of DB replay queries (`max: 10` pool connections). Ramping in small waves (`10` clients every `150 ms`) mirrors realistic traffic spikes while keeping free-tier Postgres healthy.
   - Never run load tests against `signup`/`login` (`bcrypt` + IP lockouts), `ask` (burns free LLM quotas), or destructive write endpoints in production.

5. **What breaks at 100,000 fans (horizontal scaling)**
   - One Node process runs out of memory/CPU holding 100k WebSocket connections, and one Postgres pool (`max: 10`) gets crushed by reconnect replay queries. Scaling requires multiple stateless WS gateways behind a load balancer, a shared pub/sub bus (Redis/NATS/Kafka), caching recent balls for replay, distributed rate limiting, and extracting the simulator into a single-leader worker.

### Files to read
- `server/src/db.ts` and `server/src/test/db.test.ts` — `pool.on('error')` handler and test
- `server/src/match/simulatorLeader.ts` and `server/src/test/simulator-leader.test.ts` — PostgreSQL advisory lock leader election on a dedicated `pg.Client`
- `server/src/test/contract.test.ts` — single integrated suite verifying `AGENTS.md` §5
- `scripts/load-test.ts` — DB-reconciled read-only 50-client WS load & reconnect tester
- `README.md` — architecture diagram, setup, env vars, contract, retention policy, trade-offs, 100k-fan bottlenecks

### Root cause we discovered in production
During our first read-only 50-client production load test, `40` steady clients each missed `3` balls that `10` reconnecting clients recovered from Postgres replay. Querying Supabase showed **27 rows for `seq 24199–24225`** with timestamps alternating **~2.2s and ~0.3s**. That proved a **local backend** and **Render production** were both running the demo simulator against the same database! Each instance broadcast only to its own in-memory WebSocket rooms.

To prevent that permanently:
- **PostgreSQL advisory lock (`SimulatorLeaderLock`):** On startup, the server opens one **dedicated standalone `pg.Client`** (never returned to `pg.Pool`) and runs `SELECT pg_try_advisory_lock(hashtext('krikbuzz:sim:demo'))`. Session-level advisory locks work cleanly with Supabase **Session Pooler (port 5432)**. Only the instance holding the lock ticks the simulator; if the lock connection drops, it halts local ticks immediately. If the leader shuts down while a non-leader is already running, the non-leader does **not** auto-promote — it checks once at startup, so a restart or newly deployed instance acquires the freed lock.
- **Important limitation:** An advisory lock ensures **single-writer simulation**, NOT multi-instance WebSocket fan-out. If you intentionally run multiple serving replicas later, add Redis pub/sub so every replica receives every ball broadcast.
- **Reconciled load test:** `scripts/load-test.ts` now fetches one final read-only `GET /api/matches/:id/balls?since=<baselineSeq>` snapshot, drains live sockets briefly, and compares clients against **actual persisted rows** — never failing on burned `BIGSERIAL` sequence numbers.
- **Verified production result (`7d02db8`):** `50/50` clients connected (`handshake avg=533.83 ms`), `12` persisted balls (`#24833..#24844`), `avg` live delivery spread `11.70 ms` (`p95=23.82 ms`), `0` missed live deliveries across `40` steady clients, `10/10` reconnects recovered with `0` missed balls, and `0` duplicates!

### 5 Interview Questions & Answers

1. **Why can missing `pool.on('error')` crash a Node.js server using `node-postgres`?**
   `pg.Pool` extends `EventEmitter`. When a database or hosted pooler closes an idle connection, the pool emits an `'error'` event. In Node.js, an unhandled `'error'` event throws synchronously and crashes the whole process, causing downtime until the host restarts it.

2. **Why shouldn't you compute `Date.now() - Date.parse(ball.createdAt)` and report it as "exact latency"?**
   The client machine and the server have separate clocks that can drift apart by tens or hundreds of milliseconds (or even be negative). Without clock sync, that number mixes network delay with clock skew. Measuring same-machine `performance.now()` delivery spread avoids fake precision.

3. **How do you test that WebSocket reconnect replay drops zero balls under load?**
   Connect N clients at a baseline `seq`, intentionally disconnect a subset for several seconds while deliveries continue flowing to the remaining clients, reconnect the dropped subset with `?since=<each client's lastSeq>`, and verify every client's received set equals the complete union with zero gaps and zero duplicates.

4. **What is the difference between a unit test and a contract test?**
   Unit tests verify internal logic in isolation (e.g., scoring a wide or computing run rate). Contract tests verify the external API/WS promises — routes, status codes, required JSON keys, RBAC (`401`/`403`), and WebSocket streaming — integrated end-to-end.

5. **In a 100,000-fan live scoreboard, what happens if a server restarts and everyone reconnects at once?**
   A "thundering herd" hits PostgreSQL with tens of thousands of simultaneous replay queries. You prevent that with jittered exponential client backoff plus a short in-memory/Redis cache holding the most recent balls per match so reconnects never overwhelm Postgres.
