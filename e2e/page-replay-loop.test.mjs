// Replay in a real Chrome: the built extension, signed in to a stand-in
// LuckyPlans server, sharing a page with "Allow page control" on, is told to
// run a replay. It fetches the plan, opens the address the recording began
// at, finds each element again by its description, acts, checks, and reports
// every step. A password step waits for the person; a step whose element is
// not there fails the replay; turning the switch off stops it; a plan that
// opens something that is not a web address is not run at all.
//
// With LUCKYPLANS_SCHEMA=/path/to/be/src/schema.gql every operation the
// extension sends is also validated against the real server schema.
//   npm run build && npm run test:e2e
/* global chrome -- evaluated inside the extension's service worker */
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';

import { buildSchema, parse, validate } from 'graphql';
import puppeteer from 'puppeteer';

const built = resolve(import.meta.dirname, '../.output/chrome-mv3');
const schemaPath = process.env.LUCKYPLANS_SCHEMA;
const TOKEN = 'e2e-token';

let dir;
let api;
let site;
let origin;
let browser;
let worker;
let page;
const queue = [];
const plans = new Map();
/** Replays the stand-in server has ended (stopped, failed or done). */
const over = new Set();
/** What the stand-in server saw. */
const seen = { publishes: [], answers: [], reports: [], planned: [], invalid: [], repairs: [] };
/** What the stand-in analyst answers about a step, by replay id. */
const repairs = new Map();
let nextId = 1;

const FORM = `<!doctype html><title>New issue</title>
<h1>Repository</h1>
<form onsubmit="return false">
  <h2>New issue</h2>
  <label>Title <input name="title"></label>
  <label>Password <input type="password" name="password"></label>
  <select name="label" aria-label="Label"><option value="b">Bug</option><option value="f">Feature request</option></select>
  <label><input type="checkbox" name="urgent"> Urgent</label>
  <button type="button" onclick="document.title = 'Created: ' + document.forms[0].title.value">Create</button>
</form>
<a href="/done">All issues</a>`;
const DONE = `<!doctype html><title>Issues</title>
<h1>Issues</h1>
<button type="button" onclick="document.title = 'Closed'">Close issue</button>`;

const waitFor = async (what, check, timeoutMs = 30_000) => {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 150));
  }
};
const setStorage = (area, values) =>
  worker.evaluate((a, v) => chrome.storage[a].set(v), area, values);
const replayState = () =>
  worker.evaluate(async () => (await chrome.storage.session.get('pageReplay')).pageReplay ?? null);
const target = (kind, label, more = {}) => ({ kind, label, ordinal: 0, matches: 1, ...more });
const step = (kind, summary, more = {}) => ({
  kind,
  summary,
  target: null,
  value: null,
  expectUrl: null,
  expectChecked: null,
  ...more,
});
/** Tells the extension to run a replay and waits for its answer to the command. */
const start = async (id, steps, more = {}) => {
  plans.set(id, {
    id,
    title: `Plan ${id}`,
    workflowVersionId: null,
    repairMode: 'off',
    ...more,
    steps: steps.map((s, index) => ({ index, optional: false, ...s })),
  });
  const commandId = `c${String(nextId++)}`;
  queue.push({
    id: commandId,
    type: 'replay',
    tabId: null,
    ref: null,
    x: null,
    y: null,
    targetText: null,
    value: id,
    pageId: null,
    scrollX: null,
    scrollY: null,
    expect: null,
    issuedAt: new Date().toISOString(),
  });
  return waitFor('the answer to the replay command', () =>
    seen.answers.find((a) => a.id === commandId),
  );
};
const reportsOf = (id) =>
  seen.reports.filter((r) => r.id === id).map((r) => [r.index, r.state, r.message]);
const ended = (id) =>
  waitFor(
    `replay ${id} to end`,
    async () => {
      const state = await replayState();
      return state?.id === id && state.status !== 'running' ? state : null;
    },
    60_000,
  );

