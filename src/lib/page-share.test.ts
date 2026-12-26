import { describe, expect, it } from 'vitest';

import type { BrowserSnapshotInput } from './api';
import {
  heldAfterRefusal,
  isSignInRefusal,
  PAGE_SHARE,
  withoutQuery,
  buildPublish,
  chooseSharedTab,
  cleanPageText,
  dataUrlBytes,
  fingerprint,
  isLuckyPlansApp,
  pickSharedTab,
  restrictedReason,
  ActionBudget,
  actionRequest,
  forServer,
  isControlCommand,
  isFreshCommand,
  SeenCommands,
  stopPublish,
  toTabInputs,
  type TabLike,
  findTab,
} from './page-share';

const tab = (over: Partial<TabLike>): TabLike => ({
  id: 1,
  windowId: 10,
  title: 'T',
  url: 'https://example.com/',
  active: false,
  ...over,
});

describe('restrictedReason', () => {
  it('allows normal web pages', () => {
    expect(restrictedReason('https://example.com/a?b')).toBeNull();
    expect(restrictedReason('http://localhost:3000/')).toBeNull();
  });

  it.each([
    'chrome://settings',
    'chrome-extension://abc/page.html',
    'about:blank',
    'view-source:https://example.com',
    'data:text/html,hi',
    'devtools://devtools/bundled/inspector.html',
  ])('refuses %s', (url) => {
    expect(restrictedReason(url)).toMatch(/does not let extensions/);
  });

  it('refuses the Chrome Web Store, old and new', () => {
    expect(restrictedReason('https://chromewebstore.google.com/detail/x')).toMatch(/Web Store/);
    expect(restrictedReason('https://chrome.google.com/webstore/detail/x')).toMatch(/Web Store/);
    expect(restrictedReason('https://chrome.google.com/other')).toBeNull();
  });

  it('refuses local files and hidden or bad addresses', () => {
    expect(restrictedReason('file:///home/a.html')).toBe('Local files are not shared');
    expect(restrictedReason(undefined)).toMatch(/does not let extensions/);
    expect(restrictedReason('not a url')).toMatch(/no readable address/);
  });
});

describe('toTabInputs', () => {
  it('drops tabs without an id, keeps web favicons only and cuts long fields', () => {
    const out = toTabInputs([
      tab({ id: undefined }),
      tab({ id: 2, favIconUrl: 'https://example.com/f.ico', title: 'x'.repeat(600) }),
      tab({ id: 3, favIconUrl: 'chrome://favicon/x', url: undefined, pendingUrl: 'https://p/' }),
    ]);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({
      tabId: 2,
      windowId: 10,
      favIconUrl: 'https://example.com/f.ico',
    });
    expect(out[0]?.title).toHaveLength(500);
    expect(out[1]).toMatchObject({ tabId: 3, url: 'https://p/', favIconUrl: null });
  });
});

describe('pickSharedTab', () => {
  const tabs = [
    tab({ id: 1, windowId: 10, active: true }),
    tab({ id: 2, windowId: 20, active: false }),
    tab({ id: 3, windowId: 20, active: true }),
  ];

  it('picks the active tab of the focused window', () => {
    expect(pickSharedTab(tabs, 20)?.id).toBe(3);
    expect(pickSharedTab(tabs, 10)?.id).toBe(1);
  });

  it('falls back to any active tab, or null', () => {
    expect(pickSharedTab(tabs, undefined)?.id).toBe(1);
    expect(pickSharedTab([tab({ active: false })], 10)).toBeNull();
  });
});

describe('cleanPageText', () => {
  it('collapses spaces and blank lines', () => {
    expect(cleanPageText('  a   b\t c \r\n\r\n\n\n  d  \n')).toEqual({
      text: 'a b c\n\nd',
      truncated: false,
    });
  });

  it('cuts at the limit', () => {
    expect(cleanPageText('abcdef', 4)).toEqual({ text: 'abcd', truncated: true });
  });
});

describe('dataUrlBytes', () => {
  it('counts decoded bytes', () => {
    expect(dataUrlBytes(`data:image/jpeg;base64,${btoa('hello')}`)).toBe(5);
    expect(dataUrlBytes(`data:image/jpeg;base64,${btoa('hell')}`)).toBe(4);
    expect(dataUrlBytes(`data:image/jpeg;base64,${btoa('hel')}`)).toBe(3);
  });
});

describe('fingerprint', () => {
  it('is stable and separates parts', () => {
    expect(fingerprint('a', 'b')).toBe(fingerprint('a', 'b'));
    expect(fingerprint('ab', 'c')).not.toBe(fingerprint('a', 'bc'));
  });
});

