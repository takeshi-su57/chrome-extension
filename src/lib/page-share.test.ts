import { describe, expect, it } from 'vitest';

import type { BrowserSnapshotInput } from './api';
import {
  buildPublish,
  cleanPageText,
  dataUrlBytes,
  fingerprint,
  pickSharedTab,
  restrictedReason,
  stopPublish,
  toTabInputs,
  type TabLike,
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
