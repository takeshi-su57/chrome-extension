import { storage } from 'wxt/utils/storage';

export const DEFAULT_SERVER_URL =
  import.meta.env.WXT_DEFAULT_SERVER_URL ?? 'https://v0.api.luckyplans.xyz';

/** The LuckyPlans server this extension talks to. Synced across the user's Chrome profiles. */
export const serverUrlItem = storage.defineItem<string>('sync:serverUrl', {
  fallback: DEFAULT_SERVER_URL,
  version: 1,
});

/**
 * Normalises a server URL typed by the user. Returns the origin
 * (scheme + host + port) or throws with a message fit to show.
 * Plain http is allowed only for localhost.
 */
export function normaliseServerUrl(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new Error('Not a valid URL.');
  }
  const isLocal = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocal)) {
    throw new Error('Use https:// (http:// is allowed only for localhost).');
  }
  return url.origin;
}

/** Match pattern for the host permission a server origin needs. */
export function originPattern(origin: string): string {
  const { protocol, hostname } = new URL(origin);
  return `${protocol}//${hostname}/*`;
}

/**
 * Where the LuckyPlans web app's agents page is for this server, or null
 * when it is not known (a server of your own): the side panel links there.
 */
export function agentsPageUrl(serverUrl: string): string | null {
  try {
    const { hostname } = new URL(serverUrl);
    return hostname === 'luckyplans.xyz' || hostname.endsWith('.luckyplans.xyz')
      ? 'https://app.luckyplans.xyz/extension/agents'
      : null;
  } catch {
    return null;
  }
}
