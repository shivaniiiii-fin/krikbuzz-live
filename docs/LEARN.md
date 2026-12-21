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
