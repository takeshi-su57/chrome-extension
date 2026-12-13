import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createPageAgent, PAGE_PACE, type PageAgent } from './page-agent';

const PAGE = `
  <form>
    <label>Title <input name="title" /></label>
    <label>Password <input name="pw" type="password" /></label>
    <button type="button" id="go">Create</button>
  </form>
`;

let agent: PageAgent;
/** Every wait the agent asked for, in order: the clock never really runs. */
let waits: number[];
const field = (name: string) => {
  const found = document.querySelector<HTMLInputElement>(`input[name="${name}"]`);
  if (!found) throw new Error(`no ${name}`);
  return found;
};
const refOf = (label: string) => {
  const found = agent.extract().elements.find((e) => e.label === label);
  if (!found) throw new Error(`no ${label}`);
  return found.ref;
};
const cursor = () => document.querySelector<HTMLElement>('[data-luckyplans-cursor]');

/** The editor of a real browser, enough of it: typed text goes in at the end and is heard. */
function withEditor() {
  const exec = vi.fn((command: string, _ui?: boolean, text?: string) => {
    const active = document.activeElement as HTMLInputElement | null;
    if (!active) return false;
    active.value = command === 'delete' ? '' : active.value + (text ?? '');
    active.dispatchEvent(new InputEvent('input', { bubbles: true, data: text ?? null }));
    return true;
  });
  (document as unknown as { execCommand: typeof exec }).execCommand = exec;
  return exec;
}

beforeEach(() => {
  document.body.innerHTML = PAGE;
  document.querySelector('[data-luckyplans-cursor]')?.remove();
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(400, 300, 200, 30),
  );
  Element.prototype.scrollIntoView = vi.fn();
  document.elementFromPoint = vi.fn(() => null);
  delete (document as unknown as { execCommand?: unknown }).execCommand;
  waits = [];
  agent = createPageAgent(null, {
    sleep: (ms) => {
      waits.push(ms);
      return Promise.resolve();
    },
    random: () => 0.5,
  });
});

describe('actPaced', () => {
  it('brings a drawn cursor to the element, says what it does, then clicks once', async () => {
    let clicks = 0;
    let cursorWhenClicked: string | null = null;
    document.querySelector('#go')?.addEventListener('click', () => {
      clicks++;
      cursorWhenClicked = cursor()?.textContent ?? null;
    });
    const result = await agent.actPaced({ action: 'click', control: true, ref: refOf('Create') });
    expect(result).toMatchObject({ ok: true, message: 'Clicked “Create”' });
    expect(clicks).toBe(1);
    // The cursor was there, with its caption, before the click happened.
    expect(cursorWhenClicked).toBe('LuckyPlans · Clicking “Create”');
    // Neither the cursor nor any part of it can be clicked or cover what is under it.
    for (const part of [cursor(), ...(cursor()?.querySelectorAll<HTMLElement>('*') ?? [])]) {
      expect(part?.style.getPropertyValue('pointer-events')).toBe('none');
    }
    // It ended inside the element, not at its exact centre or a corner.
    expect(cursor()?.style.getPropertyValue('transform')).toBe('translate(500.0px, 315.0px)');
    // Travelling took a person's time, and it rested on the element before acting.
    const total = waits.reduce((sum, ms) => sum + ms, 0);
    expect(total).toBeGreaterThan(PAGE_PACE.moveMinMs + PAGE_PACE.dwellMs[0]);
    expect(total).toBeLessThan(PAGE_PACE.moveMaxMs * 1.2 + PAGE_PACE.dwellMs[1]);
  });

  it('shows the reason it was given instead of its own words', async () => {
    await agent.actPaced({
      action: 'click',
      control: true,
      ref: refOf('Create'),
      caption: 'Filing the issue you asked for',
    });
    expect(cursor()?.textContent).toBe('LuckyPlans · Filing the issue you asked for');
  });

  it('types key by key through the editor, and the page hears the end of typing once', async () => {
    const exec = withEditor();
    const title = field('title');
    title.value = 'old';
    let changes = 0;
    title.addEventListener('change', () => changes++);
    const result = await agent.actPaced({
      action: 'type',
      control: true,
      ref: refOf('Title'),
      value: 'Hi there',
    });
    expect(result.message).toBe('Typed 8 characters into “Title”');
    expect(title.value).toBe('Hi there');
    expect(changes).toBe(1);
    // The old text was cleared, then one stroke per character.
    expect(exec.mock.calls.map(([command, , text]) => text ?? command)).toEqual([
      'delete',
      ...Array.from('Hi there'),
    ]);
    // A rest after the space, a key's time after a letter.
    expect(waits).toContain((PAGE_PACE.restMs[0] + PAGE_PACE.restMs[1]) / 2);
    expect(waits).toContain((PAGE_PACE.keyMs[0] + PAGE_PACE.keyMs[1]) / 2);
  });

  it('types a long text in a bounded number of strokes', async () => {
    const exec = withEditor();
    const text = 'word '.repeat(300).trim();
    await agent.actPaced({ action: 'type', control: true, ref: refOf('Title'), value: text });
    expect(field('title').value).toBe(text);
    expect(exec.mock.calls.length).toBeLessThanOrEqual(PAGE_PACE.maxStrokes);
  });

  it('falls back to typing at once where there is no editor', async () => {
    const result = await agent.actPaced({
      action: 'type',
      control: true,
      ref: refOf('Title'),
      value: 'Hello',
    });
    expect(result.ok).toBe(true);
    expect(field('title').value).toBe('Hello');
  });

  it('keeps every guard: no secrets, no control without the switch, nothing hidden', async () => {
    const exec = withEditor();
    const secret = await agent.actPaced({
      action: 'type',
      control: true,
      ref: refOf('Password'),
      value: 'hunter2',
    });
    expect(secret.ok).toBe(false);
    expect(field('pw').value).toBe('');
    expect(exec).not.toHaveBeenCalled();

    const off = await agent.actPaced({ action: 'click', control: false, ref: refOf('Create') });
    expect(off.message).toMatch(/Page control is off/);
    // Nothing was shown for something that was not going to happen.
    expect(cursor()).toBeNull();
  });

  it('does not act when the page changed while the cursor travelled', async () => {
    let clicks = 0;
    const go = document.querySelector<HTMLButtonElement>('#go');
    go?.addEventListener('click', () => clicks++);
    const slow = createPageAgent(null, {
      sleep: () => {
        // Meanwhile, the page disables the button.
        if (go) go.disabled = true;
        return Promise.resolve();
      },
      random: () => 0.5,
    });
    const ref = slow.extract().elements.find((e) => e.label === 'Create')?.ref;
    const result = await slow.actPaced({ action: 'click', control: true, ref });
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/disabled/);
    expect(clicks).toBe(0);
  });
});

