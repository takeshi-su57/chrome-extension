import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';

import { onMessage } from '@/lib/messaging';
import { pingServer } from '@/lib/ping';
import { serverUrlItem } from '@/lib/settings';

// MV3 service worker. Chrome stops it when idle, so keep no state in
// memory: anything that must survive goes to storage. Register every
// listener synchronously at the top level of main().
export default defineBackground(() => {
  // Clicking the toolbar icon opens the side panel (the main UI).
  void browser.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

  browser.runtime.onInstalled.addListener(({ reason }) => {
    if (reason === 'install') void browser.runtime.openOptionsPage();
  });

  onMessage('getStatus', async () => ({
    version: browser.runtime.getManifest().version,
    serverUrl: await serverUrlItem.getValue(),
  }));

  onMessage('pingServer', async () => pingServer(await serverUrlItem.getValue()));
});
