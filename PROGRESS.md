# Krikbuzz Live — Progress

Last updated: Day 7 (25 December 2026 — verified & submission-ready)

## Done
### Days 1–3
- Full workspace scaffold, plain SQL migrations (`001_initial_schema.sql`, `002_seed_demo_match.sql`, `003_chat_seq.sql`), transaction-safe `pool.connect()` migration runner.
- Auth & roles (bcrypt, JWT, Zod, login rate limit, admin seeding), `GET /api/health`, `GET /api/matches`, `POST /api/matches/:id/simulate` (admin only).
- Pure cricket scoring engine, seeded two-innings scripted T20 demo match, persistent 2.5s simulator (restart-safe `seq`, 10-loop retention), `GET /api/matches/:id/balls?since=<seq>`, WebSocket hub with race-free replay & ping/pong heartbeat.
- Predictions (`0-5`, `6-10`, `11+`; next-over locking with `FOR UPDATE`; DB unique constraint; idempotent 10/3/0 scoring), tie-aware `RANK()` leaderboard with live WebSocket broadcasts, real-time chat (5 msgs/10s `429` rate limit, English/Hinglish word list `422`).
- Deployed to Render and connected to Supabase Session Pooler Postgres.

### Day 4 (+ Ask Match accuracy fix)
- Reusable LLM provider interface (`server/src/ai/provider.ts`): Google Gemini (`gemini-3.5-flash-lite`) primary, Groq (`openai/gpt-oss-20b`) fallback, deterministic template fallback on failure/timeout/`429`/missing keys. `.env.example` documents variable names only.
- Background batched AI commentary (`server/src/ai/commentary.ts`) with `commentary_cache`, strict player/number/event validator, and non-blocking `type: "commentary"` WebSocket updates.
- Ask Match (`server/src/ai/askMatch.ts`, `server/src/routes/ai.ts`) with safe parameterized query functions, rate limiting (`429`), consistent `REPEATABLE READ READ ONLY` snapshot (`loadMatchSnapshot`), per-statistic numeric binding verification (`verifyFactBindings`), multi-intent support (`intents[]`), and snapshot footer (`Inn · ov · R/W · RR · RRR`).
- AI chat moderation adapter (`server/src/ai/moderationAdapter.ts`) wired into Day 3's hook with word-list-first checking, caching, and safe fallback.
- Cached 3-highlight innings summaries (`server/src/ai/summaries.ts`, `GET /api/matches/:id/summaries`) broadcast via `type: "summary"`.
- Scoreboard updated to display server-computed `RR` and `RRR` (`client/src/components/LiveMatch.tsx`).

### Day 5 — Frontend Polish, UX & Accessibility
- **Responsive layouts & overflow prevention** (`client/src/index.css`, `client/src/App.tsx`, `client/src/components/LiveMatch.tsx`, panels):
  - Added `overflow-x: clip` on `body` to prevent horizontal scrollbars at `360px` / `390px` mobile widths.
  - Upgraded `App.tsx` to a single-column stacked layout on mobile/tablet and a two-column desktop grid (`lg:grid-cols-[minmax(0,1fr)_320px]`) with a sticky `Account` sidebar.
  - Added `min-w-0`, `flex-wrap`, `break-words`, `truncate`, and comfortable touch targets (`min-h-[40px]` match tabs, `min-h-[56px]` prediction bucket buttons).
- **Loading states & duplicate-submit protection**:
  - Added lightweight Tailwind skeletons (`aria-busy="true"`, `role="status"`) for matches, auth restore, scoreboard/feed, predictions, leaderboard, chat, and Ask Match.
  - Disabled inputs, chips, and submit buttons while requests are pending (`<fieldset disabled={...}>`, `Sending...`, `Asking...`).
- **Error handling, empty states & retry isolation**:
  - Added user-friendly error alerts (`role="alert"`) and **Retry** buttons for API health, matches, initial match feed, predictions, leaderboard, chat, and Ask Match.
  - Extracted independent panel loaders (`loadLeaderboard`, `loadChat`) so retrying one failed panel never reloads the whole page or resets a healthy WebSocket.
  - Keyed the main WebSocket effect on `match.id` (via `matchRef`) instead of the full `match` object reference so refreshing the matches list does not tear down the live connection.
  - Styled empty states for no matches (`Refresh matches`), no balls yet, empty leaderboard, and empty chat.
