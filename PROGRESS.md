# Krikbuzz Live — Progress

Last updated: Day 4 (24 December 2026)

## Done
### Days 1–3
- Full workspace scaffold, plain SQL migrations (`001_initial_schema.sql`, `002_seed_demo_match.sql`, `003_chat_seq.sql`), transaction-safe `pool.connect()` migration runner.
- Auth & roles (bcrypt, JWT, Zod, login rate limit, admin seeding), `GET /api/health`, `GET /api/matches`, `POST /api/matches/:id/simulate` (admin only).
- Pure cricket scoring engine, seeded two-innings scripted T20 demo match, persistent 2.5s simulator (restart-safe `seq`, 10-loop retention), `GET /api/matches/:id/balls?since=<seq>`, WebSocket hub with race-free replay & ping/pong heartbeat.
- Predictions (`0-5`, `6-10`, `11+`; next-over locking with `FOR UPDATE`; DB unique constraint; idempotent 10/3/0 scoring), tie-aware `RANK()` leaderboard with live WebSocket broadcasts, real-time chat (5 msgs/10s `429` rate limit, English/Hinglish word list `422`).
- Deployed to Render and connected to Supabase Session Pooler Postgres.

### Day 4
- Reusable LLM provider interface (`server/src/ai/provider.ts`):
  - **Primary:** Google Gemini (`gemini-3.5-flash-lite`, configurable via `GEMINI_MODEL`), using `x-goog-api-key` header and omitting deprecated `temperature`/`top_p`/`top_k` params per current Gemini 3.5 Flash-Lite docs.
  - **Fallback:** Groq (`openai/gpt-oss-20b`, configurable via `GROQ_MODEL`), OpenAI-compatible chat completions API.
  - **Safe degradation:** Returns `null` when both fail, time out (`AbortController`), return `429`, or have no API keys — callers fall back to deterministic templates.
  - Retries once on transient `5xx`/network errors; skips retries on `429`/timeout for fast fallback.
  - `.env.example` updated with variable names and defaults only (no secrets).
- Background batched AI commentary (`server/src/ai/commentary.ts`):
  - Balls are always persisted and broadcast immediately with template commentary — AI never blocks the simulator, DB writes, or WebSocket feed.
  - Batches uncached deliveries (~20/request) asynchronously.
  - Caches validated lines in `commentary_cache` by canonical delivery content (independent of `loop`/`seq`) so repeated loops cost zero API calls.
  - Strict guardrails reject any line containing unknown numbers, unknown abbreviated player names, or contradicted events (e.g., claiming wicket/six/four/wide/no-ball when it did not happen).
  - Broadcasts accepted upgrades as `{ type: "commentary", matchId, seq, commentary, commentarySource }`.
- Ask Match (`server/src/ai/askMatch.ts`, `server/src/routes/ai.ts`):
  - `POST /api/matches/:id/ask { question }` → `{ answer, intent, source, matchId }`, rate-limited (`ASK_RATE_LIMIT_MAX` = 10 / `60s` → `429` + `Retry-After`).
  - Fixed safe parameterized DB query functions only (zero LLM-generated SQL): `score`, `top_scorer`, `best_bowler`, `wickets`, `run_rate`, `target`, `last_over`, `partnership`, `summary`, plus polite refusal for `unsupported` / off-topic / prompt-injection questions.
  - Local keyword classifier runs first to save quota; LLM only classifies ambiguous questions or rephrases computed facts.
  - Strict numeric grounding (`verifyGroundedNumbers`) rejects any LLM output containing numbers absent from the DB result and falls back to the verified template answer.
  - User text is wrapped in `<user_question>...</user_question>` and treated strictly as data; short TTL cache avoids duplicate calls for identical questions on the same ball.
- AI chat moderation (`server/src/ai/moderationAdapter.ts`, wired in `server/src/index.ts`):
  - Connects shared `FallbackLlmClient` into Day 3's `LlmModerationProvider` hook.
  - Word list checks first → `moderation_cache` → LLM with short timeout → safe fallback to word list if unavailable. Preserves `422` rejection and `429` rate limit.
- Innings summaries (`server/src/ai/summaries.ts`, `GET /api/matches/:id/summaries`):
  - Triggered asynchronously when an innings finishes; computes real stats from Postgres, generates summary + exactly 3 highlights, validates all numbers, falls back to template if unavailable/inaccurate, caches in `innings_summaries`, and broadcasts `{ type: "summary", ... }` over WebSocket.
- Frontend integration (`client/src/components/AskPanel.tsx`, `client/src/components/LiveMatch.tsx`, `client/src/api.ts`):
  - Added mobile-first **Ask** tab (5-tab bar: `Feed`, `Predict`, `Board`, `Chat`, `Ask`) with suggested questions, loading/error/response states, source badge (`AI Verified`, `Cached`, `Match Stats`, `Off-topic`), and `429` wait message.
  - Patches live ball commentary in-place on `type: "commentary"` (with `AI` / `AI·C` badge).
  - Displays cached **Innings Summary** card with 3 highlights inside the `Feed` tab (updates live on `type: "summary"`).
- Verified checks:
  - `npm run typecheck`: passed (`server` and `client`)
  - `npm run build`: passed (`client/dist` built in 2.22s, `server/dist` compiled cleanly)
  - `npm test`: passed (`vitest v5.1.2`, 8 test files, **41/41 tests**: `scoring.test.ts` 6, `migrate.test.ts` 4, `health.test.ts` 4, `auth.test.ts` 7, `simulator-api-ws.test.ts` 4, `predictions-leaderboard.test.ts` 4, `chat-moderation.test.ts` 4, `ai.test.ts` 8)
  - `npm audit`: `found 0 vulnerabilities`

## Not Done Yet (requires manual keys / live verification)
- Adding `GEMINI_API_KEY` (and optional `GROQ_API_KEY`) to Render's Environment Variables to enable live LLM responses (until keys are added, all AI features safely operate in verified template/fallback mode).
- Confirming Day 4 auto-deploy finishes on Render and testing `Ask`, `Innings Summary`, and live AI commentary on a phone.

## Next (Day 5)
- UI polish, accessibility pass (contrast, keyboard navigation, focus states, 360px audit), and optional extras only after all mandatory checks pass (PWA, voice Ask Match, opt-in throttled push notifications).

## Problems / Notes
- Added `server/vitest.config.ts` (`testTimeout: 15_000`) because parallel PGlite WASM cold starts across 8 test files occasionally exceeded Vitest's default 5s limit.
- Verified current API specs from official docs: Gemini `gemini-3.5-flash-lite` requires omitting deprecated `temperature`/`top_p`/`top_k` params; Groq uses `openai/gpt-oss-20b` via OpenAI-compatible chat completions (~10 RPM / 100 RPD free tier).
- Optional hardening reminder: `server/src/db.ts` still lacks `pool.on('error', ...)` for idle Supabase connection drops.
