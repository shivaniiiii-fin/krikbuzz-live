# Krikbuzz Live

A real-time, mobile-first cricket companion featuring a live ball-by-ball scoreboard, next-over fan predictions, a live tie-aware leaderboard, moderated match chat, background AI commentary, cached innings summaries, and a grounded **Ask Match** Q&A assistant.

- **Live Deployment:** https://krikbuzz-live-ogtm.onrender.com
- **Repository:** https://github.com/shivaniiiii-fin/krikbuzz-live

---

## Architecture

```mermaid
flowchart TD
    Client["React + Vite + Tailwind Client (Mobile-first)"]
    HTTP["Express REST API (/api/*)"]
    WS["WebSocket Hub (/ws?matchId=...&since=...)"]
    Sim["Match Simulator (1 ball / 2.5s, demo loop)"]
    Score["Pure Scoring & Predictions Engine"]
    PG["Supabase PostgreSQL (Session Pooler, port 5432)"]
    AI["AI Layer (Commentary, Ask Match, Moderation, Summaries)"]
    Gemini["Google Gemini (Primary: gemini-3.5-flash-lite)"]
    Groq["Groq (Fallback: openai/gpt-oss-20b)"]
    Template["Deterministic Template Fallback"]

    Client -->|"REST (Auth, Balls, Predictions, Chat, Ask)"| HTTP
    Client <-->|"WS (ball, commentary, summary, chat, leaderboard)"| WS
    Sim -->|"Persist ball first (FOR UPDATE, seq)"| PG
    Sim -->|"Compute score / lock & score overs"| Score
    Sim -->|"Broadcast ball after save"| WS
    Sim -.->|"Async batch enqueue (non-blocking)"| AI
    HTTP --> PG
    WS -->|"Subscribe, buffer, replay since seq, flush"| PG
    HTTP -->|"Ask Match (REPEATABLE READ snapshot) & Moderation"| AI
    AI --> Gemini
    Gemini -.->|"429 / error / timeout"| Groq
    Groq -.->|"429 / error / timeout"| Template
```

One Render free web service serves the built React client (`client/dist`), the Express REST API (`/api/*`), and the WebSocket endpoint (`/ws`) from a single origin.

---

## Features

- **Live Scoreboard & Ball Feed:** Server-computed runs, wickets, overs, `RR`, `RRR`, and target across two-innings T20 loops. Watching works without login.
- **Race-Free Realtime Replay:** WebSocket subscribes and buffers live balls *before* querying Postgres for balls after `since`, then flushes deduplicated balls in strict `seq` order. Includes ping/pong heartbeats, slow-client eviction (`1 MB`), and client exponential backoff (`1s → 15s`).
- **Next-Over Predictions & Live Leaderboard:** Logged-in fans predict the next over (`0-5`, `6-10`, `11+`). Overs lock on the first delivery (`FOR UPDATE`), DB uniqueness prevents duplicates, idempotent scoring awards `10 / 3 / 0` points, and tie-aware `RANK()` updates broadcast over WebSocket.
- **Moderated Live Chat:** Real-time per-match chat limited to 5 messages / 10 seconds (`429` + `Retry-After`). English/Hinglish word list runs first, then optional LLM moderation with caching; abuse returns `422`.
- **Quota-Safe AI Companion:**
  - Background batched commentary (`~20` deliveries/call), cached by delivery content so repeated loops cost zero calls.
  - **Ask Match** maps questions (including multi-intent questions) to fixed parameterized DB queries over a `REPEATABLE READ READ ONLY` snapshot. Numeric bindings are verified against the exact computed field; bad LLM outputs fall back to deterministic stats.
  - Cached 3-highlight innings summaries generated at innings end.
- **Accessibility & Mobile UX:** Responsive `360px` to desktop two-column layout, loading skeletons, isolated per-panel retries, non-color status symbols, `aria-live` announcements, skip-to-content link, and full keyboard navigation (`ArrowLeft/Right`, `Home`, `End`) on tab bars.

---

## Tech Stack

