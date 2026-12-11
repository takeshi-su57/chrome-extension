/**
 * Runs a replay plan, one step at a time (SECURITY.md, "Replay"). Every step
 * is checked: its element must be found (the page gets time to show it), the
 * action must succeed, and when the recording went to another address after
 * the step, the page must reach an address of that kind. The first step that
 * fails ends the replay: nothing is guessed.
 *
 * What touches the browser and the server is passed in (`ReplayDeps`), so
 * this file is the sequence and its checks, and nothing else.
 */
import type { ReplayStepRequest, ReplayStepResult } from './page-agent';
import {
  isWebAddress,
  PAGE_REPLAY,
  sameShape,
  type ReplayPlan,
  type ReplayStatus,
  type ReplayStep,
} from './page-replay';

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
  report(
    index: number,
    state: 'running' | 'done' | 'failed' | 'stopped',
    message: string | null,
  ): Promise<boolean>;
  /** For the side panel. */
  progress(patch: { index: number; summary: string; waitingForYou: boolean }): Promise<void>;
  /** True, once, when the person pressed Continue at a step that is theirs. */
  continued(): boolean;
}

export interface ReplayOutcome {
  status: Exclude<ReplayStatus, 'running'>;
  message: string | null;
  /** The step it ended at. */
  index: number;
}

type StepOutcome =
  { ok: true; message: string | null } | { ok: false; message: string } | { halted: string };

const STOPPED_REMOTELY = 'Stopped from the web app';

export async function runReplay(plan: ReplayPlan, deps: ReplayDeps): Promise<ReplayOutcome> {
  let index = 0;
  try {
    for (const step of plan.steps) {
      index = step.index;
      const halted = await deps.halted();
      if (halted) return await stopAt(index, halted, deps);
      await deps.progress({ index, summary: step.summary, waitingForYou: false });
      if (!(await deps.report(index, 'running', null))) {
        return { status: 'stopped', message: STOPPED_REMOTELY, index };
      }
      const outcome = step.kind === 'open' ? await open(step, deps) : await act(step, deps);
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
      const goOn = await deps.report(index, 'done', outcome.message);
      if (last) return { status: 'done', message: null, index };
      if (!goOn) return { status: 'stopped', message: STOPPED_REMOTELY, index };
      await deps.sleep(PAGE_REPLAY.stepGapMs);
    }
    return { status: 'done', message: null, index };
  } catch (err) {
    // The server cannot be told any more: stop acting on the page.
    return {
      status: 'stopped',
      message: `Lost contact with the server: ${err instanceof Error ? err.message : String(err)}`,
      index,
    };
  }
}

async function stopAt(index: number, reason: string, deps: ReplayDeps): Promise<ReplayOutcome> {
  await deps.report(index, 'stopped', reason).catch(() => false);
  return { status: 'stopped', message: reason, index };
}

/** Waits until the page-control budget has room: a replay slows down, it does not fail. */
async function budget(deps: ReplayDeps): Promise<string | null> {
  while (!deps.takeAction()) {
    await deps.sleep(1_000);
    const halted = await deps.halted();
    if (halted) return halted;
  }
  return null;
}

/** Waits for the page to be at an address like the one the recording was at. */
async function arrive(expected: string, deps: ReplayDeps, loadMs = 0): Promise<StepOutcome> {
  const started = deps.now();
  for (;;) {
    const halted = await deps.halted();
    if (halted) return { halted };
    const at = await deps.location();
    if (!at) return { ok: false, message: 'The shared tab was closed' };
    const actual = at.url;
    const waited = deps.now() - started;
    if (!at.loading && sameShape(expected, actual)) return { ok: true, message: null };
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

async function open(step: ReplayStep, deps: ReplayDeps): Promise<StepOutcome> {
  if (!isWebAddress(step.value)) return { ok: false, message: 'That is not a web address' };
  const halted = await budget(deps);
  if (halted) return { halted };
  try {
    await deps.open(step.value);
  } catch (err) {
    return {
      ok: false,
      message: `Could not open ${step.value}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  await deps.sleep(PAGE_REPLAY.retryMs);
  // Where the recording ended up after opening it (a redirect), else the address itself.
  const arrived = await arrive(step.expectUrl ?? step.value, deps, PAGE_REPLAY.loadMs);
  return 'ok' in arrived && arrived.ok ? { ok: true, message: `Opened ${step.value}` } : arrived;
}

async function act(step: ReplayStep, deps: ReplayDeps): Promise<StepOutcome> {
  const manual = step.kind === 'manual';
  const request = {
    kind: step.kind,
    target: step.target,
    value: step.value,
    expectChecked: step.expectChecked,
    summary: step.summary,
  };
  const started = deps.now();
  const limit = manual ? PAGE_REPLAY.manualMs : PAGE_REPLAY.findMs;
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
      why = `Could not reach the page: ${err instanceof Error ? err.message : String(err)}`;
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
      return {
        ok: false,
        message: manual
          ? `Waited ${String(Math.round(limit / 60_000))} minutes for you: ${step.summary}`
          : why,
      };
    }
    if (deps.now() - heard > PAGE_REPLAY.heartbeatMs) {
      heard = deps.now();
      if (
        !(await deps.report(
          step.index,
          'running',
          manual ? 'Waiting for the person at the browser' : null,
        ))
      ) {
        return { halted: STOPPED_REMOTELY };
      }
    }
    await deps.sleep(manual ? 2 * PAGE_REPLAY.retryMs : PAGE_REPLAY.retryMs);
  }

  if (!manual) {
    const halted = await budget(deps);
    if (halted) return { halted };
    let result: ReplayStepResult | null;
    try {
      result = await deps.step(request);
    } catch (err) {
      return {
        ok: false,
        message: `Could not reach the page: ${err instanceof Error ? err.message : String(err)}`,
      };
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
