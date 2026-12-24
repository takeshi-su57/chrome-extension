import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  callPageAgent,
  createPageAgent,
  installPageAgent,
  looksLikeSecret,
  SECRET_NAME,
  PAGE_LIMITS,
  type PageActionRequest,
  type PageAgent,
  type PageElement,
} from './page-agent';

const PAGE = `
  <h1 id="title">Create your account</h1>
  <p>Total balance: <b id="balance">1,204.50 USD</b></p>
  <form id="signup">
    <h2>Sign up</h2>
    <label for="full">Name</label>
    <input id="full" name="full_name" type="text" value="Ann Secret" />
    <label>Work email <input name="email" type="email" placeholder="you@company.com" /></label>
    <label>Password <input name="pw" type="password" /></label>
    <label>Card number <input name="card" autocomplete="cc-number" /></label>
    <input name="csrf" type="hidden" value="token-123" />
    <textarea aria-label="About you">private notes</textarea>
    <select name="plan" aria-label="Plan"><option value="free">Free</option><option value="pro">Pro plan</option></select>
    <label><input type="checkbox" name="terms" /> I agree</label>
    <button type="submit" id="go">Create account</button>
    <button type="button" id="off" disabled>Not yet</button>
  </form>
  <a href="/login">Sign in</a>
  <a>not a link</a>
  <div role="tab" aria-label="Settings tab"></div>
  <span class="dup">Repeated</span><span class="dup">Repeated</span>
`;

/** happy-dom lays nothing out: give every element a box, as a real page would. */
function withLayout() {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const hidden = this.hasAttribute('data-hidden');
    return new DOMRect(10.4, 20.6, hidden ? 0 : 200, hidden ? 0 : 30);
  });
  Element.prototype.scrollIntoView = vi.fn();
}

/** The value, or a failed test when it is missing. */
function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('expected a value');
  return value;
}

let agent: PageAgent;
const el = (selector: string) => must(document.querySelector<HTMLElement>(selector));
const field = (selector: string) => must(document.querySelector<HTMLInputElement>(selector));
const listed = (name: string): PageElement =>
  must(agent.extract().elements.find((e) => e.name === name || e.label === name));
const act = (request: Partial<PageActionRequest> & { action: string }) =>
  agent.act({ control: true, ...request });

beforeEach(() => {
  document.body.innerHTML = PAGE;
  document.querySelector('[data-luckyplans-notice]')?.remove();
  withLayout();
  // Nothing covers anything unless a test says so.
  document.elementFromPoint = vi.fn(() => null);
  agent = createPageAgent();
});

describe('extract', () => {
  it('lists forms, fields, buttons and links with what names them', () => {
    const { elements, elementsTruncated, highlightedRef, pageId } = agent.extract();
    expect(elements.map((e) => [e.kind, e.type, e.label, e.name])).toEqual([
      ['form', null, 'Sign up', 'signup'],
      ['input', 'text', 'Name', 'full_name'],
      ['input', 'email', 'Work email', 'email'],
      ['input', 'password', 'Password', 'pw'],
      ['input', 'text', 'Card number', 'card'],
      ['textarea', null, 'About you', null],
      ['select', null, 'Plan', 'plan'],
      ['input', 'checkbox', 'I agree', 'terms'],
      ['button', 'submit', 'Create account', 'go'],
      ['button', 'button', 'Not yet', 'off'],
      ['link', null, 'Sign in', null],
      ['button', null, 'Settings tab', null],
    ]);
    const [form, name] = elements as [PageElement, PageElement];
    expect(name).toMatchObject({ formRef: form.ref, x: 10, y: 21, width: 200, height: 30 });
    expect(name.visible).toBe(true);
    expect(listed('off').disabled).toBe(true);
    expect(listed('go').disabled).toBe(false);
    expect(elementsTruncated).toBe(false);
    expect(highlightedRef).toBeNull();
    expect(pageId).toMatch(/^[0-9a-f]{12}$/);
  });

  it('never reads a field value into the list, and skips hidden inputs', () => {
    const json = JSON.stringify(agent.extract().elements);
    for (const secret of ['Ann Secret', 'private notes', 'token-123', 'csrf']) {
      expect(json).not.toContain(secret);
    }
  });

  it('keeps refs between captures; another document has another page id', () => {
    const first = agent.extract();
    const second = agent.extract();
    expect(second.elements.map((e) => e.ref)).toEqual(first.elements.map((e) => e.ref));
    expect(second.pageId).toBe(first.pageId);
    expect(createPageAgent().extract().pageId).not.toBe(first.pageId);
  });

  it('over the limit keeps forms and fields before links, in page order', () => {
    document.body.innerHTML =
      '<a href="/1">one</a><a href="/2">two</a><input name="q" /><a href="/3">three</a><button>Go</button>';
    const { elements, elementsTruncated } = agent.extract(3);
    expect(elements.map((e) => e.label ?? e.name)).toEqual(['one', 'q', 'Go']);
    expect(elementsTruncated).toBe(true);
  });

  it('looks inside open shadow roots', () => {
    const host = document.createElement('div');
    host.attachShadow({ mode: 'open' }).innerHTML = '<input name="inner" />';
    document.body.append(host);
    expect(agent.extract().elements.map((e) => e.name)).toContain('inner');
  });
});

