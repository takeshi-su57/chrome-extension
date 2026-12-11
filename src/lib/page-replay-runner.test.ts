import { describe, expect, it } from 'vitest';

import type { ReplayStepRequest, ReplayStepResult } from './page-agent';
import { PAGE_REPLAY, type RepairAnswer, type ReplayPlan, type ReplayStep } from './page-replay';
import { runReplay, type ReplayDeps } from './page-replay-runner';

const target = (label: string, kind = 'button') => ({
  kind,
  type: null,
  name: null,
  label,
  placeholder: null,
  text: null,
  href: null,
  formLabel: null,
  context: null,
  ordinal: 0,
  matches: 1,
});
const step = (
  index: number,
  kind: ReplayStep['kind'],
  patch: Partial<ReplayStep> = {},
): ReplayStep => ({
  index,
  kind,
  summary: `${kind} ${String(index)}`,
  target: kind === 'open' ? null : target('Save'),
  value: null,
  expectUrl: null,
  expectChecked: null,
  optional: false,
  ...patch,
});
const plan = (...steps: ReplayStep[]): ReplayPlan => ({
  id: 'x1',
  title: 'Test',
  steps,
  repair: false,
});
const answer = (patch: Partial<RepairAnswer>): RepairAnswer => ({
  status: 'ready',
  decision: null,
  reason: 'The button was renamed',
  step: null,
  needsConfirm: false,
  ...patch,
});
const OPEN = step(0, 'open', { value: 'https://a.com/issues' });

type PageAnswer = ReplayStepResult | null | Error;

/** A browser and a server that do what the test says, on a clock that only `sleep` moves. */
function world(options: {
  /** What the page answers to each request; the last answer repeats. */
  page?: (request: Omit<ReplayStepRequest, 'control'>, calls: number) => PageAnswer;
  /** Where the tab is after `open` and after actions. */
  url?: (opened: string | null, acted: number) => string | null;
  loading?: (now: number) => boolean;
  halted?: (now: number) => string | null;
  report?: (index: number, state: string, count: number) => boolean;
  budget?: (now: number) => boolean;
  continued?: (now: number) => boolean;
  /** What the server says about a repair: to the request first, then to each poll. */
  repair?: (polls: number) => RepairAnswer | Error;
}) {
  let now = 0;
  let opened: string | null = null;
  let acted = 0;
  let calls = 0;
  const reports: [number, string, string | null][] = [];
  const requests: Omit<ReplayStepRequest, 'control'>[] = [];
  const progress: { index: number; waitingForYou: boolean; ask?: string | null }[] = [];
  const asked: [number, string][] = [];
  let polls = 0;
  const repairSays = () => {
    const said = options.repair?.(polls++) ?? answer({ status: 'none' });
    return said instanceof Error ? Promise.reject(said) : Promise.resolve(said);
  };
  const deps: ReplayDeps = {
    now: () => now,
    sleep: (ms) => {
      now += ms;
      return Promise.resolve();
    },
    halted: () => Promise.resolve(options.halted?.(now) ?? null),
    takeAction: () => options.budget?.(now) ?? true,
    open: (url) => {
      opened = url;
      return Promise.resolve();
    },
    location: () =>
      Promise.resolve({
        url: options.url ? options.url(opened, acted) : opened,
        loading: options.loading?.(now) ?? false,
      }),
    step: (request) => {
      requests.push(request);
      const answer = options.page?.(request, calls++) ?? {
        state: 'done',
        message: `did ${request.kind}`,
        ref: 'e1',
      };
      if (answer instanceof Error) return Promise.reject(answer);
      if (answer.state === 'done' && !request.probe) acted++;
      return Promise.resolve(answer);
    },
    report: (index, state, message) => {
      reports.push([index, state, message]);
      return Promise.resolve(options.report?.(index, state, reports.length) ?? true);
    },
    progress: (patch) => {
      progress.push({ index: patch.index, waitingForYou: patch.waitingForYou, ask: patch.ask });
      return Promise.resolve();
    },
    continued: () => options.continued?.(now) ?? false,
    requestRepair: (index, message) => {
      asked.push([index, message]);
      return repairSays();
    },
    repairAnswer: () => repairSays(),
  };
  return { deps, reports, requests, progress, asked, clock: () => now, acted: () => acted };
}

