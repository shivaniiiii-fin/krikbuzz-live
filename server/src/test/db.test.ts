import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPool } from '../db.js';

describe('createPool idle error handling', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects empty DATABASE_URL', () => {
    expect(() => createPool('')).toThrow('DATABASE_URL is not set.');
  });

  it('attaches an error listener so idle pool errors do not crash the process', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const pool = createPool('postgresql://postgres:pass@127.0.0.1:5432/postgres');

    try {
      expect(pool.listenerCount('error')).toBeGreaterThanOrEqual(1);

      expect(() => {
        pool.emit('error', new Error('idle connection terminated'), {} as never);
      }).not.toThrow();

      expect(errorSpy).toHaveBeenCalledWith(
        'Unexpected idle PostgreSQL client error:',
        'idle connection terminated',
      );
    } finally {
      await pool.end();
    }
  });
});