describe('finding the target', () => {
  it('outlines any element by the text it shows, and lists it from then on', () => {
    const result = act({ action: 'highlight', targetText: '1,204.50 USD' });
    expect(result).toMatchObject({ ok: true, message: 'Outlined “1,204.50 USD”' });
    expect(el('#balance').hasAttribute('data-luckyplans-highlight')).toBe(true);
    const capture = agent.extract();
    expect(capture.highlightedRef).toBe(result.ref);
    expect(capture.elements.find((e) => e.ref === result.ref)).toMatchObject({
      kind: 'other',
      type: 'b',
      label: '1,204.50 USD',
    });
  });

  it('finds a field by its label or placeholder, a button by its text', () => {
    expect(act({ action: 'highlight', targetText: 'work email' }).ref).toBe(listed('email').ref);
    expect(act({ action: 'highlight', targetText: 'you@company.com' }).ref).toBe(
      listed('email').ref,
    );
    expect(act({ action: 'highlight', targetText: 'Create account' }).ref).toBe(listed('go').ref);
  });

  it('refuses text that is nowhere or in several places', () => {
    expect(act({ action: 'highlight', targetText: 'No such thing' }).message).toMatch(
      /Nothing on the page shows/,
    );
    expect(act({ action: 'highlight', targetText: 'Repeated' }).message).toMatch(/2 places/);
  });

  it('finds the control at a point, and refuses a point on a page that scrolled since', () => {
    const inner = document.createElement('span');
    inner.textContent = 'inner';
    el('#go').append(inner);
    document.elementFromPoint = vi.fn(() => inner);
    expect(act({ action: 'highlight', x: 50, y: 50, scrollY: 0 }).ref).toBe(listed('go').ref);
    expect(act({ action: 'highlight', x: 50, y: 50, scrollY: 400 }).message).toMatch(/scrolled/);
    document.elementFromPoint = vi.fn(() => document.body);
    expect(act({ action: 'highlight', x: 1, y: 1 }).message).toMatch(/background/);
    document.elementFromPoint = vi.fn(() => null);
    expect(act({ action: 'highlight', x: 1, y: 1 }).message).toMatch(/Nothing is at that point/);
  });

  it('refuses a request made for another document, an unknown ref and no target', () => {
    const ref = listed('go').ref;
    expect(act({ action: 'click', ref, pageId: 'other-page' }).message).toMatch(/reloaded/);
    expect(act({ action: 'click', ref: 'e999' }).message).toMatch(/no longer on the page/);
    expect(act({ action: 'click', ref: 'button#go' }).ok).toBe(false);
    expect(act({ action: 'click' }).message).toMatch(/No element was named/);
    el('#go').remove();
    expect(act({ action: 'click', ref }).message).toMatch(/no longer on the page/);
  });
});

