// Runs the built page agent (.output/chrome-mv3/page-agent.js, the file page
// sharing injects) in a real Chrome page: real layout, hit testing, editing
// and events. No extension and no server needed.
//   npm run build && npm run test:e2e
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';

import puppeteer from 'puppeteer';

const agentFile = resolve(import.meta.dirname, '../.output/chrome-mv3/page-agent.js');

const PAGE = `<!doctype html><html><body style="margin:0;font:16px sans-serif">
  <h1 id="title">Create your account</h1>
  <p>Total balance: <b id="balance">1,204.50 USD</b></p>
  <form id="signup" style="padding:20px">
    <label for="full">Name</label> <input id="full" name="full_name" value="Ann Secret">
    <label>Work email <input name="email" type="email" placeholder="you@company.com"></label>
    <label>Password <input name="pw" type="password"></label>
    <label>Born <input name="born" type="date"></label>
    <select name="plan" aria-label="Plan"><option value="free">Free</option><option value="pro">Pro plan</option></select>
    <label><input type="checkbox" name="terms"> I agree</label>
    <div id="notes" contenteditable="true" aria-label="Notes" style="min-height:24px;border:1px solid #ccc"></div>
    <input type="hidden" name="csrf" value="token-123">
    <button type="submit" id="go">Create account</button>
    <button type="button" id="off" disabled>Not yet</button>
  </form>
  <div style="height:3000px"></div>
  <button id="far" type="button">Far away</button>
  <div style="height:600px"></div>
  <script>
    window.heard = [];
    for (const type of ['input', 'change', 'click', 'submit', 'keydown']) {
      document.addEventListener(type, (e) => {
        if (type === 'submit') e.preventDefault();
        window.heard.push(type + ':' + (e.target.name || e.target.id || e.target.tagName));
      }, true);
    }
  </script>
</body></html>`;

let browser;
let page;

before(async () => {
  browser = await puppeteer.launch({ headless: true, pipe: true, args: ['--no-sandbox'] });
});

after(async () => {
  await browser?.close();
});

beforeEach(async () => {
  await page?.close();
  page = await browser.newPage();
  await page.setViewport({ width: 1000, height: 700 });
  await page.setContent(PAGE);
  await page.addScriptTag({ path: agentFile });
});

const extract = () => page.evaluate(() => globalThis.__luckyplansAgent.extract());
const act = (request) =>
  page.evaluate((r) => globalThis.__luckyplansAgent.act(r), { control: true, ...request });
const named = (capture, name) => capture.elements.find((e) => e.name === name || e.label === name);
const heard = () => page.evaluate(() => window.heard);

test('lists the page with real positions, no values, a page id and the scroll', async () => {
  const capture = await extract();
  assert.deepEqual(
    capture.elements.map((e) => [e.kind, e.label]),
    [
      ['form', null],
      ['input', 'Name'],
      ['input', 'Work email'],
      ['input', 'Password'],
      ['input', 'Born'],
      ['select', 'Plan'],
      ['input', 'I agree'],
      ['textarea', 'Notes'],
      ['button', 'Create account'],
      ['button', 'Not yet'],
      ['button', 'Far away'],
    ],
  );
  const name = named(capture, 'full_name');
  assert.ok(name.visible && name.width > 50 && name.y < 700);
  assert.equal(named(capture, 'off').disabled, true);
  assert.ok(named(capture, 'far').y > 3000);
  assert.doesNotMatch(JSON.stringify(capture.elements), /Ann Secret|token-123|csrf/);
  assert.match(capture.pageId, /^[0-9a-f]{12}$/);
  assert.equal(capture.scrollY, 0);
});

test('outlines anything: by text, by a point of the screenshot, by ref', async () => {
  const byText = await act({ action: 'highlight', targetText: '1,204.50 USD' });
  assert.deepEqual([byText.ok, byText.message], [true, 'Outlined “1,204.50 USD”']);
  const style = await page.$eval('#balance', (el) => {
    const s = getComputedStyle(el);
    return `${s.outlineColor} ${s.outlineStyle} ${s.outlineWidth}`;
  });
  assert.equal(style, 'rgb(217, 119, 87) solid 3px');
  const capture = await extract();
  assert.equal(capture.highlightedRef, byText.ref);
  assert.equal(named(capture, '1,204.50 USD').kind, 'other');

  // A point inside the heading, as an admin clicking the screenshot would send it.
  const box = await page.$eval('#title', (el) => el.getBoundingClientRect().toJSON());
  const byPoint = await act({
    action: 'highlight',
    x: box.x + 20,
    y: box.y + 10,
    pageId: capture.pageId,
    scrollX: 0,
    scrollY: 0,
  });
  assert.equal(byPoint.message, 'Outlined “Create your account”');
  assert.equal(await page.$$eval('[data-luckyplans-highlight]', (l) => l.length), 1);
  assert.equal(await page.$eval('#balance', (el) => el.style.outline), '');

  // Below the fold: it scrolls there.
  const far = await act({ action: 'highlight', ref: named(capture, 'far').ref });
  assert.equal(far.ok, true);
  const after = await extract();
  assert.ok(after.scrollY > 1000);
  assert.ok(named(after, 'far').y > 0 && named(after, 'far').y < 700);
  // The old point no longer means the same place.
  const stale = await act({ action: 'highlight', x: box.x + 20, y: box.y + 10, scrollY: 0 });
  assert.match(stale.message, /scrolled since/);
});

