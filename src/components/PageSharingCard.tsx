import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';

import {
  ALL_SITES,
  pageShareStatusItem,
  pageSharingItem,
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

  useEffect(() => {
    void pageSharingItem.getValue().then(setOn);
    void pageShareStatusItem.getValue().then(setStatus);
    const unwatchOn = pageSharingItem.watch(setOn);
    const unwatchStatus = pageShareStatusItem.watch(setStatus);
    return () => {
      unwatchOn();
      unwatchStatus();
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
        where admins can see them. An admin or their page assistant can switch the shared tab and
        outline an element on your page.
      </p>
    </section>
  );
}
