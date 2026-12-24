/**
 * The page agent: the only code page sharing runs inside a shared page. It
 * is installed in the tab's isolated world by the `page-agent` unlisted
 * script (entrypoints/page-agent.ts) and called by the background through
 * `callPageAgent` (page-share-controller.ts).
 *
 * It does three things:
 *  - `extract`: lists the page's forms, fields, buttons and links, gives each
 *    a ref ("e12") and reports the page's text. Field values are never read
 *    into what is sent.
 *  - `act`: outlines, scrolls to, clicks, types into, selects in or presses a
 *    key on ONE element, and says what it did.
 *  - `record`: while the person records (the side panel's "Record" button),
 *    reports what THEY do on the page: clicks, typed text, chosen options,
 *    key presses and form submits, each with a description of the element
 *    that can find it again on a later visit. Only real input counts
 *    (trusted events): what `act` does and what the page scripts is not
 *    recorded. Text typed into a secret field is never reported.
 *  - `replay`: runs ONE step of a replay of the person's own recording: it
 *    finds the step's element again by its recorded description (what it is
 *    and reads, never a selector) and clicks, types, selects or presses as
 *    `act` would, under the same guards; or, for a step that is the
 *    person's (a secret to type, a file to pick), points at the element and
 *    says whether they have done it. An element that is not there, or not
 *    the only one it could be, is not acted on.
 *
 * What an action may name: a ref this agent issued, a point of the viewport,
 * or text the page shows. Never a selector, HTML or code: the server and the
 * page assistant cannot make this file look anything up but those three.
 *
 * Guards that hold whatever the server sends (SECURITY.md, "Page control"):
 *  - a request for another document (the page reloaded: `pageId` differs), a
 *    point on a page that scrolled since, or an element whose label changed
 *    since (`expect`) is refused;
 *  - hidden, disabled and covered elements are not acted on;
 *  - nothing is typed into password, card, one-time-code or other secret
 *    fields, and nothing that looks like a private key or recovery phrase is
 *    typed anywhere;
 *  - every click, typed text, selection and key press shows a notice on the
 *    page, and (`actPaced`, `replayPaced`, what the background calls) is
 *    shown as it happens: a drawn cursor travels to the element with a
 *    caption, at a person's pace.
 * Whether control is allowed at all is the background's decision (the side
 * panel's "Allow page control" switch); this file is told with `control`.
 */

import {
  canAnimate,
  createPageLook,
  DEFAULT_LOOK,
  LOOK,
  LOOK_PACES,
  play,
  setStyles,
  tint,
  type LookRequest,
} from './page-look';
import { sameShape } from './page-replay';

export const PAGE_AGENT_VERSION = 9;

/**
 * How fast the agent acts when a person can watch (`actPaced`, `replayPaced`):
 * a person's pace, with the small variation a hand has, so what happens on
 * the page can be followed and a site is never worked faster than by hand.
 * It is for the person watching, not a disguise: nothing here hides from a
 * site that the actions are scripted (SECURITY.md, "Seen while it acts").
 */
export const PAGE_PACE = {
  /** Moving the drawn cursor: a base time plus time per pixel, within bounds. */
  moveBaseMs: 220,
  moveMsPerPx: 0.9,
  moveMinMs: 280,
  moveMaxMs: 1_400,
  /** Resting on the element before acting, so the eye catches up. */
  dwellMs: [180, 450],
  /** Typing: per key, with longer rests after a space or punctuation. */
  keyMs: [45, 120],
  restMs: [140, 320],
  /** Text is typed in at most this many strokes, so a long text does not take minutes. */
  maxStrokes: 160,
  /** Waiting for a smooth scroll to settle. */
  scrollSettleMs: 1_600,
  /** The cursor fades away when nothing was done for this long. */
  idleMs: 6_000,
  frameMs: 16,
} as const;

/** A captured label this long, cut, still names the element when the page's text starts with it. */
const SAME_PREFIX_CHARS = 40;

export const PAGE_LIMITS = {
  maxElements: 400,
  maxChars: 120,
  /** Elements found by point or text that the list keeps until the page reloads. */
  maxPinned: 50,
  maxTypeChars: 2_000,
  maxTargetTextChars: 200,
  /** What one field of a run's read step may hold, and how many fields one step reads. */
  maxReadChars: 20_000,
  maxReadFields: 40,
} as const;

export interface PageElement {
  ref: string;
  /** form, input, textarea, select, button, link, or other (found by point or text). */
  kind: string;
  /** The input type; for "other", the tag name. */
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
  disabled: boolean;
}

export interface PageExtract {
  /** Names this document: a request made for another one is refused. */
  pageId: string;
  text: string;
  viewportWidth: number;
  viewportHeight: number;
  scrollX: number;
  scrollY: number;
  elements: PageElement[];
  elementsTruncated: boolean;
  highlightedRef: string | null;
}

export const VIEW_ACTIONS = ['highlight', 'clear-highlight', 'scroll'] as const;
/** Actions that change the page: only while "Allow page control" is on. */
export const CONTROL_ACTIONS = ['click', 'type', 'select', 'press'] as const;
export type PageActionType = (typeof VIEW_ACTIONS)[number] | (typeof CONTROL_ACTIONS)[number];

export const PRESS_KEYS = [
  'Enter',
  'Escape',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
] as const;
export const SCROLL_MOVES = ['down', 'up', 'top', 'bottom'] as const;

export interface PageActionRequest {
  action: string;
  /** The background's switch: without it, control actions are refused here too. */
  control: boolean;
  /** The document the request was made for (from a capture). */
  pageId?: string | null;
  /** Target, one of: a ref, a viewport point, or text the page shows. */
  ref?: string | null;
  x?: number | null;
  y?: number | null;
  targetText?: string | null;
  /** For a point: where the page was scrolled in the capture it was picked from. */
  scrollX?: number | null;
  scrollY?: number | null;
  /** The text to type, the option to select, the key to press, or the scroll move. */
  value?: string | null;
  /** The label the element had when the request was made. */
  expect?: string | null;
  /** Shown next to the cursor while it happens: what is being done, and why. */
  caption?: string | null;
}

export interface PageActionResult {
  ok: boolean;
  message: string | null;
  /** The element acted on, as the next capture lists it. */
  ref: string | null;
}

/** What the person can be recorded doing on a page (the background adds navigate and note). */
export const RECORDED_KINDS = ['click', 'type', 'select', 'press', 'submit'] as const;
export type RecordedKind = (typeof RECORDED_KINDS)[number];

/**
 * The element a recorded event was about, described so it can be found again
 * on a later visit: what names it, where it sits, and which one it is among
 * elements that read the same. Not a selector. Never a field's value.
 */
