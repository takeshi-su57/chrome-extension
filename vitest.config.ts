import { defineConfig } from 'vitest/config';
import { WxtVitest } from 'wxt/testing/vitest-plugin';

export default defineConfig({
  // Sets up WXT auto-imports, aliases and an in-memory `browser` (fakeBrowser).
  plugins: [WxtVitest()],
  define: {
    __UPDATE_SITE__: JSON.stringify('https://updates.example/'),
  },
  test: {
    include: ['src/**/*.test.{ts,tsx}'],
    environment: 'happy-dom',
    restoreMocks: true,
  },
});
