import { describe, expect, it } from 'vitest';

import type { RecordedEvent } from './page-agent';
import {
  cleanTitle,
  eventKey,
  fromPage,
  isFromSharedTab,
  isRecordedEvent,
  isRecordedMessage,
  navigation,
  note,
  RECORDED_MESSAGE,
  RecordingQueue,
} from './page-recording';

const AT = new Date('2026-12-11T10:00:00Z');
const recorded: RecordedEvent = {
  kind: 'click',
  at: AT.toISOString(),
  pageId: 'ab12cd34ef56',
  value: null,
  redacted: false,
  target: {
    ref: 'e3',
    kind: 'button',
    type: 'submit',
    tag: 'button',
    role: null,
    name: null,
    label: 'Create',
    placeholder: null,
    text: null,
    href: null,
    formLabel: 'New issue',
    context: 'New issue',
    ordinal: 0,
    matches: 1,
    x: 1,
    y: 2,
    width: 3,
    height: 4,
  },
};

describe('where an event may come from', () => {
  it('takes the page agent’s message and nothing else', () => {
    expect(isRecordedMessage({ type: RECORDED_MESSAGE, event: recorded })).toBe(true);
    expect(isRecordedMessage({ type: RECORDED_MESSAGE })).toBe(false);
    expect(isRecordedMessage({ type: 'getStatus', timestamp: 1 })).toBe(false);
    expect(isRecordedMessage(null)).toBe(false);
    expect(isRecordedEvent(recorded)).toBe(true);
    expect(isRecordedEvent({ ...recorded, kind: 'navigate' })).toBe(false);
    expect(isRecordedEvent({ ...recorded, target: null })).toBe(false);
    expect(isRecordedEvent('click')).toBe(false);
  });

  it('only from this extension, the shared tab, its top frame', () => {
    const sender = { id: 'me', frameId: 0, tab: { id: 7 } };
    expect(isFromSharedTab(sender, 'me', 7)).toBe(true);
    expect(isFromSharedTab(sender, 'me', 8)).toBe(false);
    expect(isFromSharedTab(sender, 'me', null)).toBe(false);
    expect(isFromSharedTab({ ...sender, frameId: 3 }, 'me', 7)).toBe(false);
    expect(isFromSharedTab({ ...sender, id: 'other' }, 'me', 7)).toBe(false);
    expect(isFromSharedTab({ id: 'me', frameId: 0 }, 'me', 7)).toBe(false);
  });
});

describe('events as the server takes them', () => {
  it('gives each event its own key', () => {
    const keys = new Set(Array.from({ length: 50 }, () => eventKey()));
    expect(keys.size).toBe(50);
    for (const key of keys) expect(key).toMatch(/^[0-9a-f]{20}$/);
  });

  it('adds the page an event happened on', () => {
    expect(
      fromPage(recorded, { url: 'https://github.com/o/r/issues/new', title: 'New issue' }, 'k1'),
    ).toEqual({
      key: 'k1',
      kind: 'click',
      at: AT.toISOString(),
      url: 'https://github.com/o/r/issues/new',
      title: 'New issue',
      pageId: 'ab12cd34ef56',
      target: recorded.target,
      value: null,
      redacted: false,
    });
    expect(fromPage(recorded, {}, 'k1')).toMatchObject({ url: '', title: '' });
  });

  it('records web addresses only', () => {
    expect(navigation({ url: 'https://github.com/o/r', title: 'r' }, AT, 'k2')).toEqual({
      key: 'k2',
      kind: 'navigate',
      at: AT.toISOString(),
      url: 'https://github.com/o/r',
      title: 'r',
      value: 'https://github.com/o/r',
    });
    expect(navigation({ url: 'chrome://settings' }, AT)).toBeNull();
    expect(navigation({}, AT)).toBeNull();
  });

  it('keeps a note with the page it was written on', () => {
    expect(
      note('  always   assign me ', { url: 'https://github.com', title: 'GitHub' }, AT, 'k3'),
    ).toMatchObject({ kind: 'note', value: 'always assign me', url: 'https://github.com' });
    expect(note('   ', {}, AT)).toBeNull();
    expect(note('x'.repeat(3_000), {}, AT)?.value).toHaveLength(2_000);
  });

  it('cleans a typed title', () => {
    expect(cleanTitle('  Create \n an issue ')).toBe('Create an issue');
    expect(cleanTitle('x'.repeat(300))).toHaveLength(200);
  });
});

describe('RecordingQueue', () => {
  const event = (key: string) => fromPage(recorded, {}, key);

  it('hands out batches in order and keeps them until the server has them', () => {
    const queue = new RecordingQueue(10, 2);
    for (const key of ['a', 'b', 'c']) queue.push(event(key));
    const first = queue.batch();
    expect(first.map((e) => e.key)).toEqual(['a', 'b']);
    // A failed send: the same events again, same keys.
    expect(queue.batch().map((e) => e.key)).toEqual(['a', 'b']);
    queue.push(event('d'));
    queue.done(first);
    expect(queue.batch().map((e) => e.key)).toEqual(['c', 'd']);
    expect(queue.size).toBe(2);
    queue.clear();
    expect(queue.batch()).toEqual([]);
  });

  it('drops the oldest when the server cannot be reached for long', () => {
    const queue = new RecordingQueue(3, 2);
    for (const key of ['a', 'b', 'c', 'd', 'e']) queue.push(event(key));
    expect(queue.dropped).toBe(2);
    expect(queue.batch().map((e) => e.key)).toEqual(['c', 'd']);
  });
});
