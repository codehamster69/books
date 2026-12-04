import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    setupFiles: ['./test/setup.ts'],
    // Each test file gets its own database (see test/setup.ts).
    pool: 'forks',
  },
});
