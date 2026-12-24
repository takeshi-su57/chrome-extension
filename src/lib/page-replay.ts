/**
 * Replaying a recording (SECURITY.md, "Replay"): the pure part. The server
 * turns one of the person's own recordings into a plan of steps; the
 * background runs them on the shared tab, one at a time, and checks each
 * (page-replay-runner.ts); the page agent finds each element again by its
 * recorded description and acts on it (page-agent.ts).
 *
 * A plan carries descriptions and values only: what an element is and reads,
 * the text to type, the address to open. Never a selector, HTML or code.
 */
import type { RecordedTarget } from './page-agent';

export const PAGE_REPLAY = {
  maxSteps: 300,
  maxValueChars: 2_000,
  maxTextChars: 300,
  /** How long a step looks for its element (the page may still be loading it). */
  findMs: 15_000,
  retryMs: 500,
  /** How long an opened address may take to load. */
  loadMs: 30_000,
  /** How long the page has to reach the address the recording went to. */
  urlMs: 12_000,
  /** How long the replay waits for the person at a step that is theirs. */
  manualMs: 5 * 60_000,
  /** While waiting, the server hears this often that the replay is alive. */
  heartbeatMs: 60_000,
  /** Between two steps: the page reacts to one before the next. */
  stepGapMs: 700,
  /** How long an optional step looks for its element before it is skipped. */
  optionalMs: 5_000,
  /** How long the workflow analyst has to answer about a step that did not fit. */
  repairMs: 4 * 60_000,
  repairPollMs: 3_000,
} as const;

/** The command type that starts a replay; its `value` is the replay's id. */
export const REPLAY_COMMAND = 'replay';

export const REPLAY_STEP_KINDS = [
  'open',
  'click',
  'type',
  'select',
  'press',
  'highlight',
  'manual',
] as const;
export type ReplayStepKind = (typeof REPLAY_STEP_KINDS)[number];

/** How a step's element is described: a recorded target without this-visit-only parts. */
export type ReplayTarget = Pick<
  RecordedTarget,
  | 'kind'
  | 'type'
  | 'name'
  | 'label'
  | 'placeholder'
  | 'text'
  | 'href'
  | 'formLabel'
  | 'context'
  | 'ordinal'
  | 'matches'
>;

export interface ReplayStep {
  index: number;
  kind: ReplayStepKind;
  /** The step in words. */
  summary: string;
  target: ReplayTarget | null;
  /** open: the address. type: the text. select: the option. press: the key. highlight: the text to select. */
  value: string | null;
  /** Check: the address the page went to after this step in the recording. */
  expectUrl: string | null;
  /** Check: what a checkbox or radio button is after the step. */
  expectChecked: boolean | null;
  /** A workflow step that is skipped, not failed, when its element is not on the page. */
  optional: boolean;
}

export interface ReplayPlan {
  id: string;
  title: string;
  steps: ReplayStep[];
  /**
   * A workflow run whose agent lets the workflow analyst (a model on the
   * server) be asked when a step's element is not found.
   */
  repair: boolean;
}

/** What the server says about a step the analyst was asked about. */
export interface RepairAnswer {
  /** none (the analyst is not asked), pending, ready or failed. */
  status: string;
  /** ready: use (try `step`), skip (leave the step out) or stop. */
  decision: string | null;
  reason: string | null;
  /** use: the same step, acting on the element the analyst chose. Unchecked: see `cleanRepairStep`. */
  step: unknown;
  /** The person agrees in the side panel before anything is done with it. */
  needsConfirm: boolean;
}

export type ReplayStatus = 'running' | 'done' | 'failed' | 'stopped';

/** The replay in progress (or the last one), as the side panel shows it. */
export interface PageReplayState {
  id: string;
  title: string;
  total: number;
  /** The step being run, from 0. */
  index: number;
  summary: string | null;
  /** The step is the person's to do: the replay waits for them. */
  waitingForYou: boolean;
  /** A question for the person (the analyst's suggestion): Continue agrees. */
  ask: string | null;
  status: ReplayStatus;
  message: string | null;
  startedAt: string;
  endedAt: string | null;
}

export function isWebAddress(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

const ID_SEGMENT = /^(\d+|[0-9a-f]{8,}|[0-9a-f]{8}-[0-9a-f-]{27})$/i;

/**
 * An address without what differs between two runs of the same workflow:
 * the origin and the path, with numbers and ids in the path replaced. The
 * query and the fragment are left out.
 */
export function urlShape(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    const path = parsed.pathname
      .split('/')
      .filter(Boolean)
      .map((segment) => (ID_SEGMENT.test(segment) ? ':id' : segment.toLowerCase()))
      .join('/');
    return `${parsed.origin}/${path}`;
  } catch {
    return null;
  }
}

/** True when the page is at the same kind of address the recording was at. */
export function sameShape(expected: string, actual: string | null | undefined): boolean {
  const want = urlShape(expected);
  return want !== null && want === urlShape(actual);
}

/**
 * True when the page is on the site an address names, wherever on it: a
 * site sends an address on (to "www.", to https, to a path of its own),
 * and a step taught in words has no recording that says where to.
 */
