import pg from 'pg';

const { Pool } = pg;

export interface QueryResultLike<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number | null;
}

export interface DbClient {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<QueryResultLike<T>>;
}

export interface PoolClientLike extends DbClient {
  release: (err?: Error | boolean) => void;
}

export interface DbPool extends DbClient {
  connect: () => Promise<PoolClientLike>;
}

export function createPool(databaseUrl: string): pg.Pool {
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is not set.');
  }

  const isLocal =
    databaseUrl.includes('localhost') ||
    databaseUrl.includes('127.0.0.1') ||
    databaseUrl.includes('::1');

  const pool = new Pool({
    connectionString: databaseUrl,
    // Supabase session pooler requires TLS in production; skip strict CA for hosted poolers.
    ssl: isLocal ? false : { rejectUnauthorized: false },
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
  });

  // Prevent unhandled EventEmitter errors from crashing the process when an idle
  // connection is closed by the database or hosted pooler (e.g. Supabase).
  pool.on('error', (err: Error) => {
    console.error('Unexpected idle PostgreSQL client error:', err.message);
  });

  return pool;
}
