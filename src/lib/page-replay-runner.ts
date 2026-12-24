/**
 * Runs a replay plan, one step at a time (SECURITY.md, "Replay"). Every step
 * is checked: its element must be found (the page gets time to show it), the
 * action must succeed, and when the recording went to another address after
 * the step, the page must reach an address of that kind. The first step that
 * fails ends the replay: nothing is guessed here.
 *
 * Two things soften that for workflow runs. An optional step whose element
 * is not on the page is skipped. And when the plan allows it, a step whose
 * element was not found is put to the workflow analyst on the server: it may
 * name another element of the page for the same action, say the step can be
 * left out, or say stop. What it names is tried under every guard a recorded
 * step runs under, once, and (unless the agent's owner chose otherwise) only
 * after the person agreed in the side panel.
 *
 * What touches the browser and the server is passed in (`ReplayDeps`), so
 * this file is the sequence and its checks, and nothing else.
 */
import type { FoundElement, ReplayStepRequest, ReplayStepResult } from './page-agent';
import {
  cleanRepairStep,
  isWebAddress,
  PAGE_REPLAY,
  sameShape,
  sameSite,
  targetWords,
  type RepairAnswer,
  type ReplayPlan,
  type ReplayStatus,
  type ReplayStep,
} from './page-replay';

export type ReportedState = 'running' | 'done' | 'skipped' | 'failed' | 'stopped';

export interface ReplayDeps {
  now(): number;
  sleep(ms: number): Promise<void>;
  /** Why the replay may not go on (control or sharing went off, the shared tab changed, the person stopped it), or null. */
  halted(): Promise<string | null>;
  /** Takes one action from the page-control budget; false when it is spent for now. */
  takeAction(): boolean;
  /** Sends the shared tab to an address. */
  open(url: string): Promise<void>;
  /** Where the shared tab is; null when it is gone. */
  location(): Promise<{ url: string | null; loading: boolean } | null>;
  /** Asks the page agent for one step. Throws when the page cannot be reached (it may be loading). */
  step(request: Omit<ReplayStepRequest, 'control'>): Promise<ReplayStepResult | null>;
  /** Tells the server about a step. False: the replay is over there (stopped from the web app). */
  report(index: number, state: ReportedState, message: string | null): Promise<boolean>;
  /** For the side panel. */
  progress(patch: {
    index: number;
    summary: string;
    waitingForYou: boolean;
    ask?: string | null;
  }): Promise<void>;
  /** True, once, when the person pressed Continue. */
  continued(): boolean;
  /** Sends the page as it is now and asks the server whether the analyst may look at a step. */
  requestRepair(index: number, message: string): Promise<RepairAnswer>;
  /** Where that question stands. */
  repairAnswer(index: number): Promise<RepairAnswer>;
}

/** What one step needs of the browser and the server: also used by runs of guided workflows (page-agent-run-runner.ts). */
export type StepDeps = Pick<
  ReplayDeps,
  | 'now'
  | 'sleep'
  | 'halted'
  | 'takeAction'
  | 'open'
  | 'location'
  | 'step'
  | 'report'
  | 'progress'
  | 'continued'
>;

export interface ReplayOutcome {
  status: Exclude<ReplayStatus, 'running'>;
  message: string | null;
  /** The step it ended at. */
  index: number;
}

export type StepOutcome =
  | { ok: true; message: string | null; skipped?: boolean }
  | { ok: false; message: string; notFound?: boolean }
  | { halted: string };

export const STOPPED_REMOTELY = 'Stopped from the web app';
const text = (err: unknown) => (err instanceof Error ? err.message : String(err));

