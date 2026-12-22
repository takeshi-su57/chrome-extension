import { describe, expect, it } from 'vitest';

import { cleanAction, looksConsequential, type RunAction } from './page-agent-run';

const target = (label: string, more: object = {}) => ({ kind: 'button', label, ...more });
const action = (patch: object) => ({
  status: 'running',
  seq: 3,
  kind: 'click',
  title: 'Open the job',
  purpose: 'To read it',
  value: null,
  target: target('Open'),
  confirm: false,
  fields: [],
  seconds: null,
  message: null,
  ...patch,
});
const ok = (patch: object) => {
  const cleaned = cleanAction(action(patch));
  if (typeof cleaned === 'string') throw new Error(cleaned);
  return cleaned;
};

describe('cleanAction', () => {
  it('takes an action as descriptions and values, and nothing else', () => {
    const cleaned = ok({
      target: { ...target('Open'), selector: '#x', onclick: 'steal()', ordinal: 2, matches: 4 },
      script: 'alert(1)',
    });
    expect(cleaned).toEqual<RunAction>({
      status: 'running',
      seq: 3,
      kind: 'click',
      title: 'Open the job',
      purpose: 'To read it',
      value: null,
      target: {
        kind: 'button',
        type: null,
        name: null,
        label: 'Open',
        placeholder: null,
        text: null,
        href: null,
        formLabel: null,
        context: null,
        ordinal: 2,
        matches: 4,
      },
      confirm: false,
      fields: [],
      seconds: null,
      pauseMs: null,
      message: null,
      expectUrl: null,
      expectChecked: null,
      optional: false,
    });
  });

  it('keeps what a step learned from recordings checks, only on page steps', () => {
    const checked = ok({
      target: target('Urgent', { kind: 'input', type: 'checkbox' }),
      expectChecked: true,
      optional: true,
    });
    expect(checked).toMatchObject({ expectChecked: true, optional: true, expectUrl: null });
    expect(
      ok({
        kind: 'open',
        target: null,
        value: 'https://a.example/new',
        expectUrl: 'https://a.example/x',
      }),
    ).toMatchObject({ expectUrl: 'https://a.example/x' });
    // Not an address: no check rather than a wrong one.
    expect(ok({ expectUrl: 'javascript:alert(1)' }).expectUrl).toBeNull();
    // A step that waits for the person is never skipped as optional.
    expect(ok({ target: target('Submit'), optional: true }).optional).toBe(false);
    expect(
      ok({
        kind: 'ask',
        target: null,
        message: 'Your password',
        optional: true,
        expectChecked: true,
      }),
    ).toMatchObject({ optional: false, expectChecked: null });
  });

  it('takes the pause before a step in seconds, within bounds, the longest never under the shortest', () => {
    expect(ok({ pauseMinSeconds: 3, pauseMaxSeconds: 10 }).pauseMs).toEqual([3_000, 10_000]);
    expect(ok({ pauseMinSeconds: 5, pauseMaxSeconds: 2 }).pauseMs).toEqual([5_000, 5_000]);
    expect(ok({ pauseMinSeconds: 0, pauseMaxSeconds: 0 }).pauseMs).toEqual([0, 0]);
    expect(ok({ pauseMinSeconds: 9_999, pauseMaxSeconds: 9_999 }).pauseMs).toEqual([
      600_000, 600_000,
    ]);
    expect(ok({ pauseMinSeconds: -1, pauseMaxSeconds: 'x' }).pauseMs).toBeNull();
    expect(ok({}).pauseMs).toBeNull();
  });

  it('refuses what it does not know, an address that is none, and an action on nothing', () => {
    expect(cleanAction(action({ kind: 'evaluate' }))).toContain('does not know');
    expect(cleanAction(action({ kind: 'open', value: 'javascript:alert(1)' }))).toContain(
      'not a web address',
    );
    expect(cleanAction(action({ kind: 'open', value: 'chrome://settings' }))).toContain(
      'not a web address',
    );
    expect(cleanAction(action({ target: null }))).toContain('which element');
    expect(cleanAction(action({ seq: 0 }))).toContain('which step');
    expect(cleanAction(null)).toContain('does not know');
  });

  it('highlights text, in the whole page or from an element on, never waiting for the person', () => {
    const anywhere = ok({ kind: 'highlight', value: 'Fixing Errors … our team', target: null });
    expect(anywhere).toMatchObject({
      kind: 'highlight',
      value: 'Fixing Errors … our team',
      target: null,
      confirm: false,
    });
    const from = ok({
      kind: 'highlight',
      value: 'Budget',
      target: target('Submit', { kind: 'other', text: 'Job details' }),
    });
    expect(from.target).toMatchObject({ kind: 'other', text: 'Job details' });
    expect(from.confirm).toBe(false);
    expect(cleanAction(action({ kind: 'highlight', value: null }))).toContain('which text');
  });

  it('always asks the person before a control that commits them, whatever the server said', () => {
    expect(ok({ target: target('Submit proposal'), confirm: false }).confirm).toBe(true);
    expect(ok({ target: target('Go', { type: 'submit' }) }).confirm).toBe(true);
    expect(ok({ kind: 'press', value: 'Enter', target: target('Pay now') }).confirm).toBe(true);
    expect(ok({ target: target('Next page') }).confirm).toBe(false);
    expect(ok({ target: target('Next page'), confirm: true }).confirm).toBe(true);
    // Opening an address commits nobody.
    expect(ok({ kind: 'open', value: 'https://a.example/apply', target: null }).confirm).toBe(
      false,
    );
  });

  it('keeps the fields of a read by name, with where each is on the page', () => {
    const cleaned = ok({
      kind: 'read',
      target: null,
      fields: [
        { name: 'title', label: 'Title', target: { kind: 'other', text: 'Job title' } },
        { name: 'budget', label: null, target: null },
        { name: 'Bad Name', target: null },
        { label: 'no name' },
      ],
    });
    expect(cleaned.fields.map((f) => [f.name, f.label, f.target?.text ?? null])).toEqual([
      ['title', 'Title', 'Job title'],
      ['budget', 'budget', null],
    ]);
    expect(cleaned.target).toBeNull();
  });

  it('keeps a rest, a question and the end as they are', () => {
    expect(ok({ kind: 'rest', seq: 0, seconds: 299.2, target: null })).toMatchObject({
      kind: 'rest',
      seconds: 300,
    });
    expect(ok({ kind: 'rest', seq: 0, seconds: null, target: null }).seconds).toBe(5);
    expect(ok({ kind: 'ask', target: null, message: ' Have a look ' }).message).toBe('Have a look');
    expect(ok({ kind: 'over', seq: 0, status: 'done', target: null })).toMatchObject({
      kind: 'over',
      status: 'done',
    });
    // A status it does not know is not "running".
    expect(ok({ kind: 'think', seq: 0, status: 'paused' }).status).toBe('stopped');
  });

  it('types an empty text as an empty text, and nothing into a click', () => {
    expect(ok({ kind: 'type', value: null }).value).toBe('');
    expect(ok({ kind: 'ask', target: null, value: 'x' }).value).toBeNull();
  });
});

describe('looksConsequential', () => {
  it('knows the words that commit a person', () => {
    const base = ok({}).target;
    const of = (label: string) => looksConsequential(base ? { ...base, label } : null);
    for (const label of ['Submit', 'Send message', 'Apply now', 'Place bid', 'Delete', 'Buy'])
      expect(of(label)).toBe(true);
    for (const label of ['Next', 'Show more', 'Save search', 'Applications'])
      expect(of(label)).toBe(false);
    expect(looksConsequential(null)).toBe(false);
  });
});
