// A run of a guided workflow in a real Chrome: the built extension, signed in
// to a stand-in LuckyPlans server, sharing a page with "Allow page control"
// on, is told to work through a run. It asks the server for one action at a
// time, does it on the page (shown, at a person's pace), reads the fields it
// is asked for, and reports each. A step that commits the person waits for
// them in the side panel, whatever the server said; "Not this one" leaves it
// undone. An action it does not know ends the run; turning the switch off
// stops it and tells the server.
//
// With LUCKYPLANS_SCHEMA=/path/to/be/src/schema.gql every operation the
// extension sends is also validated against the real server schema.
//   npm run build && npm run test:e2e
/* global chrome -- evaluated inside the extension's worker and pages */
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
let panel;
const queue = [];
/** What the stand-in server hands out for each run, in order, and where it is. */
const runs = new Map();
/** What the stand-in server saw. */
const seen = { publishes: [], answers: [], reports: [], asked: [], stopped: [], invalid: [] };
let nextId = 1;

const JOB = `<!doctype html><title>Job</title>
<h1>Build a dashboard</h1>
<p>Budget: $500, fixed price</p>
<form onsubmit="return false">
  <label>Note <input name="note"></label>
  <label>Password <input type="password" name="password" value="hunter2"></label>
  <button type="button" onclick="document.title = 'Saved: ' + document.forms[0].note.value">Save note</button>
</form>
<a href="/apply">Go to the form</a>`;
const APPLY = `<!doctype html><title>Apply</title>
<h1>Your proposal</h1>
<button type="button" onclick="document.title = 'Previewed'">Preview</button>
<button type="button" onclick="document.title = 'Submitted'">Submit proposal</button>`;

/** A list whose titles no step could know beforehand. */
const LIST = `<!doctype html><title>List</title>
<nav><ul><li><a href="/list">Home</a></li><li><a href="/list">Profile</a></li></ul></nav>
<h2>Jobs</h2>
${[1, 2]
  .map(
    (n) => `<article><a href="/list">Client ${String(n)}</a>
<h3><a href="/job?n=${String(n)}">Order management no. ${String(n)}</a></h3>
<p>${'What is to be done, at some length. '.repeat(5)}</p>
<button type="button">Save</button></article>`,
  )
  .join('')}`;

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
const runState = () =>
  worker.evaluate(
    async () => (await chrome.storage.session.get('pageAgentRun')).pageAgentRun ?? null,
  );
