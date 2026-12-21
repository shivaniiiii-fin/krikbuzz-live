# Krikbuzz Live — Progress

Last updated: Day 1 (21 December 2026)

## Done
- Workspace scaffolded with npm workspaces (`server/` and `client/`), shared `tsconfig.base.json`, `.gitignore`, `.env.example`, and optional `render.yaml` (no secrets).
- PostgreSQL plain SQL migrations created:
  - `server/migrations/001_initial_schema.sql`: `users`, `matches`, `balls`, `predictions` (unique constraint on `user_id, match_id, loop, innings, over_num`), `chat_messages`, `moderation_cache`, `commentary_cache`, `innings_summaries`.
  - `server/migrations/002_seed_demo_match.sql`: seeds the always-live `demo` match.
- Migration runner (`server/src/migrate.ts` + `server/src/migrate-cli.ts`) checks out a dedicated `pool.connect()` client per migration transaction (`BEGIN`, SQL, `INSERT INTO schema_migrations`, `COMMIT`, `ROLLBACK` on error, `release()` in `finally`, `release(true)` if rollback fails).
- Dependency security fixes applied: upgraded `zod` to `4.6.7` and `vitest` to `5.1.2` (`npm audit`: `found 0 vulnerabilities`). Tailwind CSS kept at `4.3.5`.
- Public GitHub repository connected and pushed (`origin/main` synced; initial GitHub `README.md` commit `df64814` merged cleanly with all local commits preserved).
- Local `.env` configured (ignored by Git) and connected to Supabase free Postgres via Session Pooler (port `5432`):
  - Read-only connection test passed (`SELECT 1`).
  - `npm run migrate` applied `001_initial_schema.sql` and `002_seed_demo_match.sql`.
  - Second `npm run migrate` confirmed idempotency (`Migrations up to date (0 new migrations applied).`).
  - Verified all 9 `public` tables exist (`balls`, `chat_messages`, `commentary_cache`, `innings_summaries`, `matches`, `moderation_cache`, `predictions`, `schema_migrations`, `users`).
  - Verified seeded `demo` match is `live` (`overs_per_innings: 20`).
  - Admin seeder safely skipped (`ADMIN_COUNT: 0` because admin env vars are blank).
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
  - `npm run build`: passed (`client/dist` built in 2.72s, `server/dist` compiled cleanly)
  - `npm test`: passed (`vitest v5.1.2`, 3 test files, 15/15 tests: `migrate.test.ts` 4, `health.test.ts` 4, `auth.test.ts` 7)
  - `npm audit`: `found 0 vulnerabilities`

## Not Done Yet (requires manual account setup)
- Deploying the skeleton to Render free web service (with `DATABASE_URL`, `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `ADMIN_NAME` env vars) and verifying live URL.
- Setting up an external keep-awake monitor calling `GET /api/health` every 10 minutes.
- Testing signup/login against the live Render link (backed by Supabase Postgres) on phone.

## Next (Day 2)
- Verify Render deployment and keep-awake monitor if not completed before starting Day 2.
- Build T20 ball simulator (2.5s loop, wides/no-balls/byes/wickets, `seq` resume, retain last 10 loops).
- Pure scoring engine with unit tests.
- `GET /api/matches/:id/balls?since=<seq>` and WebSocket `/ws?matchId=<id>&since=<seq>` with replay buffering + reconnect race test + heartbeat.
- Wire live scoreboard and ball feed UI.

## Problems / Notes
- No local PostgreSQL or Docker is installed on this machine, so automated tests run against `@electric-sql/pglite` (real compiled Postgres WASM) when `TEST_DATABASE_URL` is not set.
- `npm test` (Supertest) needs localhost socket access and must be run outside restricted sandboxes.
- `npm audit` vulnerabilities from the initial install (4 advisories in `zod` and `vitest`/`tinypool`/`@vitest/mocker`) were resolved by upgrading `zod` to `4.6.7` and `vitest` to `5.1.2`.
