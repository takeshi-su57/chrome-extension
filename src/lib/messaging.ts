import { defineExtensionMessaging } from '@webext-core/messaging';

export interface ExtensionStatus {
  version: string;
  serverUrl: string;
}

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
}

export const { sendMessage, onMessage } = defineExtensionMessaging<ProtocolMap>();