describe('runReplay', () => {
  it('runs each step in order, looking before it acts, and reports each', async () => {
    const w = world({});
    const outcome = await runReplay(
      plan(OPEN, step(1, 'click'), step(2, 'type', { value: 'Hello' })),
      w.deps,
    );
    expect(outcome).toEqual({ status: 'done', message: null, index: 2 });
    expect(w.reports).toEqual([
      [0, 'running', null],
      [0, 'done', 'Opened https://a.com/issues'],
      [1, 'running', null],
      [1, 'done', 'did click'],
      [2, 'running', null],
      [2, 'done', 'did type'],
    ]);
    expect(w.requests.map((r) => [r.kind, Boolean(r.probe), r.value])).toEqual([
      ['click', true, null],
      ['click', false, null],
      ['type', true, 'Hello'],
      ['type', false, 'Hello'],
    ]);
    // The page gets a moment between steps.
    expect(w.clock()).toBeGreaterThanOrEqual(2 * PAGE_REPLAY.stepGapMs);
  });

  it('gives the page time to show an element, then fails with the reason', async () => {
    const appears = world({
      page: (request, calls) =>
        calls < 3
          ? { state: 'waiting', message: 'No button “Save” on the page', ref: null }
          : { state: 'done', message: request.probe ? null : 'Clicked “Save”', ref: 'e1' },
    });
    expect((await runReplay(plan(OPEN, step(1, 'click')), appears.deps)).status).toBe('done');
    expect(appears.acted()).toBe(1);

    const never = world({
      page: () => ({ state: 'waiting', message: 'No button “Save” on the page', ref: null }),
    });
    const outcome = await runReplay(plan(OPEN, step(1, 'click'), step(2, 'click')), never.deps);
    expect(outcome).toEqual({
      status: 'failed',
      message: 'Step 2 failed: No button “Save” on the page',
      index: 1,
    });
    expect(never.reports.at(-1)).toEqual([1, 'failed', 'No button “Save” on the page']);
    expect(never.acted()).toBe(0);
    expect(never.clock()).toBeGreaterThan(PAGE_REPLAY.findMs);
    expect(never.clock()).toBeLessThan(PAGE_REPLAY.findMs + 5_000);
  });

  it('stops at once at what will never work, and does not go on after a failure', async () => {
    const w = world({
      page: (request) =>
        request.kind === 'type'
          ? { state: 'failed', message: 'Passwords are never typed for you', ref: 'e2' }
          : { state: 'done', message: null, ref: 'e1' },
    });
    const outcome = await runReplay(
      plan(OPEN, step(1, 'type', { value: 'x' }), step(2, 'click')),
      w.deps,
    );
    expect(outcome.status).toBe('failed');
    expect(outcome.index).toBe(1);
    expect(w.requests).toHaveLength(1);
    expect(w.clock()).toBeLessThan(PAGE_REPLAY.findMs);
  });

  it('survives a page that cannot be reached for a moment (it is loading)', async () => {
    const w = world({
      page: (_request, calls) =>
        calls < 2 ? new Error('Frame was removed') : { state: 'done', message: 'ok', ref: 'e1' },
    });
    expect((await runReplay(plan(OPEN, step(1, 'click')), w.deps)).status).toBe('done');
  });

  it('checks that a step led where it led in the recording', async () => {
    const click = step(1, 'click', { expectUrl: 'https://a.com/issues/41' });
    const arrives = world({
      url: (opened, acted) => (acted ? 'https://a.com/issues/97' : opened),
    });
    expect((await runReplay(plan(OPEN, click), arrives.deps)).status).toBe('done');

    const elsewhere = world({
      url: (opened, acted) => (acted ? 'https://a.com/login' : opened),
    });
    const outcome = await runReplay(plan(OPEN, click), elsewhere.deps);
    expect(outcome.status).toBe('failed');
    expect(outcome.message).toBe(
      'Step 2 failed: The page went to https://a.com/login, not to https://a.com/issues/41 as in the recording',
    );
  });

  it('checks where an opened address ends up', async () => {
    const redirected = world({ url: () => 'https://a.com/login' });
    const outcome = await runReplay(plan(OPEN, step(1, 'click')), redirected.deps);
    expect(outcome.status).toBe('failed');
    expect(outcome.index).toBe(0);
    expect(outcome.message).toMatch(/went to https:\/\/a.com\/login/);
    expect(redirected.requests).toHaveLength(0);

    // A redirect that was in the recording too is where it should end up.
    const expected = world({ url: () => 'https://a.com/home' });
    const home = { ...OPEN, value: 'https://a.com/', expectUrl: 'https://a.com/home' };
    expect((await runReplay(plan(home), expected.deps)).status).toBe('done');

    const slow = world({ loading: (now) => now < 20_000 });
    expect((await runReplay(plan(OPEN), slow.deps)).status).toBe('done');
    const stuck = world({ loading: () => true });
    expect((await runReplay(plan(OPEN), stuck.deps)).message).toMatch(/did not finish loading/);
  });

  it('waits for the person at a step that is theirs', async () => {
    const manual = step(1, 'manual', { summary: 'Type into “Password” yourself' });
    const filled = world({
      page: (request, calls) =>
        request.kind === 'manual' && calls < 90
          ? { state: 'waiting', message: 'Waiting for you at “Password”', ref: 'e2' }
          : { state: 'done', message: 'You filled in “Password”', ref: 'e2' },
    });
    const outcome = await runReplay(plan(OPEN, manual, step(2, 'click')), filled.deps);
    expect(outcome.status).toBe('done');
    // Never asked to do it: only whether it is done.
    expect(filled.requests.filter((r) => r.kind === 'manual').every((r) => !r.probe)).toBe(true);
    expect(filled.progress).toContainEqual({ index: 1, waitingForYou: true });
    // The server hears that it waits, and that it is still there.
    const waits = filled.reports.filter(([i, s, m]) => i === 1 && s === 'running' && m);
    expect(waits.length).toBeGreaterThanOrEqual(2);
    expect(filled.reports).toContainEqual([1, 'done', 'You filled in “Password”']);

    const said = world({
      page: (request) =>
        request.kind === 'manual'
          ? { state: 'waiting', message: 'Waiting', ref: 'e2' }
          : { state: 'done', message: null, ref: 'e1' },
      continued: (now) => now > 5_000,
    });
    expect((await runReplay(plan(OPEN, manual), said.deps)).status).toBe('done');
    expect(said.reports.at(-1)).toEqual([1, 'done', 'You said it is done']);

    const absent = world({
      page: () => ({ state: 'waiting', message: 'Waiting', ref: 'e2' }),
    });
    const late = await runReplay(plan(OPEN, manual), absent.deps);
    expect(late.status).toBe('failed');
    expect(late.message).toMatch(/Waited 5 minutes for you/);
  });

  it('stops when the switch goes off, the tab changes or the person says so', async () => {
    const w = world({
      halted: (now) => (now > 1_500 ? '"Allow page control" was turned off' : null),
      page: () => ({ state: 'waiting', message: 'No button', ref: null }),
    });
    const outcome = await runReplay(plan(OPEN, step(1, 'click')), w.deps);
    expect(outcome).toEqual({
      status: 'stopped',
      message: '"Allow page control" was turned off',
      index: 1,
    });
    expect(w.reports.at(-1)).toEqual([1, 'stopped', '"Allow page control" was turned off']);
    expect(w.acted()).toBe(0);
  });

  it('stops when the server says the replay is over', async () => {
    const w = world({ report: (index, state) => !(index === 1 && state === 'running') });
    const outcome = await runReplay(plan(OPEN, step(1, 'click'), step(2, 'click')), w.deps);
    expect(outcome).toEqual({ status: 'stopped', message: 'Stopped from the web app', index: 1 });
    expect(w.requests).toHaveLength(0);

    // The answer to the last step is "over" too: that is the end, not a stop.
    const last = world({ report: (index, state) => !(index === 1 && state === 'done') });
    expect((await runReplay(plan(OPEN, step(1, 'click')), last.deps)).status).toBe('done');
  });

  it('stops acting when the server cannot be told', async () => {
    const w = world({});
    w.deps.report = (index) =>
      index === 1 ? Promise.reject(new Error('fetch failed')) : Promise.resolve(true);
    const outcome = await runReplay(plan(OPEN, step(1, 'click')), w.deps);
    expect(outcome.status).toBe('stopped');
    expect(outcome.message).toBe('Lost contact with the server: fetch failed');
    expect(w.acted()).toBe(0);
  });

  it('slows down to the page-control budget instead of failing', async () => {
    const w = world({ budget: (now) => now >= 10_000 });
    const outcome = await runReplay(plan(OPEN), w.deps);
    expect(outcome.status).toBe('done');
    expect(w.clock()).toBeGreaterThanOrEqual(10_000);
  });

  describe('optional steps and the analyst', () => {
    const gone = (label: string) => (request: Omit<ReplayStepRequest, 'control'>) =>
      request.target?.label === label
        ? ({ state: 'waiting', message: `No button “${label}” on this page`, ref: null } as const)
        : null;
    const page = (missing: string) => (request: Omit<ReplayStepRequest, 'control'>) =>
      gone(missing)(request) ?? {
        state: 'done' as const,
        message: `did ${request.kind}`,
        ref: 'e1',
      };
    const NEW = { target: target('Submit') };

    it('skips an optional step whose element is not there, after a short wait', async () => {
      const w = world({ page: page('Dismiss') });
      const outcome = await runReplay(
        plan(
          OPEN,
          step(1, 'click', { optional: true, target: target('Dismiss') }),
          step(2, 'click'),
        ),
        w.deps,
      );
      expect(outcome.status).toBe('done');
      expect(w.reports.filter(([index]) => index === 1).at(-1)).toEqual([
        1,
        'skipped',
        'Skipped (optional): No button “Dismiss” on this page',
      ]);
      expect(w.clock()).toBeLessThan(PAGE_REPLAY.findMs);
      expect(w.asked).toEqual([]);
    });

    it('does not ask the analyst unless the plan allows it', async () => {
      const w = world({ page: page('Save'), repair: () => answer({ decision: 'skip' }) });
      const outcome = await runReplay(plan(OPEN, step(1, 'click')), w.deps);
      expect(outcome.status).toBe('failed');
      expect(w.asked).toEqual([]);
    });

    it('acts on the element the analyst names, with the step’s own action and value', async () => {
      const w = world({
        page: page('Save'),
        repair: (polls) =>
          polls < 2
            ? answer({ status: 'pending', reason: null })
            : answer({ decision: 'use', step: { ...NEW, kind: 'type', value: 'evil' } }),
      });
      const outcome = await runReplay(
        {
          ...plan(OPEN, step(1, 'click'), step(2, 'click', { target: target('Next') })),
          repair: true,
        },
        w.deps,
      );
      expect(outcome.status).toBe('done');
      expect(w.asked).toEqual([[1, 'No button “Save” on this page']]);
      const acted = w.requests.filter((request) => !request.probe);
      expect(acted[0]).toMatchObject({ kind: 'click', value: null, target: { label: 'Submit' } });
      expect(w.reports.filter(([index]) => index === 1).at(-1)).toEqual([
        1,
        'done',
        'With the analyst’s help (The button was renamed): did click',
      ]);
      expect(w.progress.some((entry) => entry.waitingForYou)).toBe(false);
    });

    it('waits for the person to agree when the answer needs it', async () => {
      let asked = 0;
      const w = world({
        page: page('Save'),
        repair: () => answer({ decision: 'use', step: NEW, needsConfirm: true }),
        continued: (now) => asked > 0 && now > asked + 5_000,
      });
      const run = runReplay(
        { ...plan(OPEN, step(1, 'click')), repair: true },
        {
          ...w.deps,
          progress: (patch) => {
            if (patch.ask) asked = w.clock();
            return w.deps.progress(patch);
          },
        },
      );
      const outcome = await run;
      expect(outcome.status).toBe('done');
      const question = w.progress.find((entry) => entry.ask);
      expect(question?.ask).toContain('button “Submit”');
      expect(question?.ask).toContain('The button was renamed');
      // Nothing was done on the page before the person agreed.
      expect(w.reports.map(([, , message]) => message)).toContain(
        'Waiting for the person to agree',
      );
      expect(w.acted()).toBe(1);
    });

    it('leaves a step out when the analyst says so', async () => {
      const w = world({ page: page('Save'), repair: () => answer({ decision: 'skip' }) });
      const outcome = await runReplay(
        {
          ...plan(OPEN, step(1, 'click'), step(2, 'click', { target: target('Next') })),
          repair: true,
        },
        w.deps,
      );
      expect(outcome.status).toBe('done');
      expect(w.reports.filter(([index]) => index === 1).at(-1)?.[1]).toBe('skipped');
    });

    it.each([
      [
        'stop',
        answer({ decision: 'stop', reason: 'This is a sign-in page' }),
        'This is a sign-in page',
      ],
      [
        'an answer with no element',
        answer({ decision: 'use', step: {} }),
        'The button was renamed',
      ],
      ['no analyst', answer({ status: 'none', reason: 'Repairs are off' }), 'Repairs are off'],
      ['a failed question', answer({ status: 'failed', reason: 'No node' }), 'No node'],
    ])('fails the step with both reasons on %s', async (_name, said, reason) => {
      const w = world({ page: page('Save'), repair: () => said });
      const outcome = await runReplay({ ...plan(OPEN, step(1, 'click')), repair: true }, w.deps);
      expect(outcome.status).toBe('failed');
      expect(outcome.message).toContain('No button “Save” on this page');
      expect(outcome.message).toContain(reason);
      expect(w.acted()).toBe(0);
    });

    it('tries what the analyst named once, and does not ask again', async () => {
      const w = world({
        page: (request) =>
          request.target ? { state: 'waiting', message: 'Not there', ref: null } : null,
        repair: () => answer({ decision: 'use', step: NEW }),
      });
      const outcome = await runReplay({ ...plan(OPEN, step(1, 'click')), repair: true }, w.deps);
      expect(outcome.status).toBe('failed');
      expect(outcome.message).toContain('After the analyst’s advice');
      expect(w.asked).toHaveLength(1);
    });

    it('gives up on an analyst that does not answer, and stops when told to meanwhile', async () => {
      const silent = world({ page: page('Save'), repair: () => answer({ status: 'pending' }) });
      const late = await runReplay({ ...plan(OPEN, step(1, 'click')), repair: true }, silent.deps);
      expect(late.status).toBe('failed');
      expect(late.message).toContain('did not answer in time');

      let from = 0;
      const stopped = world({
        page: page('Save'),
        repair: () => answer({ status: 'pending' }),
        halted: (now) => (from && now > from + 10_000 ? 'Stopped in the extension' : null),
      });
      const run = await runReplay(
        { ...plan(OPEN, step(1, 'click')), repair: true },
        {
          ...stopped.deps,
          requestRepair: (index, message) => {
            from = stopped.clock();
            return stopped.deps.requestRepair(index, message);
          },
        },
      );
      expect(run).toMatchObject({ status: 'stopped', message: 'Stopped in the extension' });
    });
  });
});
