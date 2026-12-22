# Krikbuzz Live — Progress

Last updated: Day 2 (22 December 2026)

## Done
### Day 1
- Workspace scaffolded with npm workspaces (`server/` and `client/`), shared `tsconfig.base.json`, `.gitignore`, `.env.example`, and `render.yaml` (`npm ci --include=dev && npm run build`).
- PostgreSQL plain SQL migrations (`001_initial_schema.sql`, `002_seed_demo_match.sql`) and transaction-safe migration runner (`pool.connect()`, `BEGIN`/`COMMIT`/`ROLLBACK`, `finally` release).
- Dependency security fixes (`zod` `4.6.7`, `vitest` `5.1.2`, `npm audit`: `found 0 vulnerabilities`). Tailwind CSS `4.3.5`.
- Public GitHub repo connected and pushed (`origin/main`).
- Supabase free Postgres connected via Session Pooler (port `5432`) and migrations applied (all 9 tables + live `demo` match).
- Render frontend build fix (`client/src/vite-env.d.ts`, `"types": ["vite/client"]` in `client/tsconfig.json`, `--include=dev` in `render.yaml`).
- Deployed Day 1 skeleton to Render; frontend, health API, signup, login, and logout manually verified.

### Day 2
- Pure cricket scoring engine (`server/src/match/scoring.ts` + `server/src/match/types.ts`):
  - Computes total runs, wickets (capped at 10), legal balls, overs (`X.Y`), run rate, extras breakdown, boundaries, innings transitions, targets, and cumulative per-ball `score`.
  - Wides and no-balls add extras and do not count as legal balls; byes/leg-byes count as legal balls and add to team score.
- Seeded deterministic scripted T20 demo match (`server/src/match/scriptedMatch.ts`):
  - Two complete 3-over innings (18 legal balls / 21 deliveries each, 42 total per loop ≈ 105s at 2.5s/ball).
  - Includes dots, singles/twos, 4s, 6s, wides, no-balls, byes, and wickets (bowled, caught, lbw).
- Persistent match simulator (`server/src/match/simulator.ts`):
  - Runs every `2500ms` (configurable via `SIM_TICK_MS`), auto-starts for `demo` on server boot (configurable via `AUTO_START_DEMO`).
  - Uses `FOR UPDATE` row lock in a single transaction, resumes `loop` and `delivery_index` from DB after restarts, and relies on Postgres `BIGSERIAL` so `seq` increases continuously forever.
  - Saves ball and updates `matches` BEFORE broadcasting to WebSocket clients.
  - Retention policy: keeps the most recent 10 loops (`DELETE FROM balls WHERE match_id = $1 AND loop < $2`), deleting older loops safely inside the transaction to stay inside free DB storage.
  - Prevents duplicate timers (`start` is idempotent) and overlapping ticks (`inFlight` guard).
- Shared DB repository (`server/src/match/ballsRepo.ts`) computes exact cumulative scores even when `since > 0`.
- Balls API & admin simulate endpoint (`server/src/routes/matches.ts`):
  - `GET /api/matches/:id/balls?since=<seq>` returns `{ balls, scoreboard }` ordered ascending with strict validation (`400` invalid `since`, `404` unknown match).
  - `POST /api/matches/:id/simulate` (admin only: `401` no token, `403` fan, `404` unknown match) supports `{ action: 'start' | 'stop' | 'step' | 'status' }`.
- WebSocket hub (`server/src/ws/hub.ts`):
  - Attached at `/ws?matchId=<id>&since=<seq>` (no login required to watch; `1008` on invalid query/unknown match).
  - Race-free reconnect: subscribes and buffers live balls BEFORE replaying DB rows after `since`, then synchronously sorts, flushes deduped by `seq`, and switches to live mode.
  - Heartbeat ping/pong terminates dead clients; slow clients exceeding 1 MB buffered output are dropped safely.
- Mobile-first live UI (`client/src/components/LiveMatch.tsx`, `client/src/api.ts`, `client/src/App.tsx`):
  - Fetches historical balls & server-computed scoreboard first, then connects WebSocket from `lastSeq`.
  - Displays team names, current innings, score/wickets/overs, target in innings 2, live/reconnecting status pill (`aria-live`), and recent ball-by-ball feed with event badges.
  - Reconnects with exponential backoff (`1s` → `15s` max) passing `lastSeq`.
  - Kept Day 1 health pill and Account auth panel intact; no Day 3/4 features added.
- Verified checks:
  - `npm run typecheck`: passed (`server` and `client`)
  - `npm run build`: passed (`client/dist` built in 3.35s, `server/dist` compiled cleanly)
  - `npm test`: passed (`vitest v5.1.2`, 5 test files, **25/25 tests**: `scoring.test.ts` 6, `migrate.test.ts` 4, `health.test.ts` 4, `auth.test.ts` 7, `simulator-api-ws.test.ts` 4)

## Not Done Yet (requires deploy check / manual verification)
- Confirming Day 2 auto-deploy on Render succeeds and verifying the live scoreboard/feed + reconnect behavior on a phone.
- External keep-awake monitor verification if not already configured (calling `GET /api/health` every 10 minutes).

## Next (Day 3)
- Predictions (next over only, server-side locking on first delivery, unique constraint per user/match/loop/innings/over, idempotent scoring: 10 exact / 3 adjacent / 0 otherwise).
- Live leaderboard over HTTP and WebSocket.
- Realtime chat per match (5 messages / 10s rate limit with `429` retry time).
- Moderation before saving (English/Hinglish word list + LLM fallback with caching, `422` on abuse).

## Problems / Notes
- No local PostgreSQL or Docker is installed, so automated tests run against `@electric-sql/pglite` (real Postgres WASM) when `TEST_DATABASE_URL` is unset.
- `npm test` (Supertest + `ws`) needs localhost socket access and must be run outside restricted sandboxes.
- Ball retention policy keeps the most recent 10 loops (`DEFAULT_RETAINED_LOOPS = 10`) in Postgres; older rows are deleted as new loops begin.