- **Language:** TypeScript everywhere (npm workspaces: `client/`, `server/`)
- **Frontend:** React 19, Vite 6, Tailwind CSS v4
- **Backend:** Node.js (`>=20`), Express 5, `ws`, `pg` (plain SQL migrations), `zod`, `bcryptjs`, `jsonwebtoken`, `helmet`, `cors`
- **Database:** PostgreSQL (Supabase free tier via Session Pooler in production; in-memory PGlite for automated tests)
- **AI Providers:** Google Gemini (`gemini-3.5-flash-lite`) → Groq (`openai/gpt-oss-20b`) → deterministic templates
- **Testing:** Vitest 5 + Supertest

---

## Local Setup

### Prerequisites
- Node.js `>= 20` and npm
- A PostgreSQL database (e.g., Supabase free tier Session Pooler URI)

### Steps
1. **Install dependencies** (from the repo root):
   ```bash
   npm install
   ```
2. **Create `.env` from `.env.example`:**
   ```bash
   cp .env.example .env
   ```
   Fill in `DATABASE_URL` and a random `JWT_SECRET` (at least 32 characters). Never commit `.env`.
3. **Run SQL migrations:**
   ```bash
   npm run migrate
   ```
4. **Build and run:**
   ```bash
   npm run build
   npm start
   ```
   Or for development:
   - Terminal 1 (API + WS): `npm run dev`
   - Terminal 2 (Vite client): `npm run dev:client`
5. **Run verification checks:**
   ```bash
   npm run typecheck
   npm test
   npm run build
   ```

---

## Environment Variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `DATABASE_URL` | **Yes** | — | PostgreSQL connection string (use Supabase Session Pooler, port `5432`, in production). |
| `JWT_SECRET` | **Yes** (prod) | Dev fallback | Signing secret for Bearer JWTs (min 32 chars in production). |
| `JWT_EXPIRES_IN` | No | `24h` | JWT expiry duration. |
| `PORT` | No | `3001` | HTTP/WS server port (Render injects this automatically). |
| `NODE_ENV` | No | `development` | `development`, `test`, or `production`. |
| `ADMIN_EMAIL` | No | `""` | Optional seeded admin email (signup can never create admins). |
| `ADMIN_PASSWORD` | No | `""` | Optional seeded admin password. |
| `ADMIN_NAME` | No | `Admin` | Display name for seeded admin. |
| `CLIENT_ORIGIN` | No | `""` | Allowed CORS origin in dev (`http://localhost:5173`); leave empty on single-origin Render. |
| `LOGIN_RATE_LIMIT_MAX` | No | `10` | Max login attempts per window per IP. |
| `LOGIN_RATE_LIMIT_WINDOW_MS` | No | `900000` | Login rate-limit window (15 min). |
| `AUTO_START_DEMO` | No | `true` | Automatically start the always-live `demo` simulator on boot (`false` to disable). |
| `SIM_TICK_MS` | No | `2500` | Simulator delivery interval in milliseconds. |
| `GEMINI_API_KEY` | No | `""` | Google Gemini API key (backend only). Leave empty for template fallback. |
| `GEMINI_MODEL` | No | `gemini-3.5-flash-lite` | Configurable Gemini model name. |
| `GROQ_API_KEY` | No | `""` | Groq fallback API key (backend only). |
| `GROQ_MODEL` | No | `openai/gpt-oss-20b` | Configurable Groq model name. |
| `LLM_TIMEOUT_MS` | No | `5000` | Per-provider LLM request timeout. |
| `ASK_RATE_LIMIT_MAX` | No | `10` | Max Ask Match requests per window. |
| `ASK_RATE_LIMIT_WINDOW_MS` | No | `60000` | Ask Match rate-limit window (1 min). |
| `REDIS_URL` | No | `""` | Reserved for optional future Redis pub/sub extra (not active). |

---

## Required API & WebSocket Contract

