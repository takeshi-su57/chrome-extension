// Recording in a real Chrome: the built extension, signed in to a stand-in
// LuckyPlans server and sharing a page, records what a person does there with
// real (trusted) input: typing, choosing, ticking, clicking, following a link,
// writing a note. The side panel (opened as a pop-up window) starts and stops
// it. Checks the order of what reaches the server, that a password never
// does, that the recorder is in a page the person navigated to, and that
// nothing is recorded once it is stopped.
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
let browser;
let worker;
let page;
let panel;
/** What the stand-in server saw. */
const seen = { publishes: [], started: [], events: [], stopped: [], invalid: [] };

const FORM = `<!doctype html><title>New issue</title>
<h1>Repository</h1>
<form onsubmit="return false">
  <h2>New issue</h2>
  <label>Title <input name="title"></label>
  <label>Password <input type="password" name="password"></label>
  <select name="label" aria-label="Label"><option value="b">Bug</option><option value="f">Feature request</option></select>
  <label><input type="checkbox" name="urgent"> Urgent</label>
  <button type="button" onclick="document.title = 'Created'">Create</button>
</form>
<a href="/done">All issues</a>`;
const DONE = `<!doctype html><title>Issues</title>
<h1>Issues</h1>
<button type="button" id="close">Close issue</button>`;

const waitFor = async (what, check, timeoutMs = 20_000) => {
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
/** Each event as [kind, what names its element, value]. */
const said = () =>
  seen.events.map((e) => [e.kind, e.target ? (e.target.label ?? e.target.tag) : null, e.value]);
const recorded = (kind, label) =>
  seen.events.find((e) => e.kind === kind && (e.target?.label ?? null) === label);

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
        seen.publishes.push({ ...variables.input, eventsBefore: seen.events.length });
        data = { publishBrowserShare: true };
      } else if (query.includes('pendingBrowserShareCommands')) {
        data = { pendingBrowserShareCommands: [] };
      } else if (query.includes('startBrowserRecording')) {
        seen.started.push(variables.input);
        data = {
          startBrowserRecording: {
            id: 'rec1',
            title: variables.input.title ?? 'Recording',
            startedAt: new Date().toISOString(),
          },
        };
      } else if (query.includes('appendBrowserRecordingEvents')) {
        assert.equal(variables.input.recordingId, 'rec1');
        const known = new Set(seen.events.map((e) => e.key));
        const fresh = variables.input.events.filter((e) => !known.has(e.key));
        seen.events.push(...fresh);
        data = { appendBrowserRecordingEvents: fresh.length };
      } else if (query.includes('stopBrowserRecording')) {
        seen.stopped.push(variables.id);
        data = { stopBrowserRecording: true };
      }
      res.end(JSON.stringify({ data }));
    });
  });
  site = createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(req.url === '/done' ? DONE : FORM);
  });
  await Promise.all([api, site].map((s) => new Promise((done) => s.listen(0, '127.0.0.1', done))));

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
  const target = await browser.waitForTarget((t) => t.type() === 'service_worker', {
    timeout: 15_000,
  });
  worker = await target.worker();
  page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${String(site.address().port)}/`);
  await page.bringToFront();

  const serverUrl = `http://127.0.0.1:${String(api.address().port)}`;
  await setStorage('sync', { serverUrl });
  await setStorage('local', {
    session: { serverUrl, email: 'e2e@example.com', displayName: 'E2E', accessToken: TOKEN },
  });
  await setStorage('local', { pageSharing: true });
  await waitFor('the first capture', () => seen.publishes.find((p) => p.snapshot));

  // The side panel, as a pop-up window: not a tab of a normal window, so the page stays the shared one.
  const panelUrl = await worker.evaluate(() => chrome.runtime.getURL('/sidepanel.html'));
  await worker.evaluate((url) => chrome.windows.create({ url, type: 'popup' }), panelUrl);
  const panelTarget = await browser.waitForTarget((t) => t.url() === panelUrl, { timeout: 15_000 });
  panel = await panelTarget.asPage();
});

