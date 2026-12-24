import { describe, expect, it } from 'vitest';

import type { PageReadRequest, ReplayStepRequest, ReplayStepResult } from './page-agent';
import { PAGE_AGENT_RUN, type PageAgentRunState } from './page-agent-run';
import { runAgentRun } from './page-agent-run-runner';

const target = (label: string) => ({ kind: 'button', label });
const act = (seq: number, patch: object = {}) => ({
  status: 'running',
  seq,
  kind: 'click',
  title: `Step ${String(seq)}`,
  purpose: null,
  value: null,
  target: target('Next'),
  confirm: false,
  fields: [],
  seconds: null,
  message: null,
  ...patch,
});
const over = (status = 'done') => act(0, { kind: 'over', status, target: null });

/** A server that hands out the given actions in order (one per report), and a page that does what it is told. */
function world(
  script: object[],
  options: {
    page?: (request: Omit<ReplayStepRequest, 'control'>) => ReplayStepResult | null;
    read?: (request: PageReadRequest) => Record<string, string>;
    answers?: (now: number) => 'yes' | 'no' | null;
    halted?: (now: number) => string | null;
    next?: (calls: number) => Error | null;
    report?: (seq: number) => boolean;
    tabs?: { url: string; title: string }[];
  } = {},
) {
  let now = 0;
  let at = 0;
  let calls = 0;
  let opened: string | null = null;
  const reports: { seq: number; state: string; message: string | null; values: string | null }[] =
    [];
  const requests: Omit<ReplayStepRequest, 'control'>[] = [];
  const progress: Partial<PageAgentRunState>[] = [];
  const sleeps: number[] = [];
  let published = 0;
  const switched: string[] = [];
  let pending: 'yes' | 'no' | null = null;
  const run = runAgentRun({
    now: () => now,
    sleep: (ms) => {
      sleeps.push(ms);
      now += ms;
      pending ??= options.answers?.(now) ?? null;
      return Promise.resolve();
    },
    random: () => 0,
    halted: () => Promise.resolve(options.halted?.(now) ?? null),
    takeAction: () => true,
    open: (url) => {
      opened = url;
      return Promise.resolve();
    },
    location: () => Promise.resolve({ url: opened ?? 'https://a.example/', loading: false }),
    step: (request) => {
      requests.push(request);
      return Promise.resolve(
        options.page ? options.page(request) : { state: 'done', message: 'Clicked', ref: 'e1' },
      );
    },
    next: () => {
      calls += 1;
      const failed = options.next?.(calls);
      if (failed) return Promise.reject(failed);
      const current = script[Math.min(at, script.length - 1)] as { kind: string };
      // What needs no report (a rest, a wait for the model) is said once.
      if (['rest', 'think'].includes(current.kind)) at += 1;
      return Promise.resolve(current);
    },
    report: (input) => {
      reports.push(input);
      at += 1;
      return Promise.resolve(options.report?.(input.seq) ?? true);
    },
    switchTab: (match) => {
      switched.push(match);
      const tab = (options.tabs ?? []).find((t) => t.url.includes(match)) ?? null;
      if (tab) opened = tab.url;
      return Promise.resolve(tab);
    },
    read: (request) => Promise.resolve({ values: options.read?.(request) ?? {}, missing: [] }),
    publish: () => {
      published += 1;
      return Promise.resolve();
    },
    progress: (patch) => {
      progress.push(patch);
      return Promise.resolve();
    },
    answered: () => {
      const said = pending;
      pending = null;
      return said;
    },
  });
  return { run, reports, requests, progress, sleeps, switched, published: () => published };
}

