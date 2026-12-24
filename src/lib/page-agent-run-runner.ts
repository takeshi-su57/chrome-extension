/**
 * Works through a run of a guided workflow (SECURITY.md, "Runs of guided
 * workflows"): asks the server what to do, does that one thing on the
 * shared tab, says what came of it, and asks again. The server decides the
 * order (it walks the graph); this file never chooses a step.
 *
 * Every action runs under the guards a replay step runs under (the element
 * must be found and free, secrets are never typed, the action budget), is
 * shown on the page as it happens, and a step that commits the person
 * (send, pay, delete) or that its owner marked waits for them in the side
 * panel. Their "no" is reported as a failed step: the graph says where the
 * run goes then.
 *
 * What touches the browser and the server is passed in (`RunDeps`).
 */
import type { PageReadRequest, PageReadResult } from './page-agent';
import {
  cleanAction,
  foundLooksConsequential,
  PAGE_AGENT_RUN,
  type PageAgentRunState,
  type RunAction,
} from './page-agent-run';
import { targetWords, type ReplayStatus, type ReplayStep } from './page-replay';
import {
  actStep,
  openStep,
  STOPPED_REMOTELY,
  type ReplayDeps,
  type StepOutcome,
} from './page-replay-runner';

export interface RunDeps extends Pick<
  ReplayDeps,
  'now' | 'sleep' | 'halted' | 'takeAction' | 'open' | 'location' | 'step'
> {
  /** A number in [0, 1): the pause between two actions is not always the same. */
  random(): number;
  /** Asks the server what to do now. What comes back is checked by `cleanAction`. */
  next(): Promise<unknown>;
  /** Tells the server what came of an action. False: the run is over there. */
  report(input: {
    seq: number;
    state: 'done' | 'failed';
    message: string | null;
    values: string | null;
    url: string | null;
  }): Promise<boolean>;
  /**
   * Switches to the open tab whose address or title holds `match`, and works
   * in it from then on (it becomes the shared tab). Null when none matches.
   */
  switchTab(match: string): Promise<{ url: string | null; title: string | null } | null>;
  /** Reads fields from the page, shown as it reads. Throws when the page cannot be reached. */
  read(request: PageReadRequest): Promise<PageReadResult | null>;
  /** Sends the page as it is now to the server (it reads the other fields from that). */
  publish(): Promise<void>;
  /** For the side panel. */
  progress(patch: Partial<PageAgentRunState>): Promise<void>;
  /** What the person pressed since the last question: Continue, "not this one", or nothing yet. */
  answered(): 'yes' | 'no' | null;
}

export interface RunOutcome {
  status: Exclude<ReplayStatus, 'running'>;
  message: string | null;
  /** How many actions it was given. */
  steps: number;
}

const text = (err: unknown) => (err instanceof Error ? err.message : String(err));

export async function runAgentRun(deps: RunDeps): Promise<RunOutcome> {
  let steps = 0;
  let lost = 0;
  let last = 0;
  for (;;) {
    const halted = await deps.halted();
    // The server closes a run it no longer hears from; the page is not touched again here.
    if (halted) return { status: 'stopped', message: halted, steps };
    let action: RunAction | string;
    try {
      action = cleanAction(await deps.next());
      lost = 0;
    } catch (err) {
      lost += 1;
      if (lost >= PAGE_AGENT_RUN.maxLostCalls) {
        return { status: 'stopped', message: `Lost contact with the server: ${text(err)}`, steps };
      }
      await deps.sleep(PAGE_AGENT_RUN.thinkMs);
      continue;
    }
    if (typeof action === 'string') return { status: 'failed', message: action, steps };
    if (action.kind === 'over' || action.status !== 'running') {
      return {
        status: action.status === 'running' ? 'stopped' : action.status,
        message: action.status === 'stopped' ? STOPPED_REMOTELY : null,
        steps,
      };
    }
    if (action.kind === 'think') {
      await deps.progress({ doing: 'thinking', waitingForYou: false, ask: null, restUntil: null });
      await deps.sleep(PAGE_AGENT_RUN.thinkMs);
      continue;
    }
    if (action.kind === 'rest') {
      const ms = (action.seconds ?? 5) * 1_000;
      await deps.progress({
        doing: 'resting',
        title: action.title,
        purpose: action.purpose,
        waitingForYou: false,
        ask: null,
        restUntil: new Date(deps.now() + ms).toISOString(),
      });
      // Asked again from time to time: the server keeps the time, and knows the extension is there.
      await deps.sleep(Math.min(ms, PAGE_AGENT_RUN.restPollMs));
      continue;
    }
    const fresh = action.seq !== last;
    if (fresh) {
      last = action.seq;
      steps += 1;
    }
    // Shown before the pause: the side panel names the step that comes next.
    await deps.progress({
      doing: 'acting',
      steps,
      title: action.title,
      purpose: action.purpose,
      waitingForYou: false,
      ask: null,
      canDecline: false,
      restUntil: null,
    });
    if (fresh && steps > 1) {
      const [low, high] = action.pauseMs ?? PAGE_AGENT_RUN.stepGapMs;
      const halted = await pause(low + deps.random() * (high - low), deps);
      if (halted) return { status: 'stopped', message: halted, steps };
    }
    const outcome = await perform(action, deps);
    if ('halted' in outcome) {
      return { status: 'stopped', message: outcome.halted, steps };
    }
    const at = await deps.location().catch(() => null);
    let goOn: boolean;
    try {
      goOn = await deps.report({
        seq: action.seq,
        state: outcome.ok ? 'done' : 'failed',
        message: outcome.message,
        values: ('values' in outcome ? outcome.values : null) ?? null,
        url: at?.url ?? null,
      });
    } catch (err) {
      // What was done cannot be told: stop acting on the page.
      return { status: 'stopped', message: `Lost contact with the server: ${text(err)}`, steps };
    }
    if (!goOn) return { status: 'stopped', message: STOPPED_REMOTELY, steps };
  }
}

