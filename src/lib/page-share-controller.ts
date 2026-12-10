import { createClient, type Client } from 'graphql-ws';
import { browser, type Browser } from 'wxt/browser';

import {
  BROWSER_SHARE_COMMANDS_SUBSCRIPTION,
  graphqlWsUrl,
  publishBrowserShare,
  type BrowserShareCommand,
  type BrowserSnapshotInput,
} from './api';
import {
  buildPublish,
  chooseSharedTab,
  cleanPageText,
  dataUrlBytes,
  PAGE_SHARE,
  restrictedReason,
  stopPublish,
  toTabInputs,
} from './page-share';
import {
  ALL_SITES,
  pageShareStatusItem,
  pageSharingItem,
  type PageShareStatus,
} from './page-share-state';
import { sessionFor, type Session } from './session';
import { serverUrlItem } from './settings';

/** Runs inside the page (scripting.executeScript): must be self-contained. */
function extractPage() {
  return {
    // body is null on some documents (e.g. a bare SVG), despite the DOM typings.
    text: (document.body as HTMLElement | null)?.innerText ?? '',
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
  };
}

/**
 * Page sharing in the background service worker. While the side panel's
 * switch is on it sends the open tabs and the shared page (screenshot +
 * text) to the server every 5 s and on tab/window changes, and listens for
 * the web app's commands over graphql-ws. The open WebSocket (keepAlive
 * pings every 15 s) keeps the worker alive while sharing (Chrome 116+);
 * if Chrome restarts the worker anyway, background.ts starts this again
 * from the stored switch.
 */
export class PageShareController {
  private running = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private debounce: ReturnType<typeof setTimeout> | null = null;
  private busy = false;
  private again = false;
  private lastSent: string | null = null;
  /** The tab being shared: the last one switched to (or picked by the web app) that is not LuckyPlans. */
  private followTabId: number | null = null;
  private commands: { client: Client; key: string } | null = null;
  private readonly version = browser.runtime.getManifest().version;

  start() {
    if (this.running) return;
    this.running = true;
    this.lastSent = null; // the first publish always carries the capture
    this.followTabId = null;
    void this.setStatus({ on: true, error: null });
    this.schedule(0);
    this.timer = setInterval(() => {
      this.schedule(0);
    }, PAGE_SHARE.intervalMs);
  }

  async stop() {
    if (!this.running) return;
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    if (this.debounce) clearTimeout(this.debounce);
    this.timer = this.debounce = null;
    this.closeCommands();
    const session = await this.session();
    if (session) {
      // Tell the server once, so it forgets the capture.
      await publishBrowserShare(
        session.serverUrl,
        session.accessToken,
        stopPublish(this.version),
      ).catch(() => undefined);
    }
    await pageShareStatusItem.setValue(null);
  }

  /** A tab or window changed: capture soon (coalesced). */
  onBrowserEvent() {
    if (this.running) this.schedule(PAGE_SHARE.debounceMs);
  }

  /** Sign-in or server changed: reconnect the command channel at the next tick. */
  onSessionChanged() {
    this.closeCommands();
    this.lastSent = null;
    this.onBrowserEvent();
  }

  private isRunning() {
    return this.running;
  }

