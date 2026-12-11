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

/** A form, field, button or link of the shared page (page-dom.ts). Never a field value. */
export interface BrowserElementInput {
  ref: string;
  kind: string;
  type?: string | null;
  name?: string | null;
  label?: string | null;
  placeholder?: string | null;
  formRef?: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  visible: boolean;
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
  /** Left out for a server that does not know them yet ({@link withoutElements}). */
  elements?: BrowserElementInput[];
  elementsTruncated?: boolean;
  highlightedRef?: string | null;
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

/** The server is older than this extension: it does not know a field or operation we sent. */
export function isUnknownToServer(message: string): boolean {
  return /is not defined by type|Cannot query field|Unknown argument|Unknown type/.test(message);
}

async function graphqlCall<T>(
  serverUrl: string,
  accessToken: string,
  query: string,
  variables: Record<string, unknown>,
  fetchImpl: typeof fetch,
): Promise<T> {
  const res = await fetchImpl(graphqlHttpUrl(serverUrl), {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` },
    credentials: 'omit',
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json().catch(() => null)) as GraphqlResponse<T> | null;
  if (body?.data && !body.errors?.length) return body.data;
  throw new Error(body?.errors?.[0]?.message ?? `The server answered HTTP ${String(res.status)}.`);
}

export interface BrowserShareCommand {
  /** Absent from a server that does not take answers yet. */
  id?: string | null;
  /** "share-tab", "pause", "highlight" or "clear-highlight". */
  type: string;
  tabId: number | null;
  /** For "highlight": a ref this extension listed. */
  ref?: string | null;
  issuedAt: string;
}

const COMMAND_FIELDS = 'id type tabId ref issuedAt';

/** `legacy`: for a server that has no command ids and refs yet. */
export function browserShareCommandsSubscription(legacy = false): string {
  return /* GraphQL */ `
  subscription BrowserShareCommands {
    browserShareCommands {
      ${legacy ? 'type tabId issuedAt' : COMMAND_FIELDS}
    }
  }
`;
}

const PENDING_BROWSER_SHARE_COMMANDS = /* GraphQL */ `
  query PendingBrowserShareCommands {
    pendingBrowserShareCommands {
      ${COMMAND_FIELDS}
    }
  }
`;

/** Commands the server still waits on: the same ones the subscription pushes, for when it is down. */
export async function pendingBrowserShareCommands(
  serverUrl: string,
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<BrowserShareCommand[]> {
  const data = await graphqlCall<{ pendingBrowserShareCommands: BrowserShareCommand[] }>(
    serverUrl,
    accessToken,
    PENDING_BROWSER_SHARE_COMMANDS,
    {},
    fetchImpl,
  );
  return data.pendingBrowserShareCommands;
}

const REPORT_BROWSER_SHARE_COMMAND = /* GraphQL */ `
  mutation ReportBrowserShareCommand($input: ReportBrowserShareCommandInput!) {
    reportBrowserShareCommand(input: $input)
  }
`;

/** Tells the server what came of a command: done, or why not. */
export async function reportBrowserShareCommand(
  serverUrl: string,
  accessToken: string,
  input: { id: string; ok: boolean; message?: string | null },
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  await graphqlCall(serverUrl, accessToken, REPORT_BROWSER_SHARE_COMMAND, { input }, fetchImpl);
}
