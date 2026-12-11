/**
 * The two functions page sharing runs inside the shared page
 * (scripting.executeScript, isolated world). Chrome sends a function's source
 * to the page, so each must be self-contained: no imports, no module-level
 * helpers, nothing from outside its own body. They are plain functions, so
 * the unit tests call them directly on a test document.
 *
 * `extractPage` lists the page's forms, fields, buttons and links and gives
 * each a ref ("e12"). `highlightElement` outlines the element behind a ref.
 * The refs live in the page's isolated world and die with the document: the
 * server and the page assistant can only name an element this code listed,
 * never send a selector or code. Field values are never read.
 */

export interface PageElement {
  ref: string;
  /** form, input, textarea, select, button or link. */
  kind: string;
  type: string | null;
  name: string | null;
  label: string | null;
  placeholder: string | null;
  formRef: string | null;
  /** Viewport position, CSS pixels. */
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
}

export interface PageExtract {
  text: string;
  viewportWidth: number;
  viewportHeight: number;
  elements: PageElement[];
  elementsTruncated: boolean;
  highlightedRef: string | null;
}

export interface HighlightResult {
  ok: boolean;
  message: string | null;
}

/** What both functions keep on the page's isolated-world global between calls. */
interface PageState {
  next: number;
  refs: WeakMap<Element, string>;
  byRef: Map<string, WeakRef<Element>>;
  highlighted: {
    ref: string;
    element: WeakRef<Element>;
    /** The element's own inline values, put back when the outline goes. */
    previous: [property: string, value: string, priority: string][];
  } | null;
}

export const PAGE_DOM = {
  maxElements: 400,
  maxChars: 120,
} as const;

/** Runs inside the page: must be self-contained. */
export function extractPage(maxElements: number, maxChars: number): PageExtract {
  const scope = globalThis as { __luckyplansPage?: PageState };
  const state: PageState = (scope.__luckyplansPage ??= {
    next: 1,
    refs: new WeakMap(),
    byRef: new Map(),
    highlighted: null,
  });

  const clean = (value: string | null | undefined): string | null => {
    const text = (value ?? '').replace(/\s+/g, ' ').trim();
    return text ? text.slice(0, maxChars) : null;
  };
  const textOf = (el: Element | null | undefined): string | null =>
    el ? clean((el as HTMLElement).innerText || el.textContent) : null;
  const refOf = (el: Element): string => {
    let ref = state.refs.get(el);
    if (!ref) {
      ref = `e${String(state.next++)}`;
      state.refs.set(el, ref);
      state.byRef.set(ref, new WeakRef(el));
    }
    return ref;
  };

  const BUTTON_INPUTS = ['button', 'submit', 'reset', 'image'];
  const kindOf = (el: Element): string | null => {
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role');
    if (tag === 'form') return 'form';
    if (tag === 'input') {
      const type = (el as HTMLInputElement).type;
      // A hidden input is nothing to look at, and its name may be a token's.
      if (type === 'hidden') return null;
      return BUTTON_INPUTS.includes(type) ? 'button' : 'input';
    }
    if (tag === 'textarea' || tag === 'select') return tag;
    if (tag === 'button' || role === 'button') return 'button';
    if (tag === 'a') return el.hasAttribute('href') ? 'link' : null;
    if (role === 'textbox' || (el as HTMLElement).isContentEditable) return 'textarea';
    return null;
  };

  // Document order, open shadow roots included.
  const SELECTOR =
    'form,input,textarea,select,button,a[href],[role="button"],[role="textbox"],[contenteditable=""],[contenteditable="true"]';
  const found: { el: Element; kind: string }[] = [];
  const HARD_CAP = 5_000;
  const visit = (root: Document | ShadowRoot) => {
    for (const el of root.querySelectorAll('*')) {
      if (found.length >= HARD_CAP) return;
      if (el.matches(SELECTOR)) {
        const kind = kindOf(el);
        if (kind) found.push({ el, kind });
      }
      if (el.shadowRoot) visit(el.shadowRoot);
    }
  };
  visit(document);

  // Over the limit, forms and fields stay and links go first.
  let chosen = found;
  let truncated = found.length >= HARD_CAP;
  if (found.length > maxElements) {
    truncated = true;
    const keep = new Set<Element>();
    for (const wanted of [(k: string) => k !== 'link', (k: string) => k === 'link']) {
      for (const f of found) {
        if (keep.size >= maxElements) break;
        if (wanted(f.kind)) keep.add(f.el);
      }
    }
    chosen = found.filter((f) => keep.has(f.el));
  }

  const labelOf = (el: Element, kind: string): string | null => {
    const aria = clean(el.getAttribute('aria-label'));
    if (aria) return aria;
    const labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy) {
      const joined = clean(
        labelledBy
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent ?? '')
          .join(' '),
      );
      if (joined) return joined;
    }
    if (kind === 'button') {
      const input = el as HTMLInputElement;
      return (
        textOf(el) ??
        (el.tagName === 'INPUT' ? clean(input.value || input.alt) : null) ??
        clean(el.getAttribute('title'))
      );
    }
    if (kind === 'link') {
      return (
        textOf(el) ??
        clean(el.getAttribute('title')) ??
        clean(el.querySelector('img')?.getAttribute('alt'))
      );
    }
    if (kind === 'form') {
      return (
        textOf(el.querySelector('legend,h1,h2,h3,h4,h5,h6')) ?? clean(el.getAttribute('title'))
      );
    }
    const labels = (el as HTMLInputElement).labels;
    return textOf(labels?.[0]) ?? textOf(el.closest('label')) ?? clean(el.getAttribute('title'));
  };

  const elements: PageElement[] = chosen.map(({ el, kind }) => {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const form =
      kind === 'form' ? null : ((el as HTMLInputElement).form ?? el.closest('form') ?? null);
    return {
      ref: refOf(el),
      kind,
      type:
        el.tagName === 'INPUT' || el.tagName === 'BUTTON'
          ? clean((el as HTMLInputElement).type)
          : null,
      name: clean(el.getAttribute('name')) ?? clean(el.id),
      label: labelOf(el, kind),
      placeholder: clean(el.getAttribute('placeholder')),
      formRef: form ? refOf(form) : null,
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      visible:
        rect.width > 0 &&
        rect.height > 0 &&
        style.visibility !== 'hidden' &&
        style.display !== 'none',
    };
  });

  // Refs of elements that left the page are forgotten.
  for (const [ref, weak] of state.byRef) {
    if (!weak.deref()?.isConnected) state.byRef.delete(ref);
  }
  const marked = state.highlighted?.element.deref();
  const highlightedRef =
    state.highlighted && marked?.isConnected && marked.hasAttribute('data-luckyplans-highlight')
      ? state.highlighted.ref
      : null;

  return {
    // body is null on some documents (e.g. a bare SVG), despite the DOM typings.
    text: (document.body as HTMLElement | null)?.innerText ?? '',
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    elements,
    elementsTruncated: truncated,
    highlightedRef:
      highlightedRef && elements.some((e) => e.ref === highlightedRef) ? highlightedRef : null,
  };
}

