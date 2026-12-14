import { storage } from 'wxt/utils/storage';

/**
 * Which browser this is. One person may be signed in on several browsers
 * (two computers, two Chrome profiles): the server keeps a share for each,
 * and sends each command to the one browser it is for. The id is made once
 * and kept in this Chrome profile (storage.local, never synced), so it stays
 * when the person signs out and in again. It is not a secret: the sign-in
 * says whose browser it is.
 */
export const browserIdItem = storage.defineItem<string | null>('local:browserId', {
  fallback: null,
  version: 1,
});

/** What the person calls this browser ("Work laptop"); empty means the default name. */
export const browserLabelItem = storage.defineItem<string>('local:browserLabel', {
  fallback: '',
  version: 1,
});

/** As the server takes it (be: BROWSER_ID). */
export const BROWSER_ID = /^[A-Za-z0-9_-]{6,64}$/;
export const MAX_BROWSER_LABEL_CHARS = 60;

let made: Promise<string> | null = null;

/** This browser's id, made on first use. */
export function browserId(): Promise<string> {
  made ??= (async () => {
    const stored = await browserIdItem.getValue();
    if (stored && BROWSER_ID.test(stored)) return stored;
    const id = crypto.randomUUID();
    await browserIdItem.setValue(id);
    return id;
  })().catch((err: unknown) => {
    made = null;
    throw err;
  });
  return made;
}

/** A name typed by the person, tidied: one line, at most 60 characters. */
export function cleanBrowserLabel(value: string): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, MAX_BROWSER_LABEL_CHARS).trim();
}

interface PlatformNavigator {
  userAgentData?: { platform?: string } | null;
  platform?: string;
}

/** "Chrome on Windows": the name of a browser nobody named. */
export function defaultBrowserLabel(nav: PlatformNavigator = navigator): string {
  const platform = (nav.userAgentData?.platform || nav.platform || '').toLowerCase();
  const os = platform.startsWith('win')
    ? 'Windows'
    : platform.startsWith('mac')
      ? 'macOS'
      : platform.includes('cros') || platform.includes('chrome os')
        ? 'ChromeOS'
        : platform.includes('linux')
          ? 'Linux'
          : null;
  return os ? `Chrome on ${os}` : 'Chrome';
}

/** What the extension publishes to say which browser it is. */
export async function browserIdentity(): Promise<{ browserId: string; browserLabel: string }> {
  const label = cleanBrowserLabel(await browserLabelItem.getValue());
  return { browserId: await browserId(), browserLabel: label || defaultBrowserLabel() };
}