export async function runReplay(plan: ReplayPlan, deps: ReplayDeps): Promise<ReplayOutcome> {
  let index = 0;
  try {
    for (const step of plan.steps) {
      index = step.index;
      const halted = await deps.halted();
      if (halted) return await stopAt(index, halted, deps);
      await deps.progress({ index, summary: step.summary, waitingForYou: false, ask: null });
      if (!(await deps.report(index, 'running', null))) {
        return { status: 'stopped', message: STOPPED_REMOTELY, index };
      }
      let outcome = step.kind === 'open' ? await openStep(step, deps) : await actStep(step, deps);
      if ('ok' in outcome && !outcome.ok && outcome.notFound && plan.repair) {
        outcome = await repair(step, outcome.message, deps);
      }
      if ('halted' in outcome) {
        return outcome.halted === STOPPED_REMOTELY
          ? { status: 'stopped', message: STOPPED_REMOTELY, index }
          : await stopAt(index, outcome.halted, deps);
      }
      if (!outcome.ok) {
        await deps.report(index, 'failed', outcome.message);
        return {
          status: 'failed',
          message: `Step ${String(index + 1)} failed: ${outcome.message}`,
          index,
        };
      }
      const last = index === plan.steps.length - 1;
      const goOn = await deps.report(index, outcome.skipped ? 'skipped' : 'done', outcome.message);
      if (last) return { status: 'done', message: null, index };
      if (!goOn) return { status: 'stopped', message: STOPPED_REMOTELY, index };
      await deps.sleep(PAGE_REPLAY.stepGapMs);
    }
    return { status: 'done', message: null, index };
  } catch (err) {
    // The server cannot be told any more: stop acting on the page.
    return { status: 'stopped', message: `Lost contact with the server: ${text(err)}`, index };
  }
}

async function stopAt(index: number, reason: string, deps: ReplayDeps): Promise<ReplayOutcome> {
  await deps.report(index, 'stopped', reason).catch(() => false);
  return { status: 'stopped', message: reason, index };
}

/** Waits until the page-control budget has room: a replay slows down, it does not fail. */
async function budget(deps: StepDeps): Promise<string | null> {
  while (!deps.takeAction()) {
    await deps.sleep(1_000);
    const halted = await deps.halted();
    if (halted) return halted;
  }
  return null;
}

/** Waits for the page to be at an address like the one the recording was at. */
async function arrive(
  expected: string,
  deps: StepDeps,
  loadMs = 0,
  there: (expected: string, actual: string | null) => boolean = sameShape,
): Promise<StepOutcome> {
  const started = deps.now();
  for (;;) {
    const halted = await deps.halted();
    if (halted) return { halted };
    const at = await deps.location();
    if (!at) return { ok: false, message: 'The shared tab was closed' };
    const actual = at.url;
    const waited = deps.now() - started;
    if (!at.loading && there(expected, actual)) return { ok: true, message: null };
    if (at.loading ? waited > loadMs + PAGE_REPLAY.urlMs : waited > PAGE_REPLAY.urlMs) {
      return {
        ok: false,
        message: at.loading
          ? `The page at ${actual ?? 'that address'} did not finish loading`
          : `The page went to ${actual ?? 'nowhere'}, not to ${expected} as in the recording`,
      };
    }
    await deps.sleep(PAGE_REPLAY.retryMs);
  }
}

/**
 * Opens an address and waits for the page. A recorded step arrives at an
 * address like the one its recording reached. `anywhereOnSite` is for a step
 * nobody recorded (a guided run's `open`): the site may send it on.
 */
export async function openStep(
  step: ReplayStep,
  deps: StepDeps,
  options: { anywhereOnSite?: boolean } = {},
): Promise<StepOutcome> {
  if (!isWebAddress(step.value)) return { ok: false, message: 'That is not a web address' };
  const halted = await budget(deps);
  if (halted) return { halted };
  try {
    await deps.open(step.value);
  } catch (err) {
    return { ok: false, message: `Could not open ${step.value}: ${text(err)}` };
  }
  await deps.sleep(PAGE_REPLAY.retryMs);
  // Where the recording ended up after opening it (a redirect), else the address itself.
  const arrived =
    options.anywhereOnSite && !step.expectUrl
      ? await arrive(step.value, deps, PAGE_REPLAY.loadMs, sameSite)
      : await arrive(step.expectUrl ?? step.value, deps, PAGE_REPLAY.loadMs);
  return 'ok' in arrived && arrived.ok ? { ok: true, message: `Opened ${step.value}` } : arrived;
}