/**
 * The pause before a step. A long one is slept in pieces: the server closes
 * a run it has not heard from for five minutes, so it is asked now and then
 * (the same step comes back), and a stop is noticed without waiting it out.
 * Why the run may not go on, or null.
 */
async function pause(ms: number, deps: RunDeps): Promise<string | null> {
  const until = deps.now() + ms;
  let heard = deps.now();
  let left = ms;
  while (left > 0) {
    await deps.sleep(Math.min(left, PAGE_AGENT_RUN.pausePieceMs));
    const halted = await deps.halted();
    if (halted) return halted;
    left = Math.max(until - deps.now(), 0);
    if (left > 0 && deps.now() - heard >= PAGE_AGENT_RUN.heartbeatMs) {
      heard = deps.now();
      try {
        const now = cleanAction(await deps.next());
        if (typeof now !== 'string' && now.status !== 'running') return STOPPED_REMOTELY;
      } catch {
        // The next heartbeat may get through.
      }
    }
  }
  return null;
}

type Performed =
  | { ok: true; message: string | null; values?: string }
  | { ok: false; message: string }
  | { halted: string };

async function perform(action: RunAction, deps: RunDeps): Promise<Performed> {
  if (action.kind === 'ask') {
    return person(
      action.message ?? action.title,
      { ms: PAGE_AGENT_RUN.askMs, canDecline: true, late: 'Nobody answered in time' },
      deps,
    );
  }
  if (action.confirm) {
    const agreed = await person(
      `The agent is about to ${words(action)}. Nothing is done until you agree`,
      { ms: PAGE_AGENT_RUN.confirmMs, canDecline: true, late: 'Nobody agreed in time' },
      deps,
    );
    if (!('ok' in agreed) || !agreed.ok) return agreed;
    await deps.progress({ waitingForYou: false, ask: null, canDecline: false });
  }
  if (action.kind === 'read') return read(action, deps);
  if (action.kind === 'tab') return switchTab(action.value ?? '', deps);
  const step: ReplayStep = {
    index: action.seq,
    kind: action.kind as ReplayStep['kind'],
    summary: action.purpose ? `${action.title}: ${action.purpose}` : action.title,
    target: action.target,
    value: action.value,
    // A step learned from recordings is checked as its replay step was.
    expectUrl: action.expectUrl,
    expectChecked: action.expectChecked,
    optional: action.optional,
  };
  const stepDeps = {
    ...deps,
    // A step's own waiting needs no word to the server: the run asks it again after.
    report: () => Promise.resolve(true),
    progress: () => Promise.resolve(),
    continued: () => false,
  };
  const outcome: StepOutcome =
    action.kind === 'open'
      ? // A taught step has no recording that says where the site sends its address on to.
        await openStep(step, stepDeps, { anywhereOnSite: true })
      : await actStep(step, stepDeps, {
          // Asked once more of the element as the page has it: it may read otherwise than the step said.
          before: async (found) => {
            if (action.confirm || !foundLooksConsequential(found, action, action.target))
              return null;
            const agreed = await person(
              `The agent is about to ${words(action)}, which on this page reads “${(found?.label ?? found?.text ?? found?.name ?? '').slice(0, 80)}” and looks like it sends or changes something. Nothing is done until you agree`,
              { ms: PAGE_AGENT_RUN.confirmMs, canDecline: true, late: 'Nobody agreed in time' },
              deps,
            );
            if (!('ok' in agreed) || !agreed.ok) return agreed;
            await deps.progress({ waitingForYou: false, ask: null, canDecline: false });
            return null;
          },
        });
  if ('halted' in outcome) return outcome;
  return outcome.ok
    ? { ok: true, message: outcome.message }
    : { ok: false, message: outcome.message };
}

