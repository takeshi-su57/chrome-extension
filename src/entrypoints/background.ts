import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { storage } from 'wxt/utils/storage';

import { signInWithPassword } from '@/lib/api';
import { onMessage, type ActionResponse } from '@/lib/messaging';
import { PageShareController } from '@/lib/page-share-controller';
import { isRecordedMessage, STOP_MESSAGE } from '@/lib/page-recording';
import {
  pageControlItem,
  pageRecordingItem,
  pageAgentRunItem,
  pageReplayItem,
  pageSharingItem,
} from '@/lib/page-share-state';
import { pingServer } from '@/lib/ping';
import { hasNewerBuildOnDisk, workInProgress } from '@/lib/self-update';
import {
  compareVersions,
  describeNativeError,
  fetchLatestRelease,
  NATIVE_UPDATER,
  type UpdateInfo,
  type UpdateNowResult,
} from '@/lib/updates';
import { sessionFor, sessionItem } from '@/lib/session';
import { serverUrlItem } from '@/lib/settings';
import { startStatusStream, type StatusStream } from '@/lib/status-stream';
import { STATUS_STREAM_PORT, type StreamCommand, type StreamEvent } from '@/lib/stream-protocol';

// MV3 service worker. Chrome stops it when idle, so keep no state in
// memory that must survive: anything lasting goes to storage. Register every
// listener synchronously at the top level of main().
export default defineBackground(() => {
  // Clicking the toolbar icon opens the side panel (the main UI).
  void browser.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

  // Self-hosted updates (docs/releasing.md): Chrome downloads a new version
  // but only switches to it once no extension page is open. The side panel
  // may stay open for hours, so apply the update at once.
  // Never in the middle of a run, a replay or a recording: it waits for that to end.
  const APPLY_UPDATE_ALARM = 'apply-update';
  const reloadWhenFree = async () => {
    if (await busyWithWork()) return false;
    browser.runtime.reload();
    return true;
  };
  browser.runtime.onUpdateAvailable.addListener(() => {
    void reloadWhenFree().then(async (reloaded) => {
      if (reloaded) return;
      // Session storage is emptied by the reload, so the alarm cannot reload twice.
      await updateWaitingItem.setValue(true);
      await browser.alarms.create(APPLY_UPDATE_ALARM, { periodInMinutes: 1 });
    });
  });

  // Unpacked install (Windows): a scheduled task copies each release into
  // the folder; reload when the folder holds a newer build.
  const SELF_UPDATE_ALARM = 'self-update-check';
  void browser.management.getSelf().then((self) => {
    if (self.installType !== 'development') return;
    void browser.alarms.create(SELF_UPDATE_ALARM, { periodInMinutes: 5, delayInMinutes: 1 });
  });
  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === APPLY_UPDATE_ALARM) {
      void updateWaitingItem.getValue().then((waiting) => {
        if (waiting) void reloadWhenFree();
        else void browser.alarms.clear(APPLY_UPDATE_ALARM);
      });
      return;
    }
    if (alarm.name !== SELF_UPDATE_ALARM) return;
    void hasNewerBuildOnDisk({
      runningVersion: browser.runtime.getManifest().version,
      // manifest.json is not in WXT's typed public paths, but it is served.
      manifestUrl: new URL('/manifest.json', location.origin).toString(),
    }).then((newer) => {
      // Asked again at the next check while something is in progress.
      if (newer) void reloadWhenFree();
    });
  });

  // Page sharing (SECURITY.md): only while the side panel's switch is on.
  // The switch lives in storage, so a restarted worker picks sharing up again.
  const pageShare = new PageShareController();
  // "Allow page control" is agreed to for one sitting: a browser started anew starts without it.
  browser.runtime.onStartup.addListener(() => {
    void pageControlItem.setValue(false);
  });
  void closeLostReplay();
  void closeLostAgentRun();
  void pageSharingItem.getValue().then((on) => {
    if (on) pageShare.start();
    // A recording exists only inside sharing.
    else void pageRecordingItem.setValue(null);
  });
  pageSharingItem.watch((on) => {
    if (on) pageShare.start();
    else void pageShare.stop();
  });
  const onTabsChanged = () => {
    pageShare.onBrowserEvent();
  };
  browser.tabs.onActivated.addListener(onTabsChanged);
  browser.tabs.onRemoved.addListener(onTabsChanged);
  browser.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (change.status === 'complete' || change.title !== undefined) onTabsChanged();
    pageShare.onTabUpdated(tabId, change, tab);
  });

  // What the person did on the shared page, from the page agent while they
  // record (SECURITY.md, "Recording"). The controller takes it only from the
  // top frame of the shared tab; its answer `false` turns that page's
  // recorder off. Everything else goes through the typed messages below.
  browser.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    if (!isRecordedMessage(message)) return;
    void pageShare.onRecorded(message.event, sender).then(sendResponse, () => {
      sendResponse(true);
    });
    return true;
  });
  // The Stop button on the controlled page. Taken only from the shared tab; it can only end things.
  browser.runtime.onMessage.addListener((message: unknown, sender) => {
    if ((message as { type?: unknown } | null)?.type === STOP_MESSAGE)
      void pageShare.onStopPressed(sender);
  });
  browser.windows.onFocusChanged.addListener(onTabsChanged);
  // The server shows whether control is allowed: tell it at once.
  pageControlItem.watch(() => {
    pageShare.onControlChanged();
  });
  sessionItem.watch(() => {
    pageShare.onSessionChanged();
  });
  serverUrlItem.watch(() => {
    pageShare.onSessionChanged();
  });

  browser.runtime.onInstalled.addListener(({ reason }) => {
    if (reason === 'install') void browser.runtime.openOptionsPage();
  });

  onMessage('getStatus', async () => {
    const serverUrl = await serverUrlItem.getValue();
    const session = await sessionFor(serverUrl);
    return {
      version: browser.runtime.getManifest().version,
      serverUrl,
      signedInAs: session ? { email: session.email, displayName: session.displayName } : null,
    };
  });

  onMessage('pingServer', async () => pingServer(await serverUrlItem.getValue()));

  onMessage('signIn', async ({ data }) => {
    const serverUrl = await serverUrlItem.getValue();
    try {
      const result = await signInWithPassword(serverUrl, data.email, data.password);
      if (result.status !== 'Active' || !result.accessToken) {
        return { ok: false, error: signInRefusal(result.status) };
      }
      await sessionItem.setValue({
        serverUrl,
        email: data.email,
        displayName: result.displayName,
        accessToken: result.accessToken,
      });
      return { ok: true, displayName: result.displayName };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, error: message === 'Unauthorized' ? signInRefusal('') : message };
    }
  });

  onMessage('signOut', async () => {
    // Stop sharing while the token still works, so the server forgets the capture.
    await pageShare.stop();
    await pageSharingItem.setValue(false);
    await sessionItem.setValue(null);
  });

  onMessage('startRecording', ({ data }) => answered(pageShare.startRecording(data.title)));
  onMessage('stopRecording', () => answered(pageShare.stopRecording()));
  onMessage('addRecordingNote', ({ data }) => answered(pageShare.addRecordingNote(data.text)));
  onMessage('stopReplay', () => answered(need(pageShare.stopReplay(), 'No replay is running')));
  onMessage('continueReplay', () =>
    answered(need(pageShare.continueReplay(), 'No replay is running')),
  );

  onMessage('stopAgentRun', () => answered(need(pageShare.stopAgentRun(), 'No run is going on')));
  onMessage('continueAgentRun', () =>
    answered(need(pageShare.answerAgentRun('yes'), 'No run is going on')),
  );
  onMessage('declineAgentRun', () =>
    answered(need(pageShare.answerAgentRun('no'), 'No run is going on')),
  );

  onMessage('getUpdateInfo', async (): Promise<UpdateInfo> => {
    const current = browser.runtime.getManifest().version;
    const { installType } = await browser.management.getSelf();
    const base = { current, installType, checkedAt: new Date().toISOString() };
    try {
      const { version } = await fetchLatestRelease();
      return { ...base, latest: version, updateAvailable: compareVersions(version, current) > 0 };
    } catch (err) {
      return { ...base, latest: null, updateAvailable: false, error: errorText(err) };
    }
  });

  onMessage('updateNow', async (): Promise<UpdateNowResult> => {
    const { installType } = await browser.management.getSelf();
    if (installType === 'development') return updateUnpacked();
    return updateThroughChrome();
  });

  // Live status stream: one WebSocket subscription per connected UI port.
  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== STATUS_STREAM_PORT) return;
    // Only our own extension pages may open the stream (not content scripts,
    // which run inside web pages).
    const ownPages = browser.runtime.getURL('/');
    if (port.sender?.id !== browser.runtime.id || !port.sender.url?.startsWith(ownPages)) {
      port.disconnect();
      return;
    }

    let stream: StatusStream | null = null;
    const emit = (event: StreamEvent) => {
      try {
        port.postMessage(event);
      } catch {
        // The page went away; onDisconnect stops the stream.
      }
    };

    port.onMessage.addListener((message: StreamCommand) => {
      if (message.type === 'stop') {
        stream?.stop();
        stream = null;
        return;
      }
      if (stream) return;
      void (async () => {
        const serverUrl = await serverUrlItem.getValue();
        const session = await sessionFor(serverUrl);
        if (!session) {
          emit({ type: 'state', state: 'error', error: 'Sign in first.' });
          return;
        }
        stream = startStatusStream(serverUrl, session.accessToken, emit);
      })();
    });

    port.onDisconnect.addListener(() => {
      stream?.stop();
      stream = null;
    });
  });
});

