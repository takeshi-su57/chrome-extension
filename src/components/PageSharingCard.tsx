import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';

import { Card, Fold, SwitchRow } from '@/components/ui';
import {
  browserLabelItem,
  cleanBrowserLabel,
  defaultBrowserLabel,
  MAX_BROWSER_LABEL_CHARS,
} from '@/lib/browser-identity';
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

/**
 * What this browser is called in LuckyPlans. Admins see it beside your name
 * when you are signed in on more than one browser, to pick the right one.
 */
function BrowserName() {
  const [saved, setSaved] = useState('');
  const [draft, setDraft] = useState<string | null>(null);
  useEffect(() => {
    void browserLabelItem.getValue().then(setSaved);
    return browserLabelItem.watch(setSaved);
  }, []);
  async function save() {
    if (draft === null) return;
    await browserLabelItem.setValue(cleanBrowserLabel(draft));
    setDraft(null);
  }
  return (
    <label className="block">
      <span className="block text-sm font-medium">Name of this browser</span>
      <span className="block text-neutral-500">
        Tells it apart when you use LuckyPlans in more than one browser.
      </span>
      <input
        type="text"
        value={draft ?? saved}
        placeholder={defaultBrowserLabel()}
        maxLength={MAX_BROWSER_LABEL_CHARS}
        onChange={(e) => {
          setDraft(e.target.value);
        }}
        onBlur={() => void save()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
        className="mt-1 w-full rounded-md border border-neutral-300 bg-transparent px-2 py-1 dark:border-neutral-700"
      />
    </label>
  );
}

/** The two switches, read and kept in step with storage. */
export function usePageSwitches() {
  const [sharing, setSharing] = useState(false);
  const [control, setControl] = useState(false);
  useEffect(() => {
    void pageSharingItem.getValue().then(setSharing);
    void pageControlItem.getValue().then(setControl);
    const unwatchSharing = pageSharingItem.watch(setSharing);
    const unwatchControl = pageControlItem.watch(setControl);
    return () => {
      unwatchSharing();
      unwatchControl();
    };
  }, []);
  return { sharing, control };
}

/**
 * "This browser": what LuckyPlans may do here, said in one line, and the two
 * switches that decide it. "Share pages" lets LuckyPlans see the tab you are
 * on; "Allow page control" lets an agent act on it. Shown only when signed
 * in. What exactly is sent is a fold away.
 */
export function PageSharingCard({ agentsUrl }: { agentsUrl: string | null }) {
  const { sharing: on, control } = usePageSwitches();
  const [status, setStatus] = useState<PageShareStatus | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    void pageShareStatusItem.getValue().then(setStatus);
    return pageShareStatusItem.watch(setStatus);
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
  const ready = on && control;
  const headline = ready
    ? 'Ready. Your agents can work in this browser.'
    : on
      ? 'LuckyPlans can see the tab you are on. Agents cannot act on it yet.'
      : 'Off. LuckyPlans sees nothing of this browser.';

  return (
    <Card title="This browser">
      <p className="mb-3 flex items-start gap-2 text-sm" data-ready={ready ? 'yes' : 'no'}>
        <span
          className={`mt-1.5 size-2 shrink-0 rounded-full ${ready ? 'bg-primary' : on ? 'bg-amber-500' : 'bg-neutral-400'}`}
          aria-hidden
        />
        <span>{headline}</span>
      </p>

      <div className="flex flex-col gap-3">
        <SwitchRow
          label="Share pages"
          hint="LuckyPlans sees the tab you are on: a screenshot, its text and its buttons and fields."
          checked={on}
          onChange={() => void toggle()}
        />
        <SwitchRow
          label="Allow page control"
          hint={
            on
              ? 'An agent may click and type on the shared tab. You see every step on the page.'
              : 'Turn on Share pages first.'
          }
          checked={control}
          disabled={!on}
          warn
          onChange={() => void pageControlItem.setValue(!control)}
        />
        <BrowserName />
      </div>

      {on ? (
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 border-t border-neutral-200 pt-3 dark:border-neutral-800">
          <dt className="text-neutral-500">Shared tab</dt>
          <dd className="truncate" title={status?.sharedUrl ?? undefined}>
            {status?.sharedTitle ?? '…'}
          </dd>
          <dt className="text-neutral-500">Last sent</dt>
          <dd>{timeOf(status?.capturedAt ?? null)}</dd>
        </dl>
      ) : null}
      {on && problem ? <p className="mt-2 text-amber-600">{problem}</p> : null}
      {message ? <p className="mt-2 text-red-500">{message}</p> : null}
      {control ? (
        <p className="mt-2 text-amber-600">
          Admins and your agents can act on the shared tab now. Do not share a page where a wrong
          click costs money.
        </p>
      ) : null}

      {agentsUrl ? (
        <a
          href={agentsUrl}
          target="_blank"
          rel="noreferrer"
          className="bg-primary text-primary-foreground mt-3 block rounded-md px-3 py-2 text-center text-sm font-medium"
        >
          {ready ? 'Run or teach an agent in LuckyPlans' : 'Teach an agent in LuckyPlans'}
        </a>
      ) : null}

      <div className="mt-3">
        <Fold summary="What is shared, and what never is">
          <p className="text-neutral-500">
            While Share pages is on, the open tabs and, for the current tab, a screenshot, its text
            and a list of its forms, fields, buttons and links (never what you typed in them) go to
            the LuckyPlans server, where admins can see them. An admin or their page assistant can
            switch the shared tab, scroll it and outline an element on your page.
          </p>
          <p className="mt-2 text-neutral-500">
            While Allow page control is on, an admin can click, type, pick options and press keys on
            the shared page. The page assistant can only suggest these; an admin confirms each one.
            Nothing is ever typed into password, card or code fields. Each action shows a notice on
            the page and is listed in this panel. Your agents&apos; workflows, and a replay of one
            of your own recordings, also run under this switch, started by you in the web app. It
            turns off when sharing stops, and each time the browser starts.
          </p>
        </Fold>
      </div>
    </Card>
  );
}

/** What was done on the shared page on request, newest first. Shown only when there is something. */
export function PageControlLog() {
  const [log, setLog] = useState<PageControlLogEntry[]>([]);
  useEffect(() => {
    void pageControlLogItem.getValue().then(setLog);
    return pageControlLogItem.watch(setLog);
  }, []);
  if (!log.length) return null;
  return (
    <Card title="Done on your page">
      <ul className="max-h-40 space-y-1 overflow-y-auto">
        {log.map((entry) => (
          <li key={`${entry.at}-${entry.message}`} className="flex gap-2">
            <span className="shrink-0 text-neutral-500 tabular-nums">{timeOf(entry.at)}</span>
            <span className={entry.ok ? '' : 'text-amber-600'}>
              {entry.ok ? entry.message : `Refused: ${entry.message}`}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}
