import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DbPool, PoolClientLike, QueryResultLike } from '../db.js';
import { runMigrations } from '../migrate.js';

const tempDirs: string[] = [];

async function makeTempMigrationsDir(files: Record<string, string>): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'krikbuzz-migrate-test-'));
  tempDirs.push(dir);
  for (const [name, content] of Object.entries(files)) {
    await fs.writeFile(path.join(dir, name), content, 'utf8');
  }
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('migration transaction handling', () => {
  it('runs BEGIN, SQL, schema_migrations INSERT, and COMMIT on one dedicated client and releases it', async () => {
    const dir = await makeTempMigrationsDir({
      '002_second.sql': 'CREATE TABLE second_tbl (id INT);',
      '001_first.sql': 'CREATE TABLE first_tbl (id INT);',
    });

    const poolQueries: string[] = [];
    const clientLogs: Array<{ clientId: number; sql: string; params?: unknown[]; released?: Error | boolean | 'ok' }> = [];
    let nextClientId = 1;

    const pool: DbPool = {
      async query<T = Record<string, unknown>>(text: string): Promise<QueryResultLike<T>> {
        poolQueries.push(text.trim());
        if (text.includes('SELECT filename FROM schema_migrations')) {
          return { rows: [], rowCount: 0 };
        }
        return { rows: [], rowCount: 0 };
      },
      async connect(): Promise<PoolClientLike> {
        const clientId = nextClientId++;
        return {
          async query<T = Record<string, unknown>>(
            text: string,
            params?: unknown[],
          ): Promise<QueryResultLike<T>> {
            clientLogs.push({ clientId, sql: text.trim(), params });
            return { rows: [], rowCount: 0 };
          },
          release(err?: Error | boolean) {
            clientLogs.push({ clientId, sql: '__RELEASE__', released: err ?? 'ok' });
          },
        };
      },
    };

    const applied = await runMigrations(pool, dir);

    // Ordering preserved
    expect(applied).toEqual(['001_first.sql', '002_second.sql']);

    // Pool itself never ran BEGIN/COMMIT/ROLLBACK or migration SQL
    expect(poolQueries.some((q) => q === 'BEGIN' || q === 'COMMIT' || q === 'ROLLBACK')).toBe(false);
    expect(poolQueries.some((q) => q.includes('CREATE TABLE first_tbl'))).toBe(false);

    // Client 1 handled all steps of 001_first.sql in order and released cleanly
    expect(clientLogs.filter((l) => l.clientId === 1).map((l) => l.sql)).toEqual([
      'BEGIN',
      'CREATE TABLE first_tbl (id INT);',
      'INSERT INTO schema_migrations (filename) VALUES ($1)',
      'COMMIT',
      '__RELEASE__',
    ]);
    expect(clientLogs.find((l) => l.clientId === 1 && l.sql === '__RELEASE__')?.released).toBe('ok');

    // Client 2 handled all steps of 002_second.sql in order and released cleanly
    expect(clientLogs.filter((l) => l.clientId === 2).map((l) => l.sql)).toEqual([
      'BEGIN',
      'CREATE TABLE second_tbl (id INT);',
      'INSERT INTO schema_migrations (filename) VALUES ($1)',
      'COMMIT',
      '__RELEASE__',
    ]);
  });

  it('rolls back on the same client, preserves error, and releases client when migration SQL fails', async () => {
    const dir = await makeTempMigrationsDir({
      '001_broken.sql': 'INVALID SQL;',
    });

    const clientSteps: string[] = [];
    const release = vi.fn();

    const pool: DbPool = {
      async query<T = Record<string, unknown>>(): Promise<QueryResultLike<T>> {
        return { rows: [], rowCount: 0 };
      },
      async connect(): Promise<PoolClientLike> {
        return {
          async query<T = Record<string, unknown>>(text: string): Promise<QueryResultLike<T>> {
            clientSteps.push(text.trim());
            if (text.includes('INVALID SQL')) {
              throw new Error('syntax error at INVALID');
            }
            return { rows: [], rowCount: 0 };
          },
          release,
        };
      },
    };

    await expect(runMigrations(pool, dir)).rejects.toThrow('syntax error at INVALID');
    expect(clientSteps).toEqual(['BEGIN', 'INVALID SQL;', 'ROLLBACK']);
    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith();
  });

  it('discards the client via release(true) if ROLLBACK itself fails while preserving original error', async () => {
    const dir = await makeTempMigrationsDir({
      '001_broken.sql': 'INVALID SQL;',
    });

    const release = vi.fn();

    const pool: DbPool = {
      async query<T = Record<string, unknown>>(): Promise<QueryResultLike<T>> {
        return { rows: [], rowCount: 0 };
      },
      async connect(): Promise<PoolClientLike> {
        return {
          async query<T = Record<string, unknown>>(text: string): Promise<QueryResultLike<T>> {
            if (text.includes('INVALID SQL')) {
              throw new Error('primary migration failure');
            }
            if (text.trim() === 'ROLLBACK') {
              throw new Error('connection lost during rollback');
            }
            return { rows: [], rowCount: 0 };
          },
          release,
        };
      },
    };

    await expect(runMigrations(pool, dir)).rejects.toThrow('primary migration failure');
    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith(true);
  });

  it('rolls back partial SQL atomically on real PostgreSQL (PGlite)', async () => {
    const dir = await makeTempMigrationsDir({
      '001_ok.sql': 'CREATE TABLE ok_table (id INT PRIMARY KEY);',
      '002_fail.sql': 'CREATE TABLE partial_table (id INT PRIMARY KEY); THIS IS NOT VALID SQL;',
    });

    const pg = new PGlite();
    try {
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

      await expect(runMigrations(db, dir)).rejects.toThrow();

      // 001_ok.sql stayed applied, 002_fail.sql was NOT recorded
      const applied = await db.query<{ filename: string }>(
        'SELECT filename FROM schema_migrations ORDER BY filename ASC',
      );
      expect(applied.rows.map((r) => r.filename)).toEqual(['001_ok.sql']);

      // partial_table from failed 002_fail.sql was rolled back
      const tables = await db.query<{ tablename: string }>(
        `SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename ASC`,
      );
      expect(tables.rows.map((r) => r.tablename)).toContain('ok_table');
      expect(tables.rows.map((r) => r.tablename)).not.toContain('partial_table');
    } finally {
      await pg.close();
    }
  });
});