describe('buildPublish', () => {
  const snapshot: BrowserSnapshotInput = {
    tabId: 3,
    url: 'https://example.com/',
    title: 'Example',
    screenshot: 'data:image/jpeg;base64,AAAA',
    text: 'hello',
    textTruncated: false,
    viewportWidth: 1200,
    viewportHeight: 800,
  };
  const base = { version: '0.3.1', tabs: [], shared: { tabId: 3 }, problem: null };

  it('sends the snapshot the first time and omits it while unchanged', () => {
    const first = buildPublish({ ...base, snapshot, lastSent: null });
    expect(first.input).toEqual({
      controlAllowed: false,
      sharing: true,
      extensionVersion: '0.3.1',
      sharedTabId: 3,
      problem: null,
      tabs: [],
      snapshot,
    });
    const second = buildPublish({ ...base, snapshot, lastSent: first.sent });
    expect(second.input.snapshot).toBeUndefined();
    expect(second.sent).toBe(first.sent);
    const changed = buildPublish({
      ...base,
      snapshot: { ...snapshot, text: 'new' },
      lastSent: first.sent,
    });
    expect(changed.input.snapshot?.text).toBe('new');
  });

  it('sends the problem and no snapshot for restricted pages', () => {
    const out = buildPublish({ ...base, problem: 'nope', snapshot: null, lastSent: 'x' });
    expect(out.input).not.toHaveProperty('snapshot');
    expect(out.input.problem).toBe('nope');
    expect(out.sent).toBe('x');
  });

  it('stop message names the browser that stopped', () => {
    expect(stopPublish('0.3.1', { browserId: 'b1b1b1b1', browserLabel: 'Home' })).toMatchObject({
      browserId: 'b1b1b1b1',
      browserLabel: 'Home',
      sharing: false,
    });
  });

  it('stop message clears everything', () => {
    expect(stopPublish('0.3.1')).toEqual({
      sharing: false,
      extensionVersion: '0.3.1',
      sharedTabId: null,
      problem: null,
      tabs: [],
    });
  });
});

describe('isLuckyPlansApp', () => {
  it('knows the web app on luckyplans.xyz and the zone of a local build', () => {
    expect(isLuckyPlansApp(tab({ url: 'https://app.luckyplans.xyz/extension' }))).toBe(true);
    expect(isLuckyPlansApp(tab({ url: 'https://luckyplans.xyz/' }))).toBe(true);
    expect(
      isLuckyPlansApp(tab({ url: 'http://localhost:3105/extension', title: 'LuckyPlans' })),
    ).toBe(true);
    expect(
      isLuckyPlansApp(tab({ url: 'http://localhost:3105/extension', title: 'Other app' })),
    ).toBe(false);
    expect(isLuckyPlansApp(tab({ url: 'https://notluckyplans.xyz/' }))).toBe(false);
    expect(isLuckyPlansApp(tab({ url: '' }))).toBe(false);
  });
});

describe('chooseSharedTab', () => {
  const app = tab({
    id: 9,
    windowId: 10,
    url: 'https://app.luckyplans.xyz/extension',
    active: true,
  });
  const page = tab({ id: 1, windowId: 10, url: 'https://example.com/', active: false });
  const other = tab({ id: 2, windowId: 20, url: 'https://other.example/', active: true });

  it('follows the tab the person switches to', () => {
    const { shared, follow, visible } = chooseSharedTab(
      [{ ...page, active: true }, other],
      10,
      null,
    );
    expect([shared?.id, follow, visible]).toEqual([1, 1, true]);
  });

  it('keeps sharing the previous tab when the person goes to LuckyPlans, without capturing a hidden tab', () => {
    const { shared, follow, visible } = chooseSharedTab([app, page, other], 10, 1);
    expect([shared?.id, follow, visible]).toEqual([1, 1, false]);
  });

  it('a tab kept in another window stays visible, so it is still captured', () => {
    const { shared, visible } = chooseSharedTab([app, page, other], 10, 2);
    expect([shared?.id, visible]).toEqual([2, true]);
  });

  it('shares nothing when only LuckyPlans was ever focused, and forgets a closed tab', () => {
    expect(chooseSharedTab([app], 10, null)).toEqual({
      shared: null,
      follow: null,
      visible: false,
    });
    expect(chooseSharedTab([app], 10, 1)).toEqual({ shared: null, follow: null, visible: false });
  });

  it('shares LuckyPlans itself when the web app asked for it by name', () => {
    expect(chooseSharedTab([app], 10, 9).shared?.id).toBe(9);
  });
});

