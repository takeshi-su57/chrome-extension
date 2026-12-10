/* eslint-disable @typescript-eslint/no-non-null-assertion -- test double */
import type { createClient, Sink } from 'graphql-ws';
import { describe, expect, it, vi } from 'vitest';

import { startStatusStream } from './status-stream';
import type { StreamEvent } from './stream-protocol';

function fakeClient() {
  let sink: Sink | null = null;
  let options: Parameters<typeof createClient>[0] | null = null;
  const unsubscribe = vi.fn();
  const dispose = vi.fn();
  const factory = ((opts: Parameters<typeof createClient>[0]) => {
    options = opts;
    return {
      subscribe: (_payload: unknown, s: Sink) => {
        sink = s;
        return unsubscribe;
      },
      dispose,
    };
  }) as unknown as typeof createClient;
  return {
    factory,
    unsubscribe,
    dispose,
    sink: () => sink!,
    options: () => options!,
  };
}

describe('startStatusStream', () => {
  it('connects with the token and forwards ticks', () => {
    const fake = fakeClient();
    const events: StreamEvent[] = [];
    startStatusStream('https://api.example.com', 'jwt', (e) => events.push(e), fake.factory);

    expect(fake.options().url).toBe('wss://api.example.com/graphql');
    expect(fake.options().connectionParams).toEqual({ authorization: 'Bearer jwt' });

    const tick = {
      index: 1,
      sentAt: '2026-12-10T00:00:00Z',
      version: '3.1.230',
      gitSha: 'abc',
      uptimeSeconds: 5,
      runState: 'Running',
    };
    fake.sink().next({ data: { extensionStatus: tick } });
    expect(events).toEqual([
      { type: 'state', state: 'connecting' },
      { type: 'tick', tick },
    ]);
  });

  it('stop() unsubscribes, closes the socket and reports idle once', () => {
    const fake = fakeClient();
    const events: StreamEvent[] = [];
    const stream = startStatusStream(
      'https://x.example',
      'jwt',
      (e) => events.push(e),
      fake.factory,
    );
    stream.stop();
    stream.stop();
    expect(fake.unsubscribe).toHaveBeenCalledTimes(1);
    expect(fake.dispose).toHaveBeenCalled();
    expect(events.filter((e) => e.type === 'state' && e.state === 'idle')).toHaveLength(1);
  });

  it('reports a server error', () => {
    const fake = fakeClient();
    const events: StreamEvent[] = [];
    startStatusStream('https://x.example', 'jwt', (e) => events.push(e), fake.factory);
    fake.sink().error([{ message: 'Unauthorized' }]);
    expect(events.at(-1)).toEqual({ type: 'state', state: 'error', error: 'Unauthorized' });
  });
});