export interface RecordedTarget {
  /** This document's ref for it: the next capture lists it under the same one. */
  ref: string;
  kind: string;
  type: string | null;
  tag: string;
  role: string | null;
  name: string | null;
  label: string | null;
  placeholder: string | null;
  /** Its own text, when that is not its label (buttons, links, other elements). */
  text: string | null;
  /** Where a link goes. */
  href: string | null;
  /** The label of the form it is in. */
  formLabel: string | null;
  /** The nearest heading above it. */
  context: string | null;
  /**
   * Which one it is, from 0, among the page's elements of that kind and label.
   * Without `matches` (never so in a recording) it is the item of a list the
   * element is in: "the first job" (be docs/browser-agents.md).
   */
  ordinal: number | null;
  matches: number | null;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RecordedEvent {
  kind: RecordedKind;
  /** ISO time, by this browser's clock. */
  at: string;
  pageId: string;
  target: RecordedTarget;
  /**
   * type: the field's text. select: the option. press: the key. click:
   * "checked" or "unchecked" for a checkbox or radio button, else null.
   */
  value: string | null;
  /** The text was left out: the field or the text looks like a secret. */
  redacted: boolean;
}

/** Where recorded events go (entrypoints/page-agent.ts sends them to the background). */
export type RecordSink = (event: RecordedEvent) => void;

export interface PageAgentOptions {
  /** The person pressed Stop on the page. */
  onStop?: () => void;
  /** Tests only: also record scripted events (a test cannot make a trusted one). */
  recordUntrusted?: boolean;
  /** Tests only: the clock and the dice of the paced actions. */
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

/** One step of a replay, as the background asks for it (page-replay.ts). */
export interface ReplayStepRequest {
  /** click, type, select, press, highlight (select text), or manual (the person does it; the agent watches). */
  kind: string;
  /** The background's switch: without it, nothing is replayed. */
  control: boolean;
  target: Partial<RecordedTarget> | null;
  /** type: the text. select: the option. press: the key. highlight: the text to select. */
  value?: string | null;
  /** click: what a checkbox or radio button is to be afterwards. */
  expectChecked?: boolean | null;
  /** manual: what the person is asked to do. */
  summary?: string | null;
  /** Only find the element and say whether it can be acted on now. */
  probe?: boolean;
}

/** Fields to read from the page for a run of a guided workflow (page-agent-run.ts). */
export interface PageReadRequest {
  fields: { name: string; target: Partial<RecordedTarget> | null }[];
}

export interface PageReadResult {
  /** What each field's element reads. Never a secret: such a field is left out. */
  values: Record<string, string>;
  /** The fields whose element was not found, or may not be read. */
  missing: string[];
}

/** What the element a step found on the page is and reads, now: not what the step said of it. */
export interface FoundElement {
  kind: string | null;
  /** "submit" for a button that sends its form. */
  type: string | null;
  name: string | null;
  label: string | null;
  placeholder: string | null;
  text: string | null;
  /** It is in a form or a region for searching. */
  searches: boolean;
}

export interface ReplayStepResult {
  /** waiting: not possible yet (the element is not there, is covered, or the person has not done their part). */
  state: 'done' | 'waiting' | 'failed';
  message: string | null;
  ref: string | null;
  /** With a probe that found its element: what that element is, so the caller can ask the person first. */
  found?: FoundElement;
}

export interface PageAgent {
  /** Shows that the page may be controlled, or (`hold`) keeps that still for a screenshot. */
  look: (request: (LookRequest & { hold?: undefined }) | { hold: boolean }) => Promise<void>;
  version: number;
  extract(maxElements?: number, maxChars?: number): PageExtract;
  act(request: PageActionRequest): PageActionResult;
  /** Turns the recorder on or off; returns whether it is on. */
  record(on: boolean): boolean;
  replay(request: ReplayStepRequest): ReplayStepResult;
  /**
   * `act`, shown: the page scrolls to the element, a drawn cursor travels to
   * it with a caption, text is typed key by key. The same guards, the same
   * result; only slower, at a person's pace.
   */
  actPaced(request: PageActionRequest): Promise<PageActionResult>;
  /** `replay`, shown the same way. A probe is not shown. */
  replayPaced(request: ReplayStepRequest): Promise<ReplayStepResult>;
  /** What the described elements read: their text, or a field's own value. Never a secret. */
  read(request: PageReadRequest): PageReadResult;
  /** `read`, shown: the cursor visits each element as it is read. */
  readPaced(request: PageReadRequest): Promise<PageReadResult>;
}

const LISTED =
  'form,input,textarea,select,button,summary,a[href],[role="button"],[role="link"],[role="tab"],[role="menuitem"],[role="checkbox"],[role="radio"],[role="switch"],[role="option"],[role="combobox"],[role="textbox"],[contenteditable=""],[contenteditable="true"]';
/** What a point or a text match is widened to: the control it sits in. */
const ACTIONABLE = `${LISTED.replace(/^form,/, '')},label`;
const BUTTON_INPUTS = ['button', 'submit', 'reset', 'image'];
const BUTTON_ROLES = ['button', 'tab', 'menuitem', 'checkbox', 'radio', 'switch', 'option'];
const TYPEABLE_INPUTS = [
  'text',
  'search',
  'email',
  'url',
  'tel',
  'number',
  'date',
  'time',
  'datetime-local',
  'month',
  'week',
];
const SECRET_AUTOCOMPLETE = /\b(cc-[a-z-]+|current-password|new-password|one-time-code)\b/i;
/** The same names as the server's (be browser-share.actions.ts): a field one of them fits is never typed into, read or recorded. */
export const SECRET_NAME =
  /pass(word|code|phrase)|passwd|seed|mnemonic|recovery|private.?key|secret|cvv|cvc|card.?(number|num|no)\b|ccnum|(^|[^a-z])otp([^a-z]|$)|otp.?code|2fa|(^|[^a-z])pin([^a-z]|$)|pin.?code|one.?time|(verification|security|auth(entication|enticator)?|access|sms|login).?code|(api|access|auth|bearer|refresh|session).?(key|token)|\bssn\b|social.?security|\biban\b|(account|routing).?(number|no)\b/i;
const MARK = 'data-luckyplans-highlight';
const NOTICE = 'data-luckyplans-notice';
const CURSOR = 'data-luckyplans-cursor';
const outline = (color: string): [property: string, value: string][] => [
  ['outline', `3px solid ${color}`],
  ['outline-offset', '2px'],
  ['box-shadow', `0 0 0 6px ${tint(color, 0.35)}`],
];

const HALTED = 'Stopped by the person at this browser';
const fail = (message: string): PageActionResult => ({ ok: false, message, ref: null });

/** Text that is a private key or a recovery phrase, whatever the field. */
export function looksLikeSecret(value: string): boolean {
  const text = value.trim();
  if (/^(0x)?[0-9a-f]{64}$/i.test(text)) return true;
  // A service's key, an extended private key, a base58 key, a key file.
  if (/^(sk|pk|rk|ghp|gho|ghs|xox[abp])[-_][A-Za-z0-9_-]{16,}$/.test(text)) return true;
  if (/^xprv[1-9A-HJ-NP-Za-km-z]{50,}$/.test(text)) return true;
  if (/^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(text)) return true;
  if (/-----BEGIN[\s\S]*PRIVATE KEY/.test(text)) return true;
  const words = text.split(/\s+/);
  return [12, 15, 18, 21, 24].includes(words.length) && words.every((w) => /^[a-z]{3,8}$/.test(w));
}

/** Elements that are an item of a list by what they are; others only when they look alike. */
const ITEMS = 'li,tr,article,[role="listitem"],[role="article"],[role="row"],[role="option"]';
/** Words on a control that say pressing it commits the person (page-agent-run.ts uses the same). */
export const COMMITS =
  /\b(submit|send|apply|pay|payment|buy|purchase|order|checkout|confirm|delete|remove|publish|post|sign|transfer|withdraw|deposit|accept|approve|authorize|authorise|hire|place bid|bid|donate|subscribe|unsubscribe|book|reserve|reply|swap|stake|mint|claim|bridge)\b/i;
/** A field or form that only looks something up: Enter there commits the person to nothing. */
export const SEARCHES = /search|find|filter|query|look ?up/i;
const HEADINGS = 'h1,h2,h3,h4,h5,h6,[role="heading"],legend';
const EDITABLE = '[contenteditable=""],[contenteditable="true"],[role="textbox"]';

/** A new agent for this document. `installPageAgent` keeps one per page. */
export function createPageAgent(
  sink: RecordSink | null = null,
  options: PageAgentOptions = {},
): PageAgent {
  // getRandomValues, not randomUUID: that one does not exist on http pages.
  const pageId = [...crypto.getRandomValues(new Uint8Array(6))]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  let settings = DEFAULT_LOOK;
  /** Control ended while an action was being shown: it is not done. */
  let haltedNow = false;
  const halted = () => haltedNow;
  const look = createPageLook(() => {
    haltedNow = true;
    options.onStop?.();
  });
  let next = 1;
  const refs = new WeakMap<Element, string>();
  const byRef = new Map<string, WeakRef<Element>>();
  /** Elements found by point or text: listed (as "other") until they leave the page. */
  let pinned: WeakRef<Element>[] = [];
  let highlighted: {
    ref: string;
    element: WeakRef<HTMLElement>;
    /** The element's own inline values, put back when the outline goes. */
    previous: [property: string, value: string, priority: string][];
  } | null = null;
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;
  let recording = false;
  /** True while `act` runs: what it does to the page is not the person's doing. */
  let acting = false;
  /** Fields the person typed into since their text was last reported. */
  const dirty = new Set<Element>();
  /** Text a paced action has just typed key by key: `type` does not type it again. */
  let typedFor: { element: Element; value: string } | null = null;
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const random = options.random ?? Math.random;
  const between = ([low, high]: readonly [number, number]) => low + random() * (high - low);

  const clean = (value: string | null | undefined, max: number = PAGE_LIMITS.maxChars) => {
    // Cut, then trimmed again: a cut that ends on a space must not keep it.
    const text = (value ?? '').replace(/\s+/g, ' ').trim().slice(0, max).trim();
    return text || null;
  };
  /**
   * Whether the element still reads what the capture said. Long text was cut
   * when it was captured (at whatever length that capture used), so a long
   * label matches when one is the start of the other.
   */
  const sameText = (now: string, then: string): boolean => {
    if (now === then) return true;
    const [short, long] = now.length < then.length ? [now, then] : [then, now];
    return short.length >= SAME_PREFIX_CHARS && long.startsWith(short);
  };
  const textOf = (el: Element | null | undefined, max?: number): string | null =>
    el ? clean((el as HTMLElement).innerText || el.textContent, max) : null;

  const refOf = (el: Element): string => {
    let ref = refs.get(el);
    if (!ref) {
      ref = `e${String(next++)}`;
      refs.set(el, ref);
      byRef.set(ref, new WeakRef(el));
    }
    return ref;
  };

  const kindOf = (el: Element): string | null => {
    const tag = el.tagName.toLowerCase();
    const role = el.getAttribute('role') ?? '';
    if (tag === 'form') return 'form';
    if (tag === 'input') {
      const type = (el as HTMLInputElement).type;
      // A hidden input is nothing to look at, and its name may be a token's.
      if (type === 'hidden') return null;
      return BUTTON_INPUTS.includes(type) ? 'button' : 'input';
    }
    if (tag === 'textarea' || tag === 'select') return tag;
    if (tag === 'button' || tag === 'summary' || BUTTON_ROLES.includes(role)) return 'button';
    if (tag === 'a') return el.hasAttribute('href') ? 'link' : null;
    if (role === 'link') return 'link';
    if (role === 'combobox') return 'select';
    if (role === 'textbox' || (el as HTMLElement).isContentEditable) return 'textarea';
    return null;
  };

  const labelOf = (el: Element, kind: string, max?: number): string | null => {
    const aria = clean(el.getAttribute('aria-label'), max);
    if (aria) return aria;
    const labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy) {
      const joined = clean(
        labelledBy
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent ?? '')
          .join(' '),
        max,
      );
      if (joined) return joined;
    }
    const title = () => clean(el.getAttribute('title'), max);
    if (kind === 'button') {
      const input = el as HTMLInputElement;
      return (
        textOf(el, max) ??
        (el.tagName === 'INPUT' ? clean(input.value || input.alt, max) : null) ??
        title()
      );
    }
    if (kind === 'link' || kind === 'other') {
      return textOf(el, max) ?? title() ?? clean(el.querySelector('img')?.getAttribute('alt'), max);
    }
    if (kind === 'form') {
      return textOf(el.querySelector('legend,h1,h2,h3,h4,h5,h6'), max) ?? title();
    }
    // Only form controls have `labels`; a contenteditable box does not.
    const labels = (el as Partial<HTMLInputElement>).labels;
    return textOf(labels?.[0], max) ?? textOf(el.closest('label'), max) ?? title();
  };

  const isVisible = (el: Element): boolean => {
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return (
      rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'
    );
  };
  const isDisabled = (el: Element): boolean =>
    el.matches(':disabled') || el.getAttribute('aria-disabled') === 'true';

  /** How an element is named in a message: its label in quotes, else its tag. */
  const describe = (el: Element): string => {
    const label =
      labelOf(el, kindOf(el) ?? 'other', 60) ?? clean(el.getAttribute('placeholder'), 60);
    return label ? `“${label}”` : `<${el.tagName.toLowerCase()}>`;
  };

  const listed = (
    root: Document | ShadowRoot,
    out: { el: Element; kind: string }[],
    cap: number,
  ) => {
    for (const el of root.querySelectorAll('*')) {
      if (out.length >= cap) return;
      if (el.matches(LISTED)) {
        const kind = kindOf(el);
        if (kind) out.push({ el, kind });
      }
      if (el.shadowRoot) listed(el.shadowRoot, out, cap);
    }
  };

  const toElement = (el: Element, kind: string, maxChars: number): PageElement => {
    const rect = el.getBoundingClientRect();
    const form =
      kind === 'form' ? null : ((el as HTMLInputElement).form ?? el.closest('form') ?? null);
    return {
      ref: refOf(el),
      kind,
      type:
        kind === 'other'
          ? el.tagName.toLowerCase()
          : el.tagName === 'INPUT' || el.tagName === 'BUTTON'
            ? clean((el as HTMLInputElement).type, maxChars)
            : null,
      name: clean(el.getAttribute('name'), maxChars) ?? clean(el.id, maxChars),
      label: labelOf(el, kind, maxChars),
      placeholder: clean(el.getAttribute('placeholder'), maxChars),
      formRef: form ? refOf(form) : null,
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      visible: isVisible(el),
      disabled: isDisabled(el),
    };
  };

