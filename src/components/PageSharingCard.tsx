import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';

import { RecordingPanel } from '@/components/RecordingPanel';
import { AgentRunPanel } from '@/components/AgentRunPanel';
import { ReplayPanel } from '@/components/ReplayPanel';
import {
  ALL_SITES,
  pageControlItem,
  pageControlLogItem,
  pageShareStatusItem,
  pageSharingItem,
  type PageControlLogEntry,
  type PageShareStatus,
} from '@/lib/page-share-state';

function timeOf(iso: string | null): string {
  return iso ? new Date(iso).toLocaleTimeString() : '—';
}

/** The "Share pages" switch and what is being shared. Shown only when signed in. */
export function PageSharingCard() {
  const [on, setOn] = useState(false);
  const [status, setStatus] = useState<PageShareStatus | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [control, setControl] = useState(false);
  const [log, setLog] = useState<PageControlLogEntry[]>([]);

  useEffect(() => {
    void pageSharingItem.getValue().then(setOn);
    void pageShareStatusItem.getValue().then(setStatus);
    const unwatchOn = pageSharingItem.watch(setOn);
    const unwatchStatus = pageShareStatusItem.watch(setStatus);
    void pageControlItem.getValue().then(setControl);
    void pageControlLogItem.getValue().then(setLog);
    const unwatchControl = pageControlItem.watch(setControl);
    const unwatchLog = pageControlLogItem.watch(setLog);
    return () => {
      unwatchOn();
      unwatchStatus();
      unwatchControl();
      unwatchLog();
    };
  }, []);

  async function toggle() {
    setMessage(null);
    if (on) {
      await pageSharingItem.setValue(false);
      return;
    }
    // Must run first in the click handler: Chrome shows its prompt only for a user gesture.
    const granted = await browser.permissions.request(ALL_SITES);
    if (!granted) {
      setMessage('Sharing needs access to all sites. Chrome did not grant it.');
      return;
    }
    await pageSharingItem.setValue(true);
  }

  const problem = status?.error ?? status?.problem ?? null;

  return (
    <section className="rounded-lg border border-neutral-200 p-3 text-xs dark:border-neutral-800">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="font-medium tracking-wide text-neutral-500 uppercase">Page sharing</h2>
        <label className="flex cursor-pointer items-center gap-2">
          <span>Share pages</span>
          <input
            type="checkbox"
            role="switch"
            aria-label="Share pages"
            checked={on}
            onChange={() => void toggle()}
            className="accent-primary size-4"
          />
        </label>
      </div>
      {on ? (
        <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1">
          <dt className="text-neutral-500">Sharing</dt>
          <dd className="truncate" title={status?.sharedUrl ?? undefined}>
            {status?.sharedTitle ?? '…'}
          </dd>
          <dt className="text-neutral-500">Last capture</dt>
          <dd>{timeOf(status?.capturedAt ?? null)}</dd>
        </dl>
      ) : null}
      {on && problem ? <p className="mt-2 text-amber-600">{problem}</p> : null}
      {message ? <p className="mt-2 text-red-500">{message}</p> : null}
      <p className="mt-2 text-neutral-500">
        While on, the open tabs and, for the current tab, a screenshot, its text and a list of its
        forms, fields, buttons and links (never what you typed in them) go to the LuckyPlans server,
        where admins can see them. An admin or their page assistant can switch the shared tab,
        scroll it and outline an element on your page.
      </p>
      {on ? (
        <div className="mt-3 border-t border-neutral-200 pt-3 dark:border-neutral-800">
          <label className="flex cursor-pointer items-center justify-between gap-2">
            <span className="font-medium">Allow page control</span>
            <input
              type="checkbox"
              role="switch"
              aria-label="Allow page control"
              checked={control}
              onChange={() => void pageControlItem.setValue(!control)}
              className="size-4 accent-amber-500"
            />
          </label>
          <p className="mt-1 text-neutral-500">
            While on, an admin can click, type, pick options and press keys on the shared page. The
            page assistant can only suggest these; an admin confirms each one. Nothing is ever typed
            into password, card or code fields. Each action shows a notice on the page and is listed
            here. A replay of one of your own recordings, started by you in the web app, also runs
            under this switch: it opens the recording's addresses in the shared tab and repeats your
            steps. Turns off when sharing stops.
          </p>
          {control ? (
            <p className="mt-1 text-amber-600">
              Admins can act on the shared page now. Do not share a page where a wrong click costs
              money.
            </p>
          ) : null}
          {log.length ? (
            <div className="mt-2">
              <h3 className="font-medium text-neutral-500">Done on your page</h3>
              <ul className="mt-1 max-h-40 space-y-1 overflow-y-auto">
                {log.map((entry) => (
                  <li key={`${entry.at}-${entry.message}`} className="flex gap-2">
                    <span className="shrink-0 text-neutral-500 tabular-nums">
                      {timeOf(entry.at)}
                    </span>
                    <span className={entry.ok ? '' : 'text-amber-600'}>
                      {entry.ok ? entry.message : `Refused: ${entry.message}`}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : null}
      {on ? <ReplayPanel /> : null}
      {on ? <AgentRunPanel /> : null}
      {on ? <RecordingPanel /> : null}
    </section>
  );
}