/** What a step that waits for the person is about to do, in words. Never the text it types. */
function words(action: RunAction): string {
  if (action.kind === 'open') return `open ${(action.value ?? '').slice(0, 120)}`;
  if (action.kind === 'tab') return `switch to the tab “${(action.value ?? '').slice(0, 60)}”`;
  if (action.kind === 'read') return 'read this page';
  const on = targetWords(action.target);
  if (action.kind === 'click') return `click ${on}`;
  if (action.kind === 'type') {
    return `type ${String((action.value ?? '').length)} characters into ${on}`;
  }
  if (action.kind === 'select') return `choose “${(action.value ?? '').slice(0, 60)}” in ${on}`;
  if (action.kind === 'highlight')
    return `select “${(action.value ?? '').slice(0, 60)}” on the page`;
  return `press ${action.value ?? 'a key'} on ${on}`;
}

/** Switches to an open tab; none that matches is a failed step (the graph may then open the page). */
async function switchTab(match: string, deps: RunDeps): Promise<Performed> {
  try {
    const tab = await deps.switchTab(match);
    if (!tab) return { ok: false, message: `No open tab shows “${match.slice(0, 80)}”` };
    return { ok: true, message: `Switched to ${tab.title || tab.url || 'the tab'}` };
  } catch (err) {
    return { ok: false, message: `Could not switch tabs: ${text(err)}` };
  }
}

/** Puts a question to the person and waits for Continue or "not this one". */
async function person(
  ask: string,
  options: { ms: number; canDecline: boolean; late: string },
  deps: RunDeps,
): Promise<Performed> {
  // An answer given before the question was put is not an answer to it.
  deps.answered();
  await deps.progress({ waitingForYou: true, ask, canDecline: options.canDecline });
  const started = deps.now();
  let heard = started;
  for (;;) {
    const halted = await deps.halted();
    if (halted) return { halted };
    const said = deps.answered();
    if (said === 'yes') return { ok: true, message: 'You agreed' };
    if (said === 'no') return { ok: false, message: 'You declined' };
    if (deps.now() - started > options.ms) return { ok: false, message: options.late };
    if (deps.now() - heard > PAGE_AGENT_RUN.heartbeatMs) {
      heard = deps.now();
      try {
        // The same step comes back; asking tells the server the run is alive.
        const now = cleanAction(await deps.next());
        if (typeof now !== 'string' && now.status !== 'running') {
          return { halted: STOPPED_REMOTELY };
        }
      } catch {
        // The next heartbeat may get through.
      }
    }
    await deps.sleep(1_000);
  }
}

/** Reads the fields that have a place on the page; the server reads the others from a fresh capture. */
async function read(action: RunAction, deps: RunDeps): Promise<Performed> {
  const placed = action.fields.filter((field) => field.target);
  let values: Record<string, string> = {};
  if (placed.length) {
    try {
      const result = await deps.read({
        fields: placed.map((field) => ({ name: field.name, target: field.target })),
      });
      values = result?.values ?? {};
    } catch {
      // The page could not be reached: the server reads what it can from the capture.
    }
  }
  if (Object.keys(values).length < action.fields.length) {
    try {
      await deps.publish();
    } catch (err) {
      if (!Object.keys(values).length) {
        return { ok: false, message: `The page could not be sent to be read: ${text(err)}` };
      }
    }
  }
  const read = Object.keys(values);
  return {
    ok: true,
    message: read.length ? `Read ${read.join(', ')}` : null,
    values: JSON.stringify(values),
  };
}