after(async () => {
  await browser?.close();
  api?.close();
  site?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('nothing is recorded before the person starts', async () => {
  await page.click('[name=urgent]');
  await page.click('[name=urgent]');
  await new Promise((done) => setTimeout(done, 800));
  assert.equal(seen.events.length, 0);
  assert.equal(seen.started.length, 0);
});

test('Record in the side panel starts a recording, from where the person is', async () => {
  // Recording is folded away until wanted: the person opens it.
  await panel.waitForSelector('[data-fold="record"] summary');
  await panel.click('[data-fold="record"] summary');
  await panel.waitForSelector('input[aria-label="Recording title"]', { visible: true });
  await panel.type('input[aria-label="Recording title"]', 'Create an issue');
  await panel.click('button[type="submit"]');
  await waitFor('the recording to start', () => seen.started.length);
  assert.equal(seen.started[0].title, 'Create an issue');
  assert.match(seen.started[0].extensionVersion, /^\d+\.\d+/);
  await panel.waitForSelector('[role="status"]');

  const first = await waitFor('where the person starts', () => seen.events[0]);
  assert.equal(first.kind, 'navigate');
  assert.equal(first.value, page.url());
  assert.match(first.key, /^[0-9a-f]{20}$/);
});

test('it records typing, choosing, ticking and clicking, in order, with elements that can be found again', async () => {
  await page.bringToFront();
  await page.type('[name=title]', 'Fix the login page');
  await page.type('[name=password]', 'hunter2');
  // Real keys, as a person would: a scripted change is not the person's and is not recorded.
  await page.focus('[name=label]');
  await page.keyboard.press('ArrowDown');
  await page.click('[name=urgent]');
  await page.click('button');

  await waitFor('the click on Create', () => recorded('click', 'Create'));
  assert.deepEqual(said().slice(1), [
    ['type', 'Title', 'Fix the login page'],
    ['type', 'Password', null],
    ['select', 'Label', 'Feature request'],
    ['click', 'Urgent', 'checked'],
    ['click', 'Create', null],
  ]);

  const typed = recorded('type', 'Title');
  assert.equal(typed.redacted, false);
  assert.equal(typed.title, 'New issue');
  assert.equal(typed.url, page.url());
  assert.match(typed.pageId, /^[0-9a-f]{12}$/);
  assert.deepEqual(
    {
      kind: typed.target.kind,
      name: typed.target.name,
      formLabel: typed.target.formLabel,
      context: typed.target.context,
      ordinal: typed.target.ordinal,
      matches: typed.target.matches,
    },
    {
      kind: 'input',
      name: 'title',
      formLabel: 'New issue',
      context: 'New issue',
      ordinal: 0,
      matches: 1,
    },
  );
  assert.ok(typed.target.width > 0 && typed.target.height > 0);

  // A password is a step, never a text.
  assert.equal(recorded('type', 'Password').redacted, true);
  assert.ok(!JSON.stringify(seen.events).includes('hunter2'));
  assert.ok(!JSON.stringify(seen.publishes).includes('hunter2'));
});

test('the element of an event is in the capture that follows, under the same ref', async () => {
  const click = recorded('click', 'Create');
  const capture = await waitFor('a capture after the click', () =>
    seen.publishes.findLast((p) => p.snapshot?.title === 'Created'),
  );
  assert.equal(capture.snapshot.elements.find((e) => e.ref === click.target.ref)?.label, 'Create');
  assert.equal(capture.snapshot.pageId, click.pageId);
  // What the person did reached the server before the page it led to.
  assert.ok(capture.eventsBefore >= seen.events.indexOf(click) + 1);
});

test('following a link is recorded, and so is what the person does on the next page', async () => {
  await Promise.all([page.waitForNavigation(), page.click('a')]);
  await page.waitForSelector('#close');
  await page.click('#close');
  await waitFor('the click on the next page', () => recorded('click', 'Close issue'));
  const tail = said().slice(seen.events.indexOf(recorded('click', 'Create')) + 1);
  assert.deepEqual(tail, [
    ['click', 'All issues', null],
    ['navigate', null, page.url()],
    ['click', 'Close issue', null],
  ]);
  const link = recorded('click', 'All issues');
  assert.equal(link.target.kind, 'link');
  assert.equal(link.target.href, page.url());
  assert.notEqual(recorded('click', 'Close issue').pageId, link.pageId);
});

test('a note is kept with the recording; a recovery phrase is not', async () => {
  await panel.type('input[aria-label="Note"]', 'Close it only when the fix is merged');
  await panel.click('form button[type="submit"]');
  const noted = await waitFor('the note', () => seen.events.find((e) => e.kind === 'note'));
  assert.equal(noted.value, 'Close it only when the fix is merged');
  assert.equal(noted.url, page.url());

  const before = seen.events.length;
  await panel.type(
    'input[aria-label="Note"]',
    'apple brave candy delta eagle fancy grape house igloo joker kites lemon',
  );
  await panel.click('form button[type="submit"]');
  await panel.waitForFunction(() => document.body.innerText.includes('it is not kept'));
  assert.equal(seen.events.length, before);
});

test('Stop ends it: the server is told, and nothing more is recorded', async () => {
  const buttons = await panel.$$('button');
  for (const button of buttons) {
    if ((await button.evaluate((b) => b.textContent)) === 'Stop recording') await button.click();
  }
  await waitFor('the recording to stop', () => seen.stopped.length);
  assert.deepEqual(seen.stopped, ['rec1']);
  await panel.waitForSelector('input[aria-label="Recording title"]');

  const count = seen.events.length;
  await page.bringToFront();
  await page.click('#close');
  await new Promise((done) => setTimeout(done, 1_000));
  assert.equal(seen.events.length, count);
  assert.deepEqual(seen.invalid, []);
});

test('recording ends when sharing does', async () => {
  await panel.type('input[aria-label="Recording title"]', 'Second');
  await panel.click('button[type="submit"]');
  await waitFor('the second recording to start', () => seen.started.length === 2);
  await setStorage('local', { pageSharing: false });
  await waitFor('the second recording to stop', () => seen.stopped.length === 2);
  await waitFor('sharing to stop', () => seen.publishes.at(-1).sharing === false);
  assert.equal(
    await worker.evaluate(
      async () => (await chrome.storage.session.get('pageRecording')).pageRecording ?? null,
    ),
    null,
  );
});
