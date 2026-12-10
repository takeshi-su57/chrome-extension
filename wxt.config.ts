import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'wxt';

// https://wxt.dev/api/config.html
/**
 * Where installed copies look for updates (self-hosted, not the Chrome Web
 * Store). The release workflow publishes updates.xml and the signed .crx to
 * GitHub Pages. See docs/releasing.md.
 */
export const RELEASE_BASE_URL =
  process.env.RELEASE_BASE_URL ?? 'https://takeshi-su57.github.io/chrome-extension/';

/**
 * Public half of the release signing key. It fixes the extension ID
 * (lfmjgdoppdeaehdcgoimjnepdgdkoalp) for unpacked installs too, which the
 * Windows updater's native messaging host needs (it allows only that ID).
 * Public by design; the private key is the CRX_PRIVATE_KEY secret.
 */
const MANIFEST_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA4VDD2mxS3GQPKOqbnkfBKrSBPsoeEHv3Zgh4r8kRFDgsWJogfxYFiuD9p1n/38SLFZvhr57rtnGuj9/G1d/CpywHgwtxmZ9EjHpP/Yt7N4xyNKeP1gN7LuK7KjSjB8buklusYRL03UmLVu4Hxc2bKOozfyOeolPDZ8i9N/9dWCA6WyywwAtKdW0pGTPXy5y4vus+UQJZlQOXegL5hcaCHnW39KZuiKjLn88iASrvTy+VUG+RZqF8qARFTxW0xUDtUXWPXo99JWS4hI2BLSNPYUHaTiaak3DxC8MnD3BKs4mOC2Iggh5MJLrtwYGQ0Gh0lY840Vm23ONvAC0ew7sW2wIDAQAB';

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
    key: MANIFEST_KEY,
    // alarms: the self-update check for unpacked installs (docs/releasing.md).
    // nativeMessaging: "Update now" on Windows runs the updater through the
    // native host that install.ps1 registers.
    // scripting: page sharing reads the shared tab's text (executeScript).
    // It does nothing without a host permission, which page sharing asks for
    // only when the user turns it on (see <all_urls> below and SECURITY.md).
    permissions: ['storage', 'sidePanel', 'alarms', 'nativeMessaging', 'scripting'],
    host_permissions: ['https://v0.api.luckyplans.xyz/*'],
    // Requested at runtime only when the user points the extension at
    // another server (options page). Nothing is granted on install.
    // <all_urls>: requested when the user turns on "Share pages" in the side
    // panel, so the extension can see tab titles/addresses, take a screenshot
    // of the visible tab and read its text. Used only while the switch is on.
    optional_host_permissions: [
      'https://*/*',
      'http://localhost/*',
      'http://127.0.0.1/*',
      '<all_urls>',
    ],
    action: {
      default_title: 'Open LuckyPlans',
    },
    update_url: `${RELEASE_BASE_URL}updates.xml`,
  },
  vite: () => ({
    plugins: [tailwindcss()],
    define: {
      __UPDATE_SITE__: JSON.stringify(RELEASE_BASE_URL),
    },
  }),
});
