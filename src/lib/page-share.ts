import type {
  BrowserShareCommand,
  BrowserSnapshotInput,
  BrowserTabInput,
  PublishBrowserShareInput,
  ServerLevel,
} from './api';
import { CONTROL_ACTIONS, type PageActionRequest } from './page-agent';

/**
 * Page sharing, the pure parts (no browser APIs here, so they are unit
 * tested). The controller in page-share-controller.ts wires them to Chrome.
 * Contract with be/fe: docs in SECURITY.md and be modules/browser-share.
 */
export const PAGE_SHARE = {
  /** How often the open tabs and the shared page are sent while sharing. */
  intervalMs: 5_000,
  /** Tab/window events are coalesced: captureVisibleTab allows ~2 calls a second. */
  debounceMs: 700,
  maxTextChars: 200_000,
  /** The server refuses larger screenshots (decoded bytes). */
  maxScreenshotBytes: 1_500_000,
  /** JPEG qualities tried in turn until the screenshot fits. */
  jpegQualities: [70, 50, 35] as const,
  /** After the server refused the sign-in, the same sign-in is tried again only this often. */
  refusedRetryMs: 5 * 60_000,
} as const;

/** A sign-in the server refused, and when it may be tried again. */
export interface RefusedSignIn {
  accessToken: string;
  until: number;
}

/** Whether a server's answer says the sign-in is not accepted. */
export const isSignInRefusal = (text: string): boolean => /unauthori[sz]ed/i.test(text);

/**
 * Whether nothing is sent for now: the server refused this very sign-in a
 * moment ago. A new sign-in, or the wait being over, sends again.
 */
export function heldAfterRefusal(
  refused: RefusedSignIn | null,
  accessToken: string,
  now: number,
): boolean {
  return refused !== null && refused.accessToken === accessToken && now < refused.until;
}

/** Minimal shape of chrome.tabs.Tab that we use. */
export interface TabLike {
  id?: number;
  windowId: number;
  title?: string;
  url?: string;
  pendingUrl?: string;
  active: boolean;
  favIconUrl?: string;
}

const RESTRICTED: { test: (url: URL) => boolean; why: string }[] = [
  {
    test: (u) =>
      [
        'chrome:',
        'chrome-extension:',
        'chrome-search:',
        'chrome-untrusted:',
        'devtools:',
        'edge:',
        'about:',
        'view-source:',
        'data:',
        'blob:',
        'javascript:',
      ].includes(u.protocol),
    why: 'Chrome does not let extensions read this kind of page',
  },
  {
    test: (u) =>
      u.hostname === 'chromewebstore.google.com' ||
      (u.hostname === 'chrome.google.com' && u.pathname.startsWith('/webstore')),
    why: 'Chrome does not let extensions read the Chrome Web Store',
  },
  {
    test: (u) => u.protocol === 'file:',
    why: 'Local files are not shared',
  },
];

/** Why this URL cannot be captured, or null when it can. */
export function restrictedReason(url: string | undefined): string | null {
  // Without the `tabs` permission Chrome hides the address of pages our host
  // access does not cover (chrome://, other extensions): those are restricted.
  if (!url) return 'Chrome does not let extensions read this kind of page';
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'This tab has no readable address';
  }
  return RESTRICTED.find((r) => r.test(parsed))?.why ?? null;
}