describe('outlining', () => {
  it('outlines one element at a time and puts the page’s own style back', () => {
    const email = el('input[name="email"]');
    email.style.setProperty('outline', '1px dotted red');
    act({ action: 'highlight', ref: listed('email').ref });
    expect(email.style.getPropertyPriority('outline')).toBe('important');
    // eslint-disable-next-line @typescript-eslint/unbound-method
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
    act({ action: 'highlight', ref: listed('full_name').ref });
    expect(email.style.getPropertyValue('outline')).toContain('dotted');
    expect(document.querySelectorAll('[data-luckyplans-highlight]')).toHaveLength(1);
    expect(act({ action: 'clear-highlight' }).ok).toBe(true);
    expect(document.querySelectorAll('[data-luckyplans-highlight]')).toHaveLength(0);
    expect(agent.extract().highlightedRef).toBeNull();
  });

  it('works while page control is off', () => {
    expect(agent.act({ action: 'highlight', control: false, ref: listed('go').ref }).ok).toBe(true);
    expect(agent.act({ action: 'scroll', control: false, value: 'sideways' }).message).toMatch(
      /Scroll is one of/,
    );
  });
});

describe('clicking', () => {
  it('presses and clicks the element, outlines it and tells the person at the browser', () => {
    const heard: string[] = [];
    const go = el('#go');
    for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
      go.addEventListener(type, (event) => {
        event.preventDefault();
        heard.push(type);
      });
    }
    const result = act({ action: 'click', ref: listed('go').ref, expect: 'Create account' });
    expect(result).toEqual({
      ok: true,
      message: 'Clicked “Create account”',
      ref: listed('go').ref,
    });
    expect(heard).toEqual(['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']);
    expect(agent.extract().highlightedRef).toBe(result.ref);
    expect(el('[data-luckyplans-notice]').textContent).toBe(
      'LuckyPlans · Clicked “Create account”',
    );
  });

  it('ticks a checkbox like a person would', () => {
    expect(act({ action: 'click', ref: listed('terms').ref }).ok).toBe(true);
    expect(field('input[name="terms"]').checked).toBe(true);
  });

  it('does nothing while page control is off', () => {
    const clicked = vi.fn();
    el('#go').addEventListener('click', clicked);
    const result = agent.act({ action: 'click', control: false, ref: listed('go').ref });
    expect(result.message).toMatch(/Page control is off/);
    expect(clicked).not.toHaveBeenCalled();
    expect(document.querySelector('[data-luckyplans-notice]')).toBeNull();
  });

  it('refuses a disabled, hidden or covered element, and one whose label changed', () => {
    const clicked = vi.fn();
    document.body.addEventListener('click', clicked);
    expect(act({ action: 'click', ref: listed('off').ref }).message).toMatch(/is disabled/);
    const go = listed('go').ref;
    el('#go').textContent = 'Confirm payment';
    expect(act({ action: 'click', ref: go, expect: 'Create account' }).message).toBe(
      'That element now reads “Confirm payment”, not “Create account”: look at the new capture',
    );
    document.elementFromPoint = vi.fn(() => el('#title'));
    expect(act({ action: 'click', ref: go }).message).toMatch(/Something else covers/);
    el('#go').setAttribute('data-hidden', '');
    expect(act({ action: 'click', ref: go }).message).toMatch(/hidden/);
    expect(clicked).not.toHaveBeenCalled();
  });

  it('clicks a long label that the capture cut, even where the cut fell on a space', () => {
    const clicked = vi.fn();
    const card = el('#go');
    card.addEventListener('click', clicked);
    // 120 characters end on the space after "to 3", as on a job card.
    const text = `${'Featured Posted 20 minutes ago • Proposals: 50+ AI Engineer for Custom Chatbot Hourly: $50-$60 Expert Est. Time:'.padEnd(112, 'x')} 1 to 3 months`;
    expect(text[120 - 1]).toBe(' ');
    card.textContent = text;
    const ref = listed('go').ref;
    const captured = must(agent.extract().elements.find((e) => e.ref === ref));
    expect(captured.label?.length).toBe(119);
    expect(captured.label?.endsWith(' ')).toBe(false);
    expect(act({ action: 'click', ref, expect: captured.label }).ok).toBe(true);
    // Captured at another length: the start still names it.
    expect(act({ action: 'click', ref, expect: text.slice(0, 80) }).ok).toBe(true);
    // A short label must match whole.
    card.textContent = 'Delete all';
    expect(act({ action: 'click', ref, expect: 'Delete' }).ok).toBe(false);
    expect(clicked).toHaveBeenCalledTimes(2);
  });

  it('refuses an action it does not know', () => {
    expect(act({ action: 'eval', ref: listed('go').ref }).message).toMatch(/Unknown action/);
    expect(act({ action: 'submit', ref: listed('go').ref }).ok).toBe(false);
  });
});