  private schedule(delayMs: number) {
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => {
      this.debounce = null;
      void this.tick();
    }, delayMs);
  }

  private async tick() {
    if (!this.running) return;
    if (this.busy) {
      this.again = true;
      return;
    }
    this.busy = true;
    try {
      await this.publishOnce();
    } finally {
      this.busy = false;
      // Re-read: stop() may have run while this tick was awaiting.
      if (this.again && this.isRunning()) {
        this.again = false;
        this.schedule(PAGE_SHARE.debounceMs);
      }
    }
  }

  private async publishOnce() {
    const session = await this.session();
    if (!session) {
      this.closeCommands();
      await this.setStatus({
        problem: 'Sign in to share pages',
        error: null,
        sharedTitle: null,
        sharedUrl: null,
      });
      return;
    }
    this.ensureCommands(session);

    const allSites = await browser.permissions.contains(ALL_SITES);
    const focused = await browser.windows
      .getLastFocused({ windowTypes: ['normal'] })
      .catch(() => null);
    const tabs = await browser.tabs.query({ windowType: 'normal' });
    const choice = chooseSharedTab(tabs, focused?.id, this.followTabId);
    this.followTabId = choice.follow;
    const shared = choice.shared;

    const sharedId = shared?.id;
    let problem = !allSites
      ? 'Allow access to all sites to share pages (turn the switch off and on)'
      : sharedId === undefined
        ? 'Switch to the tab you want to share, or pick one in the LuckyPlans Extension zone'
        : restrictedReason(shared?.url || shared?.pendingUrl);
    let snapshot: BrowserSnapshotInput | null = null;
    // A shared tab behind another tab cannot be screenshotted: the server keeps its last capture.
    if (!problem && shared && sharedId !== undefined && choice.visible) {
      try {
        snapshot = await this.capture({ ...shared, id: sharedId });
      } catch (err) {
        problem = `Could not capture this tab: ${message(err)}`;
      }
    }

    const { input, sent } = buildPublish({
      version: this.version,
      tabs: toTabInputs(tabs),
      shared: shared?.id !== undefined ? { tabId: shared.id } : null,
      problem,
      snapshot,
      lastSent: this.lastSent,
    });
    try {
      await publishBrowserShare(session.serverUrl, session.accessToken, input);
      this.lastSent = sent;
      await this.setStatus({
        sharedTitle: shared?.title ?? null,
        sharedUrl: shared?.url ?? null,
        problem,
        error: null,
        publishedAt: new Date().toISOString(),
        ...(input.snapshot ? { capturedAt: new Date().toISOString() } : {}),
      });
    } catch (err) {
      this.lastSent = null; // resend the capture next time
      const text = message(err);
      await this.setStatus({
        problem,
        error: /unauthori[sz]ed/i.test(text)
          ? 'The server refused the sign-in: sign in again'
          : text,
      });
    }
  }

  private async capture(tab: Browser.tabs.Tab & { id: number }): Promise<BrowserSnapshotInput> {
    let screenshot = '';
    for (const quality of PAGE_SHARE.jpegQualities) {
      screenshot = await browser.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality });
      if (dataUrlBytes(screenshot) <= PAGE_SHARE.maxScreenshotBytes) break;
    }
    if (dataUrlBytes(screenshot) > PAGE_SHARE.maxScreenshotBytes) {
      throw new Error('the screenshot is too large even at low quality');
    }
    const [frame] = await browser.scripting.executeScript({
      target: { tabId: tab.id },
      func: extractPage,
    });
    const page = frame?.result ?? { text: '', viewportWidth: 0, viewportHeight: 0 };
    const { text, truncated } = cleanPageText(page.text);
    return {
      tabId: tab.id,
      url: tab.url ?? '',
      title: tab.title ?? '',
      screenshot,
      text,
      textTruncated: truncated,
      viewportWidth: Math.round(page.viewportWidth),
      viewportHeight: Math.round(page.viewportHeight),
    };
  }

  private ensureCommands(session: Session) {
    const key = `${session.serverUrl}|${session.accessToken}`;
    if (this.commands?.key === key) return;
    this.closeCommands();
    const client = createClient({
      url: graphqlWsUrl(session.serverUrl),
      connectionParams: { authorization: `Bearer ${session.accessToken}` },
      keepAlive: 15_000,
      retryAttempts: Number.POSITIVE_INFINITY,
      shouldRetry: () => true,
      on: {
        // A (re)connect may follow a server restart, which forgets the capture: send it again.
        connected: () => {
          this.lastSent = null;
          this.schedule(PAGE_SHARE.debounceMs);
        },
      },
    });
    client.subscribe<{ browserShareCommands: BrowserShareCommand }>(
      { query: BROWSER_SHARE_COMMANDS_SUBSCRIPTION },
      {
        next: ({ data }) => {
          if (data?.browserShareCommands) void this.onCommand(data.browserShareCommands);
        },
        error: (err: unknown) => {
          void this.setStatus({ error: `Command channel: ${message(err)}` });
        },
        complete: () => undefined,
      },
    );
    this.commands = { client, key };
  }

  private closeCommands() {
    if (!this.commands) return;
    void this.commands.client.dispose();
    this.commands = null;
  }

  /** The web app asked for something. Only acted on while sharing is on. */
  private async onCommand(command: BrowserShareCommand) {
    if (!this.running) return;
    if (command.type === 'pause') {
      await pageSharingItem.setValue(false); // background.ts stops us
      return;
    }
    if (command.type === 'share-tab' && typeof command.tabId === 'number') {
      // Shared from now on, even when the person goes back to the LuckyPlans tab.
      this.followTabId = command.tabId;
      try {
        const tab = await browser.tabs.update(command.tabId, { active: true });
        if (tab?.windowId !== undefined)
          await browser.windows.update(tab.windowId, { focused: true });
      } catch (err) {
        await this.setStatus({ error: `Could not switch to that tab: ${message(err)}` });
      }
      this.schedule(100);
    }
  }

  private async session(): Promise<Session | null> {
    return sessionFor(await serverUrlItem.getValue());
  }

  private async setStatus(patch: Partial<PageShareStatus>) {
    const current = (await pageShareStatusItem.getValue()) ?? {
      on: true,
      sharedTitle: null,
      sharedUrl: null,
      capturedAt: null,
      publishedAt: null,
      problem: null,
      error: null,
    };
    await pageShareStatusItem.setValue({ ...current, ...patch, on: this.running });
  }
}

function message(err: unknown): string {
  if (Array.isArray(err)) return (err[0] as { message?: string } | undefined)?.message ?? 'failed';
  if (err instanceof Error) return err.message;
  if (typeof err === 'object' && err && 'code' in err) {
    const { code, reason } = err as { code: number; reason?: string };
    return `connection closed (${String(code)}${reason ? `: ${reason}` : ''})`;
  }
  return String(err);
}
