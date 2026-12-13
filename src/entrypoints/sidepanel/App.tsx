import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';

import { AgentRunPanel } from '@/components/AgentRunPanel';
import { Header, type HeaderState } from '@/components/Header';
import { PageControlLog, PageSharingCard, usePageSwitches } from '@/components/PageSharingCard';
import { RecordingPanel } from '@/components/RecordingPanel';
import { ReplayPanel } from '@/components/ReplayPanel';
import { SignInForm } from '@/components/SignInForm';
import { StatusStreamCard } from '@/components/StatusStreamCard';
import { Card, Fold } from '@/components/ui';
import { VersionCard } from '@/components/VersionCard';
import { sendMessage, type ExtensionStatus, type PingResult } from '@/lib/messaging';
import { agentsPageUrl } from '@/lib/settings';

function loadAll() {
  return Promise.all([sendMessage('getStatus'), sendMessage('pingServer')]);
}

/**
 * The side panel, top to bottom in the order a person needs it: whether it
 * reaches LuckyPlans, anything an agent is doing right now (and whether it
 * waits for you), what this browser allows, what was done on your page, the
 * optional recording, and last the technical details.
 */
export function App() {
  const [status, setStatus] = useState<ExtensionStatus | null>(null);
  const [ping, setPing] = useState<PingResult | null>(null);
  const [checking, setChecking] = useState(false);
  const { sharing } = usePageSwitches();

  useEffect(() => {
    let cancelled = false;
    void loadAll().then(([nextStatus, nextPing]) => {
      if (cancelled) return;
      setStatus(nextStatus);
      setPing(nextPing);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  async function refreshStatus() {
    setStatus(await sendMessage('getStatus'));
  }

  async function signOut() {
    await sendMessage('signOut');
    await refreshStatus();
  }

  async function checkAgain() {
    setChecking(true);
    try {
      const [nextStatus, nextPing] = await loadAll();
      setStatus(nextStatus);
      setPing(nextPing);
    } finally {
      setChecking(false);
    }
  }

  const signedIn = Boolean(status?.signedInAs);
  const state: HeaderState =
    ping === null || status === null
      ? { tone: 'checking', label: 'Checking…' }
      : !ping.ok
        ? { tone: 'problem', label: 'Offline' }
        : signedIn
          ? { tone: 'ok', label: 'Connected' }
          : { tone: 'off', label: 'Signed out' };

  return (
    <div className="flex min-h-screen flex-col">
      <Header title="LuckyPlans" subtitle="Your agents work in this browser" state={state} />
      <main className="flex flex-col gap-3 p-4">
        {ping && !ping.ok ? (
          <Card tone="attention" title="LuckyPlans cannot be reached">
            <p>
              The server did not answer{ping.status ? ` (HTTP ${String(ping.status)})` : ''}. Agents
              cannot work in this browser until it does.
            </p>
            <button
              type="button"
              disabled={checking}
              onClick={() => void checkAgain()}
              className="mt-2 rounded-md border border-neutral-300 px-3 py-1.5 disabled:opacity-50 dark:border-neutral-700"
            >
              {checking ? 'Checking…' : 'Check again'}
            </button>
          </Card>
        ) : null}

        {signedIn ? (
          <>
            {sharing ? <AgentRunPanel /> : null}
            {sharing ? <ReplayPanel /> : null}
            <PageSharingCard agentsUrl={status ? agentsPageUrl(status.serverUrl) : null} />
            <PageControlLog />
            <RecordingPanel sharing={sharing} />
          </>
        ) : status ? (
          <>
            <Card title="What this is">
              <p className="text-sm">
                LuckyPlans agents do tasks for you on web pages, in this browser, while you watch.
              </p>
              <ul className="mt-2 list-disc space-y-1 pl-4 text-neutral-600 dark:text-neutral-400">
                <li>You teach an agent in the LuckyPlans web app, in plain words.</li>
                <li>It works here, one step at a time, and shows each step on the page.</li>
                <li>
                  It waits for you before anything that sends, pays or deletes, and never types a
                  password.
                </li>
                <li>Nothing is shared and nothing is done until you turn it on here.</li>
              </ul>
            </Card>
            <Card title="Sign in to start">
              <SignInForm onSignedIn={() => void refreshStatus()} />
            </Card>
          </>
        ) : null}

        <Card>
          <Fold summary="Connection, account and version" name="details">
            <div className="flex flex-col gap-3">
              <div>
                <h3 className="font-medium text-neutral-500">Server</h3>
                <p className="font-mono break-all">{status?.serverUrl ?? '…'}</p>
                <p className="mt-1">
                  {ping === null
                    ? 'Checking…'
                    : ping.ok
                      ? `Reachable (HTTP ${String(ping.status)}, ${String(ping.latencyMs)} ms)`
                      : `Not reachable${ping.status ? ` (HTTP ${String(ping.status)})` : ''}`}
                </p>
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    disabled={checking}
                    onClick={() => void checkAgain()}
                    className="rounded-md border border-neutral-300 px-3 py-1.5 disabled:opacity-50 dark:border-neutral-700"
                  >
                    Check again
                  </button>
                  <button
                    type="button"
                    onClick={() => void browser.runtime.openOptionsPage()}
                    className="rounded-md border border-neutral-300 px-3 py-1.5 dark:border-neutral-700"
                  >
                    Change server
                  </button>
                </div>
              </div>
              {status?.signedInAs ? (
                <div className="flex items-center justify-between gap-2">
                  <span>
                    Signed in as{' '}
                    <strong>{status.signedInAs.displayName ?? status.signedInAs.email}</strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => void signOut()}
                    className="text-neutral-500 underline"
                  >
                    Sign out
                  </button>
                </div>
              ) : null}
              <VersionCard />
              {signedIn ? <StatusStreamCard /> : null}
            </div>
          </Fold>
        </Card>
        <p className="text-xs text-neutral-500">Version {status?.version ?? '…'}.</p>
      </main>
    </div>
  );
}