/**
 * Finds a step's element, then does the step. `before` is asked in between,
 * with what the element found is and reads now: it may end the step instead
 * (the person said no), or return null to go on.
 */
export async function actStep(
  step: ReplayStep,
  deps: StepDeps,
  options: { before?: (found: FoundElement | undefined) => Promise<StepOutcome | null> } = {},
): Promise<StepOutcome> {
  const manual = step.kind === 'manual';
  const request = {
    kind: step.kind,
    target: step.target,
    value: step.value,
    expectChecked: step.expectChecked,
    summary: step.summary,
  };
  const started = deps.now();
  const limit = manual
    ? PAGE_REPLAY.manualMs
    : step.optional
      ? PAGE_REPLAY.optionalMs
      : PAGE_REPLAY.findMs;
  let heard = started;
  let told = false;
  let why = 'The page did not answer';
  let done: ReplayStepResult;
  for (;;) {
    const halted = await deps.halted();
    if (halted) return { halted };
    if (manual && deps.continued()) {
      done = { state: 'done', message: 'You said it is done', ref: null };
      break;
    }
    let result: ReplayStepResult | null = null;
    try {
      // First only look: the action itself is taken from the budget once it can be done.
      result = await deps.step({ ...request, probe: !manual });
    } catch (err) {
      why = `Could not reach the page: ${text(err)}`;
    }
    if (result?.state === 'failed') return { ok: false, message: result.message ?? 'Failed' };
    if (result?.state === 'done') {
      done = result;
      break;
    }
    if (result?.message) why = result.message;
    if (manual && !told && result) {
      // The person is asked on the page and in the side panel; the web app shows it too.
      told = true;
      await deps.progress({ index: step.index, summary: step.summary, waitingForYou: true });
      if (!(await deps.report(step.index, 'running', 'Waiting for the person at the browser'))) {
        return { halted: STOPPED_REMOTELY };
      }
      heard = deps.now();
    }
    if (deps.now() - started > limit) {
      if (manual) {
        return {
          ok: false,
          message: `Waited ${String(Math.round(limit / 60_000))} minutes for you: ${step.summary}`,
        };
      }
      // Not there this time, and the workflow says that happens.
      if (step.optional) {
        return { ok: true, skipped: true, message: `Skipped (optional): ${why}` };
      }
      return { ok: false, message: why, notFound: true };
    }
    if (deps.now() - heard > PAGE_REPLAY.heartbeatMs) {
      heard = deps.now();
      const waiting = manual ? 'Waiting for the person at the browser' : null;
      if (!(await deps.report(step.index, 'running', waiting))) return { halted: STOPPED_REMOTELY };
    }
    await deps.sleep(manual ? 2 * PAGE_REPLAY.retryMs : PAGE_REPLAY.retryMs);
  }

  if (!manual) {
    const instead = await options.before?.(done.found);
    if (instead) return instead;
    const halted = await budget(deps);
    if (halted) return { halted };
    let result: ReplayStepResult | null;
    try {
      result = await deps.step(request);
    } catch (err) {
      return { ok: false, message: `Could not reach the page: ${text(err)}` };
    }
    // Found a moment ago and gone now: the page is changing under the replay.
    if (result?.state !== 'done') return { ok: false, message: result?.message ?? why };
    done = result;
  }
  if (step.expectUrl) {
    const arrived = await arrive(step.expectUrl, deps);
    if (!('ok' in arrived) || !arrived.ok) return arrived;
  }
  return { ok: true, message: done.message };
}

