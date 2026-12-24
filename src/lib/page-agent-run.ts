/**
 * A run of a guided workflow (SECURITY.md, "Runs of guided workflows"): the
 * pure part. The server walks a graph of steps its owner taught the agent
 * and hands this extension one action at a time; the background does it on
 * the shared tab, shown and at a person's pace, and says what came of it
 * (page-agent-run-runner.ts).
 *
 * An action carries descriptions and values only: what an element is and
 * reads, the text to type, the address to open, the names of fields to
 * read. Never a selector, HTML or code. What the server sent is data: it is
 * checked here before anything is done with it.
 */
import { COMMITS, SEARCHES, type FoundElement } from './page-agent';
import { isWebAddress, PAGE_REPLAY, type ReplayStatus, type ReplayTarget } from './page-replay';

export const PAGE_AGENT_RUN = {
  /** Asked again this often while the server asks the model. */
  thinkMs: 3_000,
  /** While the run rests, the server hears this often that the extension is there. */
  restPollMs: 20_000,
  /** How long the run waits for the person at a step that is theirs. */
  askMs: 30 * 60_000,
  /** How long it waits for the person to agree to a step before it counts as "no". */
  confirmMs: 5 * 60_000,
  /** While waiting for the person, the server hears this often that the run is alive. */
  heartbeatMs: 60_000,
  /** The pause before a step is slept in pieces this long: a stop is noticed between them. */
  pausePieceMs: 5_000,
  /**
   * Between two actions: the page reacts to one before the next. The server
   * sends the pause the agent is set to (3 to 10 seconds unless changed);
   * this is for a server that sends none.
   */
  stepGapMs: [700, 1_600] as readonly [number, number],
  /** The longest pause between two actions the server may ask for. */
  maxPauseSeconds: 600,
  /** After this many requests in a row the server did not answer, the run stops acting. */
  maxLostCalls: 5,
  maxFields: 40,
  maxTextChars: 300,
  maxMessageChars: 600,
} as const;

/** The command type that starts a run; its `value` is the run's id. */
export const AGENT_RUN_COMMAND = 'agent-run';

export const PAGE_ACTION_KINDS = ['click', 'type', 'select', 'press'] as const;
export const RUN_ACTION_KINDS = [
  'open',
  'tab',
  ...PAGE_ACTION_KINDS,
  'highlight',
  'read',
  'ask',
  'rest',
  'think',
  'over',
] as const;
export type RunActionKind = (typeof RUN_ACTION_KINDS)[number];

export interface RunField {
  name: string;
  label: string;
  /** Where it is read on the page; null: the server reads it from the capture. */
  target: ReplayTarget | null;
}

export interface RunAction {
  status: ReplayStatus;
  /** Names the step; sent back with the report. */
  seq: number;
  kind: RunActionKind;
  title: string;
  /** Why the step is there, in its owner's words. */
  purpose: string | null;
  value: string | null;
  target: ReplayTarget | null;
  /** The person agrees in the side panel before it is done. */
  confirm: boolean;
  fields: RunField[];
  seconds: number | null;
  /** Before this action (not the first): a random time between the two, in ms. Null: stepGapMs. */
  pauseMs: readonly [number, number] | null;
  message: string | null;
  /** A step learned from recordings: the address the page should reach after it, checked as a replay checks it. */
  expectUrl: string | null;
  /** A step learned from recordings: whether the checkbox it clicks should end up ticked. */
  expectChecked: boolean | null;
  /** A step learned from recordings that not every recording had: skipped quickly when its element is not there. */
  optional: boolean;
}

/** The run in progress (or the last one), as the side panel shows it. */
export interface PageAgentRunState {
  id: string;
  /** How many actions it has been given. */
  steps: number;
  title: string | null;
  purpose: string | null;
  /** resting, thinking or acting: what the run is doing now. */
  doing: 'acting' | 'resting' | 'thinking';
  /** When a rest is over. */
  restUntil: string | null;
  /** The step waits for the person: Continue goes on. */
  waitingForYou: boolean;
  /** What the person is asked. */
  ask: string | null;
  /** The person may say no to this step (it then counts as failed). */
  canDecline: boolean;
  status: ReplayStatus;
  message: string | null;
  startedAt: string;
  endedAt: string | null;
}