test('clicks like a person: a button, a checkbox, an element below the fold', async () => {
  const capture = await extract();
  const go = await act({
    action: 'click',
    ref: named(capture, 'go').ref,
    expect: 'Create account',
  });
  assert.equal(go.message, 'Clicked “Create account”');
  assert.deepEqual(await heard(), ['click:go', 'submit:signup']);
  assert.equal(
    await page.$eval('[data-luckyplans-notice]', (el) => el.textContent),
    'LuckyPlans · Clicked “Create account”',
  );

  assert.equal((await act({ action: 'click', ref: named(capture, 'terms').ref })).ok, true);
  assert.equal(await page.$eval('input[name="terms"]', (el) => el.checked), true);

  assert.equal((await act({ action: 'click', targetText: 'Far away' })).ok, true);
  assert.ok((await heard()).includes('click:far'));
});

test('refuses what a person could not or should not click', async () => {
  const capture = await extract();
  const go = named(capture, 'go').ref;
  assert.match(
    (await act({ action: 'click', ref: named(capture, 'off').ref })).message,
    /is disabled/,
  );
  assert.match(
    (await act({ action: 'click', ref: go, control: false })).message,
    /Page control is off/,
  );
  assert.match(
    (await act({ action: 'click', ref: go, pageId: 'another-page' })).message,
    /reloaded/,
  );

  // A dialog on top of the page: the click would not reach the button.
  await page.evaluate(() => {
    const cover = document.createElement('div');
    cover.id = 'cover';
    cover.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.5);z-index:10';
    document.body.append(cover);
  });
  assert.match((await act({ action: 'click', ref: go })).message, /Something else covers/);
  await page.$eval('#cover', (el) => el.remove());

  // The same button now says something else.
  await page.$eval('#go', (el) => (el.textContent = 'Confirm payment'));
  assert.match(
    (await act({ action: 'click', ref: go, expect: 'Create account' })).message,
    /now reads “Confirm payment”/,
  );
  assert.deepEqual(await heard(), []);
});

test('types through the editor, so the page hears it; clears; fills a date', async () => {
  const capture = await extract();
  const email = named(capture, 'email').ref;
  const typed = await act({ action: 'type', ref: email, value: 'ann@example.com' });
  assert.equal(typed.message, 'Typed 15 characters into “Work email”');
  assert.equal(await page.$eval('input[name="email"]', (el) => el.value), 'ann@example.com');
  assert.deepEqual(await heard(), ['input:email', 'change:email']);
  assert.doesNotMatch(await page.$eval('[data-luckyplans-notice]', (el) => el.textContent), /ann@/);

  // It replaces what was there.
  await act({ action: 'type', ref: named(capture, 'full_name').ref, value: 'Bea' });
  assert.equal(await page.$eval('#full', (el) => el.value), 'Bea');
  assert.equal(
    (await act({ action: 'type', ref: email, value: '' })).message,
    'Cleared “Work email”',
  );
  assert.equal(await page.$eval('input[name="email"]', (el) => el.value), '');

  assert.equal(
    (await act({ action: 'type', ref: named(capture, 'born').ref, value: '1990-04-12' })).ok,
    true,
  );
  assert.equal(await page.$eval('input[name="born"]', (el) => el.value), '1990-04-12');
  assert.match(
    (await act({ action: 'type', ref: named(capture, 'born').ref, value: 'not a date' })).message,
    /did not take that text/,
  );

  assert.equal(
    (await act({ action: 'type', ref: named(capture, 'Notes').ref, value: 'Call back Monday' })).ok,
    true,
  );
  assert.equal(await page.$eval('#notes', (el) => el.textContent), 'Call back Monday');
});

