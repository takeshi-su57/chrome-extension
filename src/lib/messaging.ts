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

export type ActionResponse = { ok: true } | { ok: false; error: string };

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
  /** Start recording what the person does on the shared page (sharing must be on). */
  startRecording(data: { title: string }): ActionResponse;
  stopRecording(): ActionResponse;
  /** A note the person writes about what they are doing, kept with the recording. */
  addRecordingNote(data: { text: string }): ActionResponse;
  /** Stop the replay running on the shared page. */
  stopReplay(): ActionResponse;
  /** The person did their part of a replay step (typed a secret, picked a file): go on. */
  continueReplay(): ActionResponse;
  /** Stop the run of a guided workflow on the shared page. */
  stopAgentRun(): ActionResponse;
  /** The person agrees to the step the run waits at, or did their part of it. */
  continueAgentRun(): ActionResponse;
  /** The person says no to the step the run waits at: it is not done. */
  declineAgentRun(): ActionResponse;
  getUpdateInfo(): UpdateInfo;
  updateNow(): UpdateNowResult;
}

export const { sendMessage, onMessage } = defineExtensionMessaging<ProtocolMap>();
