import { storage } from 'wxt/utils/storage';

/** The side panel's "Share pages" switch. Kept across restarts (this device only). */
export const pageSharingItem = storage.defineItem<boolean>('local:pageSharing', {
  fallback: false,
  version: 1,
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

export const ALL_SITES = { origins: ['<all_urls>'] };
