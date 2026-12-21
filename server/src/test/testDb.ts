import { PGlite } from '@electric-sql/pglite';
import type { DbPool, QueryResultLike } from '../db.js';
import { loadConfig, type AppConfig } from '../config.js';
import { runMigrations } from '../migrate.js';
import { createPool } from '../db.js';

export interface TestDbContext {
  db: DbPool;
  close: () => Promise<void>;
  kind: 'postgres' | 'pglite';
}

/**
 * Uses real TEST_DATABASE_URL if provided; otherwise spins up an isolated
 * in-memory PostgreSQL instance via PGlite so SQL migrations, constraints,
 * and queries run against real Postgres semantics without external setup.
 */
export async function createTestDb(): Promise<TestDbContext> {
  const testDbUrl = process.env.TEST_DATABASE_URL;
  if (testDbUrl) {
    const pool = createPool(testDbUrl);
    await runMigrations(pool);
    return {
      db: pool,
      close: () => pool.end(),
      kind: 'postgres',
    };
  }

  const pg = new PGlite();
  const execQuery = async <T = Record<string, unknown>>(
    text: string,
    params?: unknown[],
  ): Promise<QueryResultLike<T>> => {
    if ((!params || params.length === 0) && text.includes(';')) {
      const results = await pg.exec(text);
      const last = results[results.length - 1];
      return {
        rows: ((last?.rows ?? []) as T[]),
        rowCount: last?.affectedRows ?? last?.rows?.length ?? 0,
      };
    }
    const res = await pg.query<T>(text, params);
    return {
      rows: res.rows,
      rowCount: res.affectedRows ?? res.rows.length,
    };
  };

  const db: DbPool = {
    query: execQuery,
    connect: async () => ({
      query: execQuery,
      release: () => {},
    }),
  };

  await runMigrations(db);
  return {
    db,
    close: () => pg.close(),
    kind: 'pglite',
  };
}

export function createTestConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    ...loadConfig({
      NODE_ENV: 'test',
      JWT_SECRET: 'test-jwt-secret-that-is-at-least-32-characters-long',
      JWT_EXPIRES_IN: '1h',
      LOGIN_RATE_LIMIT_MAX: '5',
      LOGIN_RATE_LIMIT_WINDOW_MS: '60000',
    }),
    ...overrides,
  };
}