describe('replayPaced', () => {
  const target = { kind: 'button', label: 'Create', ordinal: 0, matches: 1 };

  it('shows a step with its summary, and does it once', async () => {
    let clicks = 0;
    document.querySelector('#go')?.addEventListener('click', () => clicks++);
    const result = await agent.replayPaced({
      kind: 'click',
      control: true,
      target,
      summary: 'Create the issue',
    });
    expect(result.state).toBe('done');
    expect(clicks).toBe(1);
    expect(cursor()?.textContent).toBe('LuckyPlans · Create the issue');
  });

  it('only looks when asked to, without a cursor or a wait', async () => {
    const result = await agent.replayPaced({ kind: 'click', control: true, target, probe: true });
    expect(result.state).toBe('done');
    expect(cursor()).toBeNull();
    expect(waits).toEqual([]);
  });
});

describe('readPaced', () => {
  const PAGE_TO_READ = `
    <h1>Build a dashboard</h1>
    <p id="budget">Budget: $500</p>
    <form>
      <label>Title <input name="title" value="Senior dev" /></label>
      <label>Password <input name="pw" type="password" value="hunter2" /></label>
      <label for="level">Level</label>
      <select id="level" name="level"><option>Entry</option><option selected>Expert</option></select>
      <label>Remote <input name="remote" type="checkbox" checked /></label>
    </form>
  `;

  it('reads what the described elements say, with the cursor visiting each', async () => {
    document.body.innerHTML = PAGE_TO_READ;
    const result = await agent.readPaced({
      fields: [
        { name: 'heading', target: { kind: 'other', text: 'Build a dashboard' } },
        { name: 'budget', target: { kind: 'other', text: 'Budget: $500' } },
        { name: 'title', target: { kind: 'input', label: 'Title' } },
        { name: 'level', target: { kind: 'select', label: 'Level' } },
        { name: 'remote', target: { kind: 'input', label: 'Remote' } },
        { name: 'gone', target: { kind: 'button', label: 'Not here' } },
        { name: 'nowhere', target: null },
      ],
    });
    expect(result.values).toEqual({
      heading: 'Build a dashboard',
      budget: 'Budget: $500',
      title: 'Senior dev',
      level: 'Expert',
      remote: 'true',
    });
    expect(result.missing).toEqual(['gone', 'nowhere']);
    expect(cursor()).not.toBeNull();
    // It took its time: a move to each element it read.
    expect(waits.length).toBeGreaterThan(5);
  });

  it('never reads a secret, shown or not', async () => {
    document.body.innerHTML = PAGE_TO_READ;
    const fields = [{ name: 'pw', target: { kind: 'input', label: 'Password' } }];
    expect(await agent.readPaced({ fields })).toEqual({ values: {}, missing: ['pw'] });
    expect(agent.read({ fields })).toEqual({ values: {}, missing: ['pw'] });
    expect(cursor()).toBeNull();
    // A value that is a key is not read from an ordinary field either.
    field('title').value = 'ab'.repeat(32);
    expect(
      agent.read({ fields: [{ name: 'title', target: { kind: 'input', label: 'Title' } }] }),
    ).toEqual({ values: {}, missing: ['title'] });
  });
});