/**
 * Runs inside the page: must be self-contained. Outlines the element behind
 * `ref` (one at a time) and scrolls it into view; `null` removes the outline.
 * It only changes the element's outline and shadow, and puts them back.
 */
export function highlightElement(ref: string | null): HighlightResult {
  const scope = globalThis as { __luckyplansPage?: PageState };
  const state = scope.__luckyplansPage;
  const MARK = 'data-luckyplans-highlight';

  if (state?.highlighted) {
    const old = state.highlighted.element.deref() as HTMLElement | undefined;
    if (old) {
      old.removeAttribute(MARK);
      for (const [property, value, priority] of state.highlighted.previous) {
        if (value) old.style.setProperty(property, value, priority);
        else old.style.removeProperty(property);
      }
    }
    state.highlighted = null;
  }
  if (ref === null) return { ok: true, message: null };

  const el = state?.byRef.get(ref)?.deref() as HTMLElement | undefined;
  if (!state || !el?.isConnected) {
    return { ok: false, message: 'That element is no longer on the page (it changed or reloaded)' };
  }
  const style = getComputedStyle(el);
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0 || style.visibility === 'hidden') {
    return { ok: false, message: 'That element is hidden on the page' };
  }

  const outline: [string, string][] = [
    ['outline', '3px solid #f59e0b'],
    ['outline-offset', '2px'],
    ['box-shadow', '0 0 0 6px rgba(245, 158, 11, 0.35)'],
  ];
  state.highlighted = {
    ref,
    element: new WeakRef(el),
    previous: outline.map(([property]) => [
      property,
      el.style.getPropertyValue(property),
      el.style.getPropertyPriority(property),
    ]),
  };
  for (const [property, value] of outline) el.style.setProperty(property, value, 'important');
  el.setAttribute(MARK, '');
  el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  return { ok: true, message: null };
}
