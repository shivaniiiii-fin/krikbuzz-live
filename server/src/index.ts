import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AskMatchService } from './ai/askMatch.js';
import { BackgroundCommentaryService } from './ai/commentary.js';
import { createLlmModerationProvider } from './ai/moderationAdapter.js';
import { FallbackLlmClient } from './ai/provider.js';
import { generateInningsSummary } from './ai/summaries.js';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createPool } from './db.js';
import { getLeaderboardForMatch } from './match/predictions.js';
import { MatchSimulator } from './match/simulator.js';
import { createPgLockClient, SimulatorLeaderLock } from './match/simulatorLeader.js';
import { runMigrations } from './migrate.js';
import { seedAdmin } from './seedAdmin.js';
import { MatchWsHub } from './ws/hub.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDistDir = path.resolve(__dirname, '../../client/dist');

async function start(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl);

  const applied = await runMigrations(pool);
  if (applied.length > 0) {
    console.log(`Applied migrations: ${applied.join(', ')}`);
  }

  const seeded = await seedAdmin(pool, {
    email: config.adminEmail,
    password: config.adminPassword,
    name: config.adminName,
  });
  if (seeded) {
    console.log(`Seeded admin account: ${config.adminEmail}`);
  }

  const llmClient = new FallbackLlmClient({
    geminiApiKey: config.geminiApiKey,
    geminiModel: config.geminiModel,
    groqApiKey: config.groqApiKey,
    groqModel: config.groqModel,
    defaultTimeoutMs: config.llmTimeoutMs,
  });

  const wsHub = new MatchWsHub({ db: pool });
  const commentaryService = new BackgroundCommentaryService({
    db: pool,
    llm: llmClient,
    batchSize: 20,
    timeoutMs: Math.max(config.llmTimeoutMs, 6000),
    onUpdate: (event) => {
      wsHub.broadcastCommentary(event);
    },
  });
  const askService = new AskMatchService({
    db: pool,
    llm: llmClient,
    timeoutMs: config.llmTimeoutMs,
  });

  const simulator = new MatchSimulator({
    db: pool,
    tickIntervalMs: config.simTickMs,
    onBall: (ball) => {
      wsHub.broadcastBall(ball);
      // Generate richer AI commentary asynchronously in batches — never blocks feed.
      commentaryService.enqueue(ball);
    },
    onOverScored: async (matchId) => {
      const leaderboard = await getLeaderboardForMatch(pool, matchId);
      wsHub.broadcastLeaderboard(matchId, leaderboard);
    },
    onInningsComplete: async (matchId, loop, innings) => {
      const summary = await generateInningsSummary(pool, llmClient, {
        matchId,
        loop,
        innings,
        timeoutMs: config.llmTimeoutMs,
      });
      if (summary) {
        wsHub.broadcastSummary(summary);
      }
    },
  });

  const app = createApp({
    config,
    db: pool,
    clientDistDir,
    simulator,
    onChatMessage: (message) => {
      wsHub.broadcastChat(message);
    },
    llmModerationProvider: llmClient.hasAnyProvider()
      ? createLlmModerationProvider(llmClient, Math.min(2500, config.llmTimeoutMs))
      : undefined,
    moderationTimeoutMs: Math.min(2500, config.llmTimeoutMs),
    askService,
  });
  const server = http.createServer(app);
  wsHub.attach(server);

  let demoLeaderLock: SimulatorLeaderLock | null = null;

  server.listen(config.port, async () => {
    console.log(`Krikbuzz Live listening on http://localhost:${config.port}`);

    if (config.autoStartDemo) {
      try {
        // Hold a dedicated session-level PostgreSQL advisory lock so only ONE instance
        // runs the demo simulator even during overlapping deploys or accidental local runs.
        // Note: does NOT solve multi-instance WebSocket fan-out (needs Redis pub/sub).
        demoLeaderLock = new SimulatorLeaderLock({
          matchId: 'demo',
          createClient: () => createPgLockClient(config.databaseUrl),
          onLockLost: (reason) => {
            console.error(`Demo simulator leadership lost (${reason}); stopping local simulator.`);
            simulator.stopLocal('demo');
          },
        });

        const acquired = await demoLeaderLock.acquire();
        if (acquired) {
          await simulator.start('demo');
          if (!demoLeaderLock.isHeld()) {
            simulator.stopLocal('demo');
          } else {
            console.log(`Demo match simulator started as leader (${config.simTickMs}ms interval).`);
          }
        } else {
          demoLeaderLock = null;
          console.log(
            'Demo simulator lock is held by another instance; skipping auto-start on this instance.',
          );
        }
      } catch (err) {
        console.error('Failed to acquire demo simulator leader lock:', err);
        demoLeaderLock = null;
      }
    }
  });

  const shutdown = async () => {
    console.log('Shutting down server...');
    simulator.stopAll();
    await wsHub.close();
    if (demoLeaderLock) {
      await demoLeaderLock.release();
      demoLeaderLock = null;
    }
    server.close(async () => {
      await pool.end();
      process.exit(0);
    });
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

start().catch((err: unknown) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