const target = (kind, label, more = {}) => ({ kind, label, ordinal: 0, matches: 1, ...more });
const action = (kind, title, more = {}) => ({
  kind,
  title,
  purpose: null,
  value: null,
  target: null,
  confirm: false,
  fields: [],
  seconds: null,
  message: null,
  ...more,
});
/** Tells the extension to work through a run and waits for its answer to the command. */
const start = async (id, script) => {
  runs.set(id, { script, at: 0, status: 'running' });
  const commandId = `c${String(nextId++)}`;
  queue.push({
    id: commandId,
    type: 'agent-run',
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
  return waitFor('the answer to the run command', () =>
    seen.answers.find((a) => a.id === commandId),
  );
};
const reportsOf = (id) =>
  seen.reports.filter((r) => r.id === id).map((r) => [r.seq, r.state, r.message]);
const ended = (id) =>
  waitFor(
    `run ${id} to end`,
    async () => {
      const state = await runState();
      return state?.id === id && state.status !== 'running' ? state : null;
    },
    90_000,
  );
/** Presses a button of the side panel (opened in a window that never takes the focus). */
const press = async (label) => {
  await waitFor(`the ${label} button`, () =>
    panel.evaluate(
      (text) => [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === text),
      label,
    ),
  );
  await panel.evaluate(
    (text) =>
      [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === text).click(),
    label,
  );
};

before(async () => {
  const schema = schemaPath ? buildSchema(await readFile(schemaPath, 'utf8')) : null;

  api = createServer((req, res) => {
    res.setHeader('access-control-allow-origin', '*');
    res.setHeader('access-control-allow-headers', '*');
    if (req.method === 'OPTIONS') return res.end();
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
      } else if (query.includes('nextBrowserAgentRunAction')) {
        const run = runs.get(variables.id);
        const over = run.status !== 'running' || run.at >= run.script.length;
        if (over && run.status === 'running') run.status = 'done';
        const now = over ? action('over', 'Over') : run.script[run.at];
        seen.asked.push([variables.id, now.kind]);
        // A rest and a wait for the model are said once; an action is repeated until it is reported.
        if (!over && ['rest', 'think'].includes(now.kind)) run.at += 1;
        data = {
          nextBrowserAgentRunAction: {
            ...now,
            status: run.status,
            seq: ['rest', 'think', 'over'].includes(now.kind) ? 0 : run.at + 1,
          },
        };
      } else if (query.includes('reportBrowserAgentRun')) {
        const report = variables.input;
        const run = runs.get(report.id);
        const live = run.status === 'running' && report.seq === run.at + 1;
        if (live) {
          seen.reports.push({ ...report, publishes: seen.publishes.length });
          run.at += 1;
        }
        data = { reportBrowserAgentRun: run.status === 'running' };
      } else if (query.includes('stopBrowserAgentRun')) {
        seen.stopped.push(variables.id);
        runs.get(variables.id).status = 'stopped';
        data = { stopBrowserAgentRun: true };
      }
      res.end(JSON.stringify({ data }));
    });
  });
  site = createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(req.url === '/apply' ? APPLY : req.url === '/list' ? LIST : JOB);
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
  await page.goto(`${origin}/apply`);
  await page.bringToFront();

  const serverUrl = `http://127.0.0.1:${String(api.address().port)}`;
  await setStorage('sync', { serverUrl });
  await setStorage('local', {
    session: { serverUrl, email: 'e2e@example.com', displayName: 'E2E', accessToken: TOKEN },
  });
  await setStorage('local', { pageSharing: true, pageControl: true });
  await waitFor('control to be published', () => seen.publishes.at(-1)?.controlAllowed === true);

  // The side panel, in a window of its own that does not take the focus: the shared tab stays the page.
  const panelUrl = await worker.evaluate(() => chrome.runtime.getURL('sidepanel.html'));
  await worker.evaluate(
    (url) => chrome.windows.create({ url, type: 'popup', focused: false, width: 400, height: 700 }),
    panelUrl,
  );
  const panelTarget = await browser.waitForTarget((t) => t.url() === panelUrl, { timeout: 15_000 });
  panel = await panelTarget.asPage();
  await page.bringToFront();
});

