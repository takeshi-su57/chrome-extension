// Runs the two in-page functions (src/lib/page-dom.ts) in a real Chrome page
// the way page sharing does: Chrome gets only each function's source, so this
// also proves they are self-contained. No extension and no server needed.
//   npm run test:e2e
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { after, before, test } from 'node:test';

import puppeteer from 'puppeteer';
import ts from 'typescript';

const PAGE = `<!doctype html><html><body style="margin:0">
  <form id="signup" style="padding:20px">
    <h2>Create your account</h2>
    <label for="full">Name</label> <input id="full" name="full_name" value="Ann Secret">
    <label>Work email <input name="email" type="email" placeholder="you@company.com"></label>
    <input type="hidden" name="csrf" value="token-123">
    <button type="submit">Create account</button>
  </form>
  <div style="height:3000px"></div>
  <form><input name="newsletter" aria-label="Newsletter email" style="outline:1px dotted red"></form>
  <button style="display:none">Invisible</button>
</body></html>`;

let browser;
let page;
let fns;

before(async () => {
  const source = await readFile(resolve(import.meta.dirname, '../src/lib/page-dom.ts'), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  });
  fns = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`);
  browser = await puppeteer.launch({ headless: true, pipe: true, args: ['--no-sandbox'] });
  page = await browser.newPage();
  await page.setViewport({ width: 1000, height: 700 });
  await page.setContent(PAGE);
});

after(async () => {
  await browser?.close();
});

// Like scripting.executeScript({ func, args }): only the function's text crosses over.
const run = (fn, ...args) => page.evaluate(`(${fn.toString()})(...${JSON.stringify(args)})`);
const extract = () => run(fns.extractPage, 400, 120);

test('lists the page’s forms and fields with real positions, and no values', async () => {
  const { elements, text, viewportWidth, highlightedRef } = await extract();
  assert.deepEqual(
    elements.map((e) => [e.kind, e.label, e.name]),
    [
      ['form', 'Create your account', 'signup'],
      ['input', 'Name', 'full_name'],
      ['input', 'Work email', 'email'],
      ['button', 'Create account', null],
      ['form', null, null],
      ['input', 'Newsletter email', 'newsletter'],
      ['button', 'Invisible', null],
    ],
  );
  const name = elements[1];
  assert.equal(name.formRef, elements[0].ref);
  assert.ok(name.visible && name.width > 50 && name.height > 10 && name.y < 700);
  assert.equal(elements[6].visible, false);
  assert.ok(elements[5].y > 3000, 'the newsletter field is below the fold');
  assert.doesNotMatch(JSON.stringify(elements), /Ann Secret|token-123|csrf/);
  assert.match(text, /Create your account/);
  assert.equal(viewportWidth, 1000);
  assert.equal(highlightedRef, null);
});

test('outlines an element below the fold, scrolls to it and reports it', async () => {
  const before = await extract();
  const target = before.elements.find((e) => e.name === 'newsletter');
  assert.deepEqual(await run(fns.highlightElement, target.ref), { ok: true, message: null });
  const after = await extract();
  const now = after.elements.find((e) => e.ref === target.ref);
  assert.equal(after.highlightedRef, target.ref);
  assert.ok(now.y > 0 && now.y < 700, `scrolled into view (y=${now.y})`);
  const style = await page.$eval('input[name="newsletter"]', (el) => {
    const s = getComputedStyle(el);
    return `${s.outlineColor} ${s.outlineStyle} ${s.outlineWidth}`;
  });
  assert.equal(style, 'rgb(245, 158, 11) solid 3px');
});

test('moves the outline, restores the page’s own style and clears', async () => {
  const { elements } = await extract();
  const name = elements.find((e) => e.name === 'full_name');
  assert.equal((await run(fns.highlightElement, name.ref)).ok, true);
  const restored = await page.$eval('input[name="newsletter"]', (el) => el.style.outline);
  assert.match(restored, /dotted/);
  assert.equal(await page.$$eval('[data-luckyplans-highlight]', (l) => l.length), 1);
  assert.equal((await extract()).highlightedRef, name.ref);
  assert.equal((await run(fns.highlightElement, null)).ok, true);
  assert.equal(await page.$$eval('[data-luckyplans-highlight]', (l) => l.length), 0);
  assert.equal(await page.$eval('#full', (el) => el.style.outline), '');
});

test('refuses unknown refs, hidden elements and elements that left the page', async () => {
  const { elements } = await extract();
  assert.equal((await run(fns.highlightElement, 'e999')).ok, false);
  assert.match((await run(fns.highlightElement, elements[6].ref)).message, /hidden/);
  const email = elements.find((e) => e.name === 'email');
  await page.$eval('input[name="email"]', (el) => el.remove());
  assert.match((await run(fns.highlightElement, email.ref)).message, /no longer on the page/);
});

test('a reloaded page starts over: old refs mean nothing', async () => {
  const { elements } = await extract();
  const ref = elements.find((e) => e.name === 'full_name').ref;
  await page.goto('about:blank');
  await page.setContent(PAGE);
  assert.equal((await run(fns.highlightElement, ref)).ok, false);
});
