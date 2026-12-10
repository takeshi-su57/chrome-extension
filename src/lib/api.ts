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
