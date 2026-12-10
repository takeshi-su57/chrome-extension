import { createClient, type Client } from 'graphql-ws';

import { EXTENSION_STATUS_SUBSCRIPTION, graphqlWsUrl, type StatusTick } from './api';
import type { StreamEvent } from './stream-protocol';

export interface StatusStream {
  stop(): void;
}

/**
 * Opens a WebSocket to the server and subscribes to `extensionStatus`.
 * The server pushes one update every 5 seconds until stop() is called.
 * Runs in the background service worker (Chrome 116+ keeps the worker alive
 * while a WebSocket is exchanging messages).
 */
export function startStatusStream(
  serverUrl: string,
  accessToken: string,
  emit: (event: StreamEvent) => void,
  createClientImpl: typeof createClient = createClient,
): StatusStream {
  let stopped = false;
  const client: Client = createClientImpl({
    url: graphqlWsUrl(serverUrl),
    connectionParams: { authorization: `Bearer ${accessToken}` },
    retryAttempts: 3,
    keepAlive: 15_000,
    on: {
      connected: () => {
        if (!stopped) emit({ type: 'state', state: 'streaming' });
      },
    },
  });

  emit({ type: 'state', state: 'connecting' });
  const unsubscribe = client.subscribe<{ extensionStatus: StatusTick }>(
    { query: EXTENSION_STATUS_SUBSCRIPTION },
    {
      next: ({ data, errors }) => {
        if (data?.extensionStatus) emit({ type: 'tick', tick: data.extensionStatus });
        else if (errors?.length) emit({ type: 'state', state: 'error', error: errors[0]?.message });
      },
      error: (err: unknown) => {
        if (stopped) return;
        emit({ type: 'state', state: 'error', error: describeError(err) });
        void client.dispose();
      },
      complete: () => {
        if (!stopped) emit({ type: 'state', state: 'idle' });
        void client.dispose();
      },
    },
  );

  return {
    stop() {
      if (stopped) return;
      stopped = true;
      unsubscribe();
      void client.dispose();
      emit({ type: 'state', state: 'idle' });
    },
  };
}

function describeError(err: unknown): string {
  if (Array.isArray(err)) {
    const first = err[0] as { message?: string } | undefined;
    return first?.message ?? 'Subscription failed.';
  }
  if (err instanceof Error) return err.message;
  // A WebSocket CloseEvent.
  if (typeof err === 'object' && err && 'code' in err) {
    const { code, reason } = err as { code: number; reason?: string };
    return `Connection closed (${String(code)}${reason ? `: ${reason}` : ''}).`;
  }
  return 'Connection failed.';
}
