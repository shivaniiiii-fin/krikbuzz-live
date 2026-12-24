import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Real in-memory Postgres (PGlite) cold starts can exceed 5s under parallel load.
    testTimeout: 15_000,
  },
});
