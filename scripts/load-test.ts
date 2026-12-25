/**
 * Krikbuzz Live — Read-only WebSocket load & reconnect test.
 *
 * Uses only Node built-ins (fetch, performance) and the existing `ws` package.
 * Strictly read-only: ONLY calls GET /api/health, GET /api/matches,
 * GET /api/matches/:id/balls?since=<seq>, and WebSocket /ws?matchId=<id>&since=<seq>.
 * NEVER sends traffic to auth, chat, AI/ask, prediction, or simulate endpoints.
 *
 * Important metric note:
 *   "Delivery spread" is measured on this single machine using performance.now():
 *   for each ball seq, it records (clientReceiptTime - earliestClientReceiptTime).
 *   It measures fan-out jitter across clients WITHOUT clock skew. It is NOT true
 *   server-to-client end-to-end latency.
 */

import { performance } from 'node:perf_hooks';
import { WebSocket } from 'ws';

interface LoadTestOptions {
  baseUrl: string;
  matchId: string;
  clients: number;
  waveSize: number;
  waveDelayMs: number;
  durationMs: number;
  reconnectClients: number;
  reconnectDownMs: number;
}

interface ClientMetrics {
  id: number;
  ws: WebSocket | null;
  connected: boolean;
  reconnected: boolean;
  handshakeMs: number | null;
  connectError: string | null;
  lastSeq: number;
  receivedSeqs: Set<number>;
  duplicates: number;
  droppedForReconnect: boolean;
  seqAtDrop: number | null;
  seqBeforeReconnect: number | null;
  reconnectHandshakeMs: number | null;
  reconnectError: string | null;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseNonNegativeInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function parseArgs(argv: string[]): LoadTestOptions {
  const args = argv.slice(2);
  let url = 'http://127.0.0.1:4173';
  const flags = new Map<string, string>();

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg.startsWith('--')) {
      const eqIdx = arg.indexOf('=');
      if (eqIdx !== -1) {
        flags.set(arg.slice(2, eqIdx), arg.slice(eqIdx + 1));
      } else if (i + 1 < args.length && !args[i + 1].startsWith('--')) {
        flags.set(arg.slice(2), args[i + 1]);
        i += 1;
      }
    } else if (i === 0) {
      url = arg;
    }
  }

  if (flags.has('url')) {
    url = flags.get('url')!;
  }

  const clients = parsePositiveInt(flags.get('clients'), 50);
  const reconnectClients = Math.min(
    clients,
    parseNonNegativeInt(flags.get('reconnect-clients'), Math.min(10, clients)),
  );

  return {
    baseUrl: url.replace(/\/+$/, ''),
    matchId: flags.get('match') ?? 'demo',
    clients,
    waveSize: parsePositiveInt(flags.get('wave-size'), 10),
    waveDelayMs: parseNonNegativeInt(flags.get('wave-delay-ms'), 150),
    durationMs: parsePositiveInt(flags.get('duration-ms'), 15_000),
    reconnectClients,
    reconnectDownMs: parsePositiveInt(flags.get('reconnect-down-ms'), 4_000),
  };
}

function toWsUrl(baseUrl: string, matchId: string, since: number): string {
  const parsed = new URL(baseUrl);
  const protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${parsed.host}/ws?matchId=${encodeURIComponent(matchId)}&since=${since}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function computeStats(values: number[]): { min: number; avg: number; p95: number; max: number } | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const p95Idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
  return {
    min: sorted[0],
    avg: sum / sorted.length,
    p95: sorted[p95Idx],
    max: sorted[sorted.length - 1],
  };
}

function fmtMs(value: number): string {
  return `${value.toFixed(2)} ms`;
}

function findSequenceGaps(seqs: number[]): Array<[number, number]> {
  if (seqs.length <= 1) return [];
  const sorted = [...seqs].sort((a, b) => a - b);
  const gaps: Array<[number, number]> = [];
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i] > sorted[i - 1] + 1) {
      gaps.push([sorted[i - 1] + 1, sorted[i] - 1]);
    }
  }
  return gaps;
}