| Endpoint | Auth | Response / Notes |
|---|---|---|
| `GET /api/health` | Public | `{"status":"ok"}` (also used by external keep-awake monitor every 10 min). |
| `POST /api/auth/signup` | Public | `{email, password, name}` → `201 {"token", "user"}` (always assigns role `fan`). |
| `POST /api/auth/login` | Public | `{email, password}` → `200 {"token", "user"}` (rate-limited). |
| `GET /api/auth/me` | Bearer | Returns the authenticated user. |
| `GET /api/matches` | Public | Lists matches; includes always-live `demo` match. |
| `GET /api/matches/:id/balls?since=<seq>` | Public | `{"balls":[...], "scoreboard":{...}}` — all balls with `seq > since` ascending. |
| `WS /ws?matchId=<id>&since=<seq>` | Public | Streams JSON frames: `ball` (`seq` strictly increasing), `commentary`, `summary`, `chat`, `leaderboard`. |
| `POST /api/matches/:id/predictions` | Bearer | `{innings, over, bucket}` where `bucket` is `"0-5"`, `"6-10"`, or `"11+"`. |
| `GET /api/matches/:id/predictions` | Bearer | Returns caller's predictions and current open window. |
| `GET /api/matches/:id/leaderboard` | Public | Returns tie-aware `RANK()` leaderboard and open `nextOver` window. |
| `POST /api/matches/:id/chat` | Bearer | `{text}` → `201` on accept, `422` on abusive content, `429` over 5 msgs/10s. |
| `GET /api/matches/:id/chat?since=<seq>` | Public | Returns stored chat messages after `since`. |
| `POST /api/matches/:id/ask` | Public | `{question}` → `{"answer", "intent", "source", "snapshot", ...}` (rate-limited). |
| `GET /api/matches/:id/summaries` | Public | Returns cached innings summaries for the active loop. |
| `POST /api/matches/:id/simulate` | Admin | `{action: "start" \| "stop" \| "step" \| "status"}` (`401` no token, `403` fan). |

---

## Data Retention Policy

Because the `demo` T20 match loops forever every ~105 seconds (42 deliveries × 2.5s), keeping every historical ball indefinitely would eventually fill free-tier Postgres storage.

- After advancing to a new loop, the simulator deletes ball rows older than the **last 10 loops** (`DEFAULT_RETAINED_LOOPS = 10` in `server/src/match/simulator.ts`).
- The `BIGSERIAL` `seq` sequence **keeps increasing** across deletions and server restarts.
- Cached AI commentary (`commentary_cache`) is keyed by canonical delivery content (independent of `loop` and `seq`), so deleting old balls does **not** discard cached commentary.

- **Single-Leader Demo Simulator:** On startup (unless `AUTO_START_DEMO=false`), the server acquires a PostgreSQL session-level advisory lock (`pg_try_advisory_lock(hashtext('krikbuzz:sim:demo'))`) on a **dedicated standalone `pg.Client`** (never returned to `pg.Pool`). Only the lock holder runs the simulator, and losing the lock connection immediately halts local ticks. If the leader shuts down while another instance is already running, the lock is released, **but the existing non-leader does not automatically promote itself** (it only attempts lock acquisition at startup) — a newly started instance or restart acquires leadership. *(Compatible with Supabase Session Pooler port `5432`; does **not** solve multi-instance WebSocket fan-out — see trade-offs and scaling notes below.)*

---

## Read-Only Load Test (`scripts/load-test.ts`)

Uses Node's built-in `fetch` / `performance.now()` and the existing `ws` package (zero extra dependencies). It **only** hits read-only endpoints (`GET /api/health`, `GET /api/matches`, `GET /api/matches/:id/balls`, and `WS /ws?matchId=...&since=...`) — it never sends traffic to auth, chat, AI/ask, prediction, or simulation routes.

At the end of the run it captures one final read-only `GET /api/matches/:id/balls?since=<baselineSeq>` snapshot, drains live sockets for `1.5s`, and reconciles every client against the **actual persisted database rows** rather than assuming `BIGSERIAL` IDs are gapless.

Run with `npx tsx` directly so npm does not intercept `--` flags:

```bash
npx tsx scripts/load-test.ts \
  --url http://127.0.0.1:4173 \
  --clients 50 \
  --wave-size 10 \
  --wave-delay-ms 150 \
  --duration-ms 15000 \
  --reconnect-clients 10 \
  --reconnect-down-ms 4000
```

