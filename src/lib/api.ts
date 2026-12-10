/** GraphQL endpoints of a LuckyPlans API server (the be repo). */
export function graphqlHttpUrl(serverUrl: string): string {
  return new URL('/graphql', serverUrl).toString();
}

export function graphqlWsUrl(serverUrl: string): string {
  const url = new URL('/graphql', serverUrl);
  url.protocol = url.protocol === 'http:' ? 'ws:' : 'wss:';
  return url.toString();
}

export type AuthStatus = 'Active' | 'Pending' | 'Rejected' | 'Suspended' | 'NoAccount';

export interface SignInResult {
  status: AuthStatus;
  accessToken: string | null;
  displayName: string | null;
}

const SIGN_IN = /* GraphQL */ `
  mutation ExtensionSignIn($email: String!, $password: String!) {
    signInWithPassword(email: $email, password: $password) {
      status
      accessToken
      displayName
    }
  }
`;

interface GraphqlResponse<T> {
  data?: T | null;
  errors?: { message: string }[];
}

/** Email + password sign-in. Throws with a message fit to show on failure. */
export async function signInWithPassword(
  serverUrl: string,
  email: string,
  password: string,
  fetchImpl: typeof fetch = fetch,
): Promise<SignInResult> {
  const res = await fetchImpl(graphqlHttpUrl(serverUrl), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    credentials: 'omit',
    body: JSON.stringify({ query: SIGN_IN, variables: { email, password } }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json().catch(() => null)) as GraphqlResponse<{
    signInWithPassword: SignInResult;
  }> | null;
  const result = body?.data?.signInWithPassword;
  if (result) return result;
  throw new Error(body?.errors?.[0]?.message ?? `Sign-in failed (HTTP ${String(res.status)}).`);
}

/** One server status update (be: ExtensionStatusTick). */
export interface StatusTick {
  index: number;
  sentAt: string;
  version: string;
  gitSha: string;
  uptimeSeconds: number;
  runState: string;
}

export const EXTENSION_STATUS_SUBSCRIPTION = /* GraphQL */ `
  subscription ExtensionStatus {
    extensionStatus {
      index
      sentAt
      version
      gitSha
      uptimeSeconds
      runState
    }
  }
`;

// ── Browser share (admin only; be modules/browser-share) ────────────────────

export interface BrowserTabInput {
  tabId: number;
  windowId: number;
  title: string;
  url: string;
  active: boolean;
  favIconUrl?: string | null;
}

export interface BrowserSnapshotInput {
  tabId: number;
  url: string;
  title: string;
  /** data URL, image/jpeg, at most 1.5 MB decoded. */
  screenshot: string;
  text: string;
  textTruncated: boolean;
  viewportWidth: number;
  viewportHeight: number;
}

export interface PublishBrowserShareInput {
  sharing: boolean;
  extensionVersion?: string | null;
  sharedTabId?: number | null;
  problem?: string | null;
  tabs: BrowserTabInput[];
  /** Omitted when the capture did not change; the server keeps the last one. */
  snapshot?: BrowserSnapshotInput | null;
}

const PUBLISH_BROWSER_SHARE = /* GraphQL */ `
  mutation PublishBrowserShare($input: PublishBrowserShareInput!) {
    publishBrowserShare(input: $input)
  }
`;

/** Sends the open tabs and (when changed) the shared page. Throws with a message fit to show. */
export async function publishBrowserShare(
  serverUrl: string,
  accessToken: string,
  input: PublishBrowserShareInput,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  const res = await fetchImpl(graphqlHttpUrl(serverUrl), {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` },
    credentials: 'omit',
    body: JSON.stringify({ query: PUBLISH_BROWSER_SHARE, variables: { input } }),
    signal: AbortSignal.timeout(20_000),
  });
  const body = (await res.json().catch(() => null)) as GraphqlResponse<{
    publishBrowserShare: boolean;
  }> | null;
  if (body?.data?.publishBrowserShare === true) return;
  throw new Error(body?.errors?.[0]?.message ?? `Publishing failed (HTTP ${String(res.status)}).`);
}

export interface BrowserShareCommand {
  type: string;
  tabId: number | null;
  issuedAt: string;
}

export const BROWSER_SHARE_COMMANDS_SUBSCRIPTION = /* GraphQL */ `
  subscription BrowserShareCommands {
    browserShareCommands {
      type
      tabId
      issuedAt
    }
  }
`;