const cut = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;

/** What a step does, as far as it matters for asking the person first. */
type Doing = { kind: string; value?: string | null };

/** Enter in a field sends its form, or the message in a chat box: only a field that looks something up is let through. */
function entersText(
  target: Pick<ReplayTarget, 'kind' | 'label' | 'placeholder' | 'name'>,
  doing: Doing | undefined,
  searches = false,
): boolean {
  if (doing?.kind !== 'press' || (doing.value ?? '').trim().toLowerCase() !== 'enter') return false;
  if (target.kind !== 'input' && target.kind !== 'textarea') return false;
  return !(
    searches ||
    SEARCHES.test([target.label, target.placeholder, target.name].filter(Boolean).join(' '))
  );
}

/**
 * Whether pressing this control looks like it sends, pays for or deletes
 * something. The server marks such steps `confirm`; this extension decides
 * for itself too, so the person is asked whatever the server said. With
 * `doing`, Enter pressed in a field counts as well.
 */
export function looksConsequential(target: ReplayTarget | null, doing?: Doing): boolean {
  if (!target) return false;
  return (
    target.type === 'submit' ||
    COMMITS.test([target.label, target.text, target.name].filter(Boolean).join(' ')) ||
    entersText(target, doing)
  );
}

/**
 * The same question about the element a step found on the page: what it
 * is now, not what the step said of it. A button found by its name may read
 * "Place order" today, and a plain "Next" may be the one that sends the
 * form. A button that only searches is let through.
 *
 * Its words count only where they are news: when they are the label the
 * step gave, that label was judged already. The title link of an item of a
 * list ("the first job") reads whatever the job is called, and following
 * it commits nobody: it is not judged by its words.
 */
