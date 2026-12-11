import { defineUnlistedScript } from 'wxt/utils/define-unlisted-script';

import { installPageAgent } from '@/lib/page-agent';

// Injected into the shared tab (isolated world) by page sharing, before every
// capture and command: scripting.executeScript({ files: ['/page-agent.js'] }).
// Installing is idempotent, so the page keeps its element refs between calls.
export default defineUnlistedScript(() => {
  installPageAgent();
});
