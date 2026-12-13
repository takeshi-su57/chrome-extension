import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  callPageAgent,
  createPageAgent,
  type PageAgent,
  type RecordedEvent,
  type RecordedTarget,
  type ReplayStepRequest,
} from './page-agent';

const PAGE = `
  <h1>Repository</h1>
  <section>
    <form id="issue">
      <h2>New issue</h2>
      <label for="t">Title</label>
      <input id="t" name="title" type="text" />
      <label>Password <input name="pw" type="password" /></label>
      <input name="attachment" type="file" aria-label="Attachment" />
      <textarea aria-label="Comment"></textarea>
      <select name="label" aria-label="Label"><option value="b">Bug</option><option value="f">Feature request</option></select>
      <label id="agree"><input type="checkbox" name="terms" /> I agree</label>
      <button type="submit" id="go">Create</button>
    </form>
  </section>
  <section>
    <h2>Open issues</h2>
    <button type="button" id="del1">Delete</button>
    <a href="/o/r/issues/1" id="first">Details</a>
  </section>
  <section>
    <h2>Closed issues</h2>
    <button type="button" id="del2">Delete</button>
    <a href="/o/r/pulls/7" id="second">Details</a>
    <button type="button" id="star" name="star">Star 41</button>
    <div id="plain">Just some text</div>
  </section>
`;

let agent: PageAgent;
let events: RecordedEvent[];
const el = (selector: string) => {
  const found = document.querySelector<HTMLElement>(selector);
  if (!found) throw new Error(`no ${selector}`);
  return found;
};
const field = (selector: string) => el(selector) as HTMLInputElement;
const target = (patch: Partial<RecordedTarget>): Partial<RecordedTarget> => ({
  kind: 'button',
  ...patch,
});
const replay = (request: Partial<ReplayStepRequest>) =>
  agent.replay({ kind: 'click', control: true, target: null, ...request });
/** Counts the clicks an element hears. */
const clicks = (selector: string) => {
  const heard = { count: 0 };
  el(selector).addEventListener('click', (event) => {
    event.preventDefault();
    heard.count++;
  });
  return heard;
};

beforeEach(() => {
  document.body.innerHTML = PAGE;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(10, 20, 200, 30),
  );
  Element.prototype.scrollIntoView = vi.fn();
  document.elementFromPoint = vi.fn(() => null);
  events = [];
  agent = createPageAgent((event) => events.push(event), { recordUntrusted: true });
});

