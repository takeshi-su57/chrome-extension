import { useEffect, useRef, useState } from 'react';
import { browser, type Browser } from 'wxt/browser';

import type { StatusTick } from '@/lib/api';
import {
  STATUS_STREAM_PORT,
  type StreamCommand,
  type StreamEvent,
  type StreamState,
} from '@/lib/stream-protocol';

const KEEP_TICKS = 50;

/** Connects to the background's status stream for as long as the page is open. */
export function useStatusStream() {
  const portRef = useRef<Browser.runtime.Port | null>(null);
  const [state, setState] = useState<StreamState>('idle');
  const [error, setError] = useState<string | null>(null);
  const [ticks, setTicks] = useState<StatusTick[]>([]);

  useEffect(() => {
    const port = browser.runtime.connect({ name: STATUS_STREAM_PORT });
    portRef.current = port;
    port.onMessage.addListener((event: StreamEvent) => {
      if (event.type === 'tick') {
        setTicks((prev) => [event.tick, ...prev].slice(0, KEEP_TICKS));
      } else {
        setState(event.state);
        setError(event.error ?? null);
      }
    });
    return () => {
      port.disconnect();
      portRef.current = null;
    };
  }, []);

  const send = (command: StreamCommand) => portRef.current?.postMessage(command);

  return {
    state,
    error,
    ticks,
    start: () => {
      setTicks([]);
      send({ type: 'start' });
    },
    stop: () => {
      send({ type: 'stop' });
    },
  };
}
