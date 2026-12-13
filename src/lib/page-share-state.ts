import { storage } from 'wxt/utils/storage';

import type { PageAgentRunState } from './page-agent-run';
import type { PageReplayState } from './page-replay';

/** The side panel's "Share pages" switch. Kept across restarts (this device only). */
export const pageSharingItem = storage.defineItem<boolean>('local:pageSharing', {
  fallback: false,
  version: 1,
});

/**
 * The side panel's "Allow page control" switch: an admin (or the page
 * assistant, once an admin confirms) may click, type, select and press keys
 * on the shared page. Only the person at this browser turns it on; it goes
 * off whenever sharing stops.
 */
export const pageControlItem = storage.defineItem<boolean>('local:pageControl', {
  fallback: false,
  version: 1,
});

/** One thing done on the shared page on request, as the side panel lists it. */
export interface PageControlLogEntry {
  at: string;
  /** click, type, select, press. */
  type: string;
  ok: boolean;
  /** What was done or why not. Typed text is never kept: only its length. */
  message: string;
  url: string | null;
}

/** The last actions on this device (memory only: cleared when the browser closes). */
export const pageControlLogItem = storage.defineItem<PageControlLogEntry[]>(
  'session:pageControlLog',
  { fallback: [] },
);

/** Ids of commands already run: a worker restart must not run one twice. */
export const seenCommandsItem = storage.defineItem<string[]>('session:seenCommands', {
  fallback: [],
});

/** What the side panel shows while sharing. Memory only (storage.session). */
export interface PageShareStatus {
  on: boolean;
  sharedTitle: string | null;
  sharedUrl: string | null;
  /** When the shared page was last captured and sent. */
  capturedAt: string | null;
  /** When the server last accepted a publish. */
  publishedAt: string | null;
  /** Why the shared tab is not captured (restricted page, no permission, signed out). */
  problem: string | null;
  /** The last error talking to the server, if the latest attempt failed. */
  error: string | null;
}

export const pageShareStatusItem = storage.defineItem<PageShareStatus | null>(
  'session:pageShareStatus',
  { fallback: null },
);

/**
 * The recording in progress, as the side panel shows it. Memory only
 * (storage.session): it survives a worker restart, not a browser restart, so
 * recording never resumes by itself in a new browser session.
 */
export interface PageRecordingState {
  id: string;
  title: string;
  startedAt: string;
  /** Events the server has. */
  sent: number;
  /** Events not sent yet. */
  waiting: number;
  /** Why the last send failed, if it did. */
  error: string | null;
}

export const pageRecordingItem = storage.defineItem<PageRecordingState | null>(
  'session:pageRecording',
  { fallback: null },
);

/**
 * The replay in progress, or the last one, as the side panel shows it.
 * Memory only: a replay does not survive a worker restart (it is then
 * marked stopped) and never resumes by itself.
 */
export const pageReplayItem = storage.defineItem<PageReplayState | null>('session:pageReplay', {
  fallback: null,
});

/**
 * The run of a guided workflow in progress on the shared page, or how the
 * last one ended. Memory only, like a replay: it does not survive a worker
 * restart and never resumes by itself.
 */
export const pageAgentRunItem = storage.defineItem<PageAgentRunState | null>(
  'session:pageAgentRun',
  { fallback: null },
);

export const ALL_SITES = { origins: ['<all_urls>'] };
