import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';

import { Header } from '@/components/Header';
import { PageSharingCard } from '@/components/PageSharingCard';
import { SignInForm } from '@/components/SignInForm';
import { StatusStreamCard } from '@/components/StatusStreamCard';
import { VersionCard } from '@/components/VersionCard';
import { sendMessage, type ExtensionStatus, type PingResult } from '@/lib/messaging';

function loadAll() {
  return Promise.all([sendMessage('getStatus'), sendMessage('pingServer')]);
}

export function App() {
  const [status, setStatus] = useState<ExtensionStatus | null>(null);
  const [ping, setPing] = useState<PingResult | null>(null);
  const [checking, setChecking] = useState(false);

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

  return (
    <div className="flex min-h-screen flex-col">
      <Header title="LuckyPlans" />
      <main className="flex flex-col gap-4 p-4">
        <section className="rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
          <h2 className="mb-2 text-xs font-medium tracking-wide text-neutral-500 uppercase">
            Server
          </h2>
          <p className="font-mono text-xs break-all">{status?.serverUrl ?? '…'}</p>
          <p className="mt-2 flex items-center gap-2">
            <span
              className={`size-2 rounded-full ${
                ping === null ? 'bg-neutral-400' : ping.ok ? 'bg-primary' : 'bg-red-500'
              }`}
            />
            {ping === null
              ? 'Checking…'
              : ping.ok
                ? `Reachable (HTTP ${String(ping.status)}, ${String(ping.latencyMs)} ms)`
                : `Not reachable${ping.status ? ` (HTTP ${String(ping.status)})` : ''}`}
          </p>
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              disabled={checking}
              onClick={() => void checkAgain()}
              className="bg-primary text-primary-foreground rounded-md px-3 py-1.5 text-xs font-medium disabled:opacity-50"
            >
              Check again
            </button>
            <button
              type="button"
              onClick={() => void browser.runtime.openOptionsPage()}
              className="rounded-md border border-neutral-300 px-3 py-1.5 text-xs dark:border-neutral-700"
            >
              Settings
            </button>
          </div>
        </section>
        {status?.signedInAs ? (
          <>
            <section className="flex items-center justify-between rounded-lg border border-neutral-200 p-3 text-xs dark:border-neutral-800">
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
            </section>
            <PageSharingCard />
            <StatusStreamCard />
          </>
        ) : status ? (
          <section className="rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
            <h2 className="mb-2 text-xs font-medium tracking-wide text-neutral-500 uppercase">
              Sign in
            </h2>
            <SignInForm onSignedIn={() => void refreshStatus()} />
          </section>
        ) : null}
        <VersionCard />
        <p className="text-xs text-neutral-500">Version {status?.version ?? '…'}.</p>
      </main>
    </div>
  );
}
