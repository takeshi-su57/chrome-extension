import { useEffect, useState } from 'react';

import { Card } from '@/components/ui';
import { sendMessage, type ActionResponse } from '@/lib/messaging';
import type { PageAgentRunState } from '@/lib/page-agent-run';
import { pageAgentRunItem } from '@/lib/page-share-state';

const ENDED: Record<string, string> = {
  done: 'Finished',
  failed: 'Failed',
  stopped: 'Stopped',
};
const DOING: Record<PageAgentRunState['doing'], string> = {
  acting: 'Working',
  resting: 'Resting',
  thinking: 'Thinking',
};

/**
 * The run of a guided workflow on the shared page (started from the web
 * app), or how the last one ended: the step it is at and why that step is
 * there, a question when a step waits for you (Continue, or Not this one),
 * and Stop.
 */
export function AgentRunPanel() {
  const [run, setRun] = useState<PageAgentRunState | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    void pageAgentRunItem.getValue().then(setRun);
    return pageAgentRunItem.watch(setRun);
  }, []);

  if (!run) return null;
  const running = run.status === 'running';

  async function send(work: Promise<ActionResponse>) {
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
      title={running ? 'Your agent is working' : 'Your agent'}
      tone={running && run.waitingForYou ? 'attention' : undefined}
      aside={
        <span className={running ? 'text-amber-600' : 'text-neutral-500'} role="status">
          {running
            ? run.waitingForYou
              ? 'Waiting for you'
              : `${DOING[run.doing]} · step ${String(run.steps)}`
            : (ENDED[run.status] ?? run.status)}
        </span>
      }
    >
      {running && run.title ? <p className="text-sm">{run.title}</p> : null}
      {running && run.purpose ? <p className="mt-1 text-neutral-500">{run.purpose}</p> : null}
      {running && run.doing === 'resting' && run.restUntil ? (
        <p className="mt-1 text-neutral-500">
          Goes on at {new Date(run.restUntil).toLocaleTimeString()}.
        </p>
      ) : null}
      {running && run.waitingForYou ? (
        <p className="mt-1 text-sm font-medium text-amber-700 dark:text-amber-400">
          {run.ask ?? 'This step is yours.'}
        </p>
      ) : null}
      {!running && run.message ? (
        <p className={`mt-1 ${run.status === 'failed' ? 'text-red-500' : 'text-neutral-500'}`}>
          {run.message}
        </p>
      ) : null}
      {running ? (
        <div className="mt-2 flex gap-2">
          {run.waitingForYou ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void send(sendMessage('continueAgentRun'))}
              className="bg-primary flex-1 rounded px-2 py-1 font-medium text-white disabled:opacity-50"
            >
              Continue
            </button>
          ) : null}
          {run.waitingForYou && run.canDecline ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void send(sendMessage('declineAgentRun'))}
              className="flex-1 rounded border border-neutral-300 px-2 py-1 disabled:opacity-50 dark:border-neutral-700"
            >
              Not this one
            </button>
          ) : null}
          <button
            type="button"
            disabled={busy}
            onClick={() => void send(sendMessage('stopAgentRun'))}
            className="flex-1 rounded border border-neutral-300 px-2 py-1 disabled:opacity-50 dark:border-neutral-700"
          >
            Stop agent
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => void pageAgentRunItem.setValue(null)}
          className="mt-2 text-neutral-500 underline"
        >
          Dismiss
        </button>
      )}
      {message ? <p className="mt-1 text-red-500">{message}</p> : null}
    </Card>
  );
}
