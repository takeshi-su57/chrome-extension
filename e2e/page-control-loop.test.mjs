// The whole loop in a real Chrome: the built extension, signed in to a stand-in
// LuckyPlans server, shares a page, takes commands from the server's pending
// list (the path that works without the push channel), acts on the page and
// answers. Checks what must never happen (a click while page control is off,
// typing into a password field, a command for another page or an old one) and
// that control ends when sharing does.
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
/** What the stand-in server saw and will hand out. */
const seen = { publishes: [], reports: [], invalid: [], unauthorised: 0 };
let queue = [];
let nextId = 1;

const PAGE = `<!doctype html><title>Sign up</title>
<h1>Create your account</h1>
<form onsubmit="return false">
  <label>Name <input name="full_name"></label>
  <label>Password <input type="password" name="password"></label>
  <button type="button" onclick="document.title = 'Created'">Create account</button>
</form>
<p id="total">Total balance: 42 USD</p>`;

const waitFor = async (what, check, timeoutMs = 20_000) => {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await new Promise((done) => setTimeout(done, 150));
  }
};
const lastCapture = () => seen.publishes.findLast((p) => p.snapshot)?.snapshot;
const setStorage = (area, values) =>
  worker.evaluate((a, v) => chrome.storage[a].set(v), area, values);

/** Hands a command to the extension and waits for its answer. */
const command = async (fields) => {
  const id = `c${String(nextId++)}`;
  queue.push({
    id,
    tabId: null,
    ref: null,
    x: null,
    y: null,
    targetText: null,
    value: null,
    pageId: null,
    scrollX: null,
    scrollY: null,
    expect: null,
    issuedAt: new Date().toISOString(),
    ...fields,
  });
  return waitFor(`the answer to ${fields.type}`, () => seen.reports.find((r) => r.id === id));
};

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
        seen.unauthorised += 1;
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
        const answered = new Set(seen.reports.map((r) => r.id));
        data = { pendingBrowserShareCommands: queue.filter((c) => !answered.has(c.id)) };
      } else if (query.includes('browserControlLook')) {
        data = { browserControlLook: { color: '#3366ff', pace: 'normal', captions: true } };
      } else if (query.includes('reportBrowserShareCommand')) {
        seen.reports.push(variables.input);
        data = { reportBrowserShareCommand: true };
      }
      res.end(JSON.stringify({ data }));
    });
  });
  site = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(PAGE);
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

  // Signed in to the stand-in server, sharing on, control off: as the side panel would leave it.
  const serverUrl = `http://127.0.0.1:${String(api.address().port)}`;
  await setStorage('sync', { serverUrl });
  await setStorage('local', {
    session: { serverUrl, email: 'e2e@example.com', displayName: 'E2E', accessToken: TOKEN },
    pageControl: false,
  });
  await setStorage('local', { pageSharing: true });
});

