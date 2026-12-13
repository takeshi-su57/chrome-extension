import { useEffect, useState } from 'react';

import { Card } from '@/components/ui';
import { sendMessage, type ActionResponse } from '@/lib/messaging';
import type { PageReplayState } from '@/lib/page-replay';
import { pageReplayItem } from '@/lib/page-share-state';

const ENDED: Record<string, string> = {
  done: 'Finished',
  failed: 'Failed',
  stopped: 'Stopped',
};

/**
 * The replay running on the shared page (started from the web app, on one of
 * your own recordings), or how the last one ended: which step it is at, a
 * Continue button at steps that are yours, and Stop.
 */
export function ReplayPanel() {
  const [replay, setReplay] = useState<PageReplayState | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    void pageReplayItem.getValue().then(setReplay);
    return pageReplayItem.watch(setReplay);
  }, []);

  if (!replay) return null;
  const running = replay.status === 'running';

  async function run(work: Promise<ActionResponse>) {
    setBusy(true);
    setMessage(null);
    try {
      const result = await work;
      if (!result.ok) setMessage(result.error);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card
      title={running ? 'A workflow is running' : 'Last workflow run'}
      tone={running && replay.waitingForYou ? 'attention' : undefined}
      aside={
        <span className={running ? 'text-amber-600' : 'text-neutral-500'} role="status">
          {running
            ? replay.waitingForYou
              ? 'Waiting for you'
              : `Step ${String(replay.index + 1)} of ${String(replay.total)}`
            : (ENDED[replay.status] ?? replay.status)}
        </span>
      }
    >
      <p className="truncate text-sm" title={replay.title}>
        {replay.title}
      </p>
      {running && replay.summary ? <p className="mt-1 text-neutral-500">{replay.summary}</p> : null}
      {running && replay.waitingForYou ? (
        <p className="mt-1 text-amber-600">
          {replay.ask
            ? `${replay.ask}. Press Continue to agree, or Stop replay.`
            : 'This step is yours: do it on the page (secrets are never typed for you), then press Continue.'}
        </p>
      ) : null}
      {!running && replay.message ? (
        <p className={`mt-1 ${replay.status === 'failed' ? 'text-red-500' : 'text-neutral-500'}`}>
          {replay.message}
        </p>
      ) : null}
      {running ? (
        <div className="mt-2 flex gap-2">
          {replay.waitingForYou ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void run(sendMessage('continueReplay'))}
              className="bg-primary flex-1 rounded px-2 py-1 font-medium text-white disabled:opacity-50"
            >
              Continue
            </button>
          ) : null}
          <button
            type="button"
            disabled={busy}
            onClick={() => void run(sendMessage('stopReplay'))}
            className="flex-1 rounded border border-neutral-300 px-2 py-1 disabled:opacity-50 dark:border-neutral-700"
          >
            Stop replay
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => void pageReplayItem.setValue(null)}
          className="mt-2 text-neutral-500 underline"
        >
          Dismiss
        </button>
      )}
      {message ? <p className="mt-1 text-red-500">{message}</p> : null}
    </Card>
  );
}