/** Waits for the person to press Continue; the reason it could not, else null. */
async function agreed(step: ReplayStep, deps: ReplayDeps): Promise<StepOutcome | null> {
  const started = deps.now();
  let heard = started;
  for (;;) {
    const halted = await deps.halted();
    if (halted) return { halted };
    if (deps.continued()) return null;
    if (deps.now() - started > PAGE_REPLAY.manualMs) {
      return { ok: false, message: 'Nobody agreed to what the analyst suggested in time' };
    }
    if (deps.now() - heard > PAGE_REPLAY.heartbeatMs) {
      heard = deps.now();
      if (!(await deps.report(step.index, 'running', 'Waiting for the person to agree'))) {
        return { halted: STOPPED_REMOTELY };
      }
    }
    await deps.sleep(2 * PAGE_REPLAY.retryMs);
  }
}

/**
 * A step whose element was not found is put to the workflow analyst. What
 * comes back is the step's outcome: done on the element it named, skipped,
 * or failed with the original reason and what the analyst said.
 */
async function repair(step: ReplayStep, why: string, deps: ReplayDeps): Promise<StepOutcome> {
  const failed = (said: string | null): StepOutcome => ({
    ok: false,
    message: said ? `${why} (${said})` : why,
  });
  await deps.progress({
    index: step.index,
    summary: `Asking the workflow analyst about: ${step.summary}`,
    waitingForYou: false,
  });
  let answer: RepairAnswer;
  try {
    answer = await deps.requestRepair(step.index, why);
  } catch (err) {
    return failed(`the analyst could not be asked: ${text(err)}`);
  }
  const started = deps.now();
  let heard = 0;
  while (answer.status === 'pending') {
    const halted = await deps.halted();
    if (halted) return { halted };
    if (deps.now() - started > PAGE_REPLAY.repairMs) {
      return failed('the analyst did not answer in time');
    }
    if (!heard || deps.now() - heard > PAGE_REPLAY.heartbeatMs) {
      heard = deps.now();
      if (!(await deps.report(step.index, 'running', 'Asking the workflow analyst'))) {
        return { halted: STOPPED_REMOTELY };
      }
    }
    await deps.sleep(PAGE_REPLAY.repairPollMs);
    try {
      answer = await deps.repairAnswer(step.index);
    } catch {
      // The next poll may get through.
    }
  }
  const reason = answer.reason ?? 'no reason given';
  if (answer.status !== 'ready') return failed(`the analyst was not asked: ${reason}`);
  const fixed = answer.decision === 'use' ? cleanRepairStep(step, answer.step) : null;
  if (answer.decision !== 'skip' && !fixed) return failed(`the analyst: ${reason}`);

  if (answer.needsConfirm) {
    const suggestion = fixed
      ? `use ${targetWords(fixed.target)} for “${step.summary}”`
      : `leave out “${step.summary}”`;
    await deps.progress({
      index: step.index,
      summary: step.summary,
      waitingForYou: true,
      ask: `This step did not fit the page (${why}). The workflow analyst suggests: ${suggestion}. Its reason: ${reason}`,
    });
    if (!(await deps.report(step.index, 'running', 'Waiting for the person to agree'))) {
      return { halted: STOPPED_REMOTELY };
    }
    const refused = await agreed(step, deps);
    if (refused) return refused;
    await deps.progress({
      index: step.index,
      summary: step.summary,
      waitingForYou: false,
      ask: null,
    });
  }
  if (!fixed)
    return { ok: true, skipped: true, message: `Left out on the analyst’s advice: ${reason}` };
  const outcome = await actStep(fixed, deps);
  if ('ok' in outcome && outcome.ok) {
    return {
      ok: true,
      message: `With the analyst’s help (${reason}): ${outcome.message ?? 'done'}`,
    };
  }
  // One try: what the analyst named is not asked about again.
  return 'ok' in outcome
    ? { ok: false, message: `After the analyst’s advice: ${outcome.message}` }
    : outcome;
}