- **WebSocket reconnection UX**:
  - Added an amber reconnecting banner (`role="status"`) and status pill (`● Live`, `⟳ Reconnecting...`, `▲ Disconnected`, `○ Connecting...`) while preserving exponential backoff (`1s → 15s`) and missed-ball/chat/leaderboard catch-up.
- **UI polish**:
  - Consistent dark-navy / emerald branding with `tabular-nums` alignment on scores, overs, `RR`, `RRR`, targets, and ball numbers.
  - Styled `RR` and `RRR` metric chips, Innings Summary provider badges (`✓ AI · Gemini`, `✓ AI · Groq`, `● Stats Summary`), commentary source badges (`✓ AI`, `● AI·C`), and Chat auto-scroll + `x/300` character counter.
- **Accessibility**:
  - Added skip-to-content link targeting `<main id="main-content" tabIndex={-1}>`. Caught and fixed a real Tailwind v4 bug where `.sr-only` applied `clip-path: inset(50%)` and `.sr-only-focusable:focus` only reset `clip: auto` (added `clip-path: none` and `padding: 0.5rem 0.75rem` in `client/src/index.css`).
  - Added non-color status symbols alongside text across API, WS, prediction (`✓ Scored`, `■ Locked`, `○ Open`), Ask source (`✓ AI Verified`, `● Cached`, `✓ Match Stats`, `! Off-topic`), and summary/commentary badges.
  - Added proper `role="tablist"`, `role="tab"`, `role="tabpanel"`, `aria-controls`, `aria-labelledby`, roving `tabIndex`, and **Arrow Left/Right / Home / End** keyboard navigation on both Login/Signup and Match section tabs.
  - Added descriptive `aria-label`s on ball outcome badges, `aria-describedby` form errors, `<caption className="sr-only">` + `scope="col"` on the leaderboard table, and `aria-live="polite"` / `role="status"` / `role="alert"` announcements.
- **Manual & isolated browser verification**:
  - User manually verified mobile layout at `360px` and `390px`.
  - Automated browser verification executed against an isolated local production-build server (`http://127.0.0.1:4173`, in-memory PGlite DB, 2s simulator tick, zero production Supabase/`.env` access):
    - Desktop two-column layout (`1280×800`) and mobile single-column (`360×800`): PASS (no overflow).
    - Live Feed, `RR`/`RRR`, Innings 1 Summary (`● Stats Summary`), `✓ AI` / `● AI·C` commentary badges, and ball `aria-label`s: PASS.
    - Predictions (signed-out prompt, disposable signup `Verify Fan`, `○ Open` → `■ Locked` → `✓ Scored`): PASS.
    - Leaderboard (`<caption class="sr-only">`, `<th scope="col">`, ranked score row) and Chat (`0/300 → 28/300`, live message, HTTP `422` moderation alert): PASS.
    - Ask Match single-stat (`RR`), multi-intent (`last_over`, `target`, `run_rate`), snapshot footer match, 12s-delayed loading skeleton + duplicate-submit protection (1 request sent), and HTTP `500` error + `Retry` recovery: PASS.
    - WebSocket drop (`8s` reconnect block): amber reconnecting banner + `⟳ Reconnecting (4)...` appeared, auto-reconnected to `● Live` with no reload, and recovered `#193–#201` with **0 gaps and 0 duplicates**: PASS.
    - Isolated component HTTP `500` on Leaderboard and Chat after reload: Scoreboard/Feed stayed `● Live` (`#215 → #221`), each panel showed `role="alert"` + `Retry` and recovered independently: PASS.
    - Skip-to-content link (after fix): hidden when unfocused, visibly positioned at `(12, 12)` on `Tab` with clear focus outline, `Enter` moved focus to `main#main-content`, returned to hidden after leaving focus: PASS.
    - Keyboard tab navigation (`ArrowLeft/Right`, `Home`, `End`, wrap-around) on both Match and Login/Signup tabs: PASS.
    - Zero uncaught page or console errors across all checks (only expected `422`/`500` fault injections).
  - **Mocked AI vs real provider testing:** Local browser verification used a **deterministic mock** for commentary batches (`✓ AI` / `● AI·C`) and **deterministic stats fallback** for Ask Match (`✓ Match Stats`) and Summaries (`● Stats Summary`). Real Gemini/Groq network calls (`✓ AI Verified` badge from live LLM rephrasing) and live Render/Supabase production end-to-end checks were **not** re-run in this local Day 5 pass.