test('never types a secret, or into a secret field', async () => {
  const capture = await extract();
  assert.match(
    (await act({ action: 'type', ref: named(capture, 'pw').ref, value: 'hunter2' })).message,
    /Passwords are never typed/,
  );
  assert.equal(await page.$eval('input[name="pw"]', (el) => el.value), '');
  const phrase = 'abandon ability able about above absent absorb abstract absurd abuse access act';
  assert.match(
    (await act({ action: 'type', ref: named(capture, 'full_name').ref, value: phrase })).message,
    /recovery phrase/,
  );
  assert.equal(await page.$eval('#full', (el) => el.value), 'Ann Secret');
});

test('selects an option, presses Enter to submit, scrolls', async () => {
  const capture = await extract();
  const plan = named(capture, 'plan').ref;
  assert.equal(
    (await act({ action: 'select', ref: plan, value: 'Pro plan' })).message,
    'Selected “Pro plan” in “Plan”',
  );
  assert.equal(await page.$eval('select', (el) => el.value), 'pro');
  assert.match(
    (await act({ action: 'select', ref: plan, value: 'Gold' })).message,
    /It has: “Free”, “Pro plan”/,
  );

  const pressed = await act({ action: 'press', ref: named(capture, 'email').ref, value: 'Enter' });
  assert.equal(pressed.message, 'Pressed Enter on “Work email”');
  assert.ok((await heard()).includes('submit:signup'));
  assert.match((await act({ action: 'press', ref: plan, value: 'F5' })).message, /Only these keys/);

  assert.equal(
    (await act({ action: 'scroll', control: false, value: 'down' })).message,
    'Scrolled down',
  );
  assert.ok((await extract()).scrollY > 400);
  assert.equal(
    (await act({ action: 'scroll', control: false, value: 'top' })).message,
    'Scrolled top',
  );
  assert.equal(
    (await act({ action: 'scroll', control: false, value: 'up' })).message,
    'Already at the top',
  );
});

test('a reloaded page is another page: its refs and page id mean nothing there', async () => {
  const before = await extract();
  const go = named(before, 'go').ref;
  await page.goto('about:blank');
  await page.setContent(PAGE);
  await page.addScriptTag({ path: agentFile });
  const afterReload = await extract();
  assert.notEqual(afterReload.pageId, before.pageId);
  // The same ref exists again (it names another element now): the page id is what stops it.
  assert.match(
    (await act({ action: 'click', ref: go, pageId: before.pageId })).message,
    /reloaded/,
  );
  assert.deepEqual(await heard(), []);
});

test('shown as it happens: a drawn cursor travels there, text is typed key by key, the page glides', async () => {
  const capture = await extract();
  const paced = (request) =>
    page.evaluate(
      async (r) => {
        const started = performance.now();
        const seen = [];
        // Where the cursor is, while it travels.
        const watch = setInterval(() => {
          const cursor = document.querySelector('[data-luckyplans-cursor]');
          if (cursor) seen.push(getComputedStyle(cursor).transform);
        }, 30);
        const result = await globalThis.__luckyplansAgent.actPaced(r);
        clearInterval(watch);
        const cursor = document.querySelector('[data-luckyplans-cursor]');
        return {
          result,
          ms: performance.now() - started,
          places: new Set(seen).size,
          caption: cursor?.textContent ?? null,
          // What a click at the cursor would reach: the page, never the cursor.
          under: (() => {
            const at = /translate\(([\d.-]+)px, ([\d.-]+)px\)/.exec(cursor?.style.transform ?? '');
            const top = at ? document.elementFromPoint(Number(at[1]), Number(at[2])) : null;
            return top?.name || top?.id || top?.tagName || null;
          })(),
        };
      },
      { control: true, ...request },
    );

  const typed = await paced({
    action: 'type',
    ref: named(capture, 'email').ref,
    value: 'ann@example.com',
  });
  assert.equal(typed.result.message, 'Typed 15 characters into “Work email”');
  assert.equal(await page.$eval('[name=email]', (el) => el.value), 'ann@example.com');
  assert.equal(typed.caption, 'LuckyPlans · Typing into “Work email”');
  assert.equal(typed.under, 'email');
  // The cursor was seen in several places on its way, and it all took a person's time.
  assert.ok(typed.places >= 5, `cursor seen in ${String(typed.places)} places`);
  assert.ok(typed.ms > 1_000, `took ${String(Math.round(typed.ms))} ms`);
  const inputs = (await heard()).filter((entry) => entry === 'input:email').length;
  assert.equal(inputs, 15);
  assert.equal((await heard()).filter((entry) => entry === 'change:email').length, 1);

  // An element far below: the page glides to it before the cursor goes there.
  const far = await paced({ action: 'click', targetText: 'Far away' });
  assert.equal(far.result.ok, true, far.result.message);
  assert.equal(far.under, 'far');
  assert.ok(await page.evaluate(() => scrollY > 2_000));
  assert.equal((await heard()).filter((entry) => entry === 'click:far').length, 1);

  // A secret is refused before anything is shown going to it.
  await page.evaluate(() => document.querySelector('[data-luckyplans-cursor]')?.remove());
  const secret = await paced({ action: 'type', ref: named(capture, 'pw').ref, value: 'hunter2' });
  assert.equal(secret.result.ok, false);
  assert.equal(secret.caption, null);
  assert.equal(await page.$eval('[name=pw]', (el) => el.value), '');
});