> **Note on delivery spread vs latency:** The script measures **delivery spread** (`clientReceiptTime - earliestClientReceiptTime` on the same machine via `performance.now()`, strictly for live non-replay balls). This measures broadcast fan-out jitter across clients without clock skew. It does **not** claim to measure true server-to-client end-to-end latency.

### Verified Local Dry-Run (Isolated PGlite Server, 2s tick, DB-Reconciled — Exit Code `0`)
- Connected clients: `50/50` (`0` failures; handshake `min=6.20 ms`, `avg=47.17 ms`, `p95=91.26 ms`, `max=110.74 ms`)
- Actual persisted balls (`> #33`): `10` (`#34..#43`)
- Raw sequence-number gaps (info, non-fatal): `0`
- Delivery spread (live fan-out jitter, NOT end-to-end latency): `min=0.00 ms`, `avg=1.24 ms`, `p95=2.85 ms`, `max=3.61 ms`
- Per-ball max fan-out spread (`last - first`): `min=0.91 ms`, `avg=2.31 ms`, `p95=3.61 ms`, `max=3.61 ms`
- Missing live deliveries (`40` steady clients): `0`
- Reconnect subset (`10`, offline `4000 ms`, `ballsDuringOffline≈2`): `reconnected=10`, `failed=0`, `missingAfterReconnect=0`
- Duplicate frames (`all clients`): `0`

### Verified Production Read-Only Run (Render Free + Supabase Pooler, Commit `7d02db8`, 25 Dec 2026 — Exit Code `0`)
- Command: `npx tsx scripts/load-test.ts --url https://krikbuzz-live-ogtm.onrender.com --match demo --clients 50 --wave-size 10 --wave-delay-ms 250 --duration-ms 20000 --reconnect-clients 10 --reconnect-down-ms 6000`
- Health warm-up: `GET /api/health` → `{"status":"ok"}`
- Connected clients: **`50/50`** (`0` failures; handshake `min=436.28 ms`, `avg=533.83 ms`, `p95=652.54 ms`, `max=692.27 ms`)
- Actual persisted balls (`> #24832`): **`12`** (`#24833..#24844`), raw `BIGSERIAL` gaps (info, non-fatal): **`0`**
- Delivery spread (live fan-out jitter, NOT end-to-end latency): **`min=0.00 ms`, `avg=11.70 ms`, `p95=23.82 ms`, `max=70.02 ms`**
- Per-ball max fan-out spread (`last - first`): `min=9.21 ms`, `avg=28.94 ms`, `p95=70.02 ms`, `max=70.02 ms`
- Missing live deliveries (`40` steady clients): **`0`**
- Reconnect subset (`10`, offline `6000 ms`, `ballsDuringOffline≈2`): **`reconnected=10`, `failed=0`, `missingAfterReconnect=0`**
- Duplicate frames (`all clients`): **`0`**

### Previous Production Read-Only Run (25 Dec 2026 — Before Advisory Lock Fix, Exit Code `1`)
- Command: `npx tsx scripts/load-test.ts --url https://krikbuzz-live-ogtm.onrender.com --match demo --clients 50 --wave-size 10 --wave-delay-ms 250 --duration-ms 20000 --reconnect-clients 10 --reconnect-down-ms 6000`
- Connected clients: `50/50` (`0` failures; handshake `min=476.25 ms`, `avg=593.72 ms`, `p95=784.98 ms`, `max=802.29 ms`)
- Balls observed (`> #24199`): `15` (`#24200..#24221`), union sequence gaps reported by old script: `7`
- Delivery spread (fan-out jitter, NOT end-to-end latency): `min=0.00 ms`, `avg=81.71 ms`, `p95=535.80 ms`, `max=673.68 ms`; per-ball max spread: `min=17.58 ms`, `avg=133.87 ms`, `p95=673.68 ms`, `max=673.68 ms`
- Steady clients (`40`): `missed=120` (`3` each); Reconnect subset (`10`, offline `6000 ms`): `reconnected=10`, `failed=0`, `missedAfterRecovery=2`; Duplicates: `0`
- **Root cause confirmed & resolved:** A Supabase read-only query returned all **27 rows for `seq 24199–24225`** with timestamps alternating **~2.2s and ~0.3s** — proving **two simulator instances** were running simultaneously (a local backend + Render production) against the same database. Stopping the local backend and deploying `SimulatorLeaderLock` resolved the issue completely (`0` missed live, `0` missed after reconnect, `0` duplicates on the verified `7d02db8` run above).