describe('page elements in a publish', () => {
  const element = {
    ref: 'e1',
    kind: 'input',
    x: 1,
    y: 2,
    width: 3,
    height: 4,
    visible: true,
  };
  const snapshot: BrowserSnapshotInput = {
    tabId: 1,
    url: 'https://example.com/',
    title: 'T',
    screenshot: 'data:image/jpeg;base64,AAAA',
    text: 'hello',
    textTruncated: false,
    viewportWidth: 800,
    viewportHeight: 600,
    elements: [element],
    elementsTruncated: false,
    highlightedRef: null,
  };
  const publish = (snap: BrowserSnapshotInput, lastSent: string | null) =>
    buildPublish({
      version: '1.0.0',
      tabs: [],
      shared: { tabId: 1 },
      problem: null,
      snapshot: snap,
      lastSent,
    });

  it('sends the capture again when an element moved or the outline changed', () => {
    const first = publish(snapshot, null);
    expect(first.input.snapshot?.elements).toHaveLength(1);
    expect(publish(snapshot, first.sent).input.snapshot).toBeUndefined();
    const moved = { ...snapshot, elements: [{ ...element, y: 50 }] };
    expect(publish(moved, first.sent).input.snapshot).toBeDefined();
    const outlined = { ...snapshot, highlightedRef: 'e1' };
    expect(publish(outlined, first.sent).input.snapshot).toBeDefined();
  });

  it('gives an older server only the fields it knows', () => {
    const full = publish(
      {
        ...snapshot,
        pageId: 'p1',
        scrollX: 0,
        scrollY: 40,
        elements: [
          { ...element, disabled: false },
          { ...element, ref: 'e2', kind: 'other' },
        ],
      },
      null,
    ).input;
    full.controlAllowed = true;
    full.browserId = 'b1b1b1b1';
    full.browserLabel = 'Work laptop';
    expect(forServer(full, 'browsers')).toBe(full);
    // A server that keeps one share per person: no browser id.
    const control = forServer(full, 'control');
    expect(control).not.toHaveProperty('browserId');
    expect(control).not.toHaveProperty('browserLabel');
    expect(control).toEqual({ ...full, browserId: undefined, browserLabel: undefined });
    // A server with page elements but no page control (extension 0.5's server).
    const mid = forServer(full, 'elements');
    expect(mid.controlAllowed).toBeUndefined();
    expect(mid.snapshot).not.toHaveProperty('pageId');
    expect(mid.snapshot).not.toHaveProperty('scrollY');
    expect(mid.snapshot?.elements).toEqual([element]);
    // A server before page elements.
    expect(forServer(full, 'legacy')).not.toHaveProperty('browserId');
    expect(forServer(full, 'legacy').snapshot).toEqual({
      tabId: 1,
      url: 'https://example.com/',
      title: 'T',
      screenshot: 'data:image/jpeg;base64,AAAA',
      text: 'hello',
      textTruncated: false,
      viewportWidth: 800,
      viewportHeight: 600,
    });
    expect(forServer(stopPublish('1.0.0'), 'legacy')).toEqual(stopPublish('1.0.0'));
  });

  it('sends the capture again when the page scrolled or reloaded', () => {
    const first = publish({ ...snapshot, pageId: 'p1', scrollY: 0 }, null);
    expect(
      publish({ ...snapshot, pageId: 'p1', scrollY: 300 }, first.sent).input.snapshot,
    ).toBeDefined();
    expect(
      publish({ ...snapshot, pageId: 'p2', scrollY: 0 }, first.sent).input.snapshot,
    ).toBeDefined();
  });
});

describe('SeenCommands', () => {
  it('lets each command id through once; a command without an id always runs', () => {
    const seen = new SeenCommands(2);
    expect(seen.first('a')).toBe(true);
    expect(seen.first('a')).toBe(false);
    expect(seen.first(null)).toBe(true);
    expect(seen.first(undefined)).toBe(true);
    expect(seen.first('b')).toBe(true);
    expect(seen.first('c')).toBe(true); // 'a' falls out of the window
    expect(seen.first('b')).toBe(false);
  });
});