/** An address without its query and fragment: those may hold a token or what was searched for. */
export function withoutQuery(url: string): string {
  const at = url.search(/[?#]/);
  return at < 0 ? url : url.slice(0, at);
}

/**
 * Tabs as the server takes them: ones with an id, in window then tab order.
 * Only the shared tab's address goes whole; the others go without their
 * query and fragment.
 */
export function toTabInputs(tabs: TabLike[], sharedTabId: number | null = null): BrowserTabInput[] {
  return tabs
    .filter((t): t is TabLike & { id: number } => typeof t.id === 'number' && t.id >= 0)
    .map((t) => ({
      tabId: t.id,
      windowId: t.windowId,
      title: (t.title ?? '').slice(0, 500),
      url: (t.id === sharedTabId
        ? (t.url ?? t.pendingUrl ?? '')
        : withoutQuery(t.url ?? t.pendingUrl ?? '')
      ).slice(0, 2_000),
      active: t.active,
      favIconUrl:
        t.favIconUrl && /^https?:/.test(t.favIconUrl) ? t.favIconUrl.slice(0, 2_000) : null,
    }));
}

/** The tab to share: the active tab of the focused (or last focused) normal window. */
export function pickSharedTab<T extends TabLike>(
  tabs: T[],
  focusedWindowId: number | null | undefined,
): T | null {
  const inFocused = tabs.find((t) => t.active && t.windowId === focusedWindowId);
  return inFocused ?? tabs.find((t) => t.active) ?? null;
}

/**
 * LuckyPlans' own web app. Following it would share the Extension zone with
 * itself, so a switch to it keeps the tab shared before. (The web app can
 * still ask for it by name with share-tab.)
 */
export function isLuckyPlansApp(tab: TabLike): boolean {
  let url: URL;
  try {
    url = new URL(tab.url || tab.pendingUrl || '');
  } catch {
    return false;
  }
  if (url.hostname === 'luckyplans.xyz' || url.hostname.endsWith('.luckyplans.xyz')) return true;
  // A local or preview build of the web app: its title and the zone's path.
  // The title is "LuckyPlans"; the pattern also takes the earlier "LuckyPlan", which older builds still carry.
  return /^LuckyPlan/.test(tab.title ?? '') && /^\/extension(\/|$)/.test(url.pathname);
}

/**
 * The open tab a run's `tab` step switches to: an ordinary web page (never
 * LuckyPlans itself) whose address or title holds `match`, case ignored.
 * The shared tab when it matches (nothing to switch), else the one in view
 * in the focused window, else one in view, else the first. Null: none.
 */
export function findTab<T extends TabLike>(
  tabs: T[],
  match: string,
  sharedId: number | null,
  focusedWindowId: number | null | undefined,
): T | null {
  const words = match.trim().toLowerCase();
  if (!words) return null;
  const fits = tabs.filter((t) => {
    if (t.id === undefined || isLuckyPlansApp(t)) return false;
    const url = t.url || t.pendingUrl || '';
    if (!/^https?:\/\//i.test(url) || restrictedReason(url)) return false;
    return `${url} ${t.title ?? ''}`.toLowerCase().includes(words);
  });
  return (
    fits.find((t) => t.id === sharedId) ??
    fits.find((t) => t.active && t.windowId === focusedWindowId) ??
    fits.find((t) => t.active) ??
    fits[0] ??
    null
  );
}

/**
 * Which tab to share: the last tab the person switched to (or the web app
 * picked) that is not LuckyPlans itself. `follow` is the tab id to remember
 * for next time. `visible` is false when that tab is behind another one in its
 * window: Chrome only screenshots the visible tab, so it is not captured and
 * the server keeps its last capture.
 */
export function chooseSharedTab<T extends TabLike>(
  tabs: T[],
  focusedWindowId: number | null | undefined,
  follow: number | null,
): { shared: T | null; follow: number | null; visible: boolean } {
  const candidate = pickSharedTab(tabs, focusedWindowId);
  let next = follow;
  if (candidate?.id !== undefined && !isLuckyPlansApp(candidate)) next = candidate.id;
  const shared = tabs.find((t) => t.id !== undefined && t.id === next) ?? null;
  return { shared, follow: shared ? next : null, visible: Boolean(shared?.active) };
}

/** Page text: lines trimmed, runs of spaces and blank lines collapsed, cut at the limit. */
export function cleanPageText(
  raw: string,
  max: number = PAGE_SHARE.maxTextChars,
): { text: string; truncated: boolean } {
  const text = raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t\u00a0]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text.length > max
    ? { text: text.slice(0, max), truncated: true }
    : { text, truncated: false };
}

/** Bytes a base64 data URL decodes to (approximately exact: padding counted). */
export function dataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  const b64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.floor((b64.length * 3) / 4) - padding;
}

/** A fast fingerprint (FNV-1a, 32-bit) to tell whether a capture changed. */
export function fingerprint(...parts: string[]): string {
  let hash = 0x811c9dc5;
  for (const part of parts) {
    for (let i = 0; i < part.length; i++) {
      hash ^= part.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    hash ^= 0xff; // separator, so ("ab","c") != ("a","bc")
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

/**
 * The publish payload. The snapshot goes only when its fingerprint differs
 * from the one last sent (`lastSent`); returns the new fingerprint to keep.
 */
export function buildPublish({
  version,
  tabs,
  shared,
  problem,
  snapshot,
  lastSent,
  controlAllowed = false,
}: {
  controlAllowed?: boolean;
  version: string;
  tabs: BrowserTabInput[];
  shared: { tabId: number } | null;
  problem: string | null;
  snapshot: BrowserSnapshotInput | null;
  lastSent: string | null;
}): { input: PublishBrowserShareInput; sent: string | null } {
  const input: PublishBrowserShareInput = {
    sharing: true,
    extensionVersion: version,
    sharedTabId: shared?.tabId ?? null,
    problem,
    controlAllowed,
    tabs,
  };
  if (!snapshot) return { input, sent: lastSent };
  const print = fingerprint(
    String(snapshot.tabId),
    snapshot.url,
    snapshot.screenshot,
    snapshot.text,
    JSON.stringify(snapshot.elements ?? null),
    snapshot.highlightedRef ?? '',
    snapshot.pageId ?? '',
    `${String(snapshot.scrollX ?? 0)},${String(snapshot.scrollY ?? 0)}`,
  );
  if (print !== lastSent) input.snapshot = snapshot;
  return { input, sent: print };
}

/**
 * The publish as a server of that level takes it: one before page control
 * gets no control fields, one before page elements no elements either.
 */
export function forServer(
  input: PublishBrowserShareInput,
  level: ServerLevel,
): PublishBrowserShareInput {
  if (level === 'browsers') return input;
  const named = { ...input };
  delete named.browserId;
  delete named.browserLabel;
  if (level === 'control') return named;
  const out = { ...named };
  delete out.controlAllowed;
  if (!input.snapshot) return out;
  const snapshot = { ...input.snapshot };
  delete snapshot.pageId;
  delete snapshot.scrollX;
  delete snapshot.scrollY;
  if (level === 'legacy') {
    delete snapshot.elements;
    delete snapshot.elementsTruncated;
    delete snapshot.highlightedRef;
  } else if (snapshot.elements) {
    snapshot.elements = snapshot.elements
      .filter((e) => e.kind !== 'other')
      .map((e) => {
        const element = { ...e };
        delete element.disabled;
        return element;
      });
  }
  return { ...out, snapshot };
}

/** Command ids already acted on: a command arrives by push and by poll, and runs once. */
export class SeenCommands {
  private ids: string[];
  constructor(
    private readonly max = 100,
    initial: string[] = [],
  ) {
    this.ids = initial.slice(-max);
  }

  /** True the first time an id is seen. A command without an id (older server) always runs. */
  first(id: string | null | undefined): boolean {
    if (!id) return true;
    if (this.ids.includes(id)) return false;
    this.ids.push(id);
    if (this.ids.length > this.max) this.ids.shift();
    return true;
  }

  /** Ids seen before a worker restart (kept in storage.session) count too. */
  remember(ids: string[]) {
    this.ids = [...new Set([...ids, ...this.ids])].slice(-this.max);
  }

  list(): string[] {
    return [...this.ids];
  }
}

export const PAGE_CONTROL = {
  /** A command older than this is not run: it was meant for a page as it was then. */
  maxCommandAgeMs: 60_000,
  /** Clicks, typed texts, selections and key presses in any one minute. */
  maxActionsPerMinute: 20,
  logEntries: 20,
} as const;

/** True for commands that change the page (click, type, select, press). */
export function isControlCommand(type: string): boolean {
  return (CONTROL_ACTIONS as readonly string[]).includes(type);
}

/** False for a command made too long ago (by the server's clock; a skewed clock errs to "fresh"). */
export function isFreshCommand(
  command: Pick<BrowserShareCommand, 'issuedAt'>,
  now: number,
): boolean {
  const issued = Date.parse(command.issuedAt);
  return Number.isNaN(issued) || now - issued <= PAGE_CONTROL.maxCommandAgeMs;
}

/** What the page agent is asked to do for a command. `control`: the switch is on. */
export function actionRequest(command: BrowserShareCommand, control: boolean): PageActionRequest {
  return {
    action: command.type,
    control,
    pageId: command.pageId ?? null,
    ref: command.ref ?? null,
    x: command.x ?? null,
    y: command.y ?? null,
    targetText: command.targetText ?? null,
    scrollX: command.scrollX ?? null,
    scrollY: command.scrollY ?? null,
    value: command.value ?? null,
    expect: command.expect ?? null,
  };
}

/** At most `max` actions in any `windowMs`. */
export class ActionBudget {
  private times: number[] = [];
  constructor(
    private readonly max: number = PAGE_CONTROL.maxActionsPerMinute,
    private readonly windowMs = 60_000,
  ) {}

  /** Takes one action from the budget; false when it is spent. */
  take(now: number): boolean {
    this.times = this.times.filter((t) => now - t < this.windowMs);
    if (this.times.length >= this.max) return false;
    this.times.push(now);
    return true;
  }
}

/** The "stopped sharing" message: the server forgets the capture. */
export function stopPublish(
  version: string,
  identity: { browserId: string; browserLabel: string } | null = null,
): PublishBrowserShareInput {
  return {
    ...identity,
    sharing: false,
    extensionVersion: version,
    sharedTabId: null,
    problem: null,
    tabs: [],
  };
}
