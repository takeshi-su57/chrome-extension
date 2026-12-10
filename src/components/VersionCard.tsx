import { useEffect, useState } from 'react';

import { sendMessage } from '@/lib/messaging';
import type { UpdateInfo } from '@/lib/updates';

function loadInfo() {
  return sendMessage('getUpdateInfo');
}

export function VersionCard() {
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [busy, setBusy] = useState<'check' | 'update' | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    void loadInfo().then((next) => {
      if (!cancelled) setInfo(next);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  async function check() {
    setBusy('check');
    setMessage(null);
    try {
      setInfo(await loadInfo());
    } finally {
      setBusy(null);
    }
  }

  async function updateNow() {
    setBusy('update');
    setMessage(null);
    try {
      const result = await sendMessage('updateNow');
      setMessage({ ok: result.ok, text: result.message });
      if (result.ok && !result.restarting) setInfo(await loadInfo());
    } finally {
      setBusy(null);
    }
  }

  const status = !info
    ? 'Checking…'
    : info.error
      ? `Could not check: ${info.error}`
      : info.updateAvailable
        ? `Update available: ${info.latest ?? ''}`
        : 'Up to date';

  return (
    <section className="rounded-lg border border-neutral-200 p-3 dark:border-neutral-800">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="text-xs font-medium tracking-wide text-neutral-500 uppercase">Version</h2>
        <span
          className={`text-xs ${info?.updateAvailable ? 'text-accent font-medium' : 'text-neutral-500'}`}
        >
          {status}
        </span>
      </div>
      <p className="font-mono text-xs">
        Installed {info?.current ?? '…'}
        {info?.latest ? ` · latest ${info.latest}` : ''}
      </p>
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void check()}
          className="rounded-md border border-neutral-300 px-3 py-1.5 text-xs disabled:opacity-50 dark:border-neutral-700"
        >
          {busy === 'check' ? 'Checking…' : 'Check for updates'}
        </button>
        <button
          type="button"
          disabled={busy !== null}
          onClick={() => void updateNow()}
          className="bg-primary text-primary-foreground rounded-md px-3 py-1.5 text-xs font-medium disabled:opacity-50"
        >
          {busy === 'update' ? 'Updating…' : 'Update now'}
        </button>
      </div>
      {message && (
        <p role="status" className={`mt-2 text-xs ${message.ok ? 'text-primary' : 'text-red-600'}`}>
          {message.text}
        </p>
      )}
    </section>
  );
}
