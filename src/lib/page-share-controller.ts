import { createClient, type Client } from 'graphql-ws';
import { browser, type Browser } from 'wxt/browser';

import {
  appendBrowserRecordingEvents,
  browserControlLook,
  browserReplayPlan,
  nextBrowserAgentRunAction,
  reportBrowserAgentRun,
  stopBrowserAgentRun,
  browserShareCommandsSubscription,
  graphqlWsUrl,
  isRecordingClosed,
  isUnknownToServer,
  knows,
  pendingBrowserShareCommands,
  publishBrowserShare,
  browserReplayRepair,
  requestBrowserReplayRepair,
  reportBrowserReplay,
  reportBrowserShareCommand,
  SERVER_LEVELS,
  startBrowserRecording,
  stopBrowserRecording,
  type BrowserRecordingEventInput,
  type BrowserShareCommand,
  type BrowserSnapshotInput,
  type PublishBrowserShareInput,
  type ServerLevel,
} from './api';
import { browserId, browserIdentity } from './browser-identity';
import {
  callPageAgent,
  looksLikeSecret,
  type PageActionResult,
  type PageExtract,
  type PageReadResult,
  type ReplayStepResult,
} from './page-agent';
import {
  cleanTitle,
  fromPage,
  isFromSharedTab,
  isRecordedEvent,
  navigation,
  note,
  PAGE_RECORDING,
  RecordingQueue,
  type SenderLike,
} from './page-recording';
import { cleanLook, DEFAULT_LOOK, type LookRequest } from './page-look';
import { AGENT_RUN_COMMAND, type PageAgentRunState } from './page-agent-run';
import { runAgentRun } from './page-agent-run-runner';
import { cleanPlan, REPLAY_COMMAND, type PageReplayState, type ReplayPlan } from './page-replay';
import { runReplay, STOPPED_REMOTELY } from './page-replay-runner';
import {
  ActionBudget,
  actionRequest,
  buildPublish,
  chooseSharedTab,
  cleanPageText,
  dataUrlBytes,
  findTab,
  forServer,
  heldAfterRefusal,
  isControlCommand,
  isFreshCommand,
  isSignInRefusal,
  PAGE_CONTROL,
  PAGE_SHARE,
  restrictedReason,
  SeenCommands,
  stopPublish,
  toTabInputs,
  type RefusedSignIn,
} from './page-share';
import {
  ALL_SITES,
  pageControlItem,
  pageControlLogItem,
  pageRecordingItem,
  pageAgentRunItem,
  pageReplayItem,
  pageShareStatusItem,
  pageSharingItem,
  seenCommandsItem,
  type PageRecordingState,
  type PageShareStatus,
} from './page-share-state';
import { sessionFor, type Session } from './session';
import { serverUrlItem } from './settings';

