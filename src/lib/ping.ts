import type { PingResult } from './messaging';

/** Checks that a server answers at all. Any HTTP response counts as reachable. */
export async function pingServer(
  serverUrl: string,
  { timeoutMs = 5000, fetchImpl = fetch }: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<PingResult> {
  const started = performance.now();
  try {
    const res = await fetchImpl(serverUrl, {
      method: 'HEAD',
      cache: 'no-store',
      credentials: 'omit',
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { ok: res.ok, status: res.status, latencyMs: Math.round(performance.now() - started) };
  } catch (err) {
    return {
      ok: false,
      status: null,
      latencyMs: Math.round(performance.now() - started),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
