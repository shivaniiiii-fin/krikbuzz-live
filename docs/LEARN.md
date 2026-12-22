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
