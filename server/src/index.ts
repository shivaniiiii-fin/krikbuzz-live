import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { createPool } from './db.js';
import { getLeaderboardForMatch } from './match/predictions.js';
import { MatchSimulator } from './match/simulator.js';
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

  const wsHub = new MatchWsHub({ db: pool });
  const simulator = new MatchSimulator({
    db: pool,
    tickIntervalMs: config.simTickMs,
    onBall: (ball) => {
      wsHub.broadcastBall(ball);
    },
    onOverScored: async (matchId) => {
      const leaderboard = await getLeaderboardForMatch(pool, matchId);
      wsHub.broadcastLeaderboard(matchId, leaderboard);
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
  });
  const server = http.createServer(app);
  wsHub.attach(server);

  server.listen(config.port, async () => {
    console.log(`Krikbuzz Live listening on http://localhost:${config.port}`);

    if (config.autoStartDemo) {
      try {
        await simulator.start('demo');
        console.log(`Demo match simulator started (${config.simTickMs}ms interval).`);
      } catch (err) {
        console.error('Failed to auto-start demo simulator:', err);
      }
    }
  });

  const shutdown = async () => {
    console.log('Shutting down server...');
    simulator.stopAll();
    await wsHub.close();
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