test('highlights exact characters as the page’s own selection, painted while the page has no focus', async () => {
  const replay = (request) =>
    page.evaluate((r) => globalThis.__luckyplansAgent.replay(r), {
      kind: 'highlight',
      control: true,
      target: null,
      ...request,
    });
  const result = await replay({ value: 'Create your … balance: 1,204.5' });
  assert.equal(result.state, 'done', result.message);
  const shown = await page.evaluate(() => ({
    selected: getSelection().toString().replace(/\s+/g, ' '),
    painted: CSS.highlights.has('luckyplans-selection'),
    style: getComputedStyle(document.getElementById('title')).color,
  }));
  assert.equal(shown.selected, 'Create your account Total balance: 1,204.5');
  assert.equal(shown.painted, true);

  // Text far below is scrolled to.
  assert.equal((await replay({ value: 'Far away' })).state, 'done');
  assert.ok(await page.evaluate(() => scrollY > 2_000));

  // The person selecting something else takes the paint away.
  await page.evaluate(() => {
    const range = document.createRange();
    range.selectNodeContents(document.getElementById('balance'));
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  });
  await page.evaluate(() => new Promise((done) => setTimeout(done, 50)));
  assert.equal(await page.evaluate(() => CSS.highlights.has('luckyplans-selection')), false);

  const missing = await replay({ value: 'Not on this page' });
  assert.equal(missing.state, 'waiting');
});

test('a step inside a panel that scrolls by itself scrolls the panel, and the cursor lands on it', async () => {
  await page.setContent(`<!doctype html><body style="margin:0;font:16px sans-serif">
    <aside id="drawer" style="position:fixed;right:0;top:0;width:420px;height:400px;overflow:auto;border:1px solid #ccc">
      <h2>Job details</h2>
      <div style="height:1500px">Long description</div>
      <p id="deep">Fixing Errors and Expanding Features deep in the drawer</p>
      <button type="button" id="apply" onclick="this.textContent='Clicked'">Save job</button>
    </aside>
  </body>`);
  await page.addScriptTag({ path: agentFile });
  const under = () =>
    page.evaluate(() => {
      const cursor = document.querySelector('[data-luckyplans-cursor]');
      const at = /translate\(([\d.-]+)px, ([\d.-]+)px\)/.exec(cursor?.style.transform ?? '');
      const top = at ? document.elementFromPoint(Number(at[1]), Number(at[2])) : null;
      return top?.id || top?.tagName || null;
    });
  const step = (request) =>
    page.evaluate((r) => globalThis.__luckyplansAgent.replayPaced(r), {
      control: true,
      target: null,
      ...request,
    });

  // On screen as far as the window goes, but out of sight in the drawer.
  const clicked = await step({ kind: 'click', target: { kind: 'button', label: 'Save job' } });
  assert.equal(clicked.state, 'done', clicked.message);
  assert.ok(await page.$eval('#drawer', (el) => el.scrollTop > 1_000));
  assert.equal(await under(), 'apply');

  // Back to the top, then text deep in the drawer: the drawer scrolls to it too.
  await page.$eval('#drawer', (el) => (el.scrollTop = 0));
  const marked = await step({ kind: 'highlight', value: 'Fixing Errors … the drawer' });
  assert.equal(marked.state, 'done', marked.message);
  assert.ok(await page.$eval('#drawer', (el) => el.scrollTop > 1_000));
  assert.equal(await under(), 'deep');

  // Pointing at something (the analyst's "show") needs no control, and goes there too.
  await page.$eval('#drawer', (el) => (el.scrollTop = 0));
  const capture = await extract();
  const save = capture.elements.find((e) => e.label === 'Clicked' || e.label === 'Save job');
  const shown = await page.evaluate((r) => globalThis.__luckyplansAgent.actPaced(r), {
    action: 'highlight',
    ref: save.ref,
    control: false,
  });
  assert.equal(shown.ok, true, shown.message);
  assert.ok(await page.$eval('#drawer', (el) => el.scrollTop > 1_000));
  assert.equal(await under(), 'apply');
});
