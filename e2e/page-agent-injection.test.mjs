// Loads the built extension into a real Chrome and injects the page agent the
// way page sharing does (scripting.executeScript with the built file, then a
// function call), into a plain http page. Checks the file is injectable, the
// agent lives in the isolated world (the page cannot see it) and keeps its
// refs between calls. The copy of the build under test is granted all sites
// in its manifest, because the real grant needs a click in the side panel.
//   npm run build && npm run test:e2e
/* global chrome -- evaluated inside the extension's service worker */
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';

import puppeteer from 'puppeteer';

const built = resolve(import.meta.dirname, '../.output/chrome-mv3');
let dir;
let server;
let browser;
let worker;
let page;
let tabId;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'luckyplans-ext-'));
  await cp(built, dir, { recursive: true });
  const manifestPath = join(dir, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.host_permissions = [...(manifest.host_permissions ?? []), '<all_urls>'];
  await writeFile(manifestPath, JSON.stringify(manifest));

  server = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html');
    // A strict policy: the agent must not need inline script or style to work.
    res.setHeader('content-security-policy', "default-src 'none'");
    res.end(
      '<!doctype html><title>Shop</title><h1>Checkout</h1><form><label>Email <input name="email"></label><button type="button">Continue</button></form>',
    );
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));

  browser = await puppeteer.launch({
    headless: true,
    pipe: true,
    enableExtensions: [dir],
    args: ['--no-sandbox'],
  });
  const target = await browser.waitForTarget((t) => t.type() === 'service_worker', {
    timeout: 15_000,
  });
  worker = await target.worker();
  page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  tabId = await worker.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url: `${url}*` });
    return tab.id;
  }, page.url());
});

after(async () => {
  await browser?.close();
  server?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});

// The same two steps as PageShareController.callAgent.
const callAgent = (method, argument) =>
  worker.evaluate(
    async (id, m, a) => {
      await chrome.scripting.executeScript({ target: { tabId: id }, files: ['/page-agent.js'] });
      const [frame] = await chrome.scripting.executeScript({
        target: { tabId: id },
        func: (name, arg) => globalThis.__luckyplansAgent[name](arg ?? undefined),
        args: [m, a ?? null],
      });
      return frame.result;
    },
    tabId,
    method,
    argument,
  );

test('the built agent is injected into an http page with a strict policy and lists it', async () => {
  const capture = await callAgent('extract');
  assert.deepEqual(
    capture.elements.map((e) => [e.kind, e.label]),
    [
      ['form', null],
      ['input', 'Email'],
      ['button', 'Continue'],
    ],
  );
  assert.match(capture.pageId, /^[0-9a-f]{12}$/);
});

test('it lives in the isolated world and keeps its refs and page id between injections', async () => {
  const first = await callAgent('extract');
  const second = await callAgent('extract');
  assert.equal(second.pageId, first.pageId);
  assert.deepEqual(
    second.elements.map((e) => e.ref),
    first.elements.map((e) => e.ref),
  );
  assert.equal(await page.evaluate(() => typeof globalThis.__luckyplansAgent), 'undefined');
});

test('it acts through the same path: type, click, notice, outline', async () => {
  const capture = await callAgent('extract');
  const email = capture.elements.find((e) => e.label === 'Email');
  const typed = await callAgent('act', {
    action: 'type',
    control: true,
    pageId: capture.pageId,
    ref: email.ref,
    value: 'ann@example.com',
    expect: 'Email',
  });
  assert.equal(typed.message, 'Typed 15 characters into “Email”');
  assert.equal(await page.$eval('input', (el) => el.value), 'ann@example.com');

  const clicked = await callAgent('act', {
    action: 'click',
    control: true,
    targetText: 'Continue',
  });
  assert.equal(clicked.message, 'Clicked “Continue”');
  assert.equal(
    await page.$eval('[data-luckyplans-notice]', (el) => el.textContent),
    'LuckyPlans · Clicked “Continue”',
  );
  assert.equal((await callAgent('extract')).highlightedRef, clicked.ref);

  const refused = await callAgent('act', { action: 'click', control: false, ref: clicked.ref });
  assert.match(refused.message, /Page control is off/);
});