describe('page control commands', () => {
  it('remembers command ids across a worker restart', () => {
    const before = new SeenCommands();
    expect(before.first('a')).toBe(true);
    const after = new SeenCommands();
    after.remember(before.list());
    expect(after.first('a')).toBe(false);
    expect(after.first('b')).toBe(true);
  });

  it('knows which commands change the page', () => {
    expect(['click', 'type', 'select', 'press'].every(isControlCommand)).toBe(true);
    expect(
      ['highlight', 'clear-highlight', 'scroll', 'share-tab', 'pause'].some(isControlCommand),
    ).toBe(false);
  });

  it('does not run a command made more than a minute ago', () => {
    const now = Date.parse('2026-12-12T10:00:00Z');
    expect(isFreshCommand({ issuedAt: '2026-12-12T09:59:30Z' }, now)).toBe(true);
    expect(isFreshCommand({ issuedAt: '2026-12-12T09:58:00Z' }, now)).toBe(false);
  });

  it('allows a limited number of actions a minute', () => {
    const budget = new ActionBudget(2, 60_000);
    expect(budget.take(0)).toBe(true);
    expect(budget.take(1_000)).toBe(true);
    expect(budget.take(2_000)).toBe(false);
    expect(budget.take(61_000)).toBe(true);
  });

  it('asks the page agent for exactly what the command names', () => {
    const request = actionRequest(
      {
        id: 'c1',
        type: 'type',
        tabId: null,
        ref: 'e3',
        value: 'ann@example.com',
        pageId: 'p1',
        expect: 'Email',
        issuedAt: 'now',
      },
      true,
    );
    expect(request).toEqual({
      action: 'type',
      control: true,
      pageId: 'p1',
      ref: 'e3',
      x: null,
      y: null,
      targetText: null,
      scrollX: null,
      scrollY: null,
      value: 'ann@example.com',
      expect: 'Email',
    });
  });
});

describe('findTab', () => {
  const tab = (id: number, url: string, more: object = {}) => ({
    id,
    windowId: 1,
    url,
    title: '',
    active: false,
    ...more,
  });
  const tabs = [
    tab(1, 'https://luckyplans.xyz/extension/agents', { title: 'upwork agent', active: true }),
    tab(2, 'chrome://settings', { title: 'upwork' }),
    tab(3, 'https://www.upwork.com/nx/find-work/', { title: 'Find work' }),
    tab(4, 'https://www.upwork.com/ab/proposals', {
      title: 'Proposals',
      windowId: 2,
      active: true,
    }),
    tab(5, 'https://mail.example.com/', { title: 'Upwork invite - Mail' }),
  ];

  it('finds an ordinary web page by its address or title, never LuckyPlans itself', () => {
    expect(findTab(tabs, 'nx/find-work', null, 1)?.id).toBe(3);
    expect(findTab(tabs, 'INVITE', null, 1)?.id).toBe(5);
    expect(findTab(tabs, 'agents', null, 1)).toBeNull();
    expect(findTab(tabs, 'settings', null, 1)).toBeNull();
    expect(findTab(tabs, '  ', null, 1)).toBeNull();
  });

  it('keeps the shared tab when it matches, else takes the one in view', () => {
    expect(findTab(tabs, 'upwork.com', 3, 1)?.id).toBe(3);
    expect(findTab(tabs, 'upwork.com', null, 2)?.id).toBe(4);
    expect(findTab(tabs, 'upwork.com', null, 1)?.id).toBe(4);
  });
});

describe('other tabs’ addresses', () => {
  const tab = (id: number, url: string) => ({ id, windowId: 1, title: 't', url, active: id === 1 });
  it('go without query and fragment; only the shared tab’s goes whole', () => {
    const tabs = [
      tab(1, 'https://a.example/search?q=shoes#top'),
      tab(2, 'https://mail.example/reset?token=abc123'),
      tab(3, 'https://b.example/cb#access_token=xyz'),
    ];
    expect(toTabInputs(tabs, 1).map((t) => t.url)).toEqual([
      'https://a.example/search?q=shoes#top',
      'https://mail.example/reset',
      'https://b.example/cb',
    ]);
    // Nothing shared: none goes whole.
    expect(toTabInputs(tabs).map((t) => t.url)).toEqual([
      'https://a.example/search',
      'https://mail.example/reset',
      'https://b.example/cb',
    ]);
    expect(withoutQuery('https://a.example/')).toBe('https://a.example/');
  });
});

describe('a refused sign-in', () => {
  it('is known by what the server says', () => {
    expect(isSignInRefusal('PublishBrowserShare: Unauthorized')).toBe(true);
    expect(isSignInRefusal('unauthorised')).toBe(true);
    expect(isSignInRefusal('Failed to fetch')).toBe(false);
  });
  it('holds publishing until a new sign-in or the wait is over', () => {
    const refused = { accessToken: 'old', until: 1_000 + PAGE_SHARE.refusedRetryMs };
    expect(heldAfterRefusal(refused, 'old', 2_000)).toBe(true);
    expect(heldAfterRefusal(refused, 'old', refused.until)).toBe(false);
    expect(heldAfterRefusal(refused, 'new', 2_000)).toBe(false);
    expect(heldAfterRefusal(null, 'old', 2_000)).toBe(false);
    expect(PAGE_SHARE.refusedRetryMs).toBeGreaterThanOrEqual(5 * 60_000);
  });
});
