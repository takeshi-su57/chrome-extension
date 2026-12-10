import { defineExtensionMessaging } from '@webext-core/messaging';

import type { UpdateInfo, UpdateNowResult } from './updates';

export interface ExtensionStatus {
  version: string;
  serverUrl: string;
  /** Who is signed in to serverUrl, or null. */
  signedInAs: { email: string; displayName: string | null } | null;
}

export type SignInResponse =
  { ok: true; displayName: string | null } | { ok: false; error: string };

export interface PingResult {
  ok: boolean;
  status: number | null;
  latencyMs: number;
  error?: string;
}

/**
 * Every message between extension contexts goes through this typed protocol.
 * The background service worker is the only handler; UI pages and (later)
 * content scripts are callers. Add new messages here first.
 */
interface ProtocolMap {
  getStatus(): ExtensionStatus;
  pingServer(): PingResult;
  signIn(data: { email: string; password: string }): SignInResponse;
  signOut(): void;
  getUpdateInfo(): UpdateInfo;
  updateNow(): UpdateNowResult;
}

export const { sendMessage, onMessage } = defineExtensionMessaging<ProtocolMap>();
