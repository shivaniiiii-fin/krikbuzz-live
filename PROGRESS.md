# Krikbuzz Live — Progress

Last updated: Day 1 (21 December 2026)

## Done
- Workspace scaffolded with npm workspaces (`server/` and `client/`), shared `tsconfig.base.json`, `.gitignore`, `.env.example`, and optional `render.yaml` (no secrets).
- PostgreSQL plain SQL migrations created:
  - `server/migrations/001_initial_schema.sql`: `users`, `matches`, `balls`, `predictions` (unique constraint on `user_id, match_id, loop, innings, over_num`), `chat_messages`, `moderation_cache`, `commentary_cache`, `innings_summaries`.
  - `server/migrations/002_seed_demo_match.sql`: seeds the always-live `demo` match.
- Migration runner (`server/src/migrate.ts` + `server/src/migrate-cli.ts`) tracks applied files in `schema_migrations` inside transactions.
- Backend API implemented (Express 5 + TypeScript):
  - `GET /api/health` → `{"status":"ok"}`
  - `POST /api/auth/signup` → validates input with Zod, hashes password with bcrypt (`bcryptjs`), forces role `'fan'`, returns `201 {"token","user"}` (409 on duplicate email)
  - `POST /api/auth/login` → rate-limited (429 with `Retry-After`), verifies bcrypt hash, returns `200 {"token","user"}` (401 on bad credentials)
  - `GET /api/auth/me` → verifies Bearer JWT (401 if missing/invalid/expired)
  - `GET /api/matches` → lists matches including seeded `demo`
  - `POST /api/matches/:id/simulate` → guarded by auth (401) and `admin` role (403); returns `501` placeholder for Day 2
  - Admin seeding helper (`server/src/seedAdmin.ts`) reads `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` from env vars
  - Single-service static hosting for `client/dist` with SPA fallback
- Frontend shell implemented (React 19 + Vite 6 + Tailwind v4, mobile-first):
  - API health pill (`aria-live="polite"`)
  - Matches list with loading, empty, and error states
  - Signup / Login / Sign out form with persisted Bearer token and role display
- Verified checks:
  - `npm run typecheck`: passed (`server` and `client`)
  - `npm run build`: passed (`client/dist` built in 2.56s, `server/dist` compiled cleanly)
  - `npm test`: passed (2 test files, 11/11 tests using PGlite in-memory PostgreSQL + Supertest)

## Not Done Yet (requires manual account setup)
- Creating public GitHub repo `krikbuzz-live` and pushing commits.
- Creating Supabase free Postgres project and running migrations against `DATABASE_URL` (session pooler).
- Deploying the skeleton to Render free web service and verifying live URL.
- Setting up an external keep-awake monitor calling `GET /api/health` every 10 minutes.
- Testing signup/login against real Supabase Postgres + live Render link on phone.

## Next (Day 2)
- Finish GitHub/Supabase/Render deployment check first if not completed before Day 2.
- Build T20 ball simulator (2.5s loop, wides/no-balls/byes/wickets, `seq` resume, retain last 10 loops).
- Pure scoring engine with unit tests.
- `GET /api/matches/:id/balls?since=<seq>` and WebSocket `/ws?matchId=<id>&since=<seq>` with replay buffering + reconnect race test + heartbeat.
- Wire live scoreboard and ball feed UI.

## Problems / Notes
- No local PostgreSQL or Docker is installed on this machine, so automated tests run against `@electric-sql/pglite` (real compiled Postgres WASM) when `TEST_DATABASE_URL` is not set.
- `npm test` (Supertest) needs localhost socket access and must be run outside restricted sandboxes.
- `npm install` reported 4 npm audit advisories (1 moderate, 1 high, 2 critical) across transitive packages; left untouched rather than running `--force` blindly. Review with `npm audit` before final submission.