function openClientSocket(
  client: ClientMetrics,
  wsUrl: string,
  ballReceipts: Map<number, Map<number, number>>,
  isReconnect: boolean,
): Promise<boolean> {
  return new Promise((resolve) => {
    const startMs = performance.now();
    const ws = new WebSocket(wsUrl);
    client.ws = ws;
    let settled = false;

    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      const errMsg = 'WebSocket open timeout (15s)';
      if (isReconnect) {
        client.reconnectError = errMsg;
      } else {
        client.connectError = errMsg;
      }
      ws.terminate();
      resolve(false);
    }, 15_000);

    ws.on('message', (data) => {
      const receivedAt = performance.now();
      let payload: { type?: string; seq?: unknown };
      try {
        payload = JSON.parse(String(data)) as { type?: string; seq?: unknown };
      } catch {
        return;
      }
      if (payload.type !== 'ball' || typeof payload.seq !== 'number' || !Number.isInteger(payload.seq)) {
        return;
      }
      const seq = payload.seq;
      if (client.receivedSeqs.has(seq)) {
        client.duplicates += 1;
        return;
      }
      client.receivedSeqs.add(seq);
      if (seq > client.lastSeq) {
        client.lastSeq = seq;
      }
      let perBall = ballReceipts.get(seq);
      if (!perBall) {
        perBall = new Map<number, number>();
        ballReceipts.set(seq, perBall);
      }
      if (!perBall.has(client.id)) {
        perBall.set(client.id, receivedAt);
      }
    });

    ws.once('open', () => {
      clearTimeout(timeout);
      const elapsed = performance.now() - startMs;
      if (isReconnect) {
        client.reconnected = true;
        client.reconnectHandshakeMs = elapsed;
      } else {
        client.connected = true;
        client.handshakeMs = elapsed;
      }
      if (!settled) {
        settled = true;
        resolve(true);
      }
    });

    ws.once('error', (err) => {
      clearTimeout(timeout);
      const msg = err instanceof Error ? err.message : String(err);
      if (isReconnect && !client.reconnected) {
        client.reconnectError = msg;
      } else if (!isReconnect && !client.connected) {
        client.connectError = msg;
      }
      if (!settled) {
        settled = true;
        resolve(false);
      }
    });
  });
}

