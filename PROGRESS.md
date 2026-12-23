# Krikbuzz Live — Progress

Last updated: Day 3 (23 December 2026)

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
- Pure cricket scoring engine (`server/src/match/scoring.ts` + `server/src/match/types.ts`).
- Seeded deterministic two-innings scripted T20 demo match (`server/src/match/scriptedMatch.ts`, 3 overs / 21 deliveries per innings).
- Persistent match simulator (`server/src/match/simulator.ts`, 2.5s tick, `FOR UPDATE` lock, `BIGSERIAL` `seq` resume, 10-loop retention, save-before-broadcast).
- Balls API (`GET /api/matches/:id/balls?since=<seq>`) and admin `POST /api/matches/:id/simulate`.
- WebSocket hub (`server/src/ws/hub.ts`, race-free subscribe → buffer → replay → flush, ping/pong heartbeat, slow-client drop).
- Mobile-first live scoreboard & ball-by-ball feed UI (`client/src/components/LiveMatch.tsx`).
- Deployed and live scoreboard verified.

### Day 3
- Non-destructive migration `server/migrations/003_chat_seq.sql`: adds `seq BIGSERIAL` + index `(match_id, seq)` to `chat_messages` for monotonic replay & deduplication on reconnect (auto-applied on server startup).
- Predictions engine (`server/src/match/predictions.ts`):
  - Pure helpers: `runsToBucket`, `scorePredictionBucket` (`10` exact, `3` adjacent, `0` opposite), `computeNextPredictionWindow` (handles over, innings 1 → 2, and loop rollover transitions), `isOverLockedByBall`.
  - Server locks `matches` row (`FOR UPDATE`) when submitting predictions to eliminate locking races.
  - DB unique constraint `(user_id, match_id, loop, innings, over_num)` returns `409 DUPLICATE_PREDICTION`; already-started overs return `409 OVER_LOCKED`.
  - Idempotent scoring (`scoreCompletedOver`) counts ALL runs including extras and checks `AND scored_at IS NULL` so points are never awarded twice. Triggered automatically inside simulator transactions when an over finishes / advances.
- Leaderboard (`server/src/match/predictions.ts` + `server/src/routes/social.ts`):
  - `GET /api/matches/:id/leaderboard` (public) uses SQL `RANK() OVER (ORDER BY COALESCE(SUM(p.points), 0) DESC)` to handle ties cleanly (`1, 1, 3`).
  - Broadcasts live `{ type: "leaderboard", matchId, leaderboard }` events over WebSocket after newly scored predictions commit.
- Live chat & moderation (`server/src/chat/moderation.ts`, `server/src/chat/chatRepo.ts`, `server/src/routes/social.ts`):
  - `GET /api/matches/:id/chat?since=<seq>&limit=<n>` (public) and `POST /api/matches/:id/chat` (auth required `401`).
  - Per-user rate limit: max **5 messages per 10 seconds** (`429` + `Retry-After` + `retryAfterSeconds`).
  - Moderation before saving: local English + Hinglish word list (with leetspeak/separator normalization), `moderation_cache` lookup, and optional LLM fallback hook with short timeout + graceful fallback when LLM is unavailable/unset. Rejected messages return **HTTP `422`** and are never saved or broadcast.
  - Broadcasts accepted messages live as `{ type: "chat", seq, id, ... }` over WebSocket.
- Frontend tabs (`client/src/components/LiveMatch.tsx`, `PredictionsPanel.tsx`, `LeaderboardPanel.tsx`, `ChatPanel.tsx`, `client/src/api.ts`):
  - Mobile-first 4-tab layout (`Feed`, `Predict`, `Board`, `Chat`) below the live scoreboard, 360px friendly.
  - Shows prediction status (`open`, `locked`, `scored`), total user points, live tie-aware rankings, real-time chat with catch-up replay on reconnect, and `422`/`429` inline feedback.
  - Loading, empty, disconnected, and error states on every view. No Day 4 AI commentary/Ask features added.
- Verified checks:
  - `npm run typecheck`: passed (`server` and `client`)
  - `npm run build`: passed (`client/dist` built in 2.98s, `server/dist` compiled cleanly)
  - `npm test`: passed (`vitest v5.1.2`, 7 test files, **33/33 tests**: `scoring.test.ts` 6, `migrate.test.ts` 4, `health.test.ts` 4, `auth.test.ts` 7, `simulator-api-ws.test.ts` 4, `predictions-leaderboard.test.ts` 4, `chat-moderation.test.ts` 4)

## Not Done Yet
- LLM moderation provider wiring (Gemini/Groq) lands in Day 4 alongside commentary and Ask the match (local English/Hinglish word list + caching + safe timeout fallback are already implemented and tested).
- Manual phone verification of Day 3 predictions, leaderboard ties, chat rate limit, and `422` moderation on the live Render URL once auto-deploy finishes.

## Next (Day 4)
- One LLM provider interface (Gemini first, Groq fallback, plain templates if both fail).
- Plug LLM provider into Day 3's `LlmModerationProvider` hook.
- Background batched AI commentary with `commentary_cache` and hallucination guardrails.
- Ask the match (fixed DB query functions + numeric verification + rate limit + prompt-injection defense).
- Cached innings summary with 3 highlights.

## Problems / Notes
- Note for production resilience (optional hardening): `server/src/db.ts` does not yet attach `pool.on('error', ...)` for unexpected idle Supabase connection drops.
- No local PostgreSQL or Docker is installed, so automated tests run against `@electric-sql/pglite` (real Postgres WASM) when `TEST_DATABASE_URL` is unset.
- `npm test` (Supertest + `ws`) needs localhost socket access and must be run outside restricted sandboxes.