  function extract(
    maxElements: number = PAGE_LIMITS.maxElements,
    maxChars: number = PAGE_LIMITS.maxChars,
  ): PageExtract {
    const HARD_CAP = 5_000;
    const found: { el: Element; kind: string }[] = [];
    listed(document, found, HARD_CAP);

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

    // Elements found by point or text stay listed while they are on the page.
    pinned = pinned.filter((weak) => weak.deref()?.isConnected);
    const inList = new Set(chosen.map((f) => f.el));
    const others = pinned
      .map((weak) => weak.deref())
      .filter((el): el is Element => Boolean(el) && !inList.has(el as Element))
      .map((el) => ({ el, kind: kindOf(el) ?? 'other' }));

    const elements = [...chosen, ...others].map(({ el, kind }) => toElement(el, kind, maxChars));

    // Refs of elements that left the page are forgotten.
    for (const [ref, weak] of byRef) {
      if (!weak.deref()?.isConnected) byRef.delete(ref);
    }
    const marked = highlighted?.element.deref();
    const highlightedRef =
      highlighted && marked?.isConnected && marked.hasAttribute(MARK) ? highlighted.ref : null;

    return {
      pageId,
      // body is null on some documents (e.g. a bare SVG), despite the DOM typings.
      text: (document.body as HTMLElement | null)?.innerText ?? '',
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      scrollX: Math.round(window.scrollX),
      scrollY: Math.round(window.scrollY),
      elements,
      elementsTruncated: truncated,
      highlightedRef:
        highlightedRef && elements.some((e) => e.ref === highlightedRef) ? highlightedRef : null,
    };
  }

  // ── Finding the target ────────────────────────────────────────────────────