export function sameSite(expected: string, actual: string | null | undefined): boolean {
  const host = (url: string | null | undefined) => {
    try {
      const parsed = new URL(url ?? '');
      if (!/^https?:$/.test(parsed.protocol)) return null;
      return `${parsed.hostname.toLowerCase().replace(/^www\./, '')}:${parsed.port}`;
    } catch {
      return null;
    }
  };
  const want = host(expected);
  if (want === null || want !== host(actual)) return false;
  // A page asked for over https that ended up on http did not arrive.
  return !(expected.startsWith('https:') && !(actual ?? '').startsWith('https:'));
}

const text = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value ? value.slice(0, max) : null;

function cleanTarget(raw: unknown): ReplayTarget | null {
  if (!raw || typeof raw !== 'object') return null;
  const from = raw as Record<string, unknown>;
  const kind = text(from.kind, 30);
  if (!kind) return null;
  const count = (value: unknown) =>
    typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
  return {
    kind,
    type: text(from.type, 30),
    name: text(from.name, PAGE_REPLAY.maxTextChars),
    label: text(from.label, PAGE_REPLAY.maxTextChars),
    placeholder: text(from.placeholder, PAGE_REPLAY.maxTextChars),
    text: text(from.text, PAGE_REPLAY.maxTextChars),
    href: text(from.href, PAGE_REPLAY.maxValueChars),
    formLabel: text(from.formLabel, PAGE_REPLAY.maxTextChars),
    context: text(from.context, PAGE_REPLAY.maxTextChars),
    ordinal: count(from.ordinal),
    matches: count(from.matches),
  };
}

/**
 * The plan as this extension will run it, or why it will not. What the
 * server sent is data: only known step kinds, only web addresses to open,
 * every text cut to size, nothing else taken over.
 */
export function cleanPlan(raw: unknown): ReplayPlan | string {
  const from = (raw ?? {}) as {
    id?: unknown;
    title?: unknown;
    steps?: unknown;
    workflowVersionId?: unknown;
    repairMode?: unknown;
  };
  const id = text(from.id, 100);
  if (!id || !Array.isArray(from.steps)) return 'The server sent no plan for this replay';
  if (!from.steps.length) return 'This replay has no steps';
  if (from.steps.length > PAGE_REPLAY.maxSteps) {
    return `A replay has at most ${String(PAGE_REPLAY.maxSteps)} steps`;
  }
  const steps: ReplayStep[] = [];
  for (const [index, item] of (from.steps as Record<string, unknown>[]).entries()) {
    const kind = item.kind as ReplayStepKind;
    const where = `Step ${String(index + 1)}`;
    if (!REPLAY_STEP_KINDS.includes(kind)) {
      return `${where} is a "${String(item.kind)}", which this extension does not know: update it`;
    }
    const value = text(item.value, PAGE_REPLAY.maxValueChars);
    const target = cleanTarget(item.target);
    if (kind === 'open' && !isWebAddress(value))
      return `${where} opens something that is not a web address`;
    if (kind !== 'open' && !target) return `${where} does not say which element it is about`;
    const expectUrl = text(item.expectUrl, PAGE_REPLAY.maxValueChars);
    steps.push({
      index,
      kind,
      summary: text(item.summary, PAGE_REPLAY.maxTextChars) ?? kind,
      target: kind === 'open' ? null : target,
      value: kind === 'type' ? (value ?? '') : value,
      expectUrl: isWebAddress(expectUrl) ? expectUrl : null,
      expectChecked: typeof item.expectChecked === 'boolean' ? item.expectChecked : null,
      // The first step is where the replay begins: never skipped.
      optional: index > 0 && kind !== 'open' && item.optional === true,
    });
  }
  if (steps[0]?.kind !== 'open') return 'This replay does not begin by opening an address';
  return {
    id,
    title: text(from.title, PAGE_REPLAY.maxTextChars) ?? 'Recording',
    steps,
    repair:
      typeof from.workflowVersionId === 'string' &&
      (from.repairMode === 'confirm' || from.repairMode === 'auto'),
  };
}

/**
 * The step to try instead of one whose element was not found, from the
 * server's answer: the same action and value as the original, on another
 * element. Only the element's description is taken from the answer, so the
 * analyst can never change what is typed or turn a click into something else.
 */
export function cleanRepairStep(original: ReplayStep, raw: unknown): ReplayStep | null {
  const target = cleanTarget((raw as { target?: unknown } | null)?.target);
  if (
    !target ||
    original.kind === 'open' ||
    original.kind === 'manual' ||
    original.kind === 'highlight'
  ) {
    return null;
  }
  return { ...original, target, optional: false };
}

/** How a replay step's element is named to the person. */
export function targetWords(target: ReplayTarget | null): string {
  if (!target) return 'the page';
  const reads = target.label ?? target.text ?? target.placeholder ?? target.name;
  const kind = target.kind === 'other' ? 'element' : target.kind;
  // An item of a list (page-agent.ts, `ordinal`).
  if (target.kind !== 'other' && typeof target.ordinal === 'number' && target.matches == null) {
    const under = target.context ? ` under “${target.context}”` : '';
    return `${reads ? `${kind} “${reads}”` : kind} in item ${String(target.ordinal + 1)} of the list${under}`;
  }
  return reads ? `${kind} “${reads}”` : kind;
}