---

## Key Design Trade-offs

| Choice | Benefit | Trade-off |
|---|---|---|
| Single Render web service | One URL, zero CORS friction, fits free tier | Single point of failure; restarts drop active sockets briefly (mitigated by auto-reconnect + replay). |
| In-memory WebSocket rooms + rate limits | Fast, zero extra paid infra | State is per-process; cannot horizontally scale beyond 1 instance without Redis/shared store. |
| Optional Redis pub/sub deferred | Avoids free-tier command caps & extra ops complexity | Single-instance broadcast only for now (Docker is also not required to run the app). |
| Supabase Session Pooler (`max: 10`) | Safe persistent Postgres connections with TLS | Small connection ceiling can queue sudden reconnect bursts. |
| Background batched AI + template fallback | Protects tiny free-tier LLM quotas; never blocks ball feed | First loop uses template lines until batches finish; richer prose arrives asynchronously. |
| Plain SQL migrations | Zero ORM magic, full control over `FOR UPDATE` & `REPEATABLE READ` | Manual SQL authoring and type mapping. |

---

## What Breaks at 100,000 Fans

At 100,000 concurrent viewers, this free-tier single-node architecture would hit clear bottlenecks — here is what breaks first and how to fix it:

1. **Single WebSocket server & event loop:** 100k open TLS sockets exceed a single Node process's RAM (100k × tens of KB + `ws` buffers), file descriptors, and single-threaded JSON fan-out time.
   - *Fix:* Run multiple stateless WebSocket gateway nodes behind an L4/L7 load balancer, pre-serialize each broadcast JSON string once per ball, and fan out via Redis pub/sub / NATS / Kafka (with only one leader running the simulator).
2. **Reconnect thundering herd on PostgreSQL (`max: 10`):** If a gateway restarts and 50k clients immediately reconnect with `?since=<seq>`, 50k simultaneous `SELECT` queries overwhelm Postgres.
   - *Fix:* Cache recent balls (e.g., last 200 deliveries per match) in Redis / edge cache, serve historical replay from memory/cache (falling back to Postgres only for older `seq`), and add jittered client backoff.
3. **In-memory rate limiters:** Per-IP/user limit maps live in Node RAM and reset on restart or diverge across replicas.
   - *Fix:* Move rate-limit counters to Redis (sliding window / token bucket) or an API gateway.
4. **Broadcast amplification for chat & leaderboard:** Every chat message broadcasts to all 100k sockets simultaneously (`O(N)` fan-out), causing massive bandwidth spikes during wickets.
   - *Fix:* Partition chat into sharded rooms, throttle/batch leaderboard pushes (e.g., once per over), and separate high-volume chat gateways from scoreboard gateways.
5. **Single-writer simulator coupling:** Currently the simulator runs inside the web server process.
   - *Fix:* Extract the simulator into a dedicated worker with leader election (Postgres advisory lock or Redis lease) so web scaling never duplicates deliveries.
6. **AI API rate limits:** Uncached per-user `Ask Match` traffic blows through Gemini/Groq RPM/RPD limits instantly.
   - *Fix:* Keep commentary/summary generation strictly asynchronous and cached once per match event, aggressively cache popular Ask questions by `(matchId, seq, normalizedIntent)`, and add per-user quotas + queue-based shedding.
7. **Database size & read replicas:** Predictions, chat, and leaderboard writes contend with read queries on one small Postgres instance.
   - *Fix:* Add read replicas for scoreboard/leaderboard reads, partition high-churn tables by match/time, and archive completed match rows to object storage.