/**
 * Page sharing in the background service worker. While the side panel's
 * switch is on it sends the open tabs and the shared page (screenshot +
 * text + the page's forms, fields, buttons and links) to the server every 5 s
 * and on tab/window changes, and takes the web app's and the page assistant's
 * commands: pushed over graphql-ws and, in case that channel is down, asked
 * for with every publish. Commands run one at a time, once each, and each is
 * answered, so the web app shows what came of it.
 *
 * Commands that only look (share a tab, pause, outline, scroll) run while
 * sharing is on. Commands that change the page (click, type, select, press)
 * run only while the side panel's "Allow page control" switch is on too, at
 * most 20 a minute, and each is written to the side panel's log. What may be
 * done to which element is the page agent's decision (page-agent.ts). The open WebSocket (keepAlive
 * pings every 15 s) keeps the worker alive while sharing (Chrome 116+);
 * if Chrome restarts the worker anyway, background.ts starts this again
 * from the stored switch.
 *
 * Recording (the side panel's "Record" button, only while sharing): the page
 * agent reports what the person does on the shared tab, this class adds the
 * addresses that tab opens and the person's notes, and sends them to the
 * server in order. Events are sent before the next capture is, so the server
 * can keep, with each event, the page as the person saw it. Only events from
 * the top frame of the shared tab are taken.
 *
 * Replay (the web app's "Replay" button on one of the person's own
 * recordings): the server sends a `replay` command naming a plan; this class
 * fetches it and runs it on the shared tab (page-replay-runner.ts), under
 * the "Allow page control" switch and its budget of actions a minute. It is
 * the only thing that sends the shared tab to an address. It stops when the
 * switch or sharing goes off, when another tab becomes the shared one, and
 * when the person presses Stop.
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
  /** The tab the last publish named as shared: where "highlight" acts. */
  private sharedTabId: number | null = null;
  private commands: { client: Client; key: string } | null = null;
  /** The server refused this sign-in: nothing is sent with it again for a while (page-share.ts). */
  private refused: RefusedSignIn | null = null;
  private readonly seen = new SeenCommands();
  private seenLoaded: Promise<void> | null = null;
  /** Commands run one after another: the page changes under each. */
  private queue: Promise<void> = Promise.resolve();
  private readonly budget = new ActionBudget();
  /** What this server knows; steps down when it refuses a newer field or operation. */
  private level: ServerLevel = 'browsers';
  private readonly version = browser.runtime.getManifest().version;
  /** Recorded events not sent yet (memory only: a worker restart loses the last moments). */
  private readonly recorded = new RecordingQueue();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private flushing: Promise<void> = Promise.resolve();
  /** The last tab and address recorded as opened: each is recorded once. */
  private lastLocation: string | null = null;
  /** The replay being run: one at a time. */
  private replaying: { id: string; tabId: number; stop: string | null; continued: boolean } | null =
    null;
  /** The run of a guided workflow being worked through: one at a time, and never beside a replay. */
  private agentRun: {
    id: string;
    tabId: number;
    stop: string | null;
    answer: 'yes' | 'no' | null;
  } | null = null;

  /** The tab wearing the frame that says it may be controlled (page-look.ts). */
  private framedTabId: number | null = null;
  private look = DEFAULT_LOOK;
  private lookReadAt = 0;
  /** An action was just done on request: the page shows "working" until then. */
  private workingUntil = 0;
  private looking: Promise<void> = Promise.resolve();

  start() {
    if (this.running) return;
    this.running = true;
    this.lastSent = null; // the first publish always carries the capture
    this.refused = null;
    this.followTabId = null;
    this.sharedTabId = null;
    this.level = 'browsers';
    void this.setStatus({ on: true, error: null });
    this.schedule(0);
    this.lookReadAt = 0;
    this.timer = setInterval(() => {
      this.schedule(0);
      void this.showLook();
    }, PAGE_SHARE.intervalMs);
  }

  async stop() {
    if (!this.running) return;
    // Recording never outlives sharing; it ends while the session still works.
    await this.stopRecording();
    this.stopReplay('Sharing was turned off');
    this.stopAgentRun('Sharing was turned off');
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    if (this.debounce) clearTimeout(this.debounce);
    this.timer = this.debounce = null;
    this.closeCommands();
    // Control never outlives sharing: it is turned on again by hand.
    await pageControlItem.setValue(false);
    await this.showLook();
    // A publish already on its way goes first: else it could reach the server after the stop and share again.
    for (let waited = 0; this.busy && waited < 10_000; waited += 100) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const session = await this.session();
    if (session) {
      // Tell the server once, so it forgets the capture.
      await publishBrowserShare(
        session.serverUrl,
        session.accessToken,
        forServer(stopPublish(this.version, await browserIdentity()), this.level),
      ).catch(() => undefined);
    }
    await pageShareStatusItem.setValue(null);
  }

  /** The "Allow page control" switch changed: the page shows it at once. */
  onControlChanged() {
    void this.showLook();
    this.onBrowserEvent();
  }

  /** The person pressed Stop on the page: whatever is being done ends, and nothing more is done until they allow it again. */
  async onStopPressed(sender: SenderLike) {
    if (!isFromSharedTab(sender, browser.runtime.id, this.sharedTabId)) return;
    const reason = 'Stopped on the page by the person at this browser';
    this.stopReplay(reason);
    this.stopAgentRun(reason);
    this.workingUntil = 0;
    await pageControlItem.setValue(false);
    await this.log('stop', {
      ok: true,
      message: 'You pressed Stop: page control is off',
      ref: null,
    });
  }

  /**
   * Puts the frame on the shared tab while it may be controlled, and takes it
   * off any other. Called on every change and every few seconds, since a page
   * that loads anew has none. Never in the way: a page that cannot be reached
   * has no frame and cannot be acted on either.
   */
  private showLook(): Promise<void> {
    this.looking = this.looking
      .then(async () => {
        const on = this.running && (await pageControlItem.getValue());
        const tabId = on ? this.sharedTabId : null;
        const off: LookRequest = { on: false, working: false, settings: this.look };
        if (this.framedTabId !== null && this.framedTabId !== tabId)
          await this.callAgent(this.framedTabId, 'look', off).catch(() => undefined);
        this.framedTabId = tabId;
        if (tabId === null) return;
        await this.readLook();
        const working =
          this.replaying !== null || this.agentRun !== null || Date.now() < this.workingUntil;
        const request: LookRequest = { on: true, working, settings: this.look };
        await this.callAgent(tabId, 'look', request, { immediately: true });
      })
      .catch(() => undefined);
    return this.looking;
  }

  /** The colour, pace and captions admins chose, read again every minute. An older server has none. */
  private async readLook() {
    if (Date.now() - this.lookReadAt < 60_000) return;
    this.lookReadAt = Date.now();
    const session = await this.session();
    if (!session || heldAfterRefusal(this.refused, session.accessToken, Date.now())) return;
    await browserControlLook(session.serverUrl, session.accessToken).then(
      (look) => {
        this.look = cleanLook(look);
      },
      () => undefined,
    );
  }

  /** A tab or window changed: capture soon (coalesced). */
  onBrowserEvent() {
    if (this.running) this.schedule(PAGE_SHARE.debounceMs);
  }

  /**
   * The shared tab is loading something or changed its address: while
   * recording, the address is recorded and the recorder is put in the new
   * document at once (the next capture may be seconds away).
   */
  onTabUpdated(
    tabId: number,
    change: { url?: string; status?: string },
    tab: { url?: string; title?: string },
  ) {
    if (!this.running || tabId !== this.sharedTabId) return;
    // A new document has no frame yet.
    if (change.url || change.status) void this.showLook();
    void (async () => {
      if (!(await pageRecordingItem.getValue())) return;
      if (change.url) this.recordLocation(tabId, tab);
      await this.callAgent(tabId, 'record', null, { immediately: true }).catch(() => undefined);
    })();
  }

  /** Sign-in or server changed: reconnect the command channel at the next tick. */
  onSessionChanged() {
    this.closeCommands();
    this.refused = null;
    this.lastSent = null;
    this.level = 'browsers';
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

  /** Captures and publishes the shared tab now, whatever was sent last. */
  private async publishNow() {
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = null;
    for (let waited = 0; this.busy && waited < 10_000; waited += 100) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    this.lastSent = null;
    await this.tick();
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
    // Refused a moment ago: the same sign-in is not sent again until the person signs in anew.
    if (heldAfterRefusal(this.refused, session.accessToken, Date.now())) return;
    const identity = await browserIdentity();
    this.ensureCommands(session, identity.browserId);

    const allSites = await browser.permissions.contains(ALL_SITES);
    const focused = await browser.windows
      .getLastFocused({ windowTypes: ['normal'] })
      .catch(() => null);
    const tabs = await browser.tabs.query({ windowType: 'normal' });
    const choice = chooseSharedTab(tabs, focused?.id, this.followTabId);
    this.followTabId = choice.follow;
    const shared = choice.shared;
    this.sharedTabId = shared?.id ?? null;
    if (this.framedTabId !== this.sharedTabId) void this.showLook();

    const sharedId = shared?.id;
    let problem = !allSites
      ? 'Allow access to all sites to share pages (turn the switch off and on)'
      : sharedId === undefined
        ? 'Switch to the tab you want to share, or pick one in the LuckyPlans Extension zone'
        : restrictedReason(shared?.url || shared?.pendingUrl);
    if (shared && sharedId !== undefined && (await pageRecordingItem.getValue())) {
      // Recorded from here: where the person is (also after switching to another tab).
      this.recordLocation(sharedId, shared);
    }
    // What the person did so far reaches the server before the page as it is now.
    await this.flushRecorded();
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
      controlAllowed: await pageControlItem.getValue(),
      version: this.version,
      tabs: toTabInputs(tabs, shared?.id ?? null),
      shared: shared?.id !== undefined ? { tabId: shared.id } : null,
      problem,
      snapshot,
      lastSent: this.lastSent,
    });
    // Sharing was turned off while the page was captured: nothing more is sent.
    if (!this.running) return;
    try {
      await this.send(session, { ...identity, ...input });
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
      const refusal = isSignInRefusal(text);
      if (refusal) {
        // Asking again every few seconds changes nothing: wait for a new sign-in.
        this.refused = {
          accessToken: session.accessToken,
          until: Date.now() + PAGE_SHARE.refusedRetryMs,
        };
        this.closeCommands();
      }
      await this.setStatus({
        problem,
        error: refusal ? 'The server refused the sign-in: sign in again' : text,
      });
      return;
    }
    await this.pollCommands(session, identity.browserId);
  }

  /** Publishes; an older server gets the capture as it knows it from then on. */
  private async send(session: Session, input: PublishBrowserShareInput) {
    for (;;) {
      try {
        await publishBrowserShare(
          session.serverUrl,
          session.accessToken,
          forServer(input, this.level),
        );
        return;
      } catch (err) {
        if (!isUnknownToServer(message(err)) || !this.stepDown()) throw err;
      }
    }
  }

  /** The next older server level; false when there is none. */
  private stepDown(): boolean {
    const next = SERVER_LEVELS[SERVER_LEVELS.indexOf(this.level) + 1];
    if (!next) return false;
    this.level = next;
    return true;
  }

  /** Commands the push channel did not deliver. Best effort: the next publish asks again. */
  private async pollCommands(session: Session, browserId: string) {
    if (this.level === 'legacy') return;
    try {
      const pending = await pendingBrowserShareCommands(
        session.serverUrl,
        session.accessToken,
        this.level,
        fetch,
        browserId,
      );
      for (const command of pending) this.onCommand(command);
    } catch (err) {
      if (isUnknownToServer(message(err))) this.stepDown();
    }
  }

  /**
   * Puts the page agent in the tab (idempotent) and calls it. Every call
   * tells the agent whether the person is recording (`recording` overrides
   * what the stored state says). `immediately`: do not wait for the document
   * to finish loading.
   */
  private async callAgent<T>(
    tabId: number,
    method: 'extract' | 'act' | 'record' | 'replay' | 'read' | 'look',
    argument: unknown,
    { immediately = false, recording }: { immediately?: boolean; recording?: boolean } = {},
  ) {
    const record = recording ?? (this.running && Boolean(await pageRecordingItem.getValue()));
    await browser.scripting.executeScript({
      target: { tabId },
      files: ['/page-agent.js'],
      injectImmediately: immediately,
    });
    const [frame] = await browser.scripting.executeScript({
      target: { tabId },
      func: callPageAgent,
      args: [method, argument ?? null, record],
      injectImmediately: immediately,
    });
    const result: unknown = frame?.result;
    return (result ?? null) as T | null;
  }

  private async photograph(windowId: number): Promise<string> {
    for (const quality of PAGE_SHARE.jpegQualities) {
      const screenshot = await browser.tabs.captureVisibleTab(windowId, {
        format: 'jpeg',
        quality,
      });
      if (dataUrlBytes(screenshot) <= PAGE_SHARE.maxScreenshotBytes) return screenshot;
    }
    throw new Error('the screenshot is too large even at low quality');
  }

  private async capture(tab: Browser.tabs.Tab & { id: number }): Promise<BrowserSnapshotInput> {
    // The frame stays, but still and without its Stop button, so it hides nothing and an unchanged page is sent once.
    const framed = this.framedTabId === tab.id;
    const hold = (on: boolean) =>
      framed
        ? this.callAgent(tab.id, 'look', { hold: on }).catch(() => undefined)
        : Promise.resolve();
    await hold(true);
    let screenshot: string;
    try {
      screenshot = await this.photograph(tab.windowId);
    } finally {
      await hold(false);
    }
    const page = await this.callAgent<PageExtract>(tab.id, 'extract', null);
    if (!page) throw new Error('the page did not answer');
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
      elements: page.elements,
      elementsTruncated: page.elementsTruncated,
      highlightedRef: page.highlightedRef,
      pageId: page.pageId,
      scrollX: page.scrollX,
      scrollY: page.scrollY,
    };
  }

  private ensureCommands(session: Session, browserId: string) {
    const key = `${session.serverUrl}|${session.accessToken}|${browserId}`;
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
    const listen = (level: ServerLevel) => {
      client.subscribe<{ browserShareCommands: BrowserShareCommand }>(
        {
          query: browserShareCommandsSubscription(level),
          // Only this browser's commands: another browser of the same person hears its own.
          variables: level === 'browsers' ? { browserId } : {},
        },
        {
          next: ({ data }) => {
            if (data?.browserShareCommands) this.onCommand(data.browserShareCommands);
          },
          error: (err: unknown) => {
            // An older server: listen for what it knows.
            const older = SERVER_LEVELS[SERVER_LEVELS.indexOf(level) + 1];
            if (older && isUnknownToServer(message(err))) listen(older);
            else void this.setStatus({ error: `Command channel: ${message(err)}` });
          },
          complete: () => undefined,
        },
      );
    };
    listen(this.level);
    this.commands = { client, key };
  }

  private closeCommands() {
    if (!this.commands) return;
    void this.commands.client.dispose();
    this.commands = null;
  }

  /** The web app or the page assistant asked for something: queued, so commands run one at a time. */
  private onCommand(command: BrowserShareCommand) {
    this.queue = this.queue.then(() => this.handle(command)).catch(() => undefined);
  }

  /** Runs a command once, while sharing is on, and answers it so they see the result. */
  private async handle(command: BrowserShareCommand) {
    if (!this.running) return;
    // Ids outlive a worker restart: a click must never run twice.
    this.seenLoaded ??= seenCommandsItem.getValue().then((ids) => {
      this.seen.remember(ids);
    });
    await this.seenLoaded;
    if (!this.seen.first(command.id)) return;
    if (command.id) await seenCommandsItem.setValue(this.seen.list());

    let result: PageActionResult;
    try {
      result = await this.run(command);
    } catch (err) {
      result = { ok: false, message: message(err), ref: null };
    }
    if (!result.ok && result.message) await this.setStatus({ error: result.message });
    if (
      isControlCommand(command.type) ||
      command.type === REPLAY_COMMAND ||
      command.type === AGENT_RUN_COMMAND
    )
      await this.log(command.type, result);
    if (command.id) {
      const session = await this.session();
      if (session)
        await reportBrowserShareCommand(session.serverUrl, session.accessToken, {
          id: command.id,
          ok: result.ok,
          message: result.message,
          ...(knows(this.level, 'control') ? { ref: result.ref } : {}),
        }).catch(() => undefined);
    }
    // Pause last: the answer above still goes out while the switch is on.
    if (command.type === 'pause') await pageSharingItem.setValue(false); // background.ts stops us
  }

  private async run(command: BrowserShareCommand): Promise<PageActionResult> {
    const done = (ok: boolean, text: string | null): PageActionResult => ({
      ok,
      message: text,
      ref: null,
    });
    switch (command.type) {
      case 'pause':
        return done(true, null);
      case 'share-tab': {
        if (typeof command.tabId !== 'number') return done(false, 'No tab was named');
        // Shared from now on, even when the person goes back to the LuckyPlans tab.
        this.followTabId = command.tabId;
        try {
          const tab = await browser.tabs.update(command.tabId, { active: true });
          if (tab?.windowId !== undefined)
            await browser.windows.update(tab.windowId, { focused: true });
        } catch (err) {
          return done(false, `Could not switch to that tab: ${message(err)}`);
        } finally {
          this.schedule(100);
        }
        return done(true, null);
      }
      case 'highlight':
      case 'clear-highlight':
      case 'scroll':
      case 'click':
      case 'type':
      case 'select':
      case 'press': {
        const control = isControlCommand(command.type);
        if (!isFreshCommand(command, Date.now()))
          return done(false, 'That request is too old to run now: ask again');
        const allowed = await pageControlItem.getValue();
        if (control && !allowed)
          return done(
            false,
            'Page control is off: the person at this browser turns on "Allow page control" in the extension',
          );
        if (control && !this.budget.take(Date.now()))
          return done(
            false,
            `More than ${String(PAGE_CONTROL.maxActionsPerMinute)} actions in a minute: wait a moment`,
          );
        if (this.sharedTabId === null) return done(false, 'No tab is shared right now');
        if (control) {
          this.workingUntil = Date.now() + 15_000;
          await this.showLook();
        }
        try {
          const result = await this.callAgent<PageActionResult>(
            this.sharedTabId,
            'act',
            actionRequest(command, allowed),
          );
          return result ?? done(false, 'The page did not answer');
        } catch (err) {
          return done(false, `Could not reach the page: ${message(err)}`);
        } finally {
          if (control) {
            // A moment longer, so one action after another does not flicker.
            this.workingUntil = (await pageControlItem.getValue()) ? Date.now() + 3_000 : 0;
            setTimeout(() => void this.showLook(), 3_100);
          }
          // The page changed: capture it for the shared view (a click may load something first).
          this.schedule(control ? 600 : 150);
        }
      }
      case REPLAY_COMMAND: {
        if (!isFreshCommand(command, Date.now()))
          return done(false, 'That request is too old to run now: ask again');
        try {
          const plan = await this.prepareReplay(command.value);
          // Runs on its own: the answer to the command is that it began.
          void this.replay(plan);
          return done(true, `Replaying “${plan.title}”: ${String(plan.steps.length)} steps`);
        } catch (err) {
          return done(false, message(err));
        }
      }
      case AGENT_RUN_COMMAND: {
        if (!isFreshCommand(command, Date.now()))
          return done(false, 'That request is too old to run now: ask again');
        try {
          const id = await this.prepareAgentRun(command.value);
          // Runs on its own: the answer to the command is that it began.
          void this.runAgent(id);
          return done(true, 'The agent began its run: each step is shown on the page');
        } catch (err) {
          return done(false, message(err));
        }
      }
      default:
        return done(false, `This extension does not know "${command.type}": update it`);
    }
  }

  /** What was done on request, for the person at this browser (side panel). Never the typed text. */
  private async log(type: string, result: PageActionResult) {
    const status = await pageShareStatusItem.getValue();
    const entries = await pageControlLogItem.getValue();
    await pageControlLogItem.setValue(
      [
        {
          at: new Date().toISOString(),
          type,
          ok: result.ok,
          message: result.message ?? (result.ok ? 'Done' : 'Failed'),
          url: status?.sharedUrl ?? null,
        },
        ...entries,
      ].slice(0, PAGE_CONTROL.logEntries),
    );
  }

  // ── Replay ────────────────────────────────────────────────────────────────

  /** Fetches and checks the plan of a replay the server asked for. Throws with a message fit to show. */
  private async prepareReplay(id: string | null | undefined): Promise<ReplayPlan> {
    if (!id) throw new Error('No replay was named');
    if (this.replaying) throw new Error('A replay is already running here: stop it first');
    if (this.agentRun) throw new Error('An agent is running here: stop it first');
    if (!(await pageControlItem.getValue()))
      throw new Error(
        'Page control is off: the person at this browser turns on "Allow page control" in the extension',
      );
    if (await pageRecordingItem.getValue())
      throw new Error('This browser is recording: stop the recording before replaying one');
    if (this.sharedTabId === null) throw new Error('No tab is shared right now');
    const session = await this.session();
    if (!session) throw new Error('Sign in first');
    const plan = cleanPlan(await browserReplayPlan(session.serverUrl, session.accessToken, id));
    if (typeof plan === 'string') throw new Error(plan);
    return plan;
  }

  /** Runs a plan on the tab that is shared now, to its end or its first failed check. */
  private async replay(plan: ReplayPlan) {
    const tabId = this.sharedTabId;
    if (tabId === null || this.replaying) return;
    const run = { id: plan.id, tabId, stop: null as string | null, continued: false };
    this.replaying = run;
    void this.showLook();
    const state: PageReplayState = {
      id: plan.id,
      title: plan.title,
      total: plan.steps.length,
      index: 0,
      summary: null,
      waitingForYou: false,
      ask: null,
      status: 'running',
      message: null,
      startedAt: new Date().toISOString(),
      endedAt: null,
    };
    await pageReplayItem.setValue(state);
    const patch = async (change: Partial<PageReplayState>) => {
      Object.assign(state, change);
      await pageReplayItem.setValue({ ...state });
    };
    const outcome = await runReplay(plan, {
      now: () => Date.now(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      halted: async () => {
        if (run.stop) return run.stop;
        if (!this.running) return 'Sharing was turned off';
        if (!(await pageControlItem.getValue())) return '"Allow page control" was turned off';
        if (this.sharedTabId !== tabId) return 'Another tab became the shared one';
        return null;
      },
      takeAction: () => this.budget.take(Date.now()),
      open: async (url) => {
        await browser.tabs.update(tabId, { url });
      },
      location: async () => {
        const tab = await browser.tabs.get(tabId).catch(() => null);
        return tab ? { url: tab.url ?? null, loading: tab.status !== 'complete' } : null;
      },
      step: async (request) => {
        const result = await this.callAgent<ReplayStepResult>(tabId, 'replay', {
          ...request,
          control: await pageControlItem.getValue(),
        });
        // The page changed: show it in the shared view.
        if (!request.probe && request.kind !== 'manual') this.schedule(600);
        return result;
      },
      report: async (index, stepState, text) => {
        for (let attempt = 0; ; attempt++) {
          const session = await this.session();
          if (!session) throw new Error('signed out');
          try {
            return await reportBrowserReplay(session.serverUrl, session.accessToken, {
              id: plan.id,
              index,
              state: stepState,
              message: text,
            });
          } catch (err) {
            if (attempt >= 2) throw err;
            await new Promise((resolve) => setTimeout(resolve, 1_000));
          }
        }
      },
      progress: (change) => {
        // A question is answered by a Continue pressed after it was put.
        if (change.ask) run.continued = false;
        return patch(change);
      },
      continued: () => {
        const yes = run.continued;
        run.continued = false;
        return yes;
      },
      requestRepair: async (index, text) => {
        // The analyst reads the page as the server has it: send it as it is now.
        await this.publishNow();
        const session = await this.session();
        if (!session) throw new Error('signed out');
        return requestBrowserReplayRepair(session.serverUrl, session.accessToken, {
          id: plan.id,
          index,
          message: text,
        });
      },
      repairAnswer: async (index) => {
        const session = await this.session();
        if (!session) throw new Error('signed out');
        return browserReplayRepair(session.serverUrl, session.accessToken, plan.id, index);
      },
    });
    this.replaying = null;
    void this.showLook();
    await patch({
      status: outcome.status,
      message: outcome.message,
      index: outcome.index,
      waitingForYou: false,
      ask: null,
      endedAt: new Date().toISOString(),
    });
    await this.log(REPLAY_COMMAND, {
      ok: outcome.status === 'done',
      message:
        outcome.status === 'done'
          ? `Replay of “${plan.title}” finished: ${String(plan.steps.length)} steps`
          : `Replay of “${plan.title}” ${outcome.status} at step ${String(outcome.index + 1)}${outcome.message ? `: ${outcome.message}` : ''}`,
      ref: null,
    });
    this.schedule(300);
  }

  /** Stops the replay before its next step. False when none is running. */
  stopReplay(reason = 'Stopped in the extension'): boolean {
    if (!this.replaying) return false;
    this.replaying.stop ??= reason;
    return true;
  }

  /** The person did their part of the step the replay waits at. */
  continueReplay(): boolean {
    if (!this.replaying) return false;
    this.replaying.continued = true;
    return true;
  }

  // ── Runs of guided workflows ──────────────────────────────────────────────

  /** Checks that a run the server asked for can begin here. Throws with a message fit to show. */
  private async prepareAgentRun(id: string | null | undefined): Promise<string> {
    if (!id) throw new Error('No run was named');
    if (this.agentRun) throw new Error('An agent is already running here: stop it first');
    if (this.replaying) throw new Error('A replay is running here: stop it first');
    if (!(await pageControlItem.getValue()))
      throw new Error(
        'Page control is off: the person at this browser turns on "Allow page control" in the extension',
      );
    if (await pageRecordingItem.getValue())
      throw new Error('This browser is recording: stop the recording before running an agent');
    if (this.sharedTabId === null) throw new Error('No tab is shared right now');
    if (!(await this.session())) throw new Error('Sign in first');
    return id;
  }

  /** Works through a run on the tab that is shared now, one action at a time, until the server says it is over. */
  private async runAgent(id: string) {
    const first = this.sharedTabId;
    if (first === null || this.agentRun || this.replaying) return;
    /** The tab the run works in: a `tab` step moves it. */
    let tabId: number = first;
    const run = { id, tabId, stop: null as string | null, answer: null as 'yes' | 'no' | null };
    this.agentRun = run;
    void this.showLook();
    const state: PageAgentRunState = {
      id,
      steps: 0,
      title: null,
      purpose: null,
      doing: 'thinking',
      restUntil: null,
      waitingForYou: false,
      ask: null,
      canDecline: false,
      status: 'running',
      message: null,
      startedAt: new Date().toISOString(),
      endedAt: null,
    };
    await pageAgentRunItem.setValue(state);
    const patch = async (change: Partial<PageAgentRunState>) => {
      Object.assign(state, change);
      await pageAgentRunItem.setValue({ ...state });
    };
    const session = async () => {
      const now = await this.session();
      if (!now) throw new Error('signed out');
      return now;
    };
    const outcome = await runAgentRun({
      now: () => Date.now(),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      random: () => Math.random(),
      halted: async () => {
        if (run.stop) return run.stop;
        if (!this.running) return 'Sharing was turned off';
        if (!(await pageControlItem.getValue())) return '"Allow page control" was turned off';
        if (this.sharedTabId !== tabId) return 'Another tab became the shared one';
        return null;
      },
      takeAction: () => this.budget.take(Date.now()),
      open: async (url) => {
        await browser.tabs.update(tabId, { url });
      },
      location: async () => {
        const tab = await browser.tabs.get(tabId).catch(() => null);
        return tab ? { url: tab.url ?? null, loading: tab.status !== 'complete' } : null;
      },
      step: async (request) => {
        const result = await this.callAgent<ReplayStepResult>(tabId, 'replay', {
          ...request,
          control: await pageControlItem.getValue(),
        });
        // The page changed: show it in the shared view.
        if (!request.probe) this.schedule(600);
        return result;
      },
      switchTab: async (match) => {
        const focused = await browser.windows
          .getLastFocused({ windowTypes: ['normal'] })
          .catch(() => null);
        const tabs = await browser.tabs.query({ windowType: 'normal' });
        const found = findTab(tabs, match, tabId, focused?.id);
        if (found?.id === undefined) return null;
        if (found.id !== tabId || !found.active) {
          const tab = await browser.tabs.update(found.id, { active: true });
          if (tab?.windowId !== undefined)
            await browser.windows.update(tab.windowId, { focused: true });
        }
        // The run works there from now on, and it is the tab shared (as share-tab does).
        tabId = found.id;
        run.tabId = found.id;
        this.followTabId = found.id;
        this.sharedTabId = found.id;
        void this.showLook();
        this.schedule(100);
        return { url: found.url ?? null, title: found.title ?? null };
      },
      read: (request) => this.callAgent<PageReadResult>(tabId, 'read', request),
      publish: () => this.publishNow(),
      next: async () => {
        const { serverUrl, accessToken } = await session();
        return nextBrowserAgentRunAction(serverUrl, accessToken, id);
      },
      report: async (input) => {
        for (let attempt = 0; ; attempt++) {
          const { serverUrl, accessToken } = await session();
          try {
            return await reportBrowserAgentRun(serverUrl, accessToken, { id, ...input });
          } catch (err) {
            if (attempt >= 2) throw err;
            await new Promise((resolve) => setTimeout(resolve, 1_000));
          }
        }
      },
      progress: patch,
      answered: () => {
        const said = run.answer;
        run.answer = null;
        return said;
      },
    });
    this.agentRun = null;
    void this.showLook();
    if (outcome.status === 'stopped' && outcome.message !== STOPPED_REMOTELY) {
      // Stopped here: the server is told, so the run does not wait there for this extension.
      await session()
        .then(({ serverUrl, accessToken }) => stopBrowserAgentRun(serverUrl, accessToken, id))
        .catch(() => undefined);
    }
    await patch({
      status: outcome.status,
      message: outcome.message,
      waitingForYou: false,
      ask: null,
      canDecline: false,
      restUntil: null,
      endedAt: new Date().toISOString(),
    });
    await this.log(AGENT_RUN_COMMAND, {
      ok: outcome.status === 'done',
      message: `The agent’s run ${outcome.status === 'done' ? 'finished' : outcome.status} after ${String(outcome.steps)} steps${outcome.message ? `: ${outcome.message}` : ''}`,
      ref: null,
    });
    this.schedule(300);
  }

  /** Stops the run before its next action. False when none is going on. */
  stopAgentRun(reason = 'Stopped in the extension'): boolean {
    if (!this.agentRun) return false;
    this.agentRun.stop ??= reason;
    return true;
  }

  /** What the person said to the step the run waits at. */
  answerAgentRun(answer: 'yes' | 'no'): boolean {
    if (!this.agentRun) return false;
    this.agentRun.answer = answer;
    return true;
  }

  // ── Recording ─────────────────────────────────────────────────────────────

  /** Starts a recording of what the person does on the shared tab. Throws with a message fit to show. */
  async startRecording(title: string) {
    if (!this.running) throw new Error('Turn on "Share pages" first');
    const session = await this.session();
    if (!session) throw new Error('Sign in first');
    await this.stopRecording();
    let started;
    try {
      started = await startBrowserRecording(session.serverUrl, session.accessToken, {
        title: cleanTitle(title) || null,
        extensionVersion: this.version,
        // Frames come from this browser's share; an older server does not know the field.
        ...(this.level === 'browsers' ? { browserId: await browserId() } : {}),
      });
    } catch (err) {
      const text = message(err);
      throw new Error(
        isUnknownToServer(text) ? 'This server cannot record yet: it needs an update' : text,
        { cause: err },
      );
    }
    this.recorded.clear();
    this.lastLocation = null;
    await pageRecordingItem.setValue({
      id: started.id,
      title: started.title,
      startedAt: started.startedAt,
      sent: 0,
      waiting: 0,
      error: null,
    });
    const tabId = this.sharedTabId;
    if (tabId !== null) {
      const tab = await browser.tabs.get(tabId).catch(() => null);
      if (tab) this.recordLocation(tabId, tab);
      await this.callAgent(tabId, 'record', null, { immediately: true }).catch(() => undefined);
    }
  }

  /** Ends the recording: what is still waiting is sent, then the server closes it. */
  async stopRecording() {
    const state = await pageRecordingItem.getValue();
    if (!state) return;
    if (this.sharedTabId !== null) {
      // Turning the recorder off makes it report text typed and not yet reported.
      await this.callAgent(this.sharedTabId, 'record', null, {
        immediately: true,
        recording: false,
      }).catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    await this.flushRecorded();
    const session = await this.session();
    if (session)
      await stopBrowserRecording(session.serverUrl, session.accessToken, state.id).catch(
        () => undefined,
      );
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.recorded.clear();
    this.lastLocation = null;
    await pageRecordingItem.setValue(null);
  }

  /** A note the person writes about what they are doing. Throws with a message fit to show. */
  async addRecordingNote(text: string) {
    if (!(await pageRecordingItem.getValue())) throw new Error('Start recording first');
    // Where the shared tab is now: the status is as old as the last publish.
    const tab =
      this.sharedTabId === null ? null : await browser.tabs.get(this.sharedTabId).catch(() => null);
    const status = await pageShareStatusItem.getValue();
    const event = note(
      text,
      { url: tab?.url ?? status?.sharedUrl, title: tab?.title ?? status?.sharedTitle },
      new Date(),
    );
    if (!event) throw new Error('Write the note first');
    if (looksLikeSecret(event.value ?? ''))
      throw new Error('That looks like a key or a recovery phrase: it is not kept');
    await this.enqueue(event);
  }

  /**
   * The page agent reports something the person did. Answers false when this
   * tab is not being recorded, which turns that page's recorder off.
   */
  async onRecorded(event: unknown, sender: SenderLike): Promise<boolean> {
    if (!this.running || !(await pageRecordingItem.getValue())) return false;
    // A worker that just restarted does not know the shared tab yet: nothing is taken, the page keeps listening.
    if (this.sharedTabId === null) return true;
    if (!isFromSharedTab(sender, browser.runtime.id, this.sharedTabId)) return false;
    if (!isRecordedEvent(event)) return true;
    await this.enqueue(fromPage(event, sender.tab ?? {}));
    // The page probably changed: capture it soon (the events are sent first).
    this.schedule(600);
    return true;
  }

  /** The shared tab is at this address: recorded once per tab and address. */
  private recordLocation(
    tabId: number,
    tab: { url?: string; pendingUrl?: string; title?: string },
  ) {
    const url = tab.url || tab.pendingUrl;
    const location = `${String(tabId)}|${url ?? ''}`;
    if (location === this.lastLocation) return;
    const event = navigation({ url, title: tab.title }, new Date());
    if (!event) return;
    this.lastLocation = location;
    void this.enqueue(event);
  }

  private async enqueue(event: BrowserRecordingEventInput) {
    this.recorded.push(event);
    await this.patchRecording({ waiting: this.recorded.size });
    this.scheduleFlush(PAGE_RECORDING.flushMs);
  }

  private scheduleFlush(delayMs: number) {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flushRecorded();
    }, delayMs);
  }

  /** Sends what is waiting, one batch after another; flushes never overlap. */
  private flushRecorded(): Promise<void> {
    this.flushing = this.flushing.then(() => this.sendRecorded()).catch(() => undefined);
    return this.flushing;
  }

  private async sendRecorded() {
    for (;;) {
      const state = await pageRecordingItem.getValue();
      const batch = this.recorded.batch();
      if (!state || !batch.length) return;
      const session = await this.session();
      if (!session) {
        await this.patchRecording({ error: 'Sign in to keep recording' });
        return;
      }
      try {
        await appendBrowserRecordingEvents(session.serverUrl, session.accessToken, {
          recordingId: state.id,
          events: batch,
        });
      } catch (err) {
        const text = message(err);
        if (isRecordingClosed(text)) {
          // The server will take no more for this recording: it ends here too.
          this.recorded.clear();
          await pageRecordingItem.setValue(null);
          await this.setStatus({ error: `Recording stopped: ${text}` });
          return;
        }
        await this.patchRecording({ error: `Not sent yet: ${text}` });
        this.scheduleFlush(PAGE_RECORDING.retryMs);
        return;
      }
      this.recorded.done(batch);
      await this.patchRecording({
        sent: state.sent + batch.length,
        waiting: this.recorded.size,
        error: null,
      });
    }
  }

  private async patchRecording(patch: Partial<PageRecordingState>) {
    const state = await pageRecordingItem.getValue();
    if (state) await pageRecordingItem.setValue({ ...state, ...patch });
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
