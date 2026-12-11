import { beforeEach, describe, expect, it, vi } from 'vitest';

import { extractPage, highlightElement, PAGE_DOM, type PageElement } from './page-dom';

const PAGE = `
  <form id="signup">
    <h2>Create your account</h2>
    <label for="full">Name</label>
    <input id="full" name="full_name" type="text" value="Ann Secret" />
    <label>Work email <input name="email" type="email" placeholder="you@company.com" /></label>
    <input name="csrf" type="hidden" value="token-123" />
    <textarea aria-label="About you">private notes</textarea>
    <select name="plan"><option>Free</option></select>
    <input type="submit" value="Create account" />
  </form>
  <button title="Close">×</button>
  <a href="/login">Sign in</a>
  <a>not a link</a>
  <div role="button" aria-label="Menu"></div>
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

const extract = (max: number = PAGE_DOM.maxElements) => extractPage(max, PAGE_DOM.maxChars);

beforeEach(() => {
  delete (globalThis as { __luckyplansPage?: unknown }).__luckyplansPage;
  document.body.innerHTML = PAGE;
  withLayout();
});

describe('extractPage', () => {
  it('lists forms, fields, buttons and links with what names them', () => {
    const { elements, elementsTruncated, highlightedRef } = extract();
    expect(elements.map((e) => [e.kind, e.type, e.label, e.name])).toEqual([
      ['form', null, 'Create your account', 'signup'],
      ['input', 'text', 'Name', 'full_name'],
      ['input', 'email', 'Work email', 'email'],
      ['textarea', null, 'About you', null],
      ['select', null, null, 'plan'],
      ['button', 'submit', 'Create account', null],
      ['button', 'submit', '×', null],
      ['link', null, 'Sign in', null],
      ['button', null, 'Menu', null],
    ]);
    const [form, name, email] = elements as [PageElement, PageElement, PageElement];
    expect(name).toMatchObject({ formRef: form.ref, x: 10, y: 21, width: 200, height: 30 });
    expect(email.placeholder).toBe('you@company.com');
    expect(name.visible).toBe(true);
    expect(elementsTruncated).toBe(false);
    expect(highlightedRef).toBeNull();
  });

  it('never reads a field value, and skips hidden inputs', () => {
    const json = JSON.stringify(extract().elements);
    expect(json).not.toContain('Ann Secret');
    expect(json).not.toContain('private notes');
    expect(json).not.toContain('token-123');
    expect(json).not.toContain('csrf');
  });

  it('keeps an element’s ref between captures and gives new elements new refs', () => {
    const first = extract().elements;
    const extra = document.createElement('input');
    extra.name = 'coupon';
    must(document.querySelector('form')).prepend(extra);
    const second = extract().elements;
    const refOf = (list: typeof first, name: string) => list.find((e) => e.name === name)?.ref;
    expect(refOf(second, 'email')).toBe(refOf(first, 'email'));
    expect(first.map((e) => e.ref)).not.toContain(refOf(second, 'coupon'));
    expect(new Set(second.map((e) => e.ref)).size).toBe(second.length);
  });

  it('over the limit keeps forms and fields before links, in page order', () => {
    document.body.innerHTML =
      '<a href="/1">one</a><a href="/2">two</a><input name="q" /><a href="/3">three</a><button>Go</button>';
    const { elements, elementsTruncated } = extract(3);
    expect(elements.map((e) => e.label ?? e.name)).toEqual(['one', 'q', 'Go']);
    expect(elementsTruncated).toBe(true);
  });

  it('marks what is not rendered and cuts long labels', () => {
    document.body.innerHTML = `<button data-hidden>Gone</button><button>${'x'.repeat(500)}</button>`;
    const [gone, long] = extract().elements as [PageElement, PageElement];
    expect(gone.visible).toBe(false);
    expect(long.label).toHaveLength(PAGE_DOM.maxChars);
  });

  it('looks inside open shadow roots', () => {
    const host = document.createElement('div');
    host.attachShadow({ mode: 'open' }).innerHTML = '<input name="inner" />';
    document.body.append(host);
    expect(extract().elements.map((e) => e.name)).toContain('inner');
  });
});

describe('highlightElement', () => {
  const emailRef = () => must(extract().elements.find((e) => e.name === 'email')).ref;
  const email = () => must(document.querySelector<HTMLElement>('input[name="email"]'));

  it('outlines the element, scrolls to it and reports it in the next capture', () => {
    const ref = emailRef();
    expect(highlightElement(ref)).toEqual({ ok: true, message: null });
    expect(email().style.getPropertyValue('outline')).toContain('solid');
    expect(email().style.getPropertyPriority('outline')).toBe('important');
    expect(email().hasAttribute('data-luckyplans-highlight')).toBe(true);
    // eslint-disable-next-line @typescript-eslint/unbound-method
    expect(Element.prototype.scrollIntoView).toHaveBeenCalledOnce();
    expect(extract().highlightedRef).toBe(ref);
  });

  it('outlines one element at a time and puts the page’s own style back', () => {
    email().style.setProperty('outline', '1px dotted red');
    const refs = extract().elements;
    highlightElement(must(refs.find((e) => e.name === 'email')).ref);
    highlightElement(must(refs.find((e) => e.name === 'full_name')).ref);
    expect(email().style.getPropertyValue('outline')).toContain('dotted');
    expect(email().style.getPropertyValue('box-shadow')).toBe('');
    expect(document.querySelectorAll('[data-luckyplans-highlight]')).toHaveLength(1);
    expect(highlightElement(null)).toEqual({ ok: true, message: null });
    expect(document.querySelectorAll('[data-luckyplans-highlight]')).toHaveLength(0);
    expect(extract().highlightedRef).toBeNull();
  });

  it('refuses a ref it never issued, an element that left the page and a hidden one', () => {
    expect(highlightElement('e999')).toMatchObject({ ok: false });
    expect(highlightElement('body')).toMatchObject({ ok: false });
    const ref = emailRef();
    email().remove();
    expect(highlightElement(ref).message).toMatch(/no longer on the page/);
    document.body.innerHTML = '<button data-hidden>Gone</button>';
    expect(highlightElement(must(extract().elements[0]).ref).message).toMatch(/hidden/);
  });

  it('works before any capture was taken', () => {
    expect(highlightElement('e1')).toMatchObject({ ok: false });
    expect(highlightElement(null)).toEqual({ ok: true, message: null });
  });

  it('is self-contained: Chrome sends only the function’s own source to the page', () => {
    for (const fn of [extractPage, highlightElement]) {
      const source = fn.toString();
      expect(source).not.toMatch(/PAGE_DOM|__vite|import\(/);
    }
  });
});