  /** The innermost element at a viewport point, open shadow roots included. */
  const elementAt = (x: number, y: number): Element | null => {
    let el = look.without(() => document.elementFromPoint(x, y));
    for (let depth = 0; el?.shadowRoot && depth < 20; depth++) {
      const inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    return el;
  };

  /** A point or a text match names the control it sits in, when it sits in one. */
  const widen = (el: Element): Element => el.closest(ACTIONABLE) ?? el;

  const byText = (query: string): Element | PageActionResult => {
    const wanted = query.toLowerCase();
    // A field has no text of its own: its label or placeholder names it.
    const controls: { el: Element; kind: string }[] = [];
    listed(document, controls, 5_000);
    const named = controls.filter(
      ({ el, kind }) =>
        isVisible(el) &&
        [labelOf(el, kind, PAGE_LIMITS.maxTargetTextChars), clean(el.getAttribute('placeholder'))]
          .filter(Boolean)
          .some((name) => name?.toLowerCase() === wanted),
    );
    if (named.length === 1 && named[0]) return named[0].el;

    const exact = new Set<Element>();
    const partial = new Set<Element>();
    const scan = (root: Document | ShadowRoot) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement;
        const text = clean(node.nodeValue, 2_000)?.toLowerCase();
        if (!parent || !text?.includes(wanted)) continue;
        if (parent.closest('script,style,noscript,template') || !isVisible(parent)) continue;
        (text === wanted ? exact : partial).add(widen(parent));
      }
      for (const el of root.querySelectorAll('*')) if (el.shadowRoot) scan(el.shadowRoot);
    };
    scan(document);
    for (const { el } of named) exact.add(el);
    const matches = [...(exact.size ? exact : partial)];
    if (matches.length === 1 && matches[0]) return matches[0];
    if (!matches.length) return fail('Nothing on the page shows that text');
    return fail(
      `${String(matches.length)} places on the page show that text: point at one in the screenshot, or use an element from the list`,
    );
  };

  const resolve = (request: PageActionRequest): Element | PageActionResult => {
    if (request.pageId && request.pageId !== pageId) {
      return fail('The page reloaded since that capture: look at the new one');
    }
    if (request.ref) {
      const el = byRef.get(request.ref)?.deref();
      if (!el?.isConnected) {
        return fail('That element is no longer on the page (it changed or reloaded)');
      }
      return el;
    }
    if (typeof request.x === 'number' && typeof request.y === 'number') {
      const moved =
        (typeof request.scrollX === 'number' && Math.abs(request.scrollX - window.scrollX) > 2) ||
        (typeof request.scrollY === 'number' && Math.abs(request.scrollY - window.scrollY) > 2);
      if (moved) return fail('The page scrolled since that capture: point again in the new one');
      const el = elementAt(request.x, request.y);
      if (!el || el.hasAttribute(NOTICE)) return fail('Nothing is at that point');
      const target = widen(el);
      if (target === document.documentElement || target === document.body) {
        return fail('That point is empty page background');
      }
      return target;
    }
    const query = clean(request.targetText, PAGE_LIMITS.maxTargetTextChars);
    if (query) return byText(query);
    return fail('No element was named');
  };

  /** An element found by point or text joins the list, so later requests can use its ref. */
  const pin = (el: Element) => {
    if (kindOf(el) && el.matches(LISTED)) return;
    if (pinned.some((weak) => weak.deref() === el)) return;
    pinned = [...pinned, new WeakRef(el)].slice(-PAGE_LIMITS.maxPinned);
  };

  // ── Acting ────────────────────────────────────────────────────────────────

  const unmark = () => {
    if (!highlighted) return;
    const old = highlighted.element.deref();
    if (old) {
      old.removeAttribute(MARK);
      for (const [property, value, priority] of highlighted.previous) {
        if (value) old.style.setProperty(property, value, priority);
        else old.style.removeProperty(property);
      }
    }
    highlighted = null;
  };

  /** Outlines one element (the last one acted on), restoring the previous one. */
  const mark = (el: Element) => {
    unmark();
    const target = el as HTMLElement;
    highlighted = {
      ref: refOf(el),
      element: new WeakRef(target),
      previous: outline(settings.color).map(([property]) => [
        property,
        target.style.getPropertyValue(property),
        target.style.getPropertyPriority(property),
      ]),
    };
    for (const [property, value] of outline(settings.color))
      target.style.setProperty(property, value, 'important');
    target.setAttribute(MARK, '');
  };

  /** Tells the person at the browser what was just done on their page. */
  const notice = (text: string, tag = '') => {
    document.querySelector(`[${NOTICE}]`)?.remove();
    if (noticeTimer) clearTimeout(noticeTimer);
    const host = document.createElement('div');
    host.setAttribute(NOTICE, tag);
    const styles: [string, string][] = [
      ['all', 'initial'],
      ['position', 'fixed'],
      ['top', '12px'],
      ['right', '12px'],
      ['z-index', '2147483647'],
      ['max-width', '360px'],
      ['padding', '8px 12px'],
      ['border-radius', '8px'],
      ['background', '#111827'],
      ['color', '#f9fafb'],
      ['font', '13px/1.4 system-ui, sans-serif'],
      ['box-shadow', '0 4px 16px rgba(0, 0, 0, 0.3)'],
      ['pointer-events', 'none'],
    ];
    for (const [property, value] of styles) host.style.setProperty(property, value, 'important');
    host.textContent = `LuckyPlans · ${text}`;
    document.documentElement.append(host);
    noticeTimer = setTimeout(() => {
      host.remove();
    }, 4_000);
  };

  const scrollTo = (el: Element) => {
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  };

  /** Why a person could not act on this element either, or null. */
  const blocked = (el: Element, request: PageActionRequest): string | null => {
    if (!isVisible(el)) return 'That element is hidden on the page';
    if (isDisabled(el)) return `${describe(el)} is disabled on the page`;
    if (request.expect) {
      const now = labelOf(el, kindOf(el) ?? 'other') ?? clean(el.getAttribute('placeholder')) ?? '';
      if (!sameText(now, clean(request.expect) ?? '')) {
        return `That element now reads “${now}”, not “${clean(request.expect) ?? ''}”: look at the new capture`;
      }
    }
    scrollTo(el);
    const rect = el.getBoundingClientRect();
    const top = elementAt(rect.x + rect.width / 2, rect.y + rect.height / 2);
    // Something on top of it (a dialog, a banner): a click would not reach it.
    if (top && !el.contains(top) && !top.contains(el)) {
      return `Something else covers ${describe(el)} on the page`;
    }
    return null;
  };

  const click = (el: Element): PageActionResult => {
    const rect = el.getBoundingClientRect();
    const at = {
      bubbles: true,
      cancelable: true,
      composed: true,
      view: window,
      clientX: rect.x + rect.width / 2,
      clientY: rect.y + rect.height / 2,
      button: 0,
    };
    const pointer = { ...at, pointerId: 1, pointerType: 'mouse', isPrimary: true };
    // The whole press, as components that listen for pointer or mouse events expect.
    el.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, buttons: 1 }));
    el.dispatchEvent(new MouseEvent('mousedown', { ...at, buttons: 1 }));
    (el as HTMLElement).focus({ preventScroll: true });
    el.dispatchEvent(new PointerEvent('pointerup', pointer));
    el.dispatchEvent(new MouseEvent('mouseup', at));
    if (typeof (el as HTMLElement).click === 'function') (el as HTMLElement).click();
    else el.dispatchEvent(new MouseEvent('click', at));
    return { ok: true, message: `Clicked ${describe(el)}`, ref: refOf(el) };
  };

  /** A field whose type, autocomplete or naming says it takes a secret. */
  const secretField = (el: Element): boolean => {
    if (el.tagName === 'INPUT' && (el as HTMLInputElement).type === 'password') return true;
    const names = [
      el.getAttribute('name'),
      el.id,
      el.getAttribute('placeholder'),
      labelOf(el, 'input'),
    ].join(' ');
    return (
      SECRET_AUTOCOMPLETE.test(el.getAttribute('autocomplete') ?? '') || SECRET_NAME.test(names)
    );
  };

  /** Why nothing may be typed here, or null. */
  const untypeable = (el: Element): string | null => {
    const tag = el.tagName.toLowerCase();
    const editable = (el as HTMLElement).isContentEditable || el.getAttribute('role') === 'textbox';
    if (tag === 'input') {
      const type = (el as HTMLInputElement).type;
      if (type === 'password') return 'Passwords are never typed for you: type it yourself';
      if (!TYPEABLE_INPUTS.includes(type)) return `Nothing can be typed into a ${type} input`;
    } else if (tag !== 'textarea' && !editable) {
      return `${describe(el)} is not a field that takes text`;
    }
    if ((el as HTMLInputElement).readOnly) return `${describe(el)} is read-only`;
    if (secretField(el)) {
      return `${describe(el)} looks like a field for a secret (password, card, code, key): type it yourself`;
    }
    return null;
  };

  const type = (el: Element, value: string): PageActionResult => {
    const refusal = untypeable(el);
    if (refusal) return fail(refusal);
    if (value.length > PAGE_LIMITS.maxTypeChars) {
      return fail(`At most ${String(PAGE_LIMITS.maxTypeChars)} characters can be typed at once`);
    }
    if (looksLikeSecret(value)) {
      return fail(
        'That text looks like a private key or a recovery phrase: it is never typed for you',
      );
    }
    const field = el as HTMLInputElement;
    const isField = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA';
    const shown = typedFor;
    typedFor = null;
    if (shown?.element === el && shown.value === value && (!isField || field.value === value)) {
      // Typed key by key a moment ago, in front of the person: only the end of typing is left.
      field.dispatchEvent(new Event('change', { bubbles: true }));
      return {
        ok: true,
        message: `Typed ${String(value.length)} characters into ${describe(el)}`,
        ref: refOf(el),
      };
    }
    field.focus({ preventScroll: true });
    if (isField) field.select();
    else getSelection()?.selectAllChildren(el);

    // insertText goes through the editor, so the page hears it like typing and can undo it.
    // execCommand is deprecated without a replacement for this; the fallback below covers its absence.
    const editor = (): boolean => {
      try {
        /* eslint-disable @typescript-eslint/no-deprecated */
        return value
          ? document.execCommand('insertText', false, value)
          : document.execCommand('delete', false);
        /* eslint-enable @typescript-eslint/no-deprecated */
      } catch {
        return false;
      }
    };
    const typed = editor();
    if (isField && (!typed || field.value !== value)) {
      // Inputs the editor does not serve (date, number): set the value the way frameworks watch for.
      const proto =
        el.tagName === 'INPUT' ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
      // eslint-disable-next-line @typescript-eslint/unbound-method -- called on the field below
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(field, value);
      else field.value = value;
      field.dispatchEvent(
        new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText', data: value }),
      );
      if (field.value !== value) return fail(`${describe(el)} did not take that text`);
    } else if (!isField && !typed) {
      return fail(`${describe(el)} did not take that text`);
    }
    field.dispatchEvent(new Event('change', { bubbles: true }));
    return {
      ok: true,
      message: value
        ? `Typed ${String(value.length)} characters into ${describe(el)}`
        : `Cleared ${describe(el)}`,
      ref: refOf(el),
    };
  };

  const select = (el: Element, value: string): PageActionResult => {
    if (!(el instanceof HTMLSelectElement)) {
      return fail(`${describe(el)} is not a select list: click it, then click the option`);
    }
    const wanted = clean(value)?.toLowerCase() ?? '';
    const options = [...el.options].filter((o) => !o.disabled);
    const option =
      options.find((o) => clean(o.textContent)?.toLowerCase() === wanted) ??
      options.find((o) => o.value.toLowerCase() === wanted);
    if (!option) {
      const names = options
        .slice(0, 8)
        .map((o) => `“${clean(o.textContent, 40) ?? o.value}”`)
        .join(', ');
      return fail(`${describe(el)} has no option “${value}”. It has: ${names}`);
    }
    option.selected = true;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return {
      ok: true,
      message: `Selected “${clean(option.textContent, 60) ?? option.value}” in ${describe(el)}`,
      ref: refOf(el),
    };
  };

  const press = (el: Element, key: string): PageActionResult => {
    if (!(PRESS_KEYS as readonly string[]).includes(key)) {
      return fail(`Only these keys can be pressed: ${PRESS_KEYS.join(', ')}`);
    }
    (el as HTMLElement).focus({ preventScroll: true });
    const init = { key, code: key, bubbles: true, cancelable: true, composed: true };
    const went = el.dispatchEvent(new KeyboardEvent('keydown', init));
    // A scripted key does not trigger the browser's own action: do what Enter does.
    if (went && key === 'Enter') {
      const form = (el as HTMLInputElement).form;
      if (el.tagName === 'INPUT' && form) form.requestSubmit();
      else if (kindOf(el) === 'button' || kindOf(el) === 'link') (el as HTMLElement).click();
    }
    el.dispatchEvent(new KeyboardEvent('keyup', init));
    return { ok: true, message: `Pressed ${key} on ${describe(el)}`, ref: refOf(el) };
  };

  /** True while a paced scroll runs: the page glides instead of jumping. */
  let smooth = false;

  const scroll = (move: string): PageActionResult => {
    if (!(SCROLL_MOVES as readonly string[]).includes(move)) {
      return fail(`Scroll is one of: ${SCROLL_MOVES.join(', ')}`);
    }
    // The page itself, or (apps that scroll inside a panel) the largest scrolling box on screen.
    let box: Element | null = document.scrollingElement;
    if (!box || box.scrollHeight <= box.clientHeight + 1) {
      let area = 0;
      for (const el of document.querySelectorAll('*')) {
        if (el.scrollHeight <= el.clientHeight + 1) continue;
        if (!/(auto|scroll)/.test(getComputedStyle(el).overflowY) || !isVisible(el)) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width * rect.height > area) {
          area = rect.width * rect.height;
          box = el;
        }
      }
    }
    if (!box) return fail('This page does not scroll');
    const before = box.scrollTop;
    const page = box.clientHeight * 0.85;
    const top =
      move === 'top'
        ? 0
        : move === 'bottom'
          ? box.scrollHeight
          : before + (move === 'down' ? page : -page);
    if (smooth) {
      // Shown: the page glides there, and whether it could move is known from where it is.
      const limit = box.scrollHeight - box.clientHeight;
      const reach = Math.min(Math.max(top, 0), Math.max(limit, 0));
      box.scrollTo({ top, behavior: 'smooth' });
      return {
        ok: true,
        message:
          Math.abs(reach - before) > 1
            ? `Scrolled ${move}`
            : `Already at the ${move === 'down' || move === 'bottom' ? 'bottom' : 'top'}`,
        ref: null,
      };
    }
    box.scrollTo({ top, behavior: 'instant' });
    const moved = Math.abs(box.scrollTop - before) > 1;
    return {
      ok: true,
      message: moved
        ? `Scrolled ${move}`
        : `Already at the ${move === 'down' || move === 'bottom' ? 'bottom' : 'top'}`,
      ref: null,
    };
  };

  function act(request: PageActionRequest): PageActionResult {
    acting = true;
    try {
      return perform(request);
    } finally {
      acting = false;
    }
  }

  /** `dry`: everything but the action itself, to know whether it can be done now. */
  function perform(request: PageActionRequest, dry = false): PageActionResult {
    const action = request.action;
    if (action === 'clear-highlight') {
      unmark();
      return { ok: true, message: null, ref: null };
    }
    if (action === 'scroll') {
      if (request.pageId && request.pageId !== pageId) {
        return fail('The page reloaded since that capture: look at the new one');
      }
      return scroll(request.value ?? '');
    }
    const control = (CONTROL_ACTIONS as readonly string[]).includes(action);
    if (!control && action !== 'highlight') return fail(`Unknown action “${action}”`);
    if (control && !request.control) {
      return fail('Page control is off: the person at this browser turns it on in the extension');
    }

    const found = resolve(request);
    if (!(found instanceof Element)) return found;
    const el = found;
    pin(el);

    if (action === 'highlight') {
      if (!isVisible(el)) return fail('That element is hidden on the page');
      mark(el);
      scrollTo(el);
      return { ok: true, message: `Outlined ${describe(el)}`, ref: refOf(el) };
    }

    const value = request.value ?? '';
    // What may never be typed is refused first, whatever the page looks like.
    const secret = action === 'type' ? untypeable(el) : null;
    if (secret) return fail(secret);
    const refusal = blocked(el, request);
    if (refusal) return fail(refusal);
    if (dry) return { ok: true, message: null, ref: refOf(el) };
    const result =
      action === 'click'
        ? click(el)
        : action === 'type'
          ? type(el, value)
          : action === 'select'
            ? select(el, value)
            : press(el, value);
    if (result.ok) {
      // The outline shows, in the next screenshot, what was acted on.
      if (el.isConnected) mark(el);
      if (result.message) notice(result.message);
      pulse();
    }
    return result;
  }

  // ── Acting where a person can follow it ───────────────────────────────────

  /** The arrow of the drawn cursor: its tip is where the cursor is. */
  const pointer = () => {
    const svgNs = 'http://www.w3.org/2000/svg';
    const arrow = document.createElementNS(svgNs, 'svg');
    arrow.setAttribute('viewBox', '0 0 24 24');
    style(arrow, [
      ['all', 'initial'],
      ['display', 'block'],
      ['position', 'absolute'],
      ['left', '-5px'],
      ['top', '-3px'],
      ['width', '28px'],
      ['height', '28px'],
      ['overflow', 'visible'],
      ['transform-origin', '5px 3px'],
      [
        'filter',
        `drop-shadow(0 1px 2px rgba(0, 0, 0, 0.45)) drop-shadow(0 0 6px ${tint(settings.color, 0.7)})`,
      ],
    ]);
    const path = document.createElementNS(svgNs, 'path');
    path.setAttribute(
      'd',
      'M4.5 2.5 L4.5 18.2 L8.6 14.5 L11.3 20.6 L14.2 19.3 L11.5 13.3 L17 12.9 Z',
    );
    path.setAttribute('fill', settings.color);
    path.setAttribute('stroke', '#ffffff');
    path.setAttribute('stroke-width', '1.5');
    path.setAttribute('stroke-linejoin', 'round');
    style(path, []);
    arrow.append(path);
    return arrow;
  };

  let cursor: { host: HTMLElement; label: HTMLElement; x: number; y: number } | null = null;
  let cursorTimer: ReturnType<typeof setTimeout> | null = null;

  /** Styles for a part of the cursor. Never in the way: a click goes through it to the page. */
  const style = (el: HTMLElement | SVGElement, styles: [string, string][]) => {
    setStyles(el, [...styles, ['pointer-events', 'none']]);
  };

  /** The drawn cursor: not the person's pointer, which stays theirs. */
  const showCursor = (caption: string | null) => {
    if (!cursor?.host.isConnected) {
      document.querySelector(`[${CURSOR}]`)?.remove();
      const host = document.createElement('div');
      host.setAttribute(CURSOR, '');
      host.setAttribute('aria-hidden', 'true');
      setStyles(
        host,
        [
          ['all', 'initial'],
          ['position', 'fixed'],
          ['left', '0'],
          ['top', '0'],
          ['z-index', '2147483647'],
          ['transition', 'opacity 300ms'],
          ['display', 'block'],
          ['pointer-events', 'none'],
        ],
        { animated: true },
      );
      const arrow = pointer();
      const label = document.createElement('div');
      style(label, [
        ['all', 'initial'],
        ['display', 'none'],
        ['position', 'absolute'],
        ['left', '16px'],
        ['top', '18px'],
        ['max-width', '320px'],
        ['width', 'max-content'],
        ['padding', '4px 8px'],
        ['border-radius', '6px'],
        ['background', '#111827'],
        ['color', '#f9fafb'],
        ['border', `1px solid ${settings.color}`],
        ['font', '12px/1.35 system-ui, sans-serif'],
        ['box-shadow', '0 4px 12px rgba(0, 0, 0, 0.3)'],
      ]);
      host.append(arrow, label);
      document.documentElement.append(host);
      // It comes in from the edge it was last seen at, or from the left edge.
      cursor = {
        host,
        label,
        x: cursor?.x ?? -20,
        y: cursor?.y ?? Math.round(innerHeight * (0.3 + random() * 0.4)),
      };
      place(cursor.x, cursor.y);
    }
    cursor.host.style.setProperty('opacity', '1', 'important');
    if (!settings.captions) caption = null;
    cursor.label.textContent = caption ? `LuckyPlans · ${caption}` : '';
    cursor.label.style.setProperty('display', caption ? 'block' : 'none', 'important');
    fadeLater();
    return cursor;
  };

  /** The cursor goes when nothing was done for a while; during a run it stays where it is. */
  const fadeLater = () => {
    if (cursorTimer) clearTimeout(cursorTimer);
    cursorTimer = setTimeout(() => {
      if (look.working) {
        fadeLater();
        return;
      }
      cursor?.host.style.setProperty('opacity', '0', 'important');
      cursorTimer = setTimeout(() => cursor?.host.remove(), 400);
    }, PAGE_PACE.idleMs);
  };

  const at = (x: number, y: number) => `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;

  const place = (x: number, y: number) => {
    if (!cursor) return;
    cursor.x = x;
    cursor.y = y;
    cursor.host.style.setProperty('transform', at(x, y), 'important');
  };

  /** A ring where the cursor is, when something was done there. */
  const pulse = () => {
    if (!cursor?.host.isConnected) return;
    const ring = document.createElement('div');
    style(ring, [
      ['all', 'initial'],
      ['position', 'absolute'],
      ['left', '-12px'],
      ['top', '-12px'],
      ['width', '24px'],
      ['height', '24px'],
      ['border-radius', '50%'],
      ['border', `2px solid ${settings.color}`],
      ['opacity', '0.9'],
      ['transition', 'transform 450ms ease-out, opacity 450ms ease-out'],
    ]);
    cursor.host.append(ring);
    // The next frame, so the change is a transition.
    setTimeout(() => {
      style(ring, [
        ['transform', 'scale(2.4)'],
        ['opacity', '0'],
      ]);
    }, PAGE_PACE.frameMs);
    setTimeout(() => {
      ring.remove();
    }, 600);
  };

  /** Moves the drawn cursor to a point along a gentle arc, slow-fast-slow. */
  const glide = async (toX: number, toY: number) => {
    const from = cursor ? { x: cursor.x, y: cursor.y } : { x: toX, y: toY };
    const distance = Math.hypot(toX - from.x, toY - from.y);
    if (distance < 2) return;
    const duration =
      Math.min(
        PAGE_PACE.moveMaxMs,
        Math.max(PAGE_PACE.moveMinMs, PAGE_PACE.moveBaseMs + distance * PAGE_PACE.moveMsPerPx),
      ) *
      (0.85 + random() * 0.3) *
      LOOK_PACES[settings.pace];
    // A gentle arc, sampled into frames the browser plays itself: smooth on a busy page too.
    const bend = (random() < 0.5 ? -1 : 1) * Math.min(60, distance * 0.08);
    const nx = -(toY - from.y) / distance;
    const ny = (toX - from.x) / distance;
    const host = cursor?.host;
    // A page nobody is looking at is not animated: the cursor is put where it goes.
    if (host && canAnimate(host) && !document.hidden) {
      const frames = Array.from({ length: 25 }, (_, i) => {
        const t = i / 24;
        const off = 4 * t * (1 - t) * bend;
        return {
          transform: at(
            from.x + (toX - from.x) * t + nx * off,
            from.y + (toY - from.y) * t + ny * off,
          ),
        };
      });
      // An animation does not override an important style.
      host.style.setProperty('transform', at(from.x, from.y));
      const travel = play(host, frames, {
        duration,
        easing: 'cubic-bezier(0.4, 0, 0.15, 1)',
        fill: 'forwards',
      });
      await sleep(duration);
      place(toX, toY);
      travel.cancel();
      return;
    }
    await sleep(duration);
    place(toX, toY);
  };

  /** Scrolls smoothly until the element is in view, and waits for the page to come to rest. */
  const settle = async (el: Element | null, move: () => void) => {
    const where = () => (el ? el.getBoundingClientRect().top : scrollY) + scrollX / 1e6;
    let last = where();
    move();
    let still = 0;
    for (let waited = 0; waited < PAGE_PACE.scrollSettleMs && still < 3; waited += 50) {
      await sleep(50);
      const now = where();
      still = Math.abs(now - last) < 0.5 ? still + 1 : 0;
      last = now;
    }
  };

  /**
   * Whether a person sees the whole element now (or as much of a tall one as
   * fits): inside the window, and inside every panel around it that scrolls
   * or clips by itself (a drawer, a list, a dialog), which may have it out of
   * sight while it is on screen as far as the window goes.
   */
  const inView = (el: Element) => {
    const rect = el.getBoundingClientRect();
    let top = 0;
    let left = 0;
    let bottom = innerHeight;
    let right = innerWidth;
    for (let box = el.parentElement; box && box !== document.body; box = box.parentElement) {
      const { overflowX, overflowY } = getComputedStyle(box);
      if (overflowX === 'visible' && overflowY === 'visible') continue;
      const edge = box.getBoundingClientRect();
      top = Math.max(top, edge.top);
      left = Math.max(left, edge.left);
      bottom = Math.min(bottom, edge.bottom);
      right = Math.min(right, edge.right);
    }
    // Taller or wider than what shows it: its start in view is enough.
    const fitsDown = rect.height <= bottom - top;
    const fitsAcross = rect.width <= right - left;
    return (
      rect.top >= top - 1 &&
      rect.left >= left - 1 &&
      (fitsDown ? rect.bottom <= bottom + 1 : rect.top < bottom - 40) &&
      (fitsAcross ? rect.right <= right + 1 : rect.left < right - 40)
    );
  };

  /** Brings the cursor to an element, with what is about to happen written next to it. */
  const bringIntoView = async (el: Element) => {
    if (inView(el)) return;
    await settle(el, () => {
      el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' });
    });
  };

  const approach = async (el: Element, caption: string | null) => {
    showCursor(clean(caption, 160));
    const rect = el.getBoundingClientRect();
    // Somewhere in the middle part of it, not the exact centre every time.
    await glide(
      rect.x + rect.width * (0.35 + random() * 0.3),
      rect.y + rect.height * (0.35 + random() * 0.3),
    );
    await sleep(between(PAGE_PACE.dwellMs) * LOOK_PACES[settings.pace]);
  };

  /**
   * Types text into a field key by key. False when it could not (a field the
   * editor does not serve, or one that changes what is typed): `type` then
   * does it at once, with its own checks.
   */
  const typeShown = async (el: Element, value: string): Promise<boolean> => {
    if (!value || untypeable(el) || looksLikeSecret(value)) return false;
    if (value.length > PAGE_LIMITS.maxTypeChars) return false;
    const field = el as HTMLInputElement;
    const isField = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA';
    const insert = (text: string | null): boolean => {
      acting = true;
      try {
        /* eslint-disable @typescript-eslint/no-deprecated */
        return text === null
          ? document.execCommand('delete', false)
          : document.execCommand('insertText', false, text);
        /* eslint-enable @typescript-eslint/no-deprecated */
      } catch {
        return false;
      } finally {
        acting = false;
      }
    };
    field.focus({ preventScroll: true });
    if (isField) field.select();
    else getSelection()?.selectAllChildren(el);
    const had = isField ? field.value : el.textContent;
    if (had && !insert(null)) return false;
    // Whole characters, so one that is two code units (an emoji) is one stroke.
    const letters = Array.from(value);
    const size = Math.ceil(letters.length / PAGE_PACE.maxStrokes);
    let typed = '';
    for (let at = 0; at < letters.length; at += size) {
      const stroke = letters.slice(at, at + size).join('');
      if (document.activeElement !== el && !el.contains(document.activeElement)) return false;
      if (halted() || !insert(stroke)) return false;
      typed += stroke;
      if (isField && field.value !== typed) return false;
      await sleep(between(/[\s.,;:!?]$/.test(stroke) ? PAGE_PACE.restMs : PAGE_PACE.keyMs));
    }
    typedFor = { element: el, value };
    return true;
  };

  const VERBS: Partial<Record<string, string>> = {
    click: 'Clicking',
    type: 'Typing into',
    select: 'Choosing in',
    press: 'Pressing a key on',
    highlight: 'Selecting text in',
  };

  async function actPaced(request: PageActionRequest): Promise<PageActionResult> {
    const action = request.action;
    if (action === 'scroll') {
      let result = fail('This page does not scroll');
      // The same move, made smoothly: `scroll` reads where the page was and says what happened.
      await settle(null, () => {
        smooth = true;
        try {
          result = act(request);
        } finally {
          smooth = false;
        }
      });
      return result;
    }
    if (action === 'highlight') {
      // Pointing at something needs no control: the page goes there and the cursor shows it.
      const found = resolve(request);
      if (found instanceof Element && isVisible(found)) {
        await bringIntoView(found);
        await approach(found, request.caption ?? `Pointing at ${describe(found)}`);
      }
      return act(request);
    }
    if (!(CONTROL_ACTIONS as readonly string[]).includes(action) || !request.control) {
      return act(request);
    }
    const found = resolve(request);
    if (!(found instanceof Element) || !isVisible(found)) return act(request);
    haltedNow = false;
    await bringIntoView(found);
    // What is not going to happen is not shown: the refusal is the answer.
    if (!perform(request, true).ok) return act(request);
    await approach(found, request.caption ?? `${VERBS[action] ?? 'Acting on'} ${describe(found)}`);
    // The page may have changed while the cursor travelled: every check again, then the action.
    if (action === 'type' && !halted() && perform(request, true).ok) {
      await typeShown(found, request.value ?? '');
    }
    if (halted()) return fail(HALTED);
    // Answered at once: a click may load another page, and this one's timers go with it.
    return act(request);
  }

  async function replayPaced(request: ReplayStepRequest): Promise<ReplayStepResult> {
    if (request.probe || request.kind === 'manual' || !request.control) return replay(request);
    const found = request.target ? locate(request.target) : null;
    haltedNow = false;
    if (found instanceof Element && isVisible(found)) await bringIntoView(found);
    const ready = replay({ ...request, probe: true });
    const el = ready.state === 'done' && ready.ref ? byRef.get(ready.ref)?.deref() : null;
    if (!el) return replay(request);
    // Text to select may be anywhere on the page: the cursor goes where it is.
    if (request.kind === 'highlight') await bringIntoView(el);
    await approach(el, request.summary ?? `${VERBS[request.kind] ?? 'Acting on'} ${describe(el)}`);
    if (
      request.kind === 'type' &&
      !halted() &&
      replay({ ...request, probe: true }).state === 'done'
    ) {
      await typeShown(el, request.value ?? '');
    }
    if (halted()) return { ...ready, state: 'failed', message: HALTED };
    const result = replay(request);
    if (result.state === 'done') pulse();
    return result;
  }

  // ── Reading fields for a run ──────────────────────────────────────────────

  /** What an element reads: a field's value, a chosen option's text, else its text. Null for a secret. */
  const readOf = (el: Element): string | null => {
    if (secretField(el)) return null;
    let value: string | null;
    if (el instanceof HTMLSelectElement) {
      value = clean(el.selectedOptions[0]?.textContent, PAGE_LIMITS.maxReadChars);
    } else if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      const checked = checkedOf(el);
      value = checked === null ? clean(el.value, PAGE_LIMITS.maxReadChars) : String(checked);
    } else {
      value = textOf(el, PAGE_LIMITS.maxReadChars);
    }
    return value && !looksLikeSecret(value) ? value : null;
  };

  const readable = (request: PageReadRequest) =>
    (Array.isArray(request.fields) ? request.fields : []).slice(0, PAGE_LIMITS.maxReadFields);

  function read(request: PageReadRequest): PageReadResult {
    const result: PageReadResult = { values: {}, missing: [] };
    for (const field of readable(request)) {
      const found = field.target ? locate(field.target) : null;
      const value = found instanceof Element ? readOf(found) : null;
      if (value === null) result.missing.push(field.name);
      else result.values[field.name] = value;
    }
    return result;
  }

  async function readPaced(request: PageReadRequest): Promise<PageReadResult> {
    const result: PageReadResult = { values: {}, missing: [] };
    for (const field of readable(request)) {
      const found = field.target ? locate(field.target) : null;
      const value = found instanceof Element ? readOf(found) : null;
      if (!(found instanceof Element) || value === null) {
        result.missing.push(field.name);
        continue;
      }
      // Shown as it is read, so the person sees what is taken from the page.
      if (isVisible(found)) {
        await bringIntoView(found);
        await approach(found, `Reading ${describe(found)}`);
      }
      // Read after the cursor arrived: the page may have filled it in meanwhile.
      result.values[field.name] = readOf(found) ?? value;
    }
    return result;
  }

  // ── Recording what the person does ────────────────────────────────────────

  /** A field the person can type in: a text input, a textarea, or an editable box. */
  const typeable = (el: Element): boolean => {
    // A password field too: that the person typed there is a step, though never what.
    if (el.tagName === 'INPUT')
      return [...TYPEABLE_INPUTS, 'password'].includes((el as HTMLInputElement).type);
    return el.tagName === 'TEXTAREA' || el.matches(EDITABLE);
  };
  const multiline = (el: Element): boolean => el.tagName === 'TEXTAREA' || el.matches(EDITABLE);
  /** The field an input event belongs to: inside an editable box, the box. */
  const fieldOf = (el: Element): Element =>
    el.tagName === 'INPUT' ? el : (el.closest(EDITABLE) ?? el);

  /** The last heading before the element, looking outwards from it. */
  const contextOf = (el: Element): string | null => {
    for (let scope = el.parentElement, depth = 0; scope && depth < 15; depth++) {
      let found: Element | null = null;
      for (const heading of scope.querySelectorAll(HEADINGS)) {
        if (heading === el || heading.contains(el) || el.contains(heading)) continue;
        if (!(heading.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) break;
        found = heading;
      }
      const text = textOf(found);
      if (text) return text;
      scope = scope.parentElement;
    }
    return null;
  };

  const describeTarget = (el: Element): RecordedTarget => {
    const kind = kindOf(el) ?? 'other';
    const base = toElement(el, kind, PAGE_LIMITS.maxChars);
    // A field's text is its value: only what is not a field has text to report.
    const text = ['button', 'link', 'other'].includes(kind) ? textOf(el) : null;
    const form =
      kind === 'form' ? null : ((el as HTMLInputElement).form ?? el.closest('form') ?? null);
    let ordinal: number | null = null;
    let matches: number | null = null;
    if (kind !== 'other' && base.label) {
      const all: { el: Element; kind: string }[] = [];
      listed(document, all, 5_000);
      const same = all.filter((f) => f.kind === kind && labelOf(f.el, f.kind) === base.label);
      const index = same.findIndex((f) => f.el === el);
      if (index >= 0) {
        ordinal = index;
        matches = same.length;
      }
    }
    return {
      ref: base.ref,
      kind,
      type: kind === 'other' ? null : base.type,
      tag: el.tagName.toLowerCase(),
      role: clean(el.getAttribute('role'), 30),
      name: base.name,
      label: base.label,
      placeholder: base.placeholder,
      text: text && text !== base.label ? text : null,
      href: kind === 'link' ? clean((el as HTMLAnchorElement).href, 2_000) : null,
      formLabel: form ? labelOf(form, 'form') : null,
      context: contextOf(el),
      ordinal,
      matches,
      x: base.x,
      y: base.y,
      width: base.width,
      height: base.height,
    };
  };

  const emit = (kind: RecordedKind, el: Element, value: string | null, redacted = false) => {
    if (!sink) return;
    // Listed from now on, so the next capture shows it under the same ref.
    pin(el);
    sink({
      kind,
      at: new Date().toISOString(),
      pageId,
      target: describeTarget(el),
      value,
      redacted,
    });
  };

  /** Reports what a field holds now, once per round of typing. Never a secret. */
  const commit = (el: Element, text?: string) => {
    if (!dirty.delete(el) || !el.isConnected) return;
    const field = el as HTMLInputElement;
    const raw =
      text ??
      (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA'
        ? field.value
        : (el as HTMLElement).innerText || el.textContent || '');
    const value = raw.slice(0, PAGE_LIMITS.maxTypeChars);
    const redacted = secretField(el) || looksLikeSecret(value);
    emit('type', el, redacted ? null : value, redacted);
  };
  const commitAll = (within?: Element) => {
    for (const el of [...dirty]) if (!within || within.contains(el)) commit(el);
  };

  /** The element an event really started on (inside open shadow roots too). */
  const sourceOf = (event: Event): Element | null => {
    const first = event.composedPath()[0] ?? event.target;
    return first instanceof Element ? first : null;
  };
  /** Only the person's own input is recorded, and nothing a recorder error could break. */
  const heard = (handle: (event: Event, el: Element) => void) => (event: Event) => {
    if (acting || (!event.isTrusted && !options.recordUntrusted)) return;
    try {
      const el = sourceOf(event);
      if (el && !el.hasAttribute(NOTICE) && !el.hasAttribute(LOOK)) handle(event, el);
    } catch {
      // The page goes on as if nothing listened.
    }
  };

  const onClick = heard((_event, source) => {
    let el = widen(source);
    if (el === document.documentElement || el === document.body) return;
    if (el instanceof HTMLLabelElement) {
      // The browser clicks the label's control next: that click is the one recorded.
      if (el.control && !isDisabled(el.control)) return;
      el = source;
    }
    // A click into a field only puts the caret there; what is typed or chosen is recorded.
    if (typeable(el) || el.tagName === 'SELECT') return;
    commitAll();
    const box = el as HTMLInputElement;
    const toggles = el.tagName === 'INPUT' && (box.type === 'checkbox' || box.type === 'radio');
    emit('click', el, toggles ? (box.checked ? 'checked' : 'unchecked') : null);
  });

  const onInput = heard((_event, source) => {
    const el = fieldOf(source);
    if (typeable(el)) dirty.add(el);
  });

  const onChange = heard((_event, source) => {
    if (source instanceof HTMLSelectElement) {
      const chosen = [...source.selectedOptions]
        .map((option) => clean(option.textContent) ?? option.value)
        .join(', ');
      emit('select', source, chosen.slice(0, PAGE_LIMITS.maxTypeChars));
    } else commit(fieldOf(source));
  });

  const onFocusOut = heard((_event, source) => {
    commit(fieldOf(source));
  });

  const onKeyDown = heard((heardEvent, source) => {
    const event = heardEvent as KeyboardEvent;
    const key = event.key;
    if (event.isComposing || !(PRESS_KEYS as readonly string[]).includes(key)) return;
    if (event.altKey || event.shiftKey) return;
    const el = fieldOf(source);
    const shortcut = event.ctrlKey || event.metaKey;
    if (key !== 'Enter' && key !== 'Escape') {
      // Arrows move the caret in a field: they count only where they pick from a list.
      // In a select list the option they end on is what is recorded.
      const picks = el.getAttribute('role') === 'combobox' || el.hasAttribute('aria-expanded');
      if (shortcut || el.tagName === 'SELECT' || (typeable(el) && !picks)) return;
    }
    if (key === 'Enter' && multiline(el) && !shortcut) {
      // In a box of several lines Enter is a new line, unless the page takes the text away (a chat box sending).
      const field = el as HTMLTextAreaElement;
      const before = el.tagName === 'TEXTAREA' ? field.value : field.innerText || '';
      if (!dirty.has(el) || !before.trim()) return;
      setTimeout(() => {
        if (!recording) return;
        const after = el.tagName === 'TEXTAREA' ? field.value : field.innerText || '';
        if (el.isConnected && after.trim().length >= before.trim().length) return;
        try {
          if (el.isConnected) {
            commit(el, before);
            emit('press', el, 'Enter');
          }
        } catch {
          // As in `heard`.
        }
      }, 80);
      return;
    }
    if (key === 'Escape' && shortcut) return;
    commit(el);
    emit('press', el, key);
  });

  const onSubmit = heard((_event, source) => {
    commitAll(source);
    emit('submit', source, null);
  });

  /** The page is going away: what was typed and not yet reported goes out now. */
  const onPageHide = () => {
    try {
      commitAll();
    } catch {
      // Nothing to do on the way out.
    }
  };

  const LISTENERS: [type: string, listener: (event: Event) => void][] = [
    ['click', onClick],
    ['input', onInput],
    ['change', onChange],
    ['focusout', onFocusOut],
    ['keydown', onKeyDown],
    ['submit', onSubmit],
  ];

  function record(on: boolean): boolean {
    const wanted = on && Boolean(sink);
    if (wanted === recording) return recording;
    recording = wanted;
    if (recording) {
      // Capture phase: heard before the page can stop the event.
      for (const [type, listener] of LISTENERS) document.addEventListener(type, listener, true);
      window.addEventListener('pagehide', onPageHide);
    } else {
      onPageHide();
      dirty.clear();
      for (const [type, listener] of LISTENERS) document.removeEventListener(type, listener, true);
      window.removeEventListener('pagehide', onPageHide);
    }
    return recording;
  }

  // ── Replaying a recorded step ─────────────────────────────────────────────

  const KIND_WORDS: Record<string, string> = {
    input: 'field',
    textarea: 'field',
    select: 'list',
    other: 'element',
  };

  /** Siblings that repeat (cards, rows) and hold an element of the kind wanted. */
  interface ItemList {
    parent: Element;
    items: Element[];
    /** How much text the items hold. */
    size: number;
  }

  /** Every list on the page whose items hold one of these elements. */
  const listsHolding = (elements: Element[]): ItemList[] => {
    const groups = new Map<Element, Map<string, Set<Element>>>();
    const seen = new Set<Element>();
    for (const start of elements) {
      for (let el: Element = start; el.parentElement && !seen.has(el); el = el.parentElement) {
        seen.add(el);
        const alike = el.matches(ITEMS) ? '' : el.classList[0];
        if (alike === undefined || !isVisible(el)) continue;
        const key = `${el.tagName}.${alike}`;
        const kinds = groups.get(el.parentElement) ?? new Map<string, Set<Element>>();
        groups.set(el.parentElement, kinds);
        kinds.set(key, (kinds.get(key) ?? new Set()).add(el));
      }
    }
    const lists: ItemList[] = [];
    for (const [parent, kinds] of groups) {
      for (const found of kinds.values()) {
        if (found.size < 2) continue;
        // In the order of the page, whatever order they were found in.
        const items = [...parent.children].filter((child) => found.has(child));
        const size = items.reduce((sum, item) => sum + (item.textContent || '').length, 0);
        lists.push({ parent, items, size });
      }
    }
    return lists.sort((a, b) => b.size - a.size);
  };

  /** The list a step means: under the heading it names, else the one that holds most of the text. */
  const theList = (lists: ItemList[], heading: string | null): ItemList | string => {
    const under = (list: ItemList) =>
      !heading ||
      (list.items[0] && contextOf(list.items[0])?.toLowerCase() === heading.toLowerCase());
    const left = lists.filter(under);
    let list = left[0];
    if (!list) return heading ? `No list under “${heading}” on the page` : 'No list on the page';
    // Columns that look alike are the page's layout when one of them holds a list with most of the text.
    for (;;) {
      const outer: ItemList = list;
      const inner = left.find(
        (l) =>
          l !== outer &&
          l.size >= outer.size * 0.6 &&
          outer.items.some((item) => item.contains(l.parent)),
      );
      if (!inner) break;
      list = inner;
    }
    const chosen = list;
    const rival = left.some(
      (l) =>
        l !== chosen &&
        l.size >= chosen.size * 0.5 &&
        !l.items.some((item) => item.contains(chosen.parent)) &&
        !chosen.items.some((item) => item.contains(l.parent)),
    );
    return rival
      ? 'The page has more than one such list: name the heading above the one that is meant'
      : chosen;
  };

  /**
   * The element of one item of a list ("the first job"): the control with
   * the label named, or without one the item's title link. Never a guess
   * between several, and never a control that commits the person unless the
   * step names it by its words (then the person was asked).
   */
  const locateInList = (target: Partial<RecordedTarget>, kind: string): Element | string => {
    const all: { el: Element; kind: string }[] = [];
    listed(document, all, 5_000);
    const ofKind = all.filter((f) => f.kind === kind && isVisible(f.el)).map((f) => f.el);
    const list = theList(listsHolding(ofKind), clean(target.context));
    if (typeof list === 'string') return list;
    const position = target.ordinal ?? 0;
    const item = list.items[position];
    if (!item)
      return `The list has ${String(list.items.length)} items, not ${String(position + 1)}`;
    const which = `item ${String(position + 1)} of the list`;
    const word = KIND_WORDS[kind] ?? kind;
    const inside = ofKind.filter((el) => item.contains(el));
    const label = clean(target.label)?.toLowerCase();
    if (label) {
      const named = inside.filter((el) => labelOf(el, kind)?.toLowerCase() === label);
      if (named.length === 1 && named[0]) return named[0];
      return named.length
        ? `${which} has ${String(named.length)} of a ${word} “${label}”`
        : `No ${word} “${label}” in ${which}`;
    }
    if (kind === 'link') {
      const reading = inside.filter((el) => textOf(el));
      const title = reading.find((el) => el.closest(HEADINGS) ?? el.querySelector(HEADINGS));
      // A heading around the whole list is not the item's own.
      if (title && (title.querySelector(HEADINGS) || item.contains(title.closest(HEADINGS)))) {
        return title;
      }
      if (reading.length === 1 && reading[0]) return reading[0];
      return `Nothing tells which link of ${which} is its title: name the link by its words`;
    }
    const only = inside[0];
    if (!only || inside.length > 1) {
      return `${which} has ${String(inside.length)} of a ${word}: name the one that is meant by its words`;
    }
    const submits = (only as HTMLButtonElement).type === 'submit' && Boolean(only.closest('form'));
    if (submits || COMMITS.test(labelOf(only, kind) ?? '')) {
      return `${describe(only)} in ${which} sends or changes something: name it by its words, so the person is asked first`;
    }
    return only;
  };

  /**
   * The element a recorded description means on this page, or why there is
   * none: it has the same kind and reads the same, and among several such it
   * is the one with the same name, address, form and heading, or the one at
   * the same position when there are as many as there were.
   */
  const locate = (target: Partial<RecordedTarget>): Element | string => {
    const kind = target.kind ?? 'other';
    if (kind !== 'other' && typeof target.ordinal === 'number' && target.matches == null) {
      return locateInList(target, kind);
    }
    if (kind === 'other') {
      const query = clean(target.text ?? target.label, PAGE_LIMITS.maxTargetTextChars);
      if (!query) return 'The recording does not say what this element reads';
      const found = byText(query);
      if (found instanceof Element) return found;
      return /^Nothing/.test(found.message ?? '')
        ? `Nothing on the page reads “${query}”`
        : `Several places on the page read “${query}”: the replay cannot tell which one was meant`;
    }
    const all: { el: Element; kind: string }[] = [];
    listed(document, all, 5_000);
    const ofKind = all.filter((f) => f.kind === kind).map((f) => f.el);
    const nameOf = (el: Element) => clean(el.getAttribute('name')) ?? clean(el.id);
    // Cut as labels are: what a run read of a long title is longer than the label it is compared with.
    const wanted = clean(target.label);
    const reads = wanted ?? target.placeholder ?? target.name ?? null;
    if (!reads) return 'The recording does not say what names this element';
    const named = `${KIND_WORDS[kind] ?? kind} “${reads}”`;
    let same: Element[];
    if (wanted) {
      same = ofKind.filter((el) => labelOf(el, kind) === wanted);
      // A label that changes between visits (a count in it): the element's own name still tells.
      if (!same.length && target.name) same = ofKind.filter((el) => nameOf(el) === target.name);
    } else if (target.placeholder) {
      same = ofKind.filter(
        (el) => !labelOf(el, kind) && clean(el.getAttribute('placeholder')) === target.placeholder,
      );
    } else {
      // Described by its name only: what it reads differs from visit to visit.
      same = ofKind.filter((el) => nameOf(el) === target.name);
    }
    if (!same.length) return `No ${named} on the page`;
    if (same.length === 1 && same[0]) return same[0];

    let left = same;
    /** Keeps the ones that also match this, unless none does (that part of the page changed). */
    const narrow = (keep: (el: Element) => boolean) => {
      const kept = left.filter(keep);
      if (kept.length) left = kept;
    };
    if (target.name) narrow((el) => nameOf(el) === target.name);
    if (target.type) narrow((el) => (el as HTMLInputElement).type === target.type);
    if (target.href) {
      const href = target.href;
      narrow((el) => (el as HTMLAnchorElement).href === href);
      narrow((el) => sameShape(href, (el as HTMLAnchorElement).href));
    }
    if (target.formLabel) {
      narrow((el) => {
        const form = (el as HTMLInputElement).form ?? el.closest('form');
        return Boolean(form) && labelOf(form as Element, 'form') === target.formLabel;
      });
    }
    if (target.context) narrow((el) => contextOf(el) === target.context);
    if (left.length === 1 && left[0]) return left[0];
    const recorded = typeof target.ordinal === 'number' ? same[target.ordinal] : undefined;
    if (target.matches === same.length && recorded && left.includes(recorded)) return recorded;
    narrow(isVisible);
    if (left.length === 1 && left[0]) return left[0];
    return `${String(left.length)} elements on the page are a ${named}: the replay cannot tell which one was meant`;
  };

  /** Whether a checkbox, radio button or switch is on; null when the element is none of those. */
  const checkedOf = (el: Element): boolean | null => {
    if (el instanceof HTMLInputElement && ['checkbox', 'radio'].includes(el.type)) {
      return el.checked;
    }
    const aria = el.getAttribute('aria-checked');
    return aria === 'true' ? true : aria === 'false' ? false : null;
  };

  /** Whether the person has done their part of a manual step, as far as the page shows. */
  const filledIn = (el: Element): boolean => {
    if (el instanceof HTMLInputElement && el.type === 'file') return Boolean(el.files?.length);
    // Still typing while the cursor is in it.
    if (document.activeElement === el || el.contains(document.activeElement)) return false;
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      return el.value.length > 0;
    }
    if (el.matches(EDITABLE)) return Boolean(textOf(el));
    return false;
  };

  // ── Selecting text, as a person dragging over it ──────────────────────────

  /** One character as it is compared: spaces dropped, quotes and dashes alike, lower case for the loose pass. */
  const foldChar = (ch: string, loose: boolean): string => {
    if (/\s/.test(ch)) return '';
    const plain = ch
      .replace(/[\u2018\u2019\u201B\u2032]/, "'")
      .replace(/[\u201C\u201D\u201F\u2033]/, '"')
      .replace(/[\u2010-\u2015\u2212]/, '-');
    return loose ? plain.toLowerCase() : plain;
  };

  /**
   * The rendered text of the page as one string without spaces, with where
   * each character came from: spaces and line breaks differ between what the
   * page shows and what a model copies from a capture, so they are ignored.
   * Text in the extension's own notices, in scripts and in hidden elements is
   * left out.
   */
  const pageText = (loose: boolean, from: Element | null) => {
    const chars: string[] = [];
    const at: { node: Text; offset: number }[] = [];
    const shown = new Map<Element, boolean>();
    const visible = (el: Element): boolean => {
      let seen = shown.get(el);
      if (seen === undefined) {
        seen =
          !el.closest(`script, style, noscript, template, [${NOTICE}]`) &&
          (typeof el.checkVisibility === 'function'
            ? el.checkVisibility({ visibilityProperty: true })
            : isVisible(el));
        shown.set(el, seen);
      }
      return seen;
    };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (
      let node = walker.nextNode() as Text | null;
      node;
      node = walker.nextNode() as Text | null
    ) {
      const parent = node.parentElement;
      if (!parent || !visible(parent)) continue;
      // Named where to start: the text from that element on.
      if (
        from &&
        !from.contains(node) &&
        !(from.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)
      ) {
        continue;
      }
      const data = node.data;
      for (let i = 0; i < data.length; i++) {
        const ch = foldChar(data.charAt(i), loose);
        if (!ch) continue;
        chars.push(ch);
        at.push({ node, offset: i });
      }
    }
    return { text: chars.join(''), at };
  };

  const fold = (text: string, loose: boolean): string => {
    // By UTF-16 unit, as the page's text nodes are counted.
    let out = '';
    for (let i = 0; i < text.length; i++) out += foldChar(text.charAt(i), loose);
    return out;
  };

  /** "first words … last words": from the start of one through the end of the other. */
  const ELLIPSIS = /\s+(?:\u2026|\.{3})\s+/;

  /**
   * The range of the page that reads `wanted`, the first from `from` on, or
   * why there is none. The text exactly first, then with letters in any case.
   */
  const findText = (wanted: string, from: Element | null): Range | string => {
    const whole = fold(wanted, false);
    if (!whole) return 'The step does not say which text to highlight';
    const parts = wanted.split(ELLIPSIS);
    const [first = '', last = ''] = parts;
    const ends: [string, string] | null =
      parts.length === 2 && fold(first, false) && fold(last, false) ? [first, last] : null;
    const shown = clean(wanted, 80) ?? '';
    for (const loose of [false, true]) {
      const page = pageText(loose, from);
      const span = (start: number, length: number): Range => {
        const first = page.at[start];
        const last = page.at[start + length - 1];
        const range = document.createRange();
        if (first && last) {
          range.setStart(first.node, first.offset);
          range.setEnd(last.node, last.offset + 1);
        }
        return range;
      };
      const exact = page.text.indexOf(fold(wanted, loose));
      if (exact >= 0) return span(exact, fold(wanted, loose).length);
      if (ends) {
        const head = fold(ends[0], loose);
        const tail = fold(ends[1], loose);
        const start = page.text.indexOf(head);
        const end = start < 0 ? -1 : page.text.indexOf(tail, start + head.length);
        if (start >= 0 && end >= 0) return span(start, end + tail.length - start);
        if (start >= 0)
          return `The page reads “${clean(ends[0], 60) ?? ''}” but not “${clean(ends[1], 60) ?? ''}” after it`;
      }
    }
    return `Nothing on the page reads “${shown}”`;
  };

  const SELECTION_PAINT = 'luckyplans-selection';

  /**
   * Makes the range the page's own selection, as if the person had dragged
   * over it, and paints it the colour of a selection, so it still shows while
   * the person is in the side panel. The paint goes when the selection does.
   */
  const selectRange = (range: Range) => {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused.matches('input, textarea, select'))
      focused.blur();
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    const highlights = (globalThis as { CSS?: { highlights?: Map<string, unknown> } }).CSS
      ?.highlights;
    const Paint = (globalThis as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
    if (!highlights || !Paint) return;
    if (!document.getElementById(SELECTION_PAINT)) {
      const style = document.createElement('style');
      style.id = SELECTION_PAINT;
      style.textContent = `::highlight(${SELECTION_PAINT}) { background-color: Highlight; color: HighlightText; }`;
      document.documentElement.append(style);
    }
    highlights.set(SELECTION_PAINT, new Paint(range));
    const same = (other: Range) =>
      other.compareBoundaryPoints(Range.START_TO_START, range) === 0 &&
      other.compareBoundaryPoints(Range.END_TO_END, range) === 0;
    const gone = () => {
      const now = window.getSelection();
      if (now?.rangeCount && same(now.getRangeAt(0))) return;
      highlights.delete(SELECTION_PAINT);
      document.removeEventListener('selectionchange', gone);
    };
    // addRange's own selectionchange comes after this: it finds the same range.
    document.addEventListener('selectionchange', gone);
  };

  /** A highlight step: find the text (from the step's element on, if it names one) and select it. */
  const highlightStep = (request: ReplayStepRequest): ReplayStepResult => {
    let from: Element | null = null;
    if (request.target) {
      const found = locate(request.target);
      if (!(found instanceof Element)) return { state: 'waiting', message: found, ref: null };
      from = found;
    }
    const range = findText(request.value ?? '', from);
    if (typeof range === 'string') return { state: 'waiting', message: range, ref: null };
    const holder = range.startContainer.parentElement;
    const ref = holder ? refOf(holder) : null;
    if (request.probe) return { state: 'done', message: null, ref };
    if (holder) scrollTo(holder);
    selectRange(range);
    const chosen = range.toString();
    const message = `Highlighted ${String(chosen.length)} characters: “${clean(chosen, 60) ?? ''}”`;
    notice(`Replay: ${message}`);
    return { state: 'done', message, ref };
  };

  function replay(request: ReplayStepRequest): ReplayStepResult {
    acting = true;
    try {
      return replayStep(request);
    } finally {
      acting = false;
    }
  }

  /** What an element is and reads as the page has it now. */
  const foundOf = (el: Element): FoundElement => {
    const kind = kindOf(el);
    const button = el as HTMLInputElement;
    const sends =
      (el.tagName === 'BUTTON' || el.tagName === 'INPUT') &&
      (button.type === 'submit' || button.type === 'image') &&
      Boolean(button.form ?? el.closest('form'));
    const form = el.closest('form,[role="search"]');
    return {
      kind,
      type: sends ? 'submit' : clean(el.getAttribute('type'), 30),
      name: clean(el.getAttribute('name'), 300) ?? clean(el.id, 300),
      label: labelOf(el, kind ?? 'other', 300),
      placeholder: clean(el.getAttribute('placeholder'), 300),
      text: textOf(el, 300),
      searches:
        Boolean(el.closest('[role="search"]')) ||
        (el as HTMLInputElement).type === 'search' ||
        SEARCHES.test(
          [
            form?.getAttribute('role'),
            form?.getAttribute('name'),
            form?.id,
            form?.getAttribute('action'),
          ]
            .filter(Boolean)
            .join(' '),
        ),
    };
  };

  function replayStep(request: ReplayStepRequest): ReplayStepResult {
    const answer = (
      state: ReplayStepResult['state'],
      text: string | null,
      el?: Element,
    ): ReplayStepResult => ({ state, message: text, ref: el ? refOf(el) : null });
    const kind = request.kind;
    if (!request.control) {
      return answer(
        'failed',
        'Page control is off: the person at this browser turns it on in the extension',
      );
    }
    if (kind === 'highlight') return highlightStep(request);
    if (!['click', 'type', 'select', 'press', 'manual'].includes(kind)) {
      return answer('failed', `Unknown step “${kind}”`);
    }
    if (!request.target) return answer('failed', 'The step does not say which element it is about');
    const found = locate(request.target);
    if (!(found instanceof Element)) return answer('waiting', found);
    const el = found;
    pin(el);

    if (kind === 'manual') {
      if (!isVisible(el)) return answer('waiting', `${describe(el)} is hidden on the page`, el);
      if (filledIn(el)) return answer('done', `You filled in ${describe(el)}`, el);
      if (highlighted?.element.deref() !== el) {
        mark(el);
        scrollTo(el);
      }
      // Shown again when it went away, or when another notice took its place.
      if (!document.querySelector(`[${NOTICE}="waiting"]`)) {
        notice(
          `Replay is waiting for you: ${clean(request.summary, 120) ?? `fill in ${describe(el)}`}. Then click outside the field, or press Continue in the extension.`,
          'waiting',
        );
      }
      return answer('waiting', `Waiting for you at ${describe(el)}`, el);
    }

    const value = request.value ?? '';
    // What may never be typed is refused first, and for good: waiting would not change it.
    const secret = kind === 'type' ? untypeable(el) : null;
    if (secret) return answer('failed', secret, el);
    const refusal = blocked(el, { action: kind, control: true });
    if (refusal) return answer('waiting', refusal, el);
    if (request.probe) return { ...answer('done', null, el), found: foundOf(el) };

    const expected = kind === 'click' ? (request.expectChecked ?? null) : null;
    let result: PageActionResult;
    if (expected !== null && checkedOf(el) === expected) {
      // Clicking would undo it.
      result = {
        ok: true,
        message: `${describe(el)} is already ${expected ? 'on' : 'off'}`,
        ref: refOf(el),
      };
    } else if (kind === 'click') {
      result = click(el);
      // A real checkbox answers at once; a scripted one may take a moment, so it is not judged here.
      if (expected !== null && el instanceof HTMLInputElement && el.checked !== expected) {
        return answer(
          'failed',
          `${describe(el)} is ${el.checked ? 'on' : 'off'} after the click, not ${expected ? 'on' : 'off'} as in the recording`,
          el,
        );
      }
    } else {
      result =
        kind === 'type'
          ? type(el, value)
          : kind === 'select'
            ? select(el, value)
            : press(el, value);
    }
    if (!result.ok) return answer('failed', result.message, el);
    if (el.isConnected) mark(el);
    notice(`Replay: ${result.message ?? 'done'}`);
    return answer('done', result.message, el);
  }

  return {
    version: PAGE_AGENT_VERSION,
    extract,
    act,
    record,
    replay,
    actPaced,
    replayPaced,
    read,
    readPaced,
    look(request) {
      if (request.hold !== undefined) return look.hold(request.hold);
      settings = request.settings;
      // No longer controlled: what was on its way to happen does not.
      if (!request.on) {
        haltedNow = true;
        cursor?.host.remove();
      }
      look.show(request);
      return Promise.resolve();
    },
  };
}

/** Puts the agent on the page's isolated-world global, once per document and version. */
export function installPageAgent(
  sink: RecordSink | null = null,
  options: PageAgentOptions = {},
): PageAgent {
  const scope = globalThis as { __luckyplansAgent?: Partial<PageAgent> };
  if (scope.__luckyplansAgent?.version !== PAGE_AGENT_VERSION) {
    // An older agent (the extension updated while the page was open) stops listening.
    scope.__luckyplansAgent?.record?.(false);
    scope.__luckyplansAgent = createPageAgent(sink, options);
  }
  return scope.__luckyplansAgent as PageAgent;
}

/**
 * Runs inside the page (scripting.executeScript sends only this function's
 * source): must be self-contained. Calls the agent the unlisted script put there.
 */
export function callPageAgent(
  method: 'extract' | 'act' | 'record' | 'replay' | 'read' | 'look',
  argument: unknown,
  recording?: boolean | null,
): unknown {
  const agent = (globalThis as { __luckyplansAgent?: Record<string, (a: unknown) => unknown> })
    .__luckyplansAgent;
  if (!agent) throw new Error('The page agent is not installed');
  // Every call says whether the person is recording, so a new document starts (or stops) at once.
  if (typeof recording === 'boolean') agent.record?.(recording);
  if (method === 'record') return recording ?? null;
  if (method === 'look') return agent.look?.(argument);
  if (method === 'extract') return agent.extract?.(undefined);
  // Shown to the person as it happens, at a person's pace (a promise: the caller waits for it).
  if (method === 'replay') return (agent.replayPaced ?? agent.replay)?.(argument);
  if (method === 'read') return (agent.readPaced ?? agent.read)?.(argument);
  return (agent.actPaced ?? agent.act)?.(argument);
}