/** Unpacked (Windows) install: run update.ps1 through the native host, then reload. */
async function updateUnpacked(): Promise<UpdateNowResult> {
  let reply: { ok?: boolean; version?: string; message?: string };
  try {
    reply = (await browser.runtime.sendNativeMessage(NATIVE_UPDATER, { command: 'update' })) as {
      ok?: boolean;
      version?: string;
      message?: string;
    };
  } catch (err) {
    return { ok: false, message: describeNativeError(errorText(err)) };
  }
  if (!reply.ok) return { ok: false, message: reply.message ?? 'The updater failed.' };
  const running = browser.runtime.getManifest().version;
  if (!reply.version || compareVersions(reply.version, running) <= 0) {
    return { ok: true, message: `Already the latest version (${running}).`, restarting: false };
  }
  // Answer the page first; the reload closes it.
  setTimeout(() => {
    browser.runtime.reload();
  }, 500);
  return { ok: true, message: `Updated to ${reply.version}. Restarting…`, restarting: true };
}

/** Policy (packed) install: ask Chrome to check the update site now. */
async function updateThroughChrome(): Promise<UpdateNowResult> {
  const result = (await browser.runtime.requestUpdateCheck()) as
    [string, { version: string }?] | { status: string; version?: string };
  const status = Array.isArray(result) ? result[0] : result.status;
  const version = Array.isArray(result) ? result[1]?.version : result.version;
  switch (status) {
    case 'update_available':
      // Chrome downloads it; onUpdateAvailable reloads the extension.
      return {
        ok: true,
        message: `Downloading ${version ?? 'the update'}… the extension restarts by itself.`,
        restarting: true,
      };
    case 'no_update':
      return { ok: true, message: 'Already the latest version.', restarting: false };
    default:
      return {
        ok: false,
        message: 'Chrome is limiting update checks; try again in a few minutes.',
      };
  }
}