describe('typing', () => {
  it('replaces the field’s text the way the page’s own code hears it', () => {
    const email = field('input[name="email"]');
    const heard: string[] = [];
    email.addEventListener('input', () => heard.push('input'));
    email.addEventListener('change', () => heard.push('change'));
    const result = act({ action: 'type', ref: listed('email').ref, value: 'ann@example.com' });
    expect(result.message).toBe('Typed 15 characters into “Work email”');
    expect(email.value).toBe('ann@example.com');
    expect(heard).toEqual(['input', 'change']);
    // The notice and the message never carry the text itself.
    expect(el('[data-luckyplans-notice]').textContent).not.toContain('ann@');
    expect(act({ action: 'type', ref: listed('email').ref, value: '' }).message).toBe(
      'Cleared “Work email”',
    );
    expect(email.value).toBe('');
  });

  it('types into a text area', () => {
    const about = listed('About you').ref;
    expect(act({ action: 'type', ref: about, value: 'Hello\nthere' }).ok).toBe(true);
    expect(field('textarea').value).toBe('Hello\nthere');
  });

  it('never types into a password, card or other secret field', () => {
    expect(act({ action: 'type', ref: listed('pw').ref, value: 'hunter2' }).message).toMatch(
      /Passwords are never typed/,
    );
    expect(act({ action: 'type', ref: listed('card').ref, value: '4111' }).message).toMatch(
      /looks like a field for a secret/,
    );
    el('input[name="email"]').setAttribute('placeholder', 'Your recovery phrase');
    expect(act({ action: 'type', ref: listed('email').ref, value: 'x' }).message).toMatch(
      /looks like a field for a secret/,
    );
    expect(field('input[name="pw"]').value).toBe('');
    expect(field('input[name="card"]').value).toBe('');
  });

  it('never types a private key or a recovery phrase anywhere', () => {
    const name = listed('full_name').ref;
    const phrase =
      'abandon ability able about above absent absorb abstract absurd abuse access act';
    expect(act({ action: 'type', ref: name, value: phrase }).message).toMatch(/recovery phrase/);
    expect(act({ action: 'type', ref: name, value: `0x${'ab'.repeat(32)}` }).ok).toBe(false);
    expect(field('#full').value).toBe('Ann Secret');
    expect(
      looksLikeSecret('twelve ordinary words do not make a phrase when One is capital ok'),
    ).toBe(false);
  });

  it('refuses what is not a text field, a read-only field and too much text', () => {
    expect(act({ action: 'type', ref: listed('go').ref, value: 'x' }).message).toMatch(
      /not a field that takes text/,
    );
    expect(act({ action: 'type', ref: listed('terms').ref, value: 'x' }).message).toMatch(
      /checkbox input/,
    );
    field('#full').readOnly = true;
    expect(act({ action: 'type', ref: listed('full_name').ref, value: 'x' }).message).toMatch(
      /read-only/,
    );
    const long = 'x'.repeat(PAGE_LIMITS.maxTypeChars + 1);
    expect(act({ action: 'type', ref: listed('email').ref, value: long }).message).toMatch(
      /At most 2000/,
    );
  });
});