describe('replay: finding the element again', () => {
  it('finds an element by what it is and reads', () => {
    const heard = clicks('#go');
    const result = replay({ target: target({ label: 'Create' }) });
    expect(result).toMatchObject({ state: 'done', message: 'Clicked “Create”' });
    expect(heard.count).toBe(1);
    // The same ref the next capture lists it under.
    expect(agent.extract().elements.find((e) => e.ref === result.ref)?.label).toBe('Create');
  });

  it('waits when the element is not there, without touching the page', () => {
    expect(replay({ target: target({ label: 'Merge' }) })).toEqual({
      state: 'waiting',
      message: 'No button “Merge” on the page',
      ref: null,
    });
    expect(replay({ target: target({ kind: 'input', label: 'Create' }) }).message).toBe(
      'No field “Create” on the page',
    );
  });

  it('tells apart elements that read the same by their heading, address and position', () => {
    const first = clicks('#del1');
    const second = clicks('#del2');
    replay({
      target: target({ label: 'Delete', context: 'Closed issues', ordinal: 1, matches: 2 }),
    });
    expect([first.count, second.count]).toEqual([0, 1]);

    // The heading is gone from the description: the position still tells, while the count is the same.
    replay({ target: target({ label: 'Delete', ordinal: 0, matches: 2 }) });
    expect([first.count, second.count]).toEqual([1, 1]);

    const link = clicks('#second');
    replay({
      target: target({ kind: 'link', label: 'Details', href: 'http://localhost:3000/o/r/pulls/9' }),
    });
    // Not the same address, but the same kind of address.
    expect(link.count).toBe(1);
  });

  it('refuses to guess between elements it cannot tell apart', () => {
    const first = clicks('#del1');
    const second = clicks('#del2');
    // Recorded when there were three: the position means nothing now.
    const result = replay({ target: target({ label: 'Delete', ordinal: 1, matches: 3 }) });
    expect(result.state).toBe('waiting');
    expect(result.message).toBe(
      '2 elements on the page are a button “Delete”: the replay cannot tell which one was meant',
    );
    expect([first.count, second.count]).toEqual([0, 0]);
  });

  it('falls back on the element’s own name when its label changed', () => {
    const heard = clicks('#star');
    expect(replay({ target: target({ label: 'Star 39', name: 'star' }) }).state).toBe('done');
    expect(heard.count).toBe(1);
  });

  it('finds an element that is not a control by its text', () => {
    const heard = clicks('#plain');
    const result = replay({ target: target({ kind: 'other', text: 'Just some text' }) });
    expect(result.state).toBe('done');
    expect(heard.count).toBe(1);
    expect(replay({ target: target({ kind: 'other', text: 'Not here' }) })).toMatchObject({
      state: 'waiting',
      message: 'Nothing on the page reads “Not here”',
    });
  });

  it('describes with the recorder’s own words: what was recorded is found', () => {
    agent.record(true);
    el('#del2').dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }));
    agent.record(false);
    const recorded = events[0]?.target;
    expect(recorded).toMatchObject({ label: 'Delete', context: 'Closed issues', ordinal: 1 });
    const heard = clicks('#del2');
    expect(replay({ target: recorded }).state).toBe('done');
    expect(heard.count).toBe(1);
  });
});

describe('replay: acting, with its checks', () => {
  it('only looks when asked to probe', () => {
    const heard = clicks('#go');
    expect(replay({ target: target({ label: 'Create' }), probe: true })).toMatchObject({
      state: 'done',
      message: null,
    });
    expect(heard.count).toBe(0);
  });

  it('waits for an element that is hidden, disabled or covered', () => {
    (el('#go') as HTMLButtonElement).disabled = true;
    expect(replay({ target: target({ label: 'Create' }) })).toMatchObject({
      state: 'waiting',
      message: '“Create” is disabled on the page',
    });
    (el('#go') as HTMLButtonElement).disabled = false;
    document.elementFromPoint = vi.fn(() => el('#plain'));
    expect(replay({ target: target({ label: 'Create' }) })).toMatchObject({
      state: 'waiting',
      message: 'Something else covers “Create” on the page',
    });
  });

  it('types, selects and presses as the recording says', () => {
    const title = target({ kind: 'input', label: 'Title', name: 'title' });
    expect(replay({ kind: 'type', target: title, value: 'Fix login' }).state).toBe('done');
    expect(field('#t').value).toBe('Fix login');

    const label = target({ kind: 'select', label: 'Label' });
    expect(replay({ kind: 'select', target: label, value: 'Feature request' })).toMatchObject({
      state: 'done',
      message: 'Selected “Feature request” in “Label”',
    });
    expect(field('[name=label]').value).toBe('f');
    expect(replay({ kind: 'select', target: label, value: 'Question' }).state).toBe('failed');

    const keys: string[] = [];
    el('#t').addEventListener('keydown', (event) => keys.push(event.key));
    el('#issue').addEventListener('submit', (event) => {
      event.preventDefault();
    });
    expect(replay({ kind: 'press', target: title, value: 'Escape' }).state).toBe('done');
    expect(keys).toEqual(['Escape']);
    expect(replay({ kind: 'press', target: title, value: 'F5' }).state).toBe('failed');
  });

  it('never types into a secret field, whatever the plan says', () => {
    const result = replay({
      kind: 'type',
      target: target({ kind: 'input', label: 'Password' }),
      value: 'hunter2',
    });
    expect(result.state).toBe('failed');
    expect(result.message).toMatch(/Passwords are never typed for you/);
    expect(field('[name=pw]').value).toBe('');
  });

  it('leaves a checkbox as the recording left it', () => {
    const box = target({ kind: 'input', label: 'I agree', type: 'checkbox' });
    expect(replay({ target: box, expectChecked: true }).state).toBe('done');
    expect(field('[name=terms]').checked).toBe(true);
    // Already ticked: clicking again would untick it.
    expect(replay({ target: box, expectChecked: true })).toMatchObject({
      state: 'done',
      message: '“I agree” is already on',
    });
    expect(field('[name=terms]').checked).toBe(true);
    expect(replay({ target: box, expectChecked: false }).state).toBe('done');
    expect(field('[name=terms]').checked).toBe(false);

    // A page that undoes the tick: the check says so.
    el('[name=terms]').addEventListener('click', (event) => {
      event.preventDefault();
    });
    const undone = replay({ target: box, expectChecked: true });
    expect(undone.state).toBe('failed');
    expect(undone.message).toMatch(/is off after the click, not on as in the recording/);
  });

  it('does nothing without the control switch, and nothing it does not know', () => {
    const heard = clicks('#go');
    expect(replay({ target: target({ label: 'Create' }), control: false })).toMatchObject({
      state: 'failed',
      message: expect.stringContaining('Page control is off') as string,
    });
    expect(replay({ kind: 'run-script', target: target({ label: 'Create' }) }).state).toBe(
      'failed',
    );
    expect(replay({ kind: 'click', target: null }).state).toBe('failed');
    expect(heard.count).toBe(0);
  });

  it('is not recorded: what a replay does is not the person’s doing', () => {
    agent.record(true);
    replay({ target: target({ label: 'Create' }) });
    replay({ kind: 'type', target: target({ kind: 'input', label: 'Title' }), value: 'x' });
    agent.record(false);
    expect(events).toEqual([]);
  });
});

