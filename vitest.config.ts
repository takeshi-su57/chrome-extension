import { defineConfig } from 'vitest/config';
import { WxtVitest } from 'wxt/testing/vitest-plugin';

export default defineConfig({
  // Sets up WXT auto-imports, aliases and an in-memory `browser` (fakeBrowser).
  plugins: [WxtVitest()],
  test: {
    environment: 'happy-dom',
    restoreMocks: true,
  },
});
