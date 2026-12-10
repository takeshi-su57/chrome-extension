import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'wxt';

// https://wxt.dev/api/config.html
export default defineConfig({
  srcDir: 'src',
  // Explicit imports only (from 'wxt/browser', 'wxt/utils/*'): easier to read and grep.
  imports: false,
  modules: ['@wxt-dev/module-react', '@wxt-dev/auto-icons'],
  autoIcons: {
    baseIconPath: 'assets/icon.svg',
    developmentIndicator: 'overlay',
  },
  // Chrome first. Other browsers can be added later with `wxt -b firefox`.
  targetBrowsers: ['chrome'],
  manifestVersion: 3,
  manifest: {
    name: 'LuckyPlans',
    description: 'LuckyPlans in the browser.',
    // chrome.sidePanel.open() needs 116.
    minimum_chrome_version: '116',
    // Keep this list as short as possible. Every permission is shown to the
    // user on install and reviewed by the Chrome Web Store. See SECURITY.md.
    permissions: ['storage', 'sidePanel'],
    host_permissions: ['https://v0.api.luckyplans.xyz/*'],
    // Requested at runtime only when the user points the extension at
    // another server (options page). Nothing is granted on install.
    optional_host_permissions: ['https://*/*', 'http://localhost/*', 'http://127.0.0.1/*'],
    action: {
      default_title: 'Open LuckyPlans',
    },
  },
  vite: () => ({
    plugins: [tailwindcss()],
  }),
});