after(async () => {
  await browser?.close();
  api?.close();
  site?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

test('it shares the page with its elements, page id and the control switch (off)', async () => {
  const capture = await waitFor('the first capture', lastCapture);
  assert.match(capture.pageId, /^[0-9a-f]{12}$/);
  assert.equal(capture.title, 'Sign up');
  assert.deepEqual(
    capture.elements.map((e) => [e.kind, e.label]),
    [
      ['form', null],
      ['input', 'Name'],
      ['input', 'Password'],
      ['button', 'Create account'],
    ],
  );
  assert.ok(capture.screenshot.startsWith('data:image/'));
  assert.equal(seen.publishes.at(-1).controlAllowed, false);
  // No field value ever leaves the page.
  assert.ok(!JSON.stringify(capture.elements).includes('value'));
});

test('while control is off it outlines by text and scrolls, but will not click', async () => {
  const capture = lastCapture();
  const outlined = await command({ type: 'highlight', targetText: 'Total balance: 42 USD' });
  assert.equal(outlined.ok, true, outlined.message);
  assert.match(outlined.ref, /^e\d+$/);
  assert.equal(
    await page.$eval('#total', (el) => el.hasAttribute('data-luckyplans-highlight')),
    true,
  );

  const scrolled = await command({ type: 'scroll', value: 'down', pageId: capture.pageId });
  assert.equal(scrolled.ok, true, scrolled.message);

  const button = capture.elements.find((e) => e.label === 'Create account');
  const refused = await command({ type: 'click', ref: button.ref, pageId: capture.pageId });
  assert.equal(refused.ok, false);
  assert.match(refused.message, /Page control is off/);
  assert.equal(await page.title(), 'Sign up');
});

test('with control on it types and clicks, and says so on the page and in its log', async () => {
  await setStorage('local', { pageControl: true });
  await waitFor('the switch to reach the server', () => seen.publishes.at(-1).controlAllowed);
  const capture = lastCapture();
  const name = capture.elements.find((e) => e.label === 'Name');
  const button = capture.elements.find((e) => e.label === 'Create account');

  const typed = await command({
    type: 'type',
    ref: name.ref,
    value: 'Aiko Tanaka',
    pageId: capture.pageId,
    expect: 'Name',
  });
  assert.equal(typed.ok, true, typed.message);
  assert.equal(await page.$eval('[name=full_name]', (el) => el.value), 'Aiko Tanaka');
  // The answer says what was done, never what was typed.
  assert.ok(!typed.message.includes('Aiko'));

  const clicked = await command({
    type: 'click',
    ref: button.ref,
    pageId: capture.pageId,
    expect: 'Create account',
  });
  assert.equal(clicked.ok, true, clicked.message);
  assert.equal(await page.title(), 'Created');
  assert.match(
    await page.$eval('[data-luckyplans-notice]', (el) => el.textContent),
    /LuckyPlans · Clicked/,
  );

  const log = await worker.evaluate(async () => {
    const stored = await chrome.storage.session.get('pageControlLog');
    return stored.pageControlLog;
  });
  assert.ok(log.length >= 2);
  assert.ok(!JSON.stringify(log).includes('Aiko'));
  // The new capture still carries no value.
  await waitFor('a capture after the click', () => lastCapture().title === 'Created');
  assert.ok(!JSON.stringify(seen.publishes).includes('Aiko'));
});

test('even with control on it refuses secrets, other pages, relabelled elements and old commands', async () => {
  const capture = lastCapture();
  const password = capture.elements.find((e) => e.label === 'Password');
  const button = capture.elements.find((e) => e.label === 'Create account');

  const secret = await command({
    type: 'type',
    ref: password.ref,
    value: 'hunter2',
    pageId: capture.pageId,
  });
  assert.equal(secret.ok, false);
  assert.match(secret.message, /Passwords are never typed/);
  assert.equal(await page.$eval('[name=password]', (el) => el.value), '');

  const phrase = await command({
    type: 'type',
    targetText: 'Name',
    value: 'legal winner thank year wave sausage worth useful legal winner thank yellow',
    pageId: capture.pageId,
  });
  assert.equal(phrase.ok, false);
  assert.match(phrase.message, /private key or a recovery phrase/);

  await page.evaluate(() => (document.title = 'Sign up'));
  const otherPage = await command({ type: 'click', ref: button.ref, pageId: 'ffffffffffff' });
  assert.equal(otherPage.ok, false);
  assert.match(otherPage.message, /reloaded since that capture/);

  const relabelled = await command({
    type: 'click',
    ref: button.ref,
    pageId: capture.pageId,
    expect: 'Cancel',
  });
  assert.equal(relabelled.ok, false);
  assert.match(relabelled.message, /now reads/);

  const old = await command({
    type: 'click',
    ref: button.ref,
    pageId: capture.pageId,
    issuedAt: new Date(Date.now() - 120_000).toISOString(),
  });
  assert.equal(old.ok, false);
  assert.match(old.message, /too old/);

  const unknown = await command({ type: 'run-script', value: 'alert(1)' });
  assert.equal(unknown.ok, false);
  assert.equal(await page.title(), 'Sign up');
});

test('a reload makes a new page: commands for the old one are refused', async () => {
  const before = lastCapture();
  await page.reload();
  const button = before.elements.find((e) => e.label === 'Create account');
  const stale = await command({ type: 'click', ref: button.ref, pageId: before.pageId });
  assert.equal(stale.ok, false);
  assert.equal(await page.title(), 'Sign up');
  const fresh = await waitFor(
    'a capture of the reloaded page',
    () => lastCapture().pageId !== before.pageId && lastCapture(),
  );
  assert.match(fresh.pageId, /^[0-9a-f]{12}$/);
});

const framed = () =>
  page.$eval('html', (el) => Boolean(el.querySelector('[data-luckyplans-frame]')));
/** Where the Stop button is: the only part of the frame that takes a click (its shadow root is closed). */
const stopButton = () =>
  page.evaluate(() => {
    const y = innerHeight - 34;
    for (let x = 0; x < innerWidth; x += 4)
      if (document.elementFromPoint(x, y)?.hasAttribute('data-luckyplans-frame'))
        return { x: x + 10, y };
    return null;
  });

test('a page that may be controlled wears the frame, also after a reload, in the colour admins chose', async () => {
  await waitFor('the frame', framed);
  await page.reload();
  await waitFor('the frame on the new document', framed, 4_000);
  // Nothing is being done: no Stop bar over the page, and the frame takes no clicks.
  await waitFor('the bar to go', async () => !(await stopButton()));

  const capture = await waitFor('its capture', async () => {
    const now = lastCapture();
    return now.pageId && now.title === 'Sign up' && now;
  });
  const name = capture.elements.find((e) => e.label === 'Name');
  const typed = await command({ type: 'type', ref: name.ref, value: 'x', targetText: null });
  assert.equal(typed.ok, true, typed.message);
  const stroke = await page.$eval('[data-luckyplans-cursor] path', (el) => el.getAttribute('fill'));
  assert.equal(stroke, '#3366ff');
});

test('Stop on the page ends what is being done and turns control off', async () => {
  const capture = lastCapture();
  const name = capture.elements.find((e) => e.label === 'Name');
  const text = 'a long text that takes a while to type out, key by key, on this page';
  const typing = command({ type: 'type', ref: name.ref, value: text });
  const at = await waitFor('the Stop button', stopButton);
  const value = () => page.$eval('[name=full_name]', (el) => el.value);
  await waitFor('typing to begin', async () => (await value()).startsWith('a long'));
  if (process.env.E2E_SHOTS)
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/working.png` });

  // A script of the page cannot press it: only a real click counts.
  await page.evaluate(() => document.querySelector('[data-luckyplans-frame]').click());
  const before = await value();
  await waitFor('typing to go on', async () => (await value()).length > before.length);

  await page.mouse.click(at.x, at.y);
  const answer = await typing;
  assert.equal(answer.ok, false);
  assert.match(answer.message, /Stopped by the person/);
  assert.notEqual(await value(), text);
  await waitFor('control to go off', async () => {
    const stored = await worker.evaluate(() => chrome.storage.local.get('pageControl'));
    return stored.pageControl === false;
  });
  await waitFor('the frame to go', async () => !(await framed()));

  await setStorage('local', { pageControl: true });
  await waitFor('the frame again', framed);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/idle.png` });
});

test('every command ran once, and control ends when sharing does', async () => {
  const ids = seen.reports.map((r) => r.id);
  assert.equal(new Set(ids).size, ids.length);

  await setStorage('local', { pageSharing: false });
  await waitFor('the stop message', () => seen.publishes.at(-1).sharing === false);
  const control = await waitFor('the control switch to go off', async () => {
    const stored = await worker.evaluate(() => chrome.storage.local.get('pageControl'));
    return stored.pageControl === false;
  });
  assert.equal(control, true);
  await waitFor('the frame to go', async () => !(await framed()));
  assert.equal(seen.unauthorised, 0);
  assert.deepEqual(seen.invalid, [], 'operations the real server schema refuses');
});
