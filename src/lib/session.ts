import { storage } from 'wxt/utils/storage';

export interface Session {
  /** The server this token belongs to. A token is never sent to another server. */
  serverUrl: string;
  email: string;
  displayName: string | null;
  accessToken: string;
}

/**
 * The signed-in session. Kept in storage.local (this device only, never
 * synced) and read only by the background service worker. See SECURITY.md.
 */
export const sessionItem = storage.defineItem<Session | null>('local:session', {
  fallback: null,
  version: 1,
});

/** The session if it belongs to `serverUrl`, else null. */
export async function sessionFor(serverUrl: string): Promise<Session | null> {
  const session = await sessionItem.getValue();
  return session?.serverUrl === serverUrl ? session : null;
}
