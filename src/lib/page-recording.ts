import type { BrowserRecordingEventInput } from './api';
import { RECORDED_KINDS, type RecordedEvent } from './page-agent';

/**
 * Recording, the pure parts (no browser APIs here, so they are unit tested).
 * The controller in page-share-controller.ts wires them to Chrome.
 *
 * While the side panel's "Record" is on, the page agent reports what the
 * person does on the shared page (page-agent.ts, `record`); the background
 * adds the addresses the shared tab opens and the notes the person writes,
 * and sends them to the server in order, a few at a time.
 */
export const PAGE_RECORDING = {
  /** Events wait this long for company before they are sent. */
  flushMs: 300,
  /** Events one call carries (the server takes at most 100). */
  maxBatch: 50,
  /** Events kept while the server cannot be reached; older ones are dropped first. */
  maxQueued: 500,
  /** After a failed send, the next try waits this long. */
  retryMs: 3_000,
  maxTitleChars: 200,
  maxNoteChars: 2_000,
} as const;

/** The message the page agent's script sends the background for each recorded event. */
export const RECORDED_MESSAGE = 'luckyplans:recorded';
/** The person pressed Stop on the controlled page. */
export const STOP_MESSAGE = 'luckyplans:stop';
export interface RecordedMessage {
  type: typeof RECORDED_MESSAGE;
  event: RecordedEvent;
}

export function isRecordedMessage(message: unknown): message is RecordedMessage {
  if (typeof message !== 'object' || message === null) return false;
  const { type, event } = message as { type?: unknown; event?: unknown };
  return type === RECORDED_MESSAGE && typeof event === 'object' && event !== null;
}

/** Who sent a message, as chrome.runtime.MessageSender tells it. */
export interface SenderLike {
  id?: string;
  frameId?: number;
  tab?: { id?: number; url?: string; title?: string };
}

/**
 * True when a recorded event comes from where it must: this extension's own
 * page agent, in the top frame of the tab being shared.
 */
export function isFromSharedTab(
  sender: SenderLike,
  extensionId: string,
  sharedTabId: number | null,
): boolean {
  return (
    sender.id === extensionId &&
    sender.frameId === 0 &&
    typeof sender.tab?.id === 'number' &&
    sender.tab.id === sharedTabId
  );
}

/** An id for one event: the server stores an event sent twice once. */
export function eventKey(): string {
  return [...crypto.getRandomValues(new Uint8Array(10))]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

/** A page agent's event, as far as the background needs to trust its shape (the server checks the rest). */
export function isRecordedEvent(event: unknown): event is RecordedEvent {
  if (typeof event !== 'object' || event === null) return false;
  const { kind, at, target } = event as { kind?: unknown; at?: unknown; target?: unknown };
  return (
    (RECORDED_KINDS as readonly unknown[]).includes(kind) &&
    typeof at === 'string' &&
    typeof target === 'object' &&
    target !== null
  );
}

const cut = (value: string | null | undefined, max: number) => (value ?? '').slice(0, max);

/** A page agent's event as the server takes it, with the page it happened on. */
export function fromPage(
  event: RecordedEvent,
  page: { url?: string; title?: string },
  key: string = eventKey(),
): BrowserRecordingEventInput {
  return {
    key,
    kind: event.kind,
    at: event.at,
    url: cut(page.url, 2_000),
    title: cut(page.title, 300),
    pageId: event.pageId,
    target: event.target,
    value: event.value,
    redacted: event.redacted,
  };
}

/** The shared tab opened an address (a link, the address bar, another tab picked). */
export function navigation(
  page: { url?: string; title?: string },
  at: Date,
  key: string = eventKey(),
): BrowserRecordingEventInput | null {
  const url = cut(page.url, 2_000);
  if (!/^https?:/.test(url)) return null;
  return {
    key,
    kind: 'navigate',
    at: at.toISOString(),
    url,
    title: cut(page.title, 300),
    value: url,
  };
}

/** Something the person wrote about what they are doing. */
export function note(
  text: string,
  page: { url?: string | null; title?: string | null },
  at: Date,
  key: string = eventKey(),
): BrowserRecordingEventInput | null {
  const value = text
    .replace(/[ \t]+/g, ' ')
    .trim()
    .slice(0, PAGE_RECORDING.maxNoteChars);
  if (!value) return null;
  return {
    key,
    kind: 'note',
    at: at.toISOString(),
    url: cut(page.url, 2_000),
    title: cut(page.title, 300),
    value,
  };
}

/**
 * Events waiting to be sent, in order. A batch stays at the front until the
 * server has it (`done`), so a failed send is tried again with the same keys.
 */
export class RecordingQueue {
  private events: BrowserRecordingEventInput[] = [];
  /** Events dropped because the queue was full. */
  dropped = 0;

  constructor(
    private readonly maxQueued: number = PAGE_RECORDING.maxQueued,
    private readonly maxBatch: number = PAGE_RECORDING.maxBatch,
  ) {}

  get size(): number {
    return this.events.length;
  }

  push(event: BrowserRecordingEventInput) {
    this.events.push(event);
    while (this.events.length > this.maxQueued) {
      this.events.shift();
      this.dropped++;
    }
  }

  /** The next events to send (they stay queued until `done`). */
  batch(): BrowserRecordingEventInput[] {
    return this.events.slice(0, this.maxBatch);
  }

  /** The server has these: they leave the queue. */
  done(sent: BrowserRecordingEventInput[]) {
    const keys = new Set(sent.map((event) => event.key));
    this.events = this.events.filter((event) => !keys.has(event.key));
  }

  clear() {
    this.events = [];
  }
}

/** A recording's title as typed: one line, cut. Empty means the server names it. */
export function cleanTitle(title: string): string {
  return title.replace(/\s+/g, ' ').trim().slice(0, PAGE_RECORDING.maxTitleChars);
}
