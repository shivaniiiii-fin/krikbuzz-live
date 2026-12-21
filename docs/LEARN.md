# Krikbuzz Live — What We Built (Learn Notes)

## Day 1: Skeleton, Database, Auth & Roles

### What we built
- A single TypeScript repository with two workspaces: `server/` (Node + Express API) and `client/` (React + Vite + Tailwind UI).
- Plain SQL database migrations creating all core tables (`users`, `matches`, `balls`, `predictions`, `chat_messages`, `moderation_cache`, `commentary_cache`, `innings_summaries`) and seeding the always-live `demo` match.
- Authentication endpoints (`signup`, `login`, `me`) using bcrypt password hashes, signed JWT tokens, Zod input validation, and login rate limiting.
- Role protection separating `fan` and `admin`, with a `POST /api/matches/:id/simulate` placeholder that rejects missing tokens (`401`) and non-admin tokens (`403`).
- Automated tests (Vitest + Supertest + PGlite in-memory Postgres) verifying migrations, unique constraints, health check, signup/login, role checks, and rate limits.

### How data flows
1. The browser loads the React app (served by Express in production, or Vite dev proxy locally).
2. On startup, the UI calls `GET /api/health` and `GET /api/matches`, and if a saved token exists in `localStorage`, calls `GET /api/auth/me` with `Authorization: Bearer <token>`.
3. On signup/login, the server validates fields with Zod, checks/hashes the password with bcrypt, queries Postgres via `pg`, signs a JWT, and returns `{ token, user }`.
4. Protected routes run `createRequireAuth` (verifies JWT → `401` on failure) and optionally `requireRole('admin')` (`403` for fans).

### Why we chose it
- **One Render web service:** Serves client static files, REST API, and (on Day 2) WebSocket `/ws` from one URL — simpler and avoids CORS headaches on free hosting.
- **Plain SQL migrations:** Easy to read, debug, and reason about without ORM magic. Each migration runs inside a transaction and is recorded in `schema_migrations`.
- **`bcryptjs`:** Pure JavaScript implementation of bcrypt so installs work reliably on Windows and Linux without native C++ build tools.
- **Hard-coded `role = 'fan'` on signup:** Even if someone tampers with the request body and sends `role: "admin"`, the server ignores it. Admins are only seeded from environment variables.
- **PGlite in tests:** Runs real PostgreSQL SQL semantics in memory so we can test constraints like `23505` (unique violation) even without Docker or a live database.

### Files to read
- [001_initial_schema.sql](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/server/migrations/001_initial_schema.sql) — all tables and constraints.
- [migrate.ts](file:///c:/Users/shiva/OneDrive/Desktop/Projects/krikbuzz-live/server/src/migrate.ts) — transactional migration runner.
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
5. **Why wrap each SQL migration in `BEGIN` / `COMMIT` / `ROLLBACK`?**
   So if a migration fails halfway through, Postgres undoes the partial change instead of leaving the database half-updated.