/** The outcome of something the side panel asked for, with a message fit to show. */
/** A replay does not outlive the worker that ran it: what storage still calls running has stopped. */
/** A downloaded update waits for work in progress to end. Gone after the reload that applies it. */
const updateWaitingItem = storage.defineItem<boolean>('session:updateWaiting', { fallback: false });

/** Whether a run, a replay or a recording is in progress: an update waits for it. */
async function busyWithWork() {
  const [run, replay, recording] = await Promise.all([
    pageAgentRunItem.getValue(),
    pageReplayItem.getValue(),
    pageRecordingItem.getValue(),
  ]);
  return workInProgress({ run, replay, recording });
}

async function closeLostAgentRun() {
  const run = await pageAgentRunItem.getValue();
  if (run?.status === 'running')
    await pageAgentRunItem.setValue({
      ...run,
      status: 'stopped',
      message: 'The extension restarted during the run',
      waitingForYou: false,
      ask: null,
      endedAt: new Date().toISOString(),
    });
}

async function closeLostReplay() {
  const replay = await pageReplayItem.getValue();
  if (replay?.status === 'running')
    await pageReplayItem.setValue({
      ...replay,
      status: 'stopped',
      message: 'The extension restarted during the replay',
      waitingForYou: false,
      ask: null,
      endedAt: new Date().toISOString(),
    });
}

function need(ok: boolean, error: string): Promise<void> {
  return ok ? Promise.resolve() : Promise.reject(new Error(error));
}

async function answered(work: Promise<unknown>): Promise<ActionResponse> {
  try {
    await work;
    return { ok: true };
  } catch (err) {
    return { ok: false, error: errorText(err) };
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function signInRefusal(status: string): string {
  switch (status) {
    case 'Pending':
      return 'This account is waiting for an admin to approve it.';
    case 'Rejected':
      return 'This account was not approved.';
    case 'Suspended':
      return 'This account is suspended.';
    default:
      return 'Wrong email or password.';
  }
}