- **Verified checks**:
  - `npm run typecheck`: passed (`server` and `client`)
  - `npm run build`: passed (`client` `dist/assets/index-Bazzht3o.css 26.35 kB`, `dist/assets/index-MDYpCHtA.js 270.85 kB`; `server` `tsc` clean)
  - `npm test`: passed (`vitest v5.1.2`, 8 test files, **43/43 tests** in `15.13s`)

### Day 6 — Hardening, Contract Tests, Load Test & Documentation
- **PostgreSQL pool idle error handler** (`server/src/db.ts`, `server/src/test/db.test.ts`):
  - Attached `pool.on('error', ...)` so idle socket drops from hosted poolers (e.g., Supabase) log safely instead of crashing the Node process with an unhandled `'error'` event.
- **Consolidated contract test suite** (`server/src/test/contract.test.ts`):
  - End-to-end test against one integrated Express + `MatchWsHub` + `MatchSimulator` app on in-memory PGlite covering all 11 required contract items from `AGENTS.md` §5: health, `demo` always-live match, signup/login/RBAC, admin-only `simulate`, `balls?since=<seq>`, unauthenticated WS replay + live balls, leaderboard (`nextOver`), predictions auth/validation, chat auth/`422`/WS broadcast, and `ask`.
- **Read-only load & reconnect test** (`scripts/load-test.ts`, `"load-test"` script in `package.json`):
  - Zero new dependencies (Node `fetch`, `performance.now()`, existing `ws`). Strictly read-only endpoints only — never touches auth, chat, AI, prediction, or simulate routes.
  - Upgraded to reconcile every client against a **final read-only `GET /api/matches/:id/balls?since=<baselineSeq>` snapshot** (with a `1.5s` WS drain window), treat raw `BIGSERIAL` sequence gaps as **informational only** (never falsely failing), exclude startup replay frames from live delivery spread, and print `ballsDuringOffline≈N`.
  - **Verified local dry-run** (isolated PGlite server at `http://127.0.0.1:4173`, 2s tick, exit code `0`):
    - Connected: `50/50` (`0` failures; handshake `min=6.20 ms`, `avg=47.17 ms`, `p95=91.26 ms`, `max=110.74 ms`)
    - Actual persisted balls (`> #33`): `10` (`#34..#43`), raw `BIGSERIAL` gaps (info): `0`
    - Delivery spread (live fan-out jitter, NOT end-to-end latency): `min=0.00 ms`, `avg=1.24 ms`, `p95=2.85 ms`, `max=3.61 ms`; per-ball max spread: `min=0.91 ms`, `avg=2.31 ms`, `p95=3.61 ms`, `max=3.61 ms`
    - Missing live deliveries (`40` steady clients): `0`; Reconnect subset (`10`, offline `4000 ms`, `ballsDuringOffline≈2`): `reconnected=10`, `failed=0`, `missingAfterReconnect=0`; duplicates: `0`.
- **Production anomaly root cause & duplicate simulator prevention** (`server/src/match/simulatorLeader.ts`, `server/src/match/simulator.ts`, `server/src/index.ts`, `server/src/test/simulator-leader.test.ts`):
  - Prior production run (`25 Dec 2026`, before fix, exit code `1`): `50/50` connected (`avg=593.72 ms`), `15` balls observed (`#24200..#24221`), `40` steady clients missed `120` (`3` each), `10` reconnecting clients recovered them (`missedAfterRecovery=2`), `0` duplicates.
  - **Root cause confirmed:** Supabase returned **27 rows for `seq 24199–24225`** with timestamps alternating **~2.2s and ~0.3s** — proving **two simulators** (a local backend + Render production) were running against the same Supabase database. Local backend is now stopped.
  - Implemented `SimulatorLeaderLock` using a **dedicated standalone `pg.Client`** (never returned to `pg.Pool`) with PostgreSQL session-level advisory lock `pg_try_advisory_lock(hashtext('krikbuzz:sim:demo'))` (compatible with Supabase Session Pooler port `5432`).
  - Only the lock holder starts the simulator; losing the lock connection (`error`/`end`) immediately calls `simulator.stopLocal('demo')` with no continuation; graceful shutdown unlocks and closes cleanly; `AUTO_START_DEMO=false` remains supported.
  - Fixed a re-entrancy guard in `handleLoss` caught by unit testing.
  - **Limitation:** Single-leader locking prevents duplicate simulators writing to Postgres — it does **not** solve multi-instance WebSocket fan-out (which requires optional Redis pub/sub).
