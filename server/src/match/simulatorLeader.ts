import pg from 'pg';

const { Client } = pg;

export interface AdvisoryLockClient {
  connect(): Promise<unknown>;
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
  end(): Promise<void>;
  on(event: 'error', listener: (err: Error) => void): unknown;
  on(event: 'end', listener: () => void): unknown;
}

export interface SimulatorLeaderLockOptions {
  matchId: string;
  createClient: () => AdvisoryLockClient;
  onLockLost: (reason: string) => void;
}

/**
 * Creates a dedicated standalone pg.Client (NEVER taken from or returned to pg.Pool).
 * Session-level PostgreSQL advisory locks require one pinned backend session, which
 * matches Supabase Session Pooler (port 5432, session mode) and does NOT work with
 * transaction poolers (port 6543).
 */
export function createPgLockClient(databaseUrl: string): AdvisoryLockClient {
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is not set.');
  }

  const isLocal =
    databaseUrl.includes('localhost') ||
    databaseUrl.includes('127.0.0.1') ||
    databaseUrl.includes('::1');

  return new Client({
    connectionString: databaseUrl,
    ssl: isLocal ? false : { rejectUnauthorized: false },
    connectionTimeoutMillis: 10_000,
  });
}

export function buildLeaderLockKey(matchId: string): string {
  return `krikbuzz:sim:${matchId}`;
}

/**
 * Ensures at most ONE process runs the simulator for a given match at a time
 * using a PostgreSQL session-level advisory lock on a dedicated connection.
 *
 * NOTE: This prevents duplicate simulators writing to the same database (e.g.
 * during overlapping deploys or accidental local runs). It does NOT solve
 * multi-instance WebSocket fan-out — non-leader instances would need a shared
 * pub/sub layer (such as Redis) to broadcast events to their connected clients.
 */
export class SimulatorLeaderLock {
  private readonly matchId: string;
  private readonly lockKey: string;
  private readonly createClient: () => AdvisoryLockClient;
  private readonly onLockLost: (reason: string) => void;

  private client: AdvisoryLockClient | null = null;
  private held = false;
  private releasing = false;
  private lostNotified = false;

  constructor(options: SimulatorLeaderLockOptions) {
    this.matchId = options.matchId;
    this.lockKey = buildLeaderLockKey(options.matchId);
    this.createClient = options.createClient;
    this.onLockLost = options.onLockLost;
  }

  isHeld(): boolean {
    return this.held;
  }

  async acquire(): Promise<boolean> {
    if (this.held) return true;

    const client = this.createClient();
    this.client = client;
    this.releasing = false;
    this.lostNotified = false;

    const handleLoss = (reason: string, shouldCloseClient: boolean) => {
      if (this.releasing || this.lostNotified) return;
      const wasHeld = this.held;
      this.releasing = true;
      this.lostNotified = true;
      this.held = false;
      this.client = null;
      if (shouldCloseClient) {
        client.end().catch(() => {});
      }
      if (wasHeld) {
        this.onLockLost(reason);
      }
    };

    client.on('error', (err) => {
      handleLoss(`Advisory lock connection error: ${err.message}`, true);
    });
    client.on('end', () => {
      handleLoss('Advisory lock connection closed unexpectedly.', false);
    });

    try {
      await client.connect();
      const res = await client.query<{ acquired: boolean }>(
        `SELECT pg_try_advisory_lock(hashtext($1)) AS acquired`,
        [this.lockKey],
      );

      const acquired = Boolean(res.rows[0]?.acquired);
      if (!acquired) {
        this.releasing = true;
        this.client = null;
        await client.end().catch(() => {});
        return false;
      }

      this.held = true;
      return true;
    } catch (err) {
      this.releasing = true;
      this.held = false;
      this.client = null;
      await client.end().catch(() => {});
      throw err;
    }
  }

  async release(): Promise<void> {
    const client = this.client;
    const wasHeld = this.held;
    this.releasing = true;
    this.held = false;
    this.client = null;

    if (!client) return;

    try {
      if (wasHeld) {
        await client
          .query(`SELECT pg_advisory_unlock(hashtext($1))`, [this.lockKey])
          .catch(() => {});
      }
    } finally {
      await client.end().catch(() => {});
    }
  }

  getMatchId(): string {
    return this.matchId;
  }
}
