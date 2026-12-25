import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { MatchSimulator } from '../match/simulator.js';
import {
  buildLeaderLockKey,
  createPgLockClient,
  SimulatorLeaderLock,
  type AdvisoryLockClient,
} from '../match/simulatorLeader.js';
import { createTestDb } from './testDb.js';

class FakeLockClient extends EventEmitter implements AdvisoryLockClient {
  connected = false;
  ended = false;
  readonly queries: Array<{ text: string; params?: unknown[] }> = [];

  constructor(private readonly acquireResult: boolean) {
    super();
  }

  async connect(): Promise<void> {
    this.connected = true;
  }

  async query<T = Record<string, unknown>>(
    text: string,
    params?: unknown[],
  ): Promise<{ rows: T[] }> {
    this.queries.push({ text, params });
    if (text.includes('pg_try_advisory_lock')) {
      return { rows: [{ acquired: this.acquireResult } as T] };
    }
    return { rows: [{ pg_advisory_unlock: true } as T] };
  }

  async end(): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    this.emit('end');
  }
}

describe('SimulatorLeaderLock (PostgreSQL session advisory lock)', () => {
  it('rejects empty DATABASE_URL in createPgLockClient', () => {
    expect(() => createPgLockClient('')).toThrow('DATABASE_URL is not set.');
  });

  it('acquires lock on a dedicated client, unlocks on release, and is idempotent', async () => {
    const client = new FakeLockClient(true);
    const onLockLost = vi.fn();
    const lock = new SimulatorLeaderLock({
      matchId: 'demo',
      createClient: () => client,
      onLockLost,
    });

    const acquired = await lock.acquire();
    expect(acquired).toBe(true);
    expect(lock.isHeld()).toBe(true);
    expect(client.connected).toBe(true);
    expect(client.ended).toBe(false);
    expect(client.queries[0]).toEqual({
      text: 'SELECT pg_try_advisory_lock(hashtext($1)) AS acquired',
      params: [buildLeaderLockKey('demo')],
    });

    await lock.release();
    await lock.release();

    expect(lock.isHeld()).toBe(false);
    expect(client.ended).toBe(true);
    expect(onLockLost).not.toHaveBeenCalled();
    expect(client.queries[1]).toEqual({
      text: 'SELECT pg_advisory_unlock(hashtext($1))',
      params: [buildLeaderLockKey('demo')],
    });
  });

  it('refuses leadership and closes dedicated client when another instance holds the lock', async () => {
    const client = new FakeLockClient(false);
    const onLockLost = vi.fn();
    const lock = new SimulatorLeaderLock({
      matchId: 'demo',
      createClient: () => client,
      onLockLost,
    });

    const acquired = await lock.acquire();
    expect(acquired).toBe(false);
    expect(lock.isHeld()).toBe(false);
    expect(client.ended).toBe(true);
    expect(onLockLost).not.toHaveBeenCalled();
  });

  it('halts local simulator immediately when lock connection errors or drops', async () => {
    const ctx = await createTestDb();
    try {
      const simulator = new MatchSimulator({ db: ctx.db, tickIntervalMs: 60_000 });
      await simulator.start('demo');
      expect(simulator.isRunning('demo')).toBe(true);

      const client = new FakeLockClient(true);
      const onLockLost = vi.fn(() => {
        simulator.stopLocal('demo');
      });
      const lock = new SimulatorLeaderLock({
        matchId: 'demo',
        createClient: () => client,
        onLockLost,
      });

      expect(await lock.acquire()).toBe(true);

      client.emit('error', new Error('connection reset by peer'));
      client.emit('end');

      expect(lock.isHeld()).toBe(false);
      expect(onLockLost).toHaveBeenCalledTimes(1);
      expect(simulator.isRunning('demo')).toBe(false);
      expect(client.ended).toBe(true);
    } finally {
      await ctx.close();
    }
  });

  it('executes exact advisory lock SQL cleanly on real PostgreSQL (PGlite)', async () => {
    const ctx = await createTestDb();
    try {
      const lockKey = buildLeaderLockKey('demo');
      const acq = await ctx.db.query<{ acquired: boolean }>(
        'SELECT pg_try_advisory_lock(hashtext($1)) AS acquired',
        [lockKey],
      );
      expect(acq.rows[0]?.acquired).toBe(true);

      const rel = await ctx.db.query<{ unlocked: boolean }>(
        'SELECT pg_advisory_unlock(hashtext($1)) AS unlocked',
        [lockKey],
      );
      expect(rel.rows[0]?.unlocked).toBe(true);
    } finally {
      await ctx.close();
    }
  });
});