describe('runAgentRun', () => {
  it('does what the server hands it, one action at a time, until it is over', async () => {
    const w = world([
      act(1, { kind: 'open', value: 'https://a.example/jobs', target: null }),
      act(2),
      act(3, { kind: 'type', value: 'hello', target: { kind: 'input', label: 'Note' } }),
      over(),
    ]);
    expect(await w.run).toEqual({ status: 'done', message: null, steps: 3 });
    expect(w.reports.map((r) => [r.seq, r.state])).toEqual([
      [1, 'done'],
      [2, 'done'],
      [3, 'done'],
    ]);
    // Looked first (a probe), then acted.
    expect(w.requests.map((r) => [r.kind, r.probe ?? false, r.value ?? null])).toEqual([
      ['click', true, null],
      ['click', false, null],
      ['type', true, 'hello'],
      ['type', false, 'hello'],
    ]);
    // A pause between two actions.
    expect(w.sleeps.filter((ms) => ms === PAGE_AGENT_RUN.stepGapMs[0])).toHaveLength(2);
    expect(w.progress.at(-1)).toMatchObject({ doing: 'acting', steps: 3, title: 'Step 3' });
  });

  it('pauses before each step after the first as long as the server says, and stops when told meanwhile', async () => {
    const paced = (seq: number) => act(seq, { pauseMinSeconds: 3, pauseMaxSeconds: 10 });
    const w = world([paced(1), paced(2), paced(3), over()]);
    expect(await w.run).toMatchObject({ status: 'done', steps: 3 });
    // random() is 0 here: the shortest pause, twice.
    expect(w.sleeps.filter((ms) => ms === 3_000)).toHaveLength(2);
    expect(w.sleeps).not.toContain(PAGE_AGENT_RUN.stepGapMs[0]);

    const stopped = world([paced(1), paced(2), over()], {
      halted: (now) => (now >= 3_000 ? 'Stopped in the extension' : null),
    });
    expect(await stopped.run).toMatchObject({ status: 'stopped', steps: 2 });
    expect(stopped.reports.map((r) => r.seq)).toEqual([1]);
  });

  it('highlights text on the page, and fails the step when it is not there', async () => {
    const w = world(
      [
        act(1, { kind: 'highlight', value: 'Fixing Errors … our team', target: null }),
        act(2, { kind: 'highlight', value: 'Not on the page', target: null }),
        over('failed'),
      ],
      {
        page: (request) =>
          request.value === 'Not on the page'
            ? {
                state: 'waiting',
                message: 'Nothing on the page reads “Not on the page”',
                ref: null,
              }
            : { state: 'done', message: 'Highlighted 120 characters', ref: 'e4' },
      },
    );
    await w.run;
    expect(w.requests.slice(0, 2).map((r) => [r.kind, r.probe ?? false, r.value])).toEqual([
      ['highlight', true, 'Fixing Errors … our team'],
      ['highlight', false, 'Fixing Errors … our team'],
    ]);
    expect(w.reports.map((r) => [r.seq, r.state, r.message])).toEqual([
      [1, 'done', 'Highlighted 120 characters'],
      [2, 'failed', 'Nothing on the page reads “Not on the page”'],
    ]);
  });

  it('switches to a tab already open, and fails the step when none matches', async () => {
    const tab = (seq: number) => act(seq, { kind: 'tab', value: 'upwork.com', target: null });
    const w = world([tab(1), tab(2), over()], {
      tabs: [{ url: 'https://www.upwork.com/nx/find-work/', title: 'Find work' }],
    });
    expect(await w.run).toMatchObject({ status: 'done', steps: 2 });
    expect(w.switched).toEqual(['upwork.com', 'upwork.com']);
    expect(w.requests).toEqual([]);
    expect(w.reports[0]).toMatchObject({
      seq: 1,
      state: 'done',
      message: 'Switched to Find work',
      url: 'https://www.upwork.com/nx/find-work/',
    });
    const none = world([tab(1), over('failed')]);
    await none.run;
    expect(none.reports[0]).toMatchObject({
      state: 'failed',
      message: 'No open tab shows “upwork.com”',
    });
  });

  it('reports a step that did not go through, and goes on where the server says', async () => {
    const w = world([act(1), act(2), over('failed')], {
      page: (request) =>
        request.probe
          ? { state: 'done', message: null, ref: 'e1' }
          : { state: 'failed', message: 'Something else covers it', ref: 'e1' },
    });
    expect(await w.run).toMatchObject({ status: 'failed', steps: 2 });
    expect(w.reports[0]).toMatchObject({
      seq: 1,
      state: 'failed',
      message: 'Something else covers it',
    });
  });

  it('waits for the person before a step that commits them, and does nothing on "no"', async () => {
    const submit = act(1, { target: target('Submit proposal') });
    const agreed = world([submit, over()], { answers: (now) => (now >= 3_000 ? 'yes' : null) });
    expect(await agreed.run).toMatchObject({ status: 'done' });
    expect(agreed.progress.find((p) => p.waitingForYou)).toMatchObject({
      canDecline: true,
      ask: 'The agent is about to click button “Submit proposal”. Nothing is done until you agree',
    });
    expect(agreed.requests.filter((r) => !r.probe)).toHaveLength(1);
    expect(agreed.reports[0]).toMatchObject({ state: 'done' });

    const declined = world([submit, over()], { answers: () => 'no' });
    await declined.run;
    expect(declined.requests).toEqual([]);
    expect(declined.reports[0]).toMatchObject({ state: 'failed', message: 'You declined' });

    // Nobody there: it counts as "no", never as "yes".
    const alone = world([submit, over()]);
    await alone.run;
    expect(alone.requests).toEqual([]);
    expect(alone.reports[0]).toMatchObject({ state: 'failed', message: 'Nobody agreed in time' });
  });

  it('never shows the text it is about to type in the question', async () => {
    const w = world(
      [
        act(1, {
          kind: 'type',
          value: 'my cover letter',
          confirm: true,
          target: { kind: 'textarea', label: 'Cover letter' },
        }),
        over(),
      ],
      { answers: () => 'yes' },
    );
    await w.run;
    const asked = w.progress.find((p) => p.waitingForYou)?.ask ?? '';
    expect(asked).toContain('type 15 characters into textarea “Cover letter”');
    expect(asked).not.toContain('my cover letter');
  });

  it('puts a question to the person and waits for them', async () => {
    const w = world(
      [act(1, { kind: 'ask', target: null, message: 'This job fits: have a look' }), over()],
      { answers: (now) => (now >= 5_000 ? 'yes' : null) },
    );
    expect(await w.run).toMatchObject({ status: 'done', steps: 1 });
    expect(w.progress.find((p) => p.waitingForYou)?.ask).toBe('This job fits: have a look');
    expect(w.reports[0]).toMatchObject({ seq: 1, state: 'done', message: 'You agreed' });
    expect(w.requests).toEqual([]);
  });

  it('reads the fields that have a place on the page and sends the page for the others', async () => {
    const fields = [
      { name: 'title', label: 'Title', target: { kind: 'other', text: 'Job title' } },
      { name: 'budget', label: 'Budget', target: null },
    ];
    const w = world([act(1, { kind: 'read', target: null, fields }), over()], {
      read: (request) => {
        expect(request.fields.map((f) => f.name)).toEqual(['title']);
        return { title: 'Build a dashboard' };
      },
    });
    await w.run;
    expect(w.published()).toBe(1);
    expect(w.reports[0]).toMatchObject({
      state: 'done',
      values: JSON.stringify({ title: 'Build a dashboard' }),
      message: 'Read title',
    });

    // Everything has a place and was found: the page need not be sent.
    const placed = world([act(1, { kind: 'read', target: null, fields: [fields[0]] }), over()], {
      read: () => ({ title: 'Build a dashboard' }),
    });
    await placed.run;
    expect(placed.published()).toBe(0);
  });

  it('rests as long as the server says, asking again from time to time', async () => {
    const rest = act(0, { kind: 'rest', seconds: 300, target: null, title: 'Rest' });
    const w = world([rest, rest, act(0, { kind: 'think', target: null }), act(1), over()]);
    expect(await w.run).toMatchObject({ status: 'done', steps: 1 });
    expect(w.sleeps.slice(0, 3)).toEqual([
      PAGE_AGENT_RUN.restPollMs,
      PAGE_AGENT_RUN.restPollMs,
      PAGE_AGENT_RUN.thinkMs,
    ]);
    expect(w.progress[0]).toMatchObject({ doing: 'resting', title: 'Rest' });
    expect(w.progress[0]?.restUntil).toBe(new Date(300_000).toISOString());
    expect(w.progress[2]).toMatchObject({ doing: 'thinking' });
  });

  it('stops when the person stops it, when the server does, and when the server is gone', async () => {
    const stopped = world([act(1), act(2), over()], {
      halted: (now) => (now > 0 ? 'Stopped in the extension' : null),
    });
    expect(await stopped.run).toEqual({
      status: 'stopped',
      message: 'Stopped in the extension',
      // The second action was handed over, and not done.
      steps: 2,
    });
    expect(stopped.reports).toHaveLength(1);
    expect(stopped.requests.filter((r) => !r.probe)).toHaveLength(1);

    const remote = world([act(1), act(2), over()], { report: () => false });
    expect(await remote.run).toMatchObject({
      status: 'stopped',
      message: 'Stopped from the web app',
    });
    expect(remote.requests.filter((r) => !r.probe)).toHaveLength(1);

    const gone = world([act(1)], { next: () => new Error('offline') });
    expect(await gone.run).toEqual({
      status: 'stopped',
      message: 'Lost contact with the server: offline',
      steps: 0,
    });
    expect(gone.requests).toEqual([]);
  });

  it('does nothing with an action it does not know', async () => {
    const w = world([act(1, { kind: 'evaluate' })]);
    const outcome = await w.run;
    expect(outcome.status).toBe('failed');
    expect(outcome.message).toContain('does not know');
    expect(w.requests).toEqual([]);
    expect(w.reports).toEqual([]);
  });
});