export function foundLooksConsequential(
  found: FoundElement | undefined,
  doing: Doing,
  said: ReplayTarget | null = null,
): boolean {
  if (!found) return false;
  if (doing.kind !== 'click' && doing.kind !== 'press') return false;
  const reads = [found.label, found.text, found.name].filter(Boolean).join(' ');
  const same = (a: string | null, b: string | null) =>
    (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();
  const unnamedLink = found.kind === 'link' && !said?.label;
  const news = !unnamedLink && !(said?.label && same(said.label, found.label));
  if (news && COMMITS.test(reads)) return true;
  const searches = found.searches || SEARCHES.test(reads);
  if (found.type === 'submit') return !searches;
  return entersText({ ...found, kind: found.kind ?? '' }, doing, searches);
}

function cleanTarget(raw: unknown): ReplayTarget | null {
  if (!raw || typeof raw !== 'object') return null;
  const from = raw as Record<string, unknown>;
  const kind = cut(from.kind, 30);
  if (!kind) return null;
  const count = (value: unknown) =>
    typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null;
  const text = (value: unknown) => cut(value, PAGE_AGENT_RUN.maxTextChars);
  return {
    kind,
    type: cut(from.type, 30),
    name: text(from.name),
    label: text(from.label),
    placeholder: text(from.placeholder),
    text: text(from.text),
    href: cut(from.href, PAGE_REPLAY.maxValueChars),
    formLabel: text(from.formLabel),
    context: text(from.context),
    ordinal: count(from.ordinal),
    matches: count(from.matches),
  };
}

/**
 * The action as this extension will do it, or why it will not. Only known
 * kinds, only web addresses to open, every text cut to size, nothing else
 * taken over.
 */
export function cleanAction(raw: unknown): RunAction | string {
  const from = (raw ?? {}) as Record<string, unknown>;
  const kind = from.kind as RunActionKind;
  if (!RUN_ACTION_KINDS.includes(kind)) {
    return `The server asked for a "${String(from.kind)}", which this extension does not know: update it`;
  }
  const status = ['running', 'done', 'failed', 'stopped'].includes(from.status as string)
    ? (from.status as ReplayStatus)
    : 'stopped';
  const seq = typeof from.seq === 'number' && Number.isInteger(from.seq) ? from.seq : 0;
  const value = cut(from.value, PAGE_REPLAY.maxValueChars);
  const target = cleanTarget(from.target);
  const acts = (PAGE_ACTION_KINDS as readonly string[]).includes(kind);
  // Never less careful than the server: a control that commits the person always waits for them.
  // What its owner marked waits too, whatever kind of step it is.
  const confirm =
    (acts && looksConsequential(target, { kind, value })) ||
    (from.confirm === true && (acts || ['open', 'tab', 'read', 'highlight'].includes(kind)));
  if (kind === 'open' && !isWebAddress(value))
    return 'That step opens something that is not a web address';
  if (kind === 'tab' && !value) return 'That step does not say which tab to switch to';
  if (acts && !target) return 'That step does not say which element it is about';
  if (kind === 'highlight' && !value) return 'That step does not say which text to highlight';
  if ((acts || ['open', 'tab', 'highlight', 'read', 'ask'].includes(kind)) && seq < 1) {
    return 'The server did not say which step this is';
  }
  const fields: RunField[] = [];
  if (kind === 'read') {
    const given = Array.isArray(from.fields) ? (from.fields as Record<string, unknown>[]) : [];
    for (const item of given.slice(0, PAGE_AGENT_RUN.maxFields)) {
      const name = cut(item.name, 60);
      if (!name || !/^[a-z][a-z0-9_]*$/.test(name)) continue;
      fields.push({
        name,
        label: cut(item.label, PAGE_AGENT_RUN.maxTextChars) ?? name,
        target: cleanTarget(item.target),
      });
    }
  }
  const seconds =
    typeof from.seconds === 'number' && Number.isFinite(from.seconds) && from.seconds > 0
      ? Math.min(Math.ceil(from.seconds), 24 * 3_600)
      : null;
  const pauseSeconds = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0
      ? Math.min(value, PAGE_AGENT_RUN.maxPauseSeconds)
      : null;
  const pauseLow = pauseSeconds(from.pauseMinSeconds);
  const pauseHigh = pauseSeconds(from.pauseMaxSeconds);
  return {
    status,
    seq,
    kind,
    title: cut(from.title, PAGE_AGENT_RUN.maxTextChars) ?? kind,
    purpose: cut(from.purpose, PAGE_AGENT_RUN.maxMessageChars),
    value:
      kind === 'type'
        ? (value ?? '')
        : acts || kind === 'open' || kind === 'tab' || kind === 'highlight'
          ? value
          : null,
    // A highlight may name where to start looking for its text.
    target: acts || kind === 'highlight' ? target : null,
    confirm,
    fields,
    seconds: kind === 'rest' ? (seconds ?? 5) : null,
    pauseMs:
      pauseLow === null
        ? null
        : [pauseLow * 1_000, Math.max(pauseLow, pauseHigh ?? pauseLow) * 1_000],
    message: kind === 'ask' ? (cut(from.message, PAGE_AGENT_RUN.maxMessageChars) ?? null) : null,
    ...recordedChecks(from, acts || kind === 'open', confirm),
  };
}

/** What a step learned from recordings checks after it acts; nothing for any other action. */
function recordedChecks(
  from: Record<string, unknown>,
  page: boolean,
  confirm: boolean,
): Pick<RunAction, 'expectUrl' | 'expectChecked' | 'optional'> {
  const expectUrl = page ? cut(from.expectUrl, PAGE_REPLAY.maxValueChars) : null;
  return {
    expectUrl: expectUrl && isWebAddress(expectUrl) ? expectUrl : null,
    expectChecked: page && typeof from.expectChecked === 'boolean' ? from.expectChecked : null,
    // An optional step never waits for the person: it is skipped instead.
    optional: page && from.optional === true && !confirm,
  };
}