describe('selecting and pressing keys', () => {
  it('selects an option by what it shows or by its value', () => {
    const plan = field('select');
    const changed = vi.fn();
    plan.addEventListener('change', changed);
    expect(act({ action: 'select', ref: listed('plan').ref, value: 'pro plan' }).message).toBe(
      'Selected “Pro plan” in “Plan”',
    );
    expect(plan.value).toBe('pro');
    expect(changed).toHaveBeenCalledOnce();
    expect(act({ action: 'select', ref: listed('plan').ref, value: 'free' }).ok).toBe(true);
    expect(act({ action: 'select', ref: listed('plan').ref, value: 'Gold' }).message).toBe(
      '“Plan” has no option “Gold”. It has: “Free”, “Pro plan”',
    );
    expect(act({ action: 'select', ref: listed('go').ref, value: 'x' }).message).toMatch(
      /not a select list/,
    );
  });

  it('presses Enter in a field to submit its form, and only the keys it knows', () => {
    const submitted = vi.fn((event: Event) => {
      event.preventDefault();
    });
    el('form').addEventListener('submit', submitted);
    const keys: string[] = [];
    el('input[name="email"]').addEventListener('keydown', (e) => keys.push(e.key));
    expect(act({ action: 'press', ref: listed('email').ref, value: 'Enter' }).message).toBe(
      'Pressed Enter on “Work email”',
    );
    expect(keys).toEqual(['Enter']);
    expect(submitted).toHaveBeenCalledOnce();
    expect(act({ action: 'press', ref: listed('email').ref, value: 'Escape' }).ok).toBe(true);
    expect(submitted).toHaveBeenCalledOnce();
    expect(act({ action: 'press', ref: listed('email').ref, value: 'F5' }).message).toMatch(
      /Only these keys/,
    );
  });
});

describe('installing', () => {
  it('keeps one agent per page, and is called by name from the background', async () => {
    delete (globalThis as { __luckyplansAgent?: unknown }).__luckyplansAgent;
    expect(() => callPageAgent('extract', null)).toThrow(/not installed/);
    const first = installPageAgent();
    expect(installPageAgent()).toBe(first);
    const capture = callPageAgent('extract', null) as { pageId: string };
    expect(capture.pageId).toBe(first.extract().pageId);
    // Actions are shown to the person as they happen, so the answer comes when they are over.
    const result = await callPageAgent('act', { action: 'clear-highlight', control: false });
    expect(result).toEqual({ ok: true, message: null, ref: null });
    // Chrome sends only this function's source: it must not lean on the module.
    expect(callPageAgent.toString()).not.toMatch(/PAGE_|__vite|import\(/);
  });
});

describe('what reads like a secret', () => {
  it('knows codes, keys, tokens and account numbers by the field’s name', () => {
    for (const name of [
      'Password',
      'Verification code',
      'Security code',
      'Authenticator code',
      'One-time code',
      'otp_code',
      'otpCode',
      'user_pin',
      'pin_code',
      'PIN',
      'API key',
      'access_token',
      'Refresh token',
      'ccnum',
      'Card no',
      'SSN',
      'Social security number',
      'IBAN',
      'Account number',
      'Routing no',
    ])
      expect(SECRET_NAME.test(name), name).toBe(true);
  });
  it('leaves ordinary fields alone', () => {
    for (const name of [
      'Email',
      'First name',
      'Title',
      'Shipping address',
      'Opinion',
      'Spinner',
      'Postal code',
      'Country code',
      'Company',
      'Message',
      'Search',
    ])
      expect(SECRET_NAME.test(name), name).toBe(false);
  });
  it('knows a key by its shape, whatever the field', () => {
    expect(looksLikeSecret(`sk-${'a1B2'.repeat(8)}`)).toBe(true);
    expect(looksLikeSecret(`ghp_${'a1B2'.repeat(9)}`)).toBe(true);
    expect(looksLikeSecret('xprv9s21ZrQH143K3QTDL4LXw2F7HEK3wJUD2nW2nRk4stbPy6cq3jPP')).toBe(true);
    expect(looksLikeSecret('5'.repeat(88))).toBe(true);
    expect(looksLikeSecret('-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXk\n-----END')).toBe(
      true,
    );
    for (const plain of ['sk-short', 'hello world', 'https://a.example/path?x=1', '0'.repeat(88)])
      expect(looksLikeSecret(plain), plain).toBe(false);
  });
});
