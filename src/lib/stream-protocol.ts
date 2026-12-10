import type { StatusTick } from './api';

/**
 * The status stream runs over a long-lived runtime Port between a UI page
 * and the background (the background holds the WebSocket and the token).
 * Closing the page closes the port, which stops the stream.
 */
export const STATUS_STREAM_PORT = 'status-stream';

export type StreamCommand = { type: 'start' } | { type: 'stop' };

export type StreamState = 'idle' | 'connecting' | 'streaming' | 'error';

export type StreamEvent =
  { type: 'state'; state: StreamState; error?: string } | { type: 'tick'; tick: StatusTick };
