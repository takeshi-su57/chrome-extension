import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createPageAgent } from './page-agent';
import { cleanLook, createPageLook, DEFAULT_LOOK, inkOn, tint } from './page-look';

const frame = () => document.querySelector<HTMLElement>('[data-luckyplans-frame]');
let root: ShadowRoot | null = null;
const bar = () => root?.querySelector<HTMLElement>('[role="status"]');
const on = (working = false) => ({ on: true, working, settings: DEFAULT_LOOK });

beforeEach(() => {
  vi.useFakeTimers();
  // The real root is closed, also to a test.
  // eslint-disable-next-line @typescript-eslint/unbound-method -- called with its element below
  const attach = Element.prototype.attachShadow;
  vi.spyOn(Element.prototype, 'attachShadow').mockImplementation(function (this: Element, init) {
    expect(init.mode).toBe('closed');
    return (root = attach.call(this, init));
  });
});
afterEach(() => {
  frame()?.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('createPageLook', () => {
  it('frames a page that may be controlled, with the Stop bar only while something is done', () => {
    const look = createPageLook(vi.fn());
    look.show(on());
    expect(frame()?.style.getPropertyValue('pointer-events')).toBe('none');
    expect(bar()?.style.display).toBe('none');
    look.show(on(true));
    expect(document.querySelectorAll('[data-luckyplans-frame]')).toHaveLength(1);
    expect(bar()?.style.display).toBe('flex');
    look.show({ ...on(), on: false });
    expect(frame()).toBeNull();
  });

  it('is put back when the page removed it, and goes when nobody renews it', () => {
    const look = createPageLook(vi.fn());
    look.show(on());
    frame()?.remove();
    look.show(on());
    expect(frame()).not.toBeNull();
    vi.advanceTimersByTime(19_000);
    look.show(on());
    vi.advanceTimersByTime(19_000);
    expect(frame()).not.toBeNull();
    vi.advanceTimersByTime(1_100);
    expect(frame()).toBeNull();
  });

  it('hides the bar for a screenshot, and shows it again even when nobody says so', () => {
    const look = createPageLook(vi.fn());
    look.show(on(true));
    void look.hold(true);
    expect(bar()?.style.display).toBe('none');
    vi.advanceTimersByTime(1_600);
    expect(bar()?.style.display).toBe('flex');
  });

  it('takes Stop from a person only, never from a script of the page', () => {
    const stop = vi.fn();
    createPageLook(stop).show(on(true));
    root?.querySelector('button')?.click();
    expect(stop).not.toHaveBeenCalled();
  });
});

it('does not do what was on its way when control ends', async () => {
  vi.useRealTimers();
  document.body.innerHTML = '<button id="go" type="button">Create</button>';
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(400, 300, 200, 30),
  );
  Element.prototype.scrollIntoView = vi.fn();
  document.elementFromPoint = vi.fn(() => null);
  let clicks = 0;
  document.querySelector('#go')?.addEventListener('click', () => clicks++);
  const agent = createPageAgent(null, {
    sleep: async () => {
      await agent.look({ on: false, working: false, settings: DEFAULT_LOOK });
    },
  });
  const ref = agent.extract().elements[0]?.ref;
  const result = await agent.actPaced({ action: 'click', control: true, ref });
  expect(result).toMatchObject({ ok: false, message: 'Stopped by the person at this browser' });
  expect(clicks).toBe(0);
});

it('takes only a colour, a pace and a yes or no from the server', () => {
  expect(cleanLook({ color: '#3366ff', pace: 'calm', captions: false })).toEqual({
    color: '#3366ff',
    pace: 'calm',
    captions: false,
  });
  expect(cleanLook({ color: 'red;}', pace: 'toString', captions: 'x' })).toEqual(DEFAULT_LOOK);
  expect(cleanLook(null)).toEqual(DEFAULT_LOOK);
  expect([inkOn('#3366ff'), inkOn('#ffcc00')]).toEqual(['#ffffff', '#000000']);
  expect(tint('#d97757', 0.5)).toBe('rgba(217, 119, 87, 0.5)');
});
