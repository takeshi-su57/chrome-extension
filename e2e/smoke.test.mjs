// Loads the production build into a real Chrome (Chrome for Testing) and
// checks every extension page renders without errors. No server needed.
//   npm run build && npm run test:e2e
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';

import puppeteer from 'puppeteer';

const extensionDir = resolve(import.meta.dirname, '../.output/chrome-mv3');
let browser;
let extensionId;

before(async () => {
  browser = await puppeteer.launch({
    headless: true,
    pipe: true,
    enableExtensions: [extensionDir],
    // Ubuntu 24 (and GitHub's runners) block Chrome's sandbox via AppArmor.
    // Safe here: the browser only loads our own build.
    args: ['--no-sandbox'],
  });
  const worker = await browser.waitForTarget((t) => t.type() === 'service_worker', {
    timeout: 15_000,
  });
  extensionId = new URL(worker.url()).host;
});

after(async () => {
  await browser?.close();
});

async function openPage(path) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !msg.text().startsWith('Failed to load resource')) {
      errors.push(msg.text());
    }
  });
  await page.goto(`chrome-extension://${extensionId}/${path}`);
  return { page, errors };
}

test('background service worker starts', () => {
  assert.match(extensionId, /^[a-p]{32}$/);
});

test('side panel says what it is, offers sign-in, and keeps the server a fold away', async () => {
  const { page, errors } = await openPage('sidepanel.html');
  await page.waitForSelector('#email', { timeout: 10_000 });
  assert.match(await page.evaluate(() => document.body.innerText), /What this is/);
  await page.click('[data-fold="details"] summary');
  const text = await page.evaluate(() => document.body.innerText);
  assert.match(text, /Server/i);
  assert.match(text, /Version \d+\.\d+\.\d+/);
  assert.deepEqual(errors, []);
});

test('options page renders the server URL field', async () => {
  const { page, errors } = await openPage('options.html');
  await page.waitForSelector('#server-url', { timeout: 10_000 });
  const value = await page.$eval('#server-url', (el) => el.value);
  assert.match(value, /^https?:\/\//);
  assert.deepEqual(errors, []);
});
