import { browser } from 'wxt/browser';
import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';

import { installPageAgent, type PageAgent } from '@/lib/page-agent';
import { RECORDED_MESSAGE, STOP_MESSAGE, type RecordedMessage } from '@/lib/page-recording';

// Injected into the shared tab (isolated world) by page sharing, before every
// capture and command: scripting.executeScript({ files: ['/page-agent.js'] }).
// Installing is idempotent, so the page keeps its element refs between calls.
//
// While the person records, the agent reports what they do on the page; each
// event goes to the background at once (a click may unload the page). The
// background answers `false` when it is not recording this tab: the agent
// then stops listening.
export default defineUnlistedScript(() => {
  let agent: PageAgent | null = null;
  const stop = () => agent?.record(false);
  const tell = (message: unknown) =>
    // Not an extension context (a test page): nothing to report to.
    browser.runtime.sendMessage(message) as Promise<unknown> | undefined;
  agent = installPageAgent(
    (event) => {
      try {
        const message: RecordedMessage = { type: RECORDED_MESSAGE, event };
        void tell(message)?.then((reply) => {
          if (reply === false) stop();
        }, stop);
      } catch {
        // The extension was reloaded or removed under this page.
        stop();
      }
    },
    {
      onStop: () => {
        try {
          void tell({ type: STOP_MESSAGE })?.catch(() => undefined);
        } catch {
          // Nothing is left to stop: the page agent already dropped its action.
        }
      },
    },
  );
});