after(async () => {
  await browser?.close();
  api?.close();
  site?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('an action this extension does not know ends the run, and nothing is done', async () => {
  const answer = await start('unknown', [
    action('evaluate', 'Run a script', { value: 'document.title="pwned"' }),
    action('click', 'Preview', { target: target('button', 'Preview') }),
  ]);
  assert.equal(answer.ok, true);
  const state = await ended('unknown');
  assert.equal(state.status, 'failed', state.message ?? '');
  assert.match(state.message, /does not know/);
  assert.equal(await page.title(), 'Apply');
  assert.deepEqual(reportsOf('unknown'), []);
});

test('it opens the first job of a list, whatever the job is called', async () => {
  const answer = await start('first', [
    action('open', 'Open the list', { value: `${origin}/list` }),
    action('click', 'Open the first job', {
      target: target('link', null, { context: 'Jobs', ordinal: 0, matches: null }),
    }),
    action('read', 'Read it', {
      fields: [
        {
          name: 'title',
          label: 'Title',
          target: target('other', null, { text: 'Build a dashboard' }),
        },
      ],
    }),
  ]);
  assert.equal(answer.ok, true, answer.message);
  const state = await ended('first');
  assert.equal(state.status, 'done', state.message ?? '');
  assert.equal(new URL(page.url()).search, '?n=1');
  assert.match(reportsOf('first')[1][2], /Order management no. 1/);
  await page.goto(`${origin}/apply`);
});

test('it works through the run one action at a time, reads what it is asked, and waits for the person', async () => {
  const answer = await start('good', [
    action('open', 'Open the job', { value: `${origin}/job`, purpose: 'New jobs are read first' }),
    action('read', 'Read the job', {
      fields: [
        {
          name: 'title',
          label: 'Title',
          target: target('other', null, { text: 'Build a dashboard' }),
        },
        {
          name: 'password',
          label: 'Password',
          target: target('input', 'Password', { type: 'password' }),
        },
        { name: 'budget', label: 'Budget', target: null },
      ],
    }),
    action('think', 'Thinking'),
    action('type', 'Note it', { target: target('input', 'Note'), value: 'Looks good' }),
    action('click', 'Save the note', { target: target('button', 'Save note') }),
    action('rest', 'Rest', { seconds: 1 }),
    action('click', 'Go to the form', { target: target('link', 'Go to the form') }),
    // The owner marked this one: it waits though nothing about it commits anyone.
    action('click', 'Preview it', { target: target('button', 'Preview'), confirm: true }),
    // The server did not mark this one: the extension asks anyway.
    action('click', 'Send it', { target: target('button', 'Submit proposal'), confirm: false }),
    action('ask', 'Your turn', { message: 'Have a look at the proposal' }),
  ]);
  assert.equal(answer.ok, true, answer.message);

  // The owner's step waits; Continue lets it through.
  await waitFor('the run to wait at Preview', async () => (await runState())?.waitingForYou);
  let state = await runState();
  assert.match(state.ask, /about to click button “Preview”/);
  assert.equal(state.title, 'Preview it');
  assert.equal(await page.title(), 'Apply');
  await press('Continue');
  await waitFor('Preview to be clicked', async () => (await page.title()) === 'Previewed');

  // The one that commits the person waits too; "Not this one" leaves it undone.
  await waitFor('the run to wait at Submit', async () =>
    (await runState())?.ask?.includes('Submit proposal'),
  );
  await press('Not this one');
  // Then a step that is the person's own.
  await waitFor(
    'the run to ask the person',
    async () => (await runState())?.ask === 'Have a look at the proposal',
  );
  assert.equal(await page.title(), 'Previewed');
  await press('Continue');

  state = await ended('good');
  assert.equal(state.status, 'done', state.message ?? '');
  assert.deepEqual(
    reportsOf('good').map(([seq, s]) => [seq, s]),
    [
      [1, 'done'],
      [2, 'done'],
      [4, 'done'],
      [5, 'done'],
      [7, 'done'],
      [8, 'done'],
      [9, 'failed'],
      [10, 'done'],
    ],
  );
  assert.equal(reportsOf('good')[6][2], 'You declined');
  assert.deepEqual(seen.invalid, []);
});

test('what it read is what the page says, never a secret, and the page was sent for the rest', async () => {
  const read = seen.reports.find((r) => r.id === 'good' && r.seq === 2);
  assert.deepEqual(JSON.parse(read.values), { title: 'Build a dashboard' });
  assert.equal(read.url, `${origin}/job`);
  // The capture the server reads the other field from was sent before the report.
  const capture = seen.publishes.slice(0, read.publishes).findLast((p) => p.snapshot);
  assert.match(capture.snapshot.text, /Budget: \$500/);
  assert.ok(!JSON.stringify(seen.reports).includes('hunter2'));
  assert.ok(!JSON.stringify(seen.publishes).includes('hunter2'));
  // The note was typed and saved on the job page before the run moved on.
  assert.ok(seen.publishes.some((p) => p.snapshot?.title === 'Saved: Looks good'));
  assert.equal(page.url(), `${origin}/apply`);
});

test('turning page control off stops the run and tells the server', async () => {
  const answer = await start('stopped', [
    action('open', 'Open the job', { value: `${origin}/job` }),
    action('rest', 'Rest', { seconds: 600 }),
    action('click', 'Save the note', { target: target('button', 'Save note') }),
  ]);
  assert.equal(answer.ok, true, answer.message);
  await waitFor('the run to rest', async () => (await runState())?.doing === 'resting');
  await setStorage('local', { pageControl: false });
  const state = await ended('stopped');
  assert.equal(state.status, 'stopped');
  assert.match(state.message, /Allow page control/);
  // Stopped here, not by the server: the server is told, so the run does not wait there.
  await waitFor('the server to be told', () => seen.stopped.includes('stopped'));
  assert.equal(await page.title(), 'Job');
  assert.deepEqual(
    reportsOf('stopped').map(([seq, s]) => [seq, s]),
    [[1, 'done']],
  );
});