- **Comprehensive `README.md`**:
  - Mermaid architecture diagram, features, tech stack, local setup, full env var reference, required API/WS contract table, 10-loop ball retention policy, single-leader simulator note, corrected load-test instructions + local vs pre-fix production metrics, design trade-offs, and `"What breaks at 100,000 fans"`.
- **Verified checks**:
  - `npm run typecheck` (+ strict `tsc --noEmit` on `scripts/load-test.ts`): passed
  - `npm run build`: passed (`client` `dist/assets/index-Bazzht3o.css 26.35 kB`, `dist/assets/index-MDYpCHtA.js 270.85 kB`; `server` `tsc` clean)
  - `npm test`: passed (`vitest v5.1.2`, **11/11 test files, 51/51 tests** in `16.68s`, zero warnings)

### Day 7 — Production Verification & Submission Readiness
- Deployed Day 6 (`7d02db8`) to Render (`GET /api/health` → `{"status":"ok"}`, serving `/assets/index-MDYpCHtA.js`).
- **Verified production read-only 50-client load test** (`https://krikbuzz-live-ogtm.onrender.com`, exit code **`0`**):
  - Connected: **`50/50`** (`0` failures; handshake `min=436.28 ms`, `avg=533.83 ms`, `p95=652.54 ms`, `max=692.27 ms`)
  - Actual persisted balls (`> #24832`): **`12`** (`#24833..#24844`), raw `BIGSERIAL` sequence gaps (info): **`0`**
  - Delivery spread (live fan-out jitter, NOT end-to-end latency): **`min=0.00 ms`, `avg=11.70 ms`, `p95=23.82 ms`, `max=70.02 ms`**; per-ball max spread: `min=9.21 ms`, `avg=28.94 ms`, `p95=70.02 ms`, `max=70.02 ms`
  - Missing live deliveries (`40` steady clients): **`0`**
  - Reconnect subset (`10`, offline `6000 ms`, `ballsDuringOffline≈2`): **`reconnected=10`, `failed=0`, `missingAfterReconnect=0`**
  - Duplicate frames (all clients): **`0`**
- **Final read-only live browser check** (`https://krikbuzz-live-ogtm.onrender.com`, zero writes / zero fake accounts): **PASS** — `● API Online`, `● Live`, live updates (`#24880 → #24886 → Innings 2 Target 41, RR 12, RRR 14`), `● AI·C` cached AI commentary badges live on Feed, all 5 tabs (`Feed`, `Predict`, `Board`, `Chat`, `Ask`) and `Account` sidebar rendered cleanly, zero uncaught console/page errors.

## Not Done Yet (Optional Extras Only — All Mandatory Items Complete)
- Optional Redis pub/sub + `docker-compose.yml` (deferred per `AGENTS.md`: extra #1, and Docker is not installed locally).
- Optional Day 5 extras (deferred per `AGENTS.md`): PWA offline scorecard, voice Ask Match, opt-in throttled push notifications.
- Optional manual check: verify live Gemini/Groq API responses (if keys are configured on Render) and physical-phone network toggling.

## Next
- Submit Krikbuzz Live before the hackathon deadline (**Sunday 27 December 2026, 11:59 PM IST**).

## Problems / Notes
- Note: `npm run load-test -- --url ...` causes npm to intercept `--` flags; prefer `npx tsx scripts/load-test.ts --url ...` so named flags pass cleanly (documented in `README.md`).
- `server/vitest.config.ts` uses `testTimeout: 15_000` for parallel PGlite cold starts.
- Verified current API specs from official docs: Gemini `gemini-3.5-flash-lite` omits deprecated `temperature`/`top_p`/`top_k` params; Groq uses `openai/gpt-oss-20b`.
- `client/package.json` has no frontend unit-test framework installed (verification used isolated browser automation + backend Vitest suite without adding new dependencies).