describe('review fixes', () => {
  it('opens an address its site sends on elsewhere (www, a path of its own)', async () => {
    let now = 0;
    const reports: { state: string; message: string | null }[] = [];
    const script = [
      act(1, { kind: 'open', value: 'https://jobs.example/find', target: null }),
      over(),
    ];
    let at = 0;
    const outcome = await runAgentRun({
      now: () => now,
      sleep: (ms) => {
        now += ms;
        return Promise.resolve();
      },
      random: () => 0,
      halted: () => Promise.resolve(null),
      takeAction: () => true,
      open: () => Promise.resolve(),
      // The site answered with its own address.
      location: () =>
        Promise.resolve({ url: 'https://www.jobs.example/nx/find-work/', loading: false }),
      step: () => Promise.resolve(null),
      next: () => Promise.resolve(script[at]),
      report: (input) => {
        reports.push(input);
        at += 1;
        return Promise.resolve(true);
      },
      switchTab: () => Promise.resolve(null),
      read: () => Promise.resolve(null),
      publish: () => Promise.resolve(),
      progress: () => Promise.resolve(),
      answered: () => null,
    });
    expect(outcome.status).toBe('done');
    expect(reports.map((r) => r.state)).toEqual(['done']);
  });

  it('tells the server it is there during a long pause before a step', async () => {
    const long = { pauseMinSeconds: 400, pauseMaxSeconds: 400 };
    const w = world([act(1), act(2, long), over()]);
    expect((await w.run).status).toBe('done');
    // Slept in pieces, never in one go.
    expect(Math.max(...w.sleeps)).toBeLessThanOrEqual(PAGE_AGENT_RUN.pausePieceMs);
    expect(w.reports.map((r) => r.seq)).toEqual([1, 2]);
  });

  it('asks the server during a long pause, and stops when the run is over there', async () => {
    let calls = 0;
    let now = 0;
    const outcome = await runAgentRun({
      now: () => now,
      sleep: (ms) => {
        now += ms;
        return Promise.resolve();
      },
      random: () => 0,
      halted: () => Promise.resolve(null),
      takeAction: () => true,
      open: () => Promise.resolve(),
      location: () => Promise.resolve({ url: 'https://a.example/', loading: false }),
      step: () => Promise.resolve({ state: 'done', message: 'Clicked', ref: 'e1' }),
      next: () => {
        calls += 1;
        if (calls === 1) return Promise.resolve(act(1));
        if (calls === 2)
          return Promise.resolve(act(2, { pauseMinSeconds: 400, pauseMaxSeconds: 400 }));
        // The heartbeat: stopped from the web app meanwhile.
        return Promise.resolve(act(2, { status: 'stopped' }));
      },
      report: () => Promise.resolve(true),
      switchTab: () => Promise.resolve(null),
      read: () => Promise.resolve(null),
      publish: () => Promise.resolve(),
      progress: () => Promise.resolve(),
      answered: () => null,
    });
    expect(outcome).toMatchObject({ status: 'stopped', steps: 2 });
    // One heartbeat after a minute ended it: the pause was not waited out.
    expect(calls).toBe(3);
    expect(now).toBeLessThan(120_000);
  });

  it('asks the person when the element found reads like it commits them, though the step did not', async () => {
    const page = (request: { probe?: boolean }): ReplayStepResult =>
      request.probe
        ? {
            state: 'done',
            message: null,
            ref: 'e1',
            found: {
              kind: 'button',
              type: null,
              name: 'primary',
              label: 'Place order',
              placeholder: null,
              text: 'Place order',
              searches: false,
            },
          }
        : { state: 'done', message: 'Clicked', ref: 'e1' };
    const declined = world([act(1, { target: { kind: 'button', label: 'Continue' } }), over()], {
      page,
      answers: () => 'no',
    });
    await declined.run;
    expect(declined.reports).toMatchObject([{ seq: 1, state: 'failed', message: 'You declined' }]);
    // Looked, asked, and never acted.
    expect(declined.requests.every((r) => r.probe)).toBe(true);
    expect(declined.progress.some((p) => p.waitingForYou && /Place order/.test(p.ask ?? ''))).toBe(
      true,
    );

    const agreed = world([act(1, { target: { kind: 'button', label: 'Continue' } }), over()], {
      page,
      answers: () => 'yes',
    });
    await agreed.run;
    expect(agreed.reports).toMatchObject([{ seq: 1, state: 'done' }]);
    expect(agreed.requests.some((r) => !r.probe)).toBe(true);
  });

  it('does not ask twice when the step already waited for the person', async () => {
    const w = world([act(1, { target: { kind: 'button', label: 'Send' } }), over()], {
      page: (request) =>
        request.probe
          ? {
              state: 'done',
              message: null,
              ref: 'e1',
              found: {
                kind: 'button',
                type: 'submit',
                name: null,
                label: 'Send',
                placeholder: null,
                text: 'Send',
                searches: false,
              },
            }
          : { state: 'done', message: 'Clicked', ref: 'e1' },
      answers: () => 'yes',
    });
    await w.run;
    expect(w.progress.filter((p) => p.waitingForYou === true)).toHaveLength(1);
    expect(w.reports).toMatchObject([{ seq: 1, state: 'done' }]);
  });

  it('waits for the person before an open, a tab switch and a read their owner marked', async () => {
    const script = [
      act(1, { kind: 'open', value: 'https://a.example/logout', target: null, confirm: true }),
      act(2, { kind: 'tab', value: 'a.example', target: null, confirm: true }),
      act(3, { kind: 'read', target: null, confirm: true, fields: [{ name: 'title' }] }),
      over(),
    ];
    const no = world(script, {
      answers: () => 'no',
      tabs: [{ url: 'https://a.example/', title: 'A' }],
    });
    await no.run;
    expect(no.reports.map((r) => [r.seq, r.state])).toEqual([
      [1, 'failed'],
      [2, 'failed'],
      [3, 'failed'],
    ]);
    expect(no.switched).toEqual([]);
    expect(no.published()).toBe(0);
  });
});