before(async () => {
  const schema = schemaPath ? buildSchema(await readFile(schemaPath, 'utf8')) : null;

  api = createServer((req, res) => {
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-headers', '*');
    if (req.method === 'OPTIONS') return res.end();
    // The push channel (a WebSocket) is not offered here: commands arrive by the pending list.
    if (req.method !== 'POST') {
      res.statusCode = 404;
      return res.end();
    }
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const { query = '', variables = {} } = JSON.parse(raw || '{}');
      res.setHeader('content-type', 'application/json');
      if (req.headers.authorization !== `Bearer ${TOKEN}`) {
        return res.end(JSON.stringify({ errors: [{ message: 'Unauthorized' }] }));
      }
      if (schema) {
        const errors = validate(schema, parse(query));
        if (errors.length) {
          seen.invalid.push(errors[0].message);
          return res.end(JSON.stringify({ errors: [{ message: errors[0].message }] }));
        }
      }
      let data = {};
      if (query.includes('publishBrowserShare')) {
        seen.publishes.push(variables.input);
        data = { publishBrowserShare: true };
      } else if (query.includes('pendingBrowserShareCommands')) {
        const answered = new Set(seen.answers.map((a) => a.id));
        data = { pendingBrowserShareCommands: queue.filter((c) => !answered.has(c.id)) };
      } else if (query.includes('reportBrowserShareCommand')) {
        seen.answers.push(variables.input);
        data = { reportBrowserShareCommand: true };
      } else if (query.includes('requestBrowserReplayRepair')) {
        // Asked: the page as it is now was sent first, and the answer comes later.
        seen.repairs.push({ ...variables.input, publishes: seen.publishes.length });
        data = {
          requestBrowserReplayRepair: {
            status: 'pending',
            decision: null,
            reason: null,
            needsConfirm: false,
            step: null,
          },
        };
      } else if (query.includes('browserReplayRepair')) {
        data = { browserReplayRepair: repairs.get(variables.id) };
      } else if (query.includes('browserReplayPlan')) {
        seen.planned.push(variables.id);
        data = { browserReplayPlan: plans.get(variables.id) };
      } else if (query.includes('reportBrowserReplay')) {
        const report = variables.input;
        const wasOver = over.has(report.id);
        if (!wasOver) seen.reports.push(report);
        const last = plans.get(report.id).steps.length - 1;
        if (['failed', 'stopped'].includes(report.state)) over.add(report.id);
        if (['done', 'skipped'].includes(report.state) && report.index === last)
          over.add(report.id);
        data = { reportBrowserReplay: !over.has(report.id) };
      }
      res.end(JSON.stringify({ data }));
    });
  });
  site = createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(req.url === '/done' ? DONE : FORM);
  });
  await Promise.all([api, site].map((s) => new Promise((done) => s.listen(0, '127.0.0.1', done))));
  origin = `http://127.0.0.1:${String(site.address().port)}`;

  dir = await mkdtemp(join(tmpdir(), 'luckyplans-ext-'));
  await cp(built, dir, { recursive: true });
  const manifestPath = join(dir, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  // The real grant needs a click in the side panel.
  manifest.host_permissions = [...(manifest.host_permissions ?? []), '<all_urls>'];
  await writeFile(manifestPath, JSON.stringify(manifest));

  browser = await puppeteer.launch({
    headless: true,
    pipe: true,
    enableExtensions: [dir],
    args: ['--no-sandbox', '--window-size=1000,700'],
  });
  const workerTarget = await browser.waitForTarget((t) => t.type() === 'service_worker', {
    timeout: 15_000,
  });
  worker = await workerTarget.worker();
  page = await browser.newPage();
  // Not where the recording began: the replay has to go there itself.
  await page.goto(`${origin}/done`);
  await page.bringToFront();

  const serverUrl = `http://127.0.0.1:${String(api.address().port)}`;
  await setStorage('sync', { serverUrl });
  await setStorage('local', {
    session: { serverUrl, email: 'e2e@example.com', displayName: 'E2E', accessToken: TOKEN },
  });
  await setStorage('local', { pageSharing: true });
  await waitFor('the first capture', () => seen.publishes.find((p) => p.snapshot));
});

