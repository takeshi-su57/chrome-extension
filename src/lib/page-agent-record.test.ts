import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { callPageAgent, createPageAgent, type PageAgent, type RecordedEvent } from './page-agent';

const PAGE = `
  <h1>Repository</h1>
  <section>
    <form id="issue">
      <h2>New issue</h2>
      <label for="t">Title</label>
      <input id="t" name="title" type="text" />
      <label>Password <input name="pw" type="password" /></label>
      <label>Card number <input name="card" autocomplete="cc-number" /></label>
      <textarea aria-label="Comment"></textarea>
      <select name="label" aria-label="Label"><option value="b">Bug</option><option value="f">Feature request</option></select>
      <label id="agree"><input type="checkbox" name="terms" /> I agree</label>
      <button type="submit" id="go"><svg id="icon"></svg>Create</button>
    </form>
  </section>
  <section>
    <h2>Danger zone</h2>
    <button type="button" id="del1">Delete</button>
    <button type="button" id="del2">Delete</button>
    <a href="/o/r/pulls" id="pulls">Pull requests</a>
    <div id="plain">Just some text</div>
    <input id="combo" role="combobox" aria-label="Assignee" />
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
const fire = (target: Element, type: string, init: Record<string, unknown> = {}) =>
  target.dispatchEvent(
    type === 'keydown'
      ? new KeyboardEvent(type, { bubbles: true, composed: true, ...init })
      : new Event(type, { bubbles: true, composed: true, ...init }),
  );
/** What a person's typing does: the value changes, then the field hears about it. */
const typeInto = (input: HTMLInputElement, value: string) => {
  input.value = value;
  fire(input, 'input');
};
const said = () => events.map((e) => [e.kind, e.target.label ?? e.target.tag, e.value]);

beforeEach(() => {
  document.body.innerHTML = PAGE;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(10.4, 20.6, 200, 30),
  );
  Element.prototype.scrollIntoView = vi.fn();
  document.elementFromPoint = vi.fn(() => null);
  events = [];
  agent = createPageAgent((event) => events.push(event), { recordUntrusted: true });
  agent.record(true);
});

afterEach(() => {
  // Stop listening: the next test's page is not this agent's to hear.
  events = [];
  agent.record(false);
});

describe('record', () => {
  it('hears nothing until it is turned on, and nothing after it is turned off', () => {
    const quiet: RecordedEvent[] = [];
    const other = createPageAgent((event) => quiet.push(event), { recordUntrusted: true });
    fire(el('#del1'), 'click');
    expect(quiet).toHaveLength(0);
    expect(other.record(true)).toBe(true);
    fire(el('#del1'), 'click');
    expect(quiet).toHaveLength(1);
    expect(other.record(false)).toBe(false);
    fire(el('#del1'), 'click');
    expect(quiet).toHaveLength(1);
  });

  it('cannot be turned on without somewhere to report to', () => {
    expect(createPageAgent().record(true)).toBe(false);
  });

  it('records only real input: scripted events are not the person’s', () => {
    const real: RecordedEvent[] = [];
    const strict = createPageAgent((event) => real.push(event));
    strict.record(true);
    fire(el('#del1'), 'click');
    el('#del1').click();
    strict.record(false);
    expect(real).toHaveLength(0);
  });

  it('describes a clicked button so it can be found again', () => {
    fire(el('#icon'), 'click'); // the icon inside the button: the button is what was clicked
    expect(events).toHaveLength(1);
    const [first] = events;
    if (!first) throw new Error('nothing recorded');
    const { kind, target, value, pageId, at } = first;
    expect(kind).toBe('click');
    expect(value).toBeNull();
    expect(pageId).toBe(agent.extract().pageId);
    expect(Number.isNaN(Date.parse(at))).toBe(false);
    expect(target).toMatchObject({
      kind: 'button',
      type: 'submit',
      tag: 'button',
      label: 'Create',
      formLabel: 'New issue',
      context: 'New issue',
      ordinal: 0,
      matches: 1,
      x: 10,
      width: 200,
    });
    expect(target.ref).toMatch(/^e\d+$/);
    // The same ref the capture lists it under.
    expect(agent.extract().elements.find((e) => e.ref === target.ref)?.label).toBe('Create');
  });

  it('tells apart elements that read the same', () => {
    fire(el('#del2'), 'click');
    expect(events[0]?.target).toMatchObject({
      label: 'Delete',
      context: 'Danger zone',
      ordinal: 1,
      matches: 2,
    });
  });

  it('records a link with where it goes, and any other element by its text', () => {
    fire(el('#pulls'), 'click');
    fire(el('#plain'), 'click');
    expect(events[0]?.target).toMatchObject({ kind: 'link', label: 'Pull requests' });
    expect(events[0]?.target.href).toMatch(/\/o\/r\/pulls$/);
    expect(events[1]?.target).toMatchObject({
      kind: 'other',
      tag: 'div',
      label: 'Just some text',
      ordinal: null,
    });
    // Listed from now on, like an element found by point or text.
    expect(agent.extract().elements.some((e) => e.ref === events[1]?.target.ref)).toBe(true);
  });

  it('records typed text once, when the person is done with the field', () => {
    const title = field('#t');
    fire(title, 'click'); // putting the caret in the field is not a step
    typeInto(title, 'Fix');
    typeInto(title, 'Fix login');
    expect(events).toHaveLength(0);
    fire(title, 'change');
    fire(title, 'focusout');
    expect(said()).toEqual([['type', 'Title', 'Fix login']]);
    expect(events[0]?.redacted).toBe(false);
  });

  it('reports typed text before the click that follows it', () => {
    typeInto(field('#t'), 'Fix login');
    fire(el('#go'), 'click');
    expect(said()).toEqual([
      ['type', 'Title', 'Fix login'],
      ['click', 'Create', null],
    ]);
  });

  it('never reports what was typed into a secret field, or text that looks like a key', () => {
    typeInto(field('[name=pw]'), 'hunter2');
    typeInto(field('[name=card]'), '4111 1111 1111 1111');
    typeInto(field('#t'), `0x${'ab'.repeat(32)}`);
    agent.record(false); // turning it off reports what is still unreported
    expect(events.map((e) => [e.target.label, e.value, e.redacted])).toEqual([
      ['Password', null, true],
      ['Card number', null, true],
      ['Title', null, true],
    ]);
    expect(JSON.stringify(events)).not.toMatch(/hunter2|4111|abab/);
  });

  it('records a chosen option by what it reads', () => {
    const select = field('[name=label]');
    select.value = 'f';
    fire(select, 'click');
    fire(select, 'change');
    expect(said()).toEqual([['select', 'Label', 'Feature request']]);
  });

  it('records what a checkbox became, once (not the label’s click too)', () => {
    const box = field('[name=terms]');
    fire(el('#agree'), 'click'); // the browser then clicks the box
    box.checked = true;
    fire(box, 'click');
    fire(box, 'change');
    expect(said()).toEqual([['click', 'I agree', 'checked']]);
  });

  it('records Enter with the text before it, then the submit', () => {
    const title = field('#t');
    typeInto(title, 'Fix login');
    fire(title, 'keydown', { key: 'Enter' });
    fire(el('#issue'), 'submit');
    fire(title, 'change'); // nothing new to say
    expect(said()).toEqual([
      ['type', 'Title', 'Fix login'],
      ['press', 'Title', 'Enter'],
      ['submit', 'New issue', null],
    ]);
  });

  it('takes Enter in a box of several lines for a new line, unless the page sends the text', async () => {
    vi.useFakeTimers();
    try {
      const comment = field('textarea');
      typeInto(comment, 'first line');
      fire(comment, 'keydown', { key: 'Enter' });
      comment.value = 'first line\n';
      await vi.advanceTimersByTimeAsync(100);
      expect(events).toHaveLength(0);

      // A chat box: Enter sends, and the page empties the field.
      fire(comment, 'keydown', { key: 'Enter' });
      const sent = comment.value;
      comment.value = '';
      await vi.advanceTimersByTimeAsync(100);
      expect(said()).toEqual([
        ['type', 'Comment', sent],
        ['press', 'Comment', 'Enter'],
      ]);

      // Ctrl+Enter is a command wherever it is pressed.
      typeInto(comment, 'second');
      fire(comment, 'keydown', { key: 'Enter', ctrlKey: true });
      expect(said().slice(2)).toEqual([
        ['type', 'Comment', 'second'],
        ['press', 'Comment', 'Enter'],
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('records Escape, and arrows only where they pick from a list', () => {
    fire(el('#t'), 'keydown', { key: 'ArrowDown' });
    fire(el('#t'), 'keydown', { key: 'a' });
    fire(el('#t'), 'keydown', { key: 'Enter', shiftKey: true });
    fire(el('[name=label]'), 'keydown', { key: 'ArrowDown' });
    expect(events).toHaveLength(0);
    fire(el('#combo'), 'keydown', { key: 'ArrowDown' });
    fire(el('#del1'), 'keydown', { key: 'ArrowRight' });
    fire(el('#t'), 'keydown', { key: 'Escape' });
    expect(said()).toEqual([
      ['press', 'Assignee', 'ArrowDown'],
      ['press', 'Delete', 'ArrowRight'],
      ['press', 'Title', 'Escape'],
    ]);
  });

  it('does not record what the agent itself does on request', () => {
    const { elements, pageId } = agent.extract();
    const title = elements.find((e) => e.label === 'Title');
    const result = agent.act({
      action: 'type',
      control: true,
      pageId,
      ref: title?.ref,
      value: 'typed by an admin',
    });
    expect(result.ok).toBe(true);
    fire(el('#t'), 'focusout');
    expect(events).toHaveLength(0);
  });

  it('survives a sink that throws: the page goes on', () => {
    const broken = createPageAgent(
      () => {
        throw new Error('gone');
      },
      { recordUntrusted: true },
    );
    broken.record(true);
    expect(() => fire(el('#del1'), 'click')).not.toThrow();
    broken.record(false);
  });
});

describe('callPageAgent', () => {
  it('tells the installed agent whether the person is recording, with every call', () => {
    const record = vi.fn((on: boolean) => on);
    const scope = globalThis as { __luckyplansAgent?: unknown };
    scope.__luckyplansAgent = { extract: () => 'extracted', act: () => 'acted', record };
    try {
      expect(callPageAgent('extract', null, true)).toBe('extracted');
      expect(record).toHaveBeenLastCalledWith(true);
      expect(callPageAgent('act', {}, false)).toBe('acted');
      expect(record).toHaveBeenLastCalledWith(false);
      expect(callPageAgent('record', null, true)).toBe(true);
      expect(record).toHaveBeenCalledTimes(3);
      callPageAgent('extract', null);
      expect(record).toHaveBeenCalledTimes(3);
    } finally {
      delete scope.__luckyplansAgent;
    }
  });
});
