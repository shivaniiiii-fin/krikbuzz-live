import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import fs from 'node:fs';
import path from 'node:path';
import { AskMatchService } from './ai/askMatch.js';
import { FallbackLlmClient } from './ai/provider.js';
import type { ChatMessageDTO } from './chat/chatRepo.js';
import type { LlmModerationProvider } from './chat/moderation.js';
import type { AppConfig } from './config.js';
import type { DbPool } from './db.js';
import type { MatchSimulator } from './match/simulator.js';
import { errorHandler } from './middleware/errorHandler.js';
import { createAiRouter } from './routes/ai.js';
import { createAuthRouter } from './routes/auth.js';
import { createHealthRouter } from './routes/health.js';
import { createMatchesRouter } from './routes/matches.js';
import { createSocialRouter } from './routes/social.js';

export interface CreateAppOptions {
  config: AppConfig;
  db: DbPool;
  clientDistDir?: string;
  simulator?: MatchSimulator;
  onChatMessage?: (message: ChatMessageDTO) => void;
  llmModerationProvider?: LlmModerationProvider;
  moderationTimeoutMs?: number;
  chatRateLimitMax?: number;
  chatRateLimitWindowMs?: number;
  askService?: AskMatchService;
  askRateLimitMax?: number;
  askRateLimitWindowMs?: number;
}

export function createApp(options: CreateAppOptions): express.Express {
  const {
    config,
    db,
    clientDistDir,
    simulator,
    onChatMessage,
    llmModerationProvider,
    moderationTimeoutMs,
    chatRateLimitMax,
    chatRateLimitWindowMs,
    askRateLimitMax,
    askRateLimitWindowMs,
  } = options;
  const askService =
    options.askService ?? new AskMatchService({ db, llm: new FallbackLlmClient({}) });
  const app = express();

  // Render runs behind a reverse proxy; trust one hop for req.ip rate limiting.
  app.set('trust proxy', 1);

  app.use(helmet());
  if (config.clientOrigin) {
    app.use(cors({ origin: config.clientOrigin }));
  }
  app.use(express.json({ limit: '100kb' }));

  app.use('/api', createHealthRouter());
  app.use(
    '/api/auth',
    createAuthRouter({
      db,
      jwtSecret: config.jwtSecret,
      jwtExpiresIn: config.jwtExpiresIn,
      loginRateLimitMax: config.loginRateLimitMax,
      loginRateLimitWindowMs: config.loginRateLimitWindowMs,
    }),
  );
  app.use(
    '/api/matches',
    createMatchesRouter({
      db,
      jwtSecret: config.jwtSecret,
      simulator,
    }),
  );
  app.use(
    '/api/matches',
    createSocialRouter({
      db,
      jwtSecret: config.jwtSecret,
      onChatMessage,
      llmModerationProvider,
      moderationTimeoutMs,
      chatRateLimitMax,
      chatRateLimitWindowMs,
    }),
  );
  app.use(
    '/api/matches',
    createAiRouter({
      db,
      askService,
      askRateLimitMax: askRateLimitMax ?? config.askRateLimitMax,
      askRateLimitWindowMs: askRateLimitWindowMs ?? config.askRateLimitWindowMs,
    }),
  );

  // Serve built React client when present (single Render web service).
  if (clientDistDir && fs.existsSync(clientDistDir)) {
    app.use(express.static(clientDistDir));
    app.use((req, res, next) => {
      if (req.method !== 'GET' || req.path.startsWith('/api') || req.path.startsWith('/ws')) {
        next();
        return;
      }
      res.sendFile(path.join(clientDistDir, 'index.html'));
    });
  }

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API route not found.' });
  });

  app.use(errorHandler);

  return app;
}