after(async () => {
  await browser?.close();
  api?.close();
  site?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('a replay is refused while page control is off', async () => {
  const answer = await start('off', [step('open', 'Open the form', { value: `${origin}/` })]);
  assert.equal(answer.ok, false);
  assert.match(answer.message, /Page control is off/);
  assert.deepEqual(seen.planned, []);
  assert.equal(page.url(), `${origin}/done`);
});

test('a plan that opens something that is not a web address is not run', async () => {
  await setStorage('local', { pageControl: true });
  await waitFor('control to be published', () => seen.publishes.at(-1).controlAllowed === true);
  const answer = await start('bad', [
    step('open', 'Open', { value: 'javascript:document.title="pwned"' }),
  ]);
  assert.equal(answer.ok, false);
  assert.match(answer.message, /not a web address/);
  const unknown = await start('unknown', [
    step('open', 'Open the form', { value: `${origin}/` }),
    step('run-script', 'Run', { value: 'document.title="pwned"' }),
  ]);
  assert.equal(unknown.ok, false);
  assert.match(unknown.message, /does not know/);
  assert.equal(page.url(), `${origin}/done`);
  assert.equal(await page.title(), 'Issues');
  assert.deepEqual(seen.reports, []);
});

test('it repeats the recording step by step, waits for the password, and checks where it lands', async () => {
  const answer = await start('good', [
    step('open', 'Open the form', { value: `${origin}/` }),
    step('type', 'Type the title', {
      target: target('input', 'Title', { name: 'title', formLabel: 'New issue' }),
      value: 'Fix the login page',
    }),
    step('manual', 'Type into “Password” yourself', {
      target: target('input', 'Password', { type: 'password' }),
    }),
    step('select', 'Choose the label', {
      target: target('select', 'Label'),
      value: 'Feature request',
    }),
    step('click', 'Tick Urgent', {
      target: target('input', 'Urgent', { type: 'checkbox' }),
      expectChecked: true,
    }),
    step('click', 'Click Create', { target: target('button', 'Create') }),
    step('click', 'Click All issues', {
      target: target('link', 'All issues', { href: 'https://elsewhere.example/done' }),
      expectUrl: `${origin}/done`,
    }),
    step('click', 'Click Close issue', { target: target('button', 'Close issue') }),
  ]);
  assert.equal(answer.ok, true);
  assert.match(answer.message, /8 steps/);
  assert.equal(seen.planned.at(-1), 'good');

  // The password is the person's: the replay points at the field and waits.
  await waitFor(
    'the replay to wait for the person',
    async () => (await replayState())?.waitingForYou,
  );
  assert.deepEqual(reportsOf('good').at(-1), [
    2,
    'running',
    'Waiting for the person at the browser',
  ]);
  assert.equal(page.url(), `${origin}/`);
  assert.equal(await page.$eval('[name=title]', (el) => el.value), 'Fix the login page');
  assert.equal(await page.$eval('[name=password]', (el) => el.value), '');
  await page.waitForFunction(() =>
    document.querySelector('[data-luckyplans-notice]')?.textContent.includes('waiting for you'),
  );
  await page.type('[name=password]', 'hunter2');
  await page.$eval('[name=password]', (el) => el.blur());

  const state = await ended('good');
  assert.equal(state.status, 'done', state.message ?? '');
  assert.deepEqual(
    reportsOf('good')
      .filter(([, s]) => s !== 'running')
      .map(([index, s]) => [index, s]),
    [0, 1, 2, 3, 4, 5, 6, 7].map((index) => [index, 'done']),
  );
  // Each step said it began before it said it was done.
  for (let index = 0; index < 8; index++) {
    const mine = reportsOf('good').filter(([i]) => i === index);
    assert.equal(mine[0][1], 'running');
    assert.equal(mine.at(-1)[1], 'done');
  }
  // It ended on the page the link led to, having done the last step there.
  assert.equal(page.url(), `${origin}/done`);
  assert.equal(await page.title(), 'Closed');
  // What the person typed is theirs.
  assert.ok(!JSON.stringify(seen.reports).includes('hunter2'));
  assert.ok(!JSON.stringify(seen.publishes).includes('hunter2'));
});

test('the form was filled in as recorded before it was sent', async () => {
  // Create put the title into the document title; the capture after it shows it.
  assert.ok(
    seen.publishes.some((p) => p.snapshot?.title === 'Created: Fix the login page'),
    'no capture of the page after Create',
  );
  const done = reportsOf('good').filter(([, s]) => s === 'done');
  assert.match(done[3][2], /Selected “Feature request” in “Label”/);
  assert.match(done[4][2], /Clicked “Urgent”/);
});

test('a step whose element is not there fails the replay, and nothing after it runs', async () => {
  const answer = await start('missing', [
    step('open', 'Open the form', { value: `${origin}/` }),
    step('click', 'Click Merge', { target: target('button', 'Merge') }),
    step('click', 'Click Create', { target: target('button', 'Create') }),
  ]);
  assert.equal(answer.ok, true);
  const state = await ended('missing');
  assert.equal(state.status, 'failed');
  assert.equal(state.message, 'Step 2 failed: No button “Merge” on the page');
  assert.deepEqual(reportsOf('missing').at(-1), [1, 'failed', 'No button “Merge” on the page']);
  assert.ok(!reportsOf('missing').some(([index]) => index === 2));
  assert.equal(await page.title(), 'New issue');
});

test('a workflow run skips an optional step and takes the analyst’s element for one that moved', async () => {
  repairs.set('workflow', {
    status: 'ready',
    decision: 'use',
    reason: 'Merge is called Create here',
    needsConfirm: false,
    // Only the element is taken from this: the action stays the recorded click.
    step: { target: { ...target('button', 'Create'), selector: 'a[href="/done"]' } },
  });
  const publishedBefore = seen.publishes.length;
  const answer = await start(
    'workflow',
    [
      step('open', 'Open the form', { value: `${origin}/` }),
      step('click', 'Click Dismiss', { target: target('button', 'Dismiss'), optional: true }),
      step('type', 'Type the title', {
        target: target('input', 'Title'),
        value: 'From a workflow',
      }),
      step('click', 'Click Merge', { target: target('button', 'Merge') }),
    ],
    { workflowVersionId: 'v1', repairMode: 'auto' },
  );
  assert.equal(answer.ok, true);
  const state = await ended('workflow');
  assert.equal(state.status, 'done', state.message);
  const reports = reportsOf('workflow');
  assert.deepEqual(
    reports.find(([index, stepState]) => index === 1 && stepState !== 'running'),
    [1, 'skipped', 'Skipped (optional): No button “Dismiss” on the page'],
  );
  assert.deepEqual(
    seen.repairs.map(({ id, index, message }) => [id, index, message]),
    [['workflow', 3, 'No button “Merge” on the page']],
  );
  assert.ok(seen.repairs[0].publishes > publishedBefore);
  assert.ok(
    reports.some(([index, , message]) => index === 3 && message === 'Asking the workflow analyst'),
  );
  assert.match(
    reports.at(-1)[2],
    /^With the analyst’s help \(Merge is called Create here\): Clicked/,
  );
  assert.equal(reports.at(-1)[1], 'done');
  assert.equal(await page.title(), 'Created: From a workflow');
});

test('without the analyst’s leave a workflow run fails like a replay', async () => {
  repairs.set('strict', repairs.get('workflow'));
  await start(
    'strict',
    [
      step('open', 'Open the form', { value: `${origin}/` }),
      step('click', 'Click Merge', { target: target('button', 'Merge') }),
    ],
    { workflowVersionId: 'v1', repairMode: 'off' },
  );
  const state = await ended('strict');
  assert.equal(state.status, 'failed');
  assert.ok(!seen.repairs.some((asked) => asked.id === 'strict'));
});

test('turning page control off stops a replay', async () => {
  await start('stopped', [
    step('open', 'Open the form', { value: `${origin}/` }),
    step('manual', 'Type into “Password” yourself', {
      target: target('input', 'Password', { type: 'password' }),
    }),
    step('click', 'Click Create', { target: target('button', 'Create') }),
  ]);
  await waitFor('the replay to wait for the person', async () => {
    const state = await replayState();
    return state?.id === 'stopped' && state.waitingForYou;
  });
  await setStorage('local', { pageControl: false });
  const state = await ended('stopped');
  assert.equal(state.status, 'stopped');
  assert.equal(state.message, '"Allow page control" was turned off');
  assert.deepEqual(reportsOf('stopped').at(-1), [
    1,
    'stopped',
    '"Allow page control" was turned off',
  ]);
  assert.equal(await page.title(), 'New issue');

  // What was done on the page on request is listed for the person.
  const log = await worker.evaluate(
    async () => (await chrome.storage.session.get('pageControlLog')).pageControlLog,
  );
  assert.ok(
    log.some((entry) => entry.type === 'replay' && /finished: 8 steps/.test(entry.message)),
  );
  assert.ok(
    log.some(
      (entry) => entry.type === 'replay' && !entry.ok && /failed at step 2/.test(entry.message),
    ),
  );
  assert.deepEqual(seen.invalid, []);
});
