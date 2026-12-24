import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Load root .env when running locally (Render injects env vars directly).
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

export interface AppConfig {
  port: number;
  nodeEnv: string;
  databaseUrl: string;
  jwtSecret: string;
  jwtExpiresIn: string;
  clientOrigin: string;
  adminEmail: string;
  adminPassword: string;
  adminName: string;
  loginRateLimitMax: number;
  loginRateLimitWindowMs: number;
  autoStartDemo: boolean;
  simTickMs: number;
  geminiApiKey: string;
  geminiModel: string;
  groqApiKey: string;
  groqModel: string;
  llmTimeoutMs: number;
  askRateLimitMax: number;
  askRateLimitWindowMs: number;
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const nodeEnv = env.NODE_ENV ?? 'development';
  const jwtSecret = env.JWT_SECRET ?? '';

  if (nodeEnv === 'production' && jwtSecret.length < 32) {
    throw new Error('JWT_SECRET must be set to at least 32 characters in production.');
  }

  return {
    port: parsePositiveInt(env.PORT, 3001),
    nodeEnv,
    databaseUrl: env.DATABASE_URL ?? '',
    jwtSecret: jwtSecret || 'dev-only-insecure-secret-change-me-32chars',
    jwtExpiresIn: env.JWT_EXPIRES_IN ?? '24h',
    clientOrigin: env.CLIENT_ORIGIN ?? '',
    adminEmail: (env.ADMIN_EMAIL ?? '').trim().toLowerCase(),
    adminPassword: env.ADMIN_PASSWORD ?? '',
    adminName: (env.ADMIN_NAME ?? 'Admin').trim() || 'Admin',
    loginRateLimitMax: parsePositiveInt(env.LOGIN_RATE_LIMIT_MAX, 10),
    loginRateLimitWindowMs: parsePositiveInt(env.LOGIN_RATE_LIMIT_WINDOW_MS, 15 * 60 * 1000),
    autoStartDemo: env.AUTO_START_DEMO !== 'false',
    simTickMs: parsePositiveInt(env.SIM_TICK_MS, 2500),
    geminiApiKey: (env.GEMINI_API_KEY ?? '').trim(),
    geminiModel: (env.GEMINI_MODEL ?? 'gemini-3.5-flash-lite').trim() || 'gemini-3.5-flash-lite',
    groqApiKey: (env.GROQ_API_KEY ?? '').trim(),
    groqModel: (env.GROQ_MODEL ?? 'openai/gpt-oss-20b').trim() || 'openai/gpt-oss-20b',
    llmTimeoutMs: parsePositiveInt(env.LLM_TIMEOUT_MS, 5000),
    askRateLimitMax: parsePositiveInt(env.ASK_RATE_LIMIT_MAX, 10),
    askRateLimitWindowMs: parsePositiveInt(env.ASK_RATE_LIMIT_WINDOW_MS, 60_000),
  };
}