async function closeAllSockets(clients: ClientMetrics[]): Promise<void> {
  await Promise.all(
    clients.map(
      (c) =>
        new Promise<void>((resolve) => {
          const ws = c.ws;
          if (!ws || ws.readyState === WebSocket.CLOSED) {
            resolve();
            return;
          }
          const timer = setTimeout(() => {
            ws.terminate();
            resolve();
          }, 1500);
          ws.once('close', () => {
            clearTimeout(timer);
            resolve();
          });
          ws.close();
        }),
    ),
  );
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv);

  console.log('=== Krikbuzz Live Read-Only Load Test ===');
  console.log(`Target:             ${opts.baseUrl}`);
  console.log(`Match:              ${opts.matchId}`);
  console.log(`Clients:            ${opts.clients} (waves of ${opts.waveSize} every ${opts.waveDelayMs} ms)`);
  console.log(`Observe window:     ${opts.durationMs} ms`);
  console.log(`Reconnect subset:   ${opts.reconnectClients} clients dropped for ${opts.reconnectDownMs} ms`);
  console.log('Endpoints allowed:  GET /api/health, GET /api/matches, GET /balls, WS /ws');
  console.log('');

  // 1. Warm up health check and verify demo match exists.
  const healthRes = await fetch(`${opts.baseUrl}/api/health`);
  if (!healthRes.ok) {
    throw new Error(`Health check failed: HTTP ${healthRes.status}`);
  }
  const healthBody = (await healthRes.json()) as { status?: string };
  if (healthBody.status !== 'ok') {
    throw new Error(`Unexpected health response: ${JSON.stringify(healthBody)}`);
  }

  const matchesRes = await fetch(`${opts.baseUrl}/api/matches`);
  if (!matchesRes.ok) {
    throw new Error(`GET /api/matches failed: HTTP ${matchesRes.status}`);
  }

  const initBallsRes = await fetch(`${opts.baseUrl}/api/matches/${encodeURIComponent(opts.matchId)}/balls?since=0`);
  if (!initBallsRes.ok) {
    throw new Error(`GET /api/matches/${opts.matchId}/balls failed: HTTP ${initBallsRes.status}`);
  }
  const initBallsBody = (await initBallsRes.json()) as { balls: Array<{ seq: number }> };
  const baselineSeq = initBallsBody.balls.reduce((max, b) => (b.seq > max ? b.seq : max), 0);
  console.log(`Baseline seq before connecting clients: #${baselineSeq}`);

  const clients: ClientMetrics[] = Array.from({ length: opts.clients }, (_, idx) => ({
    id: idx + 1,
    ws: null,
    connected: false,
    reconnected: false,
    handshakeMs: null,
    connectError: null,
    lastSeq: baselineSeq,
    receivedSeqs: new Set<number>(),
    duplicates: 0,
    droppedForReconnect: false,
    seqAtDrop: null,
    seqBeforeReconnect: null,
    reconnectHandshakeMs: null,
    reconnectError: null,
  }));

  // Map<seq, Map<clientId, receiptMs>>
  const ballReceipts = new Map<number, Map<number, number>>();

  try {
    // 2. Connect clients in staggered waves to avoid saturating the pooler on burst.
    const connectPromises: Promise<boolean>[] = [];
    for (let i = 0; i < clients.length; i += opts.waveSize) {
      const wave = clients.slice(i, i + opts.waveSize);
      for (const client of wave) {
        connectPromises.push(
          openClientSocket(client, toWsUrl(opts.baseUrl, opts.matchId, baselineSeq), ballReceipts, false),
        );
      }
      if (i + opts.waveSize < clients.length && opts.waveDelayMs > 0) {
        await sleep(opts.waveDelayMs);
      }
    }
    await Promise.all(connectPromises);

    // Record the highest seq seen during staggered startup so startup replays
    // are excluded from steady-state live broadcast delivery spread.
    const liveSpreadStartSeq = Math.max(
      baselineSeq,
      ...[...ballReceipts.keys()],
    );

    const connectedClients = clients.filter((c) => c.connected);
    const failedClients = clients.filter((c) => !c.connected);
    const handshakeStats = computeStats(
      connectedClients.map((c) => c.handshakeMs!).filter((v) => Number.isFinite(v)),
    );

    console.log(`Connected: ${connectedClients.length}/${opts.clients} (failed: ${failedClients.length})`);
    if (handshakeStats) {
      console.log(
        `Handshake time: min=${fmtMs(handshakeStats.min)}, avg=${fmtMs(handshakeStats.avg)}, p95=${fmtMs(handshakeStats.p95)}, max=${fmtMs(handshakeStats.max)}`,
      );
    }

    // 3. Observe steady-state live broadcast before reconnect test.
    const firstWindowMs = Math.max(3_000, Math.floor(opts.durationMs * 0.4));
    await sleep(firstWindowMs);

    // 4. Reconnect test: drop a subset of connected clients, keep others live, then reconnect with lastSeq.
    const reconnectSubset = connectedClients.slice(0, opts.reconnectClients);
    const steadySubset = connectedClients.slice(opts.reconnectClients);
    const steadySubsetIds = new Set(steadySubset.map((c) => c.id));

    for (const c of reconnectSubset) {
      c.droppedForReconnect = true;
      c.seqAtDrop = c.lastSeq;
      c.ws?.close();
      c.ws = null;
    }

    if (reconnectSubset.length > 0) {
      console.log(
        `Dropped ${reconnectSubset.length} client(s) for ${opts.reconnectDownMs} ms to test reconnect replay...`,
      );
      await sleep(opts.reconnectDownMs);

      const reconnectBoundary = Math.max(baselineSeq, ...[...ballReceipts.keys()]);
      for (const c of reconnectSubset) {
        c.seqBeforeReconnect = reconnectBoundary;
      }

      await Promise.all(
        reconnectSubset.map((c) =>
          openClientSocket(c, toWsUrl(opts.baseUrl, opts.matchId, c.lastSeq), ballReceipts, true),
        ),
      );
    }

    // 5. Final observation window so replayed + live balls arrive on all clients.
    const tailWindowMs = Math.max(4_000, opts.durationMs - firstWindowMs);
    await sleep(tailWindowMs);

    // 6. Capture authoritative persisted balls from the read-only API, then give
    //    live sockets a brief drain window so any ball committed right before the
    //    snapshot finishes arriving over WebSocket (prevents boundary race artifacts).
    const finalBallsRes = await fetch(
      `${opts.baseUrl}/api/matches/${encodeURIComponent(opts.matchId)}/balls?since=${baselineSeq}`,
    );
    if (!finalBallsRes.ok) {
      throw new Error(`Final GET /api/matches/${opts.matchId}/balls failed: HTTP ${finalBallsRes.status}`);
    }
    const finalBallsBody = (await finalBallsRes.json()) as { balls: Array<{ seq: number }> };
    const persistedSeqs = [...new Set(finalBallsBody.balls.map((b) => b.seq))]
      .filter((s) => s > baselineSeq)
      .sort((a, b) => a - b);

    await sleep(1_500);

    // Raw BIGSERIAL sequence gaps are informational only (PostgreSQL sequences
    // are strictly increasing, NOT guaranteed gapless on rollbacks or pruning).
    const rawSeqGaps = findSequenceGaps(persistedSeqs);
    const persistedSeqSet = new Set(persistedSeqs);
    const wsOnlySeqs = [...ballReceipts.keys()].filter((s) => s > baselineSeq && !persistedSeqSet.has(s));

    // Per-ball delivery spread across steady (non-dropped) clients for live balls
    // bowled strictly after staggered startup completed (excludes replay frames).
    const allOffsetsMs: number[] = [];
    const perBallSpreadsMs: number[] = [];

    for (const seq of persistedSeqs) {
      if (seq <= liveSpreadStartSeq) continue;
      const receipts = ballReceipts.get(seq);
      if (!receipts) continue;
      const times = [...receipts.entries()]
        .filter(([clientId]) => steadySubsetIds.has(clientId))
        .map(([, t]) => t);
      if (times.length < 2) continue;
      const earliest = Math.min(...times);
      const latest = Math.max(...times);
      perBallSpreadsMs.push(latest - earliest);
      for (const t of times) {
        allOffsetsMs.push(t - earliest);
      }
    }

    const offsetStats = computeStats(allOffsetsMs);
    const perBallSpreadStats = computeStats(perBallSpreadsMs);

    // Reconcile every client against the authoritative persisted balls list.
    let totalMissedLive = 0;
    let totalDuplicates = 0;
    const sampleMissedLiveSeqs = new Set<number>();
    for (const c of steadySubset) {
      for (const seq of persistedSeqs) {
        if (!c.receivedSeqs.has(seq)) {
          totalMissedLive += 1;
          if (sampleMissedLiveSeqs.size < 10) sampleMissedLiveSeqs.add(seq);
        }
      }
      totalDuplicates += c.duplicates;
    }

    let reconnectSuccess = 0;
    let reconnectFailed = 0;
    let totalMissedAfterReconnect = 0;
    let maxBallsWhileOffline = 0;
    const sampleMissedReconnectSeqs = new Set<number>();
    for (const c of reconnectSubset) {
      if (c.reconnected) reconnectSuccess += 1;
      else reconnectFailed += 1;
      for (const seq of persistedSeqs) {
        if (!c.receivedSeqs.has(seq)) {
          totalMissedAfterReconnect += 1;
          if (sampleMissedReconnectSeqs.size < 10) sampleMissedReconnectSeqs.add(seq);
        }
      }
      totalDuplicates += c.duplicates;
      if (c.seqAtDrop !== null && c.seqBeforeReconnect !== null) {
        const offlineBalls = persistedSeqs.filter(
          (s) => s > c.seqAtDrop! && s <= c.seqBeforeReconnect!,
        ).length;
        if (offlineBalls > maxBallsWhileOffline) maxBallsWhileOffline = offlineBalls;
      }
    }

    console.log('');
    console.log('=== Results (Reconciled Against Persisted DB Balls) ===');
    console.log(`Connected clients:               ${connectedClients.length}/${opts.clients} (failures: ${failedClients.length})`);
    if (failedClients.length > 0) {
      const sampleErrors = failedClients
        .slice(0, 5)
        .map((c) => `client#${c.id}: ${c.connectError ?? 'unknown'}`)
        .join('; ');
      console.log(`Sample connection errors:        ${sampleErrors}`);
    }

    console.log(
      `Actual persisted balls (> #${baselineSeq}): ${persistedSeqs.length}` +
        (persistedSeqs.length > 0
          ? ` (#${persistedSeqs[0]}..#${persistedSeqs[persistedSeqs.length - 1]})`
          : ''),
    );
    if (wsOnlySeqs.length > 0) {
      console.log(`WS balls absent from final API:  ${wsOnlySeqs.length} (e.g. loop retention pruned old balls)`);
    }
    console.log(
      `Raw sequence-number gaps (info): ${rawSeqGaps.length}` +
        (rawSeqGaps.length > 0 ? ' (non-fatal: BIGSERIAL is not gapless)' : ''),
    );

    if (offsetStats) {
      console.log(
        `Delivery spread (live receipt offset vs first client, NOT end-to-end latency): ` +
          `min=${fmtMs(offsetStats.min)}, avg=${fmtMs(offsetStats.avg)}, p95=${fmtMs(offsetStats.p95)}, max=${fmtMs(offsetStats.max)}`,
      );
    } else {
      console.log('Delivery spread:                 insufficient live multi-client samples');
    }

    if (perBallSpreadStats) {
      console.log(
        `Per-ball max fan-out spread (last - first client): ` +
          `min=${fmtMs(perBallSpreadStats.min)}, avg=${fmtMs(perBallSpreadStats.avg)}, p95=${fmtMs(perBallSpreadStats.p95)}, max=${fmtMs(perBallSpreadStats.max)}`,
      );
    }

    console.log(
      `Missing live deliveries (${steadySubset.length} steady clients): ${totalMissedLive}` +
        (sampleMissedLiveSeqs.size > 0 ? ` (sample seqs: ${[...sampleMissedLiveSeqs].sort((a, b) => a - b).join(', ')})` : ''),
    );
    console.log(
      `Reconnect subset (${reconnectSubset.length} clients): reconnected=${reconnectSuccess}, failed=${reconnectFailed}, ballsDuringOffline≈${maxBallsWhileOffline}, missingAfterReconnect=${totalMissedAfterReconnect}` +
        (sampleMissedReconnectSeqs.size > 0
          ? ` (sample seqs: ${[...sampleMissedReconnectSeqs].sort((a, b) => a - b).join(', ')})`
          : ''),
    );
    console.log(`Duplicate frames (all clients):  ${totalDuplicates}`);
    console.log(
      'Metric disclaimer:               Delivery spread measures broadcast fan-out jitter from the earliest receipt on this machine; true server-to-client end-to-end latency is NOT measured here (no clock-sync assumption).',
    );

    // Do NOT fail on raw BIGSERIAL sequence-number gaps.
    const hasFailure =
      failedClients.length > 0 ||
      reconnectFailed > 0 ||
      totalMissedLive > 0 ||
      totalMissedAfterReconnect > 0 ||
      totalDuplicates > 0;

    if (hasFailure) {
      process.exitCode = 1;
    }
  } finally {
    await closeAllSockets(clients);
  }
}

main().catch((err: unknown) => {
  console.error('Load test failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