describe('replay: steps that are the person’s', () => {
  const password = target({ kind: 'input', label: 'Password', type: 'password' });

  it('points at the field and waits; never fills it in', () => {
    const result = replay({
      kind: 'manual',
      target: password,
      summary: 'Type into “Password” yourself',
    });
    expect(result).toMatchObject({ state: 'waiting', message: 'Waiting for you at “Password”' });
    expect(field('[name=pw]').value).toBe('');
    expect(el('[name=pw]').hasAttribute('data-luckyplans-highlight')).toBe(true);
    expect(document.querySelector('[data-luckyplans-notice]')?.textContent).toContain(
      'Replay is waiting for you: Type into “Password” yourself',
    );
  });

  it('goes on once the person has filled it in and left the field', () => {
    field('[name=pw]').focus();
    field('[name=pw]').value = 'hunter2';
    expect(replay({ kind: 'manual', target: password }).state).toBe('waiting');
    field('[name=pw]').blur();
    const result = replay({ kind: 'manual', target: password });
    expect(result).toMatchObject({ state: 'done', message: 'You filled in “Password”' });
    // What they typed is theirs: it is in no answer.
    expect(JSON.stringify(result)).not.toContain('hunter2');
  });

  it('waits for a file to be picked', () => {
    const file = target({ kind: 'input', label: 'Attachment', type: 'file' });
    expect(replay({ kind: 'manual', target: file }).state).toBe('waiting');
  });
});

describe('callPageAgent', () => {
  it('reaches replay on the installed agent', async () => {
    (globalThis as { __luckyplansAgent?: unknown }).__luckyplansAgent = agent;
    const heard = clicks('#go');
    const result = await callPageAgent('replay', {
      kind: 'click',
      control: true,
      target: target({ label: 'Create' }),
    });
    expect(result).toMatchObject({ state: 'done' });
    expect(heard.count).toBe(1);
    delete (globalThis as { __luckyplansAgent?: unknown }).__luckyplansAgent;
  });
});
