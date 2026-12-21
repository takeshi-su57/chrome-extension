import type { RepairAnswer } from './page-replay';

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
  disabled?: boolean;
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
  /** Names the document: a command made for another one is refused (page-agent.ts). */
  pageId?: string;
  scrollX?: number;
  scrollY?: number;
}

export interface PublishBrowserShareInput {
  /** Which of the person's browsers this is (browser-identity.ts). */
  browserId?: string;
  /** What the person calls this browser. */
  browserLabel?: string;
  sharing: boolean;
  extensionVersion?: string | null;
  sharedTabId?: number | null;
  problem?: string | null;
  /** The side panel's "Allow page control" switch. */
  controlAllowed?: boolean;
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
  /** share-tab, pause, highlight, clear-highlight, scroll, click, type, select or press. */
  type: string;
  tabId: number | null;
  /** The target: a ref this extension listed, a viewport point, or text the page shows. */
  ref?: string | null;
  x?: number | null;
  y?: number | null;
  targetText?: string | null;
  /** The text to type, the option to select, the key to press, or the scroll move. */
  value?: string | null;
  /** The document the command was made for, and where it was scrolled. */
  pageId?: string | null;
  scrollX?: number | null;
  scrollY?: number | null;
  /** The label the element had when the command was made. */
  expect?: string | null;
  issuedAt: string;
}

/**
 * What a server knows, newest first: several browsers of one person (each
 * names itself), page control, command ids and element refs (extension 0.5),
 * or neither. The extension starts at the top and steps down when the server
 * refuses a field.
 */
export const SERVER_LEVELS = ['browsers', 'control', 'elements', 'legacy'] as const;
export type ServerLevel = (typeof SERVER_LEVELS)[number];

/** The server knows at least `wanted`. */
export const knows = (level: ServerLevel, wanted: ServerLevel) =>
  SERVER_LEVELS.indexOf(level) <= SERVER_LEVELS.indexOf(wanted);

const CONTROL_FIELDS =
  'id type tabId ref x y targetText value pageId scrollX scrollY expect issuedAt';
const COMMAND_FIELDS: Record<ServerLevel, string> = {
  browsers: CONTROL_FIELDS,
  control: CONTROL_FIELDS,
  elements: 'id type tabId ref issuedAt',
  legacy: 'type tabId issuedAt',
};

/** Only this browser's commands, from a server that tells browsers apart. */
const commandsOf = (operation: string, field: string, level: ServerLevel) =>
  level === 'browsers'
    ? /* GraphQL */ `
  ${operation}($browserId: String) {
    ${field}(browserId: $browserId) {
      ${COMMAND_FIELDS[level]}
    }
  }
`
    : /* GraphQL */ `
  ${operation} {
    ${field} {
      ${COMMAND_FIELDS[level]}
    }
  }
`;

export function browserShareCommandsSubscription(level: ServerLevel = 'browsers'): string {
  return commandsOf('subscription BrowserShareCommands', 'browserShareCommands', level);
}

/** Commands the server still waits on: the same ones the subscription pushes, for when it is down. */
export async function pendingBrowserShareCommands(
  serverUrl: string,
  accessToken: string,
  level: ServerLevel = 'browsers',
  fetchImpl: typeof fetch = fetch,
  browserId?: string,
): Promise<BrowserShareCommand[]> {
  const data = await graphqlCall<{ pendingBrowserShareCommands: BrowserShareCommand[] }>(
    serverUrl,
    accessToken,
    commandsOf('query PendingBrowserShareCommands', 'pendingBrowserShareCommands', level),
    level === 'browsers' ? { browserId } : {},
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
  input: { id: string; ok: boolean; message?: string | null; ref?: string | null },
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  await graphqlCall(serverUrl, accessToken, REPORT_BROWSER_SHARE_COMMAND, { input }, fetchImpl);
}

/** How a controlled page looks, as admins set it (be docs/browser-playbook.md). Checked by cleanLook. */
export async function browserControlLook(
  serverUrl: string,
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<unknown> {
  const data = await graphqlCall<{ browserControlLook: unknown }>(
    serverUrl,
    accessToken,
    /* GraphQL */ `
      query BrowserControlLook {
        browserControlLook {
          color
          pace
          captions
        }
      }
    `,
    {},
    fetchImpl,
  );
  return data.browserControlLook;
}

// ── Browser recording (be modules/browser-recording) ────────────────────────

/** The element a recorded event was about (page-agent.ts RecordedTarget). */
export interface BrowserRecordingTargetInput {
  ref?: string | null;
  kind: string;
  type?: string | null;
  tag?: string | null;
  role?: string | null;
  name?: string | null;
  label?: string | null;
  placeholder?: string | null;
  text?: string | null;
  href?: string | null;
  formLabel?: string | null;
  context?: string | null;
  ordinal?: number | null;
  matches?: number | null;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserRecordingEventInput {
  /** This extension's id for the event: the server stores it once. */
  key: string;
  /** click, type, select, press, submit, navigate or note. */
  kind: string;
  at: string;
  url?: string | null;
  title?: string | null;
  pageId?: string | null;
  target?: BrowserRecordingTargetInput | null;
  value?: string | null;
  redacted?: boolean | null;
}

export interface BrowserRecordingStarted {
  id: string;
  title: string;
  startedAt: string;
}

const START_BROWSER_RECORDING = /* GraphQL */ `
  mutation StartBrowserRecording($input: StartBrowserRecordingInput!) {
    startBrowserRecording(input: $input) {
      id
      title
      startedAt
    }
  }
`;

/** Starts a recording of what the person does on the shared page. */
export async function startBrowserRecording(
  serverUrl: string,
  accessToken: string,
  input: { title?: string | null; extensionVersion?: string | null; browserId?: string },
  fetchImpl: typeof fetch = fetch,
): Promise<BrowserRecordingStarted> {
  const data = await graphqlCall<{ startBrowserRecording: BrowserRecordingStarted }>(
    serverUrl,
    accessToken,
    START_BROWSER_RECORDING,
    { input },
    fetchImpl,
  );
  return data.startBrowserRecording;
}

const APPEND_BROWSER_RECORDING_EVENTS = /* GraphQL */ `
  mutation AppendBrowserRecordingEvents($input: AppendBrowserRecordingEventsInput!) {
    appendBrowserRecordingEvents(input: $input)
  }
`;

/** Sends recorded events, in order. Sending the same ones again is harmless. */
export async function appendBrowserRecordingEvents(
  serverUrl: string,
  accessToken: string,
  input: { recordingId: string; events: BrowserRecordingEventInput[] },
  fetchImpl: typeof fetch = fetch,
): Promise<number> {
  const data = await graphqlCall<{ appendBrowserRecordingEvents: number }>(
    serverUrl,
    accessToken,
    APPEND_BROWSER_RECORDING_EVENTS,
    { input },
    fetchImpl,
  );
  return data.appendBrowserRecordingEvents;
}

const STOP_BROWSER_RECORDING = /* GraphQL */ `
  mutation StopBrowserRecording($id: String!) {
    stopBrowserRecording(id: $id)
  }
`;

export async function stopBrowserRecording(
  serverUrl: string,
  accessToken: string,
  id: string,
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  await graphqlCall(serverUrl, accessToken, STOP_BROWSER_RECORDING, { id }, fetchImpl);
}

const BROWSER_REPLAY_PLAN = /* GraphQL */ `
  query BrowserReplayPlan($id: String!) {
    browserReplayPlan(id: $id) {
      id
      title
      workflowVersionId
      repairMode
      steps {
        index
        kind
        summary
        value
        expectUrl
        expectChecked
        optional
        target {
          kind
          type
          name
          label
          placeholder
          text
          href
          formLabel
          context
          ordinal
          matches
        }
      }
    }
  }
`;

/** The steps of a running replay of the caller's own. What comes back is checked by `cleanPlan`. */
export async function browserReplayPlan(
  serverUrl: string,
  accessToken: string,
  id: string,
  fetchImpl: typeof fetch = fetch,
): Promise<unknown> {
  const data = await graphqlCall<{ browserReplayPlan: unknown }>(
    serverUrl,
    accessToken,
    BROWSER_REPLAY_PLAN,
    { id },
    fetchImpl,
  );
  return data.browserReplayPlan;
}

const REPORT_BROWSER_REPLAY = /* GraphQL */ `
  mutation ReportBrowserReplay($input: ReportBrowserReplayInput!) {
    reportBrowserReplay(input: $input)
  }
`;

/** What came of a replay step. False: the replay is over on the server (stop here). */
export async function reportBrowserReplay(
  serverUrl: string,
  accessToken: string,
  input: { id: string; index: number; state: string; message: string | null },
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const data = await graphqlCall<{ reportBrowserReplay: boolean }>(
    serverUrl,
    accessToken,
    REPORT_BROWSER_REPLAY,
    { input },
    fetchImpl,
  );
  return data.reportBrowserReplay;
}

const TARGET_FIELDS = /* GraphQL */ `
  kind
  type
  name
  label
  placeholder
  text
  href
  formLabel
  context
  ordinal
  matches
`;

const NEXT_BROWSER_AGENT_RUN_ACTION = /* GraphQL */ `
  mutation NextBrowserAgentRunAction($id: String!) {
    nextBrowserAgentRunAction(id: $id) {
      status
      seq
      kind
      title
      purpose
      value
      confirm
      seconds
      pauseMinSeconds
      pauseMaxSeconds
      message
      expectUrl
      expectChecked
      optional
      target {
        ${TARGET_FIELDS}
      }
      fields {
        name
        label
        target {
          ${TARGET_FIELDS}
        }
      }
    }
  }
`;

/** What to do now in a run of a guided workflow of the caller's own. What comes back is checked by `cleanAction`. */
export async function nextBrowserAgentRunAction(
  serverUrl: string,
  accessToken: string,
  id: string,
  fetchImpl: typeof fetch = fetch,
): Promise<unknown> {
  const data = await graphqlCall<{ nextBrowserAgentRunAction: unknown }>(
    serverUrl,
    accessToken,
    NEXT_BROWSER_AGENT_RUN_ACTION,
    { id },
    fetchImpl,
  );
  return data.nextBrowserAgentRunAction;
}

const REPORT_BROWSER_AGENT_RUN = /* GraphQL */ `
  mutation ReportBrowserAgentRun($input: ReportBrowserAgentRunInput!) {
    reportBrowserAgentRun(input: $input)
  }
`;

/** What came of an action of a run. False: the run is over on the server (stop here). */
export async function reportBrowserAgentRun(
  serverUrl: string,
  accessToken: string,
  input: {
    id: string;
    seq: number;
    state: string;
    message: string | null;
    values: string | null;
    url: string | null;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const data = await graphqlCall<{ reportBrowserAgentRun: boolean }>(
    serverUrl,
    accessToken,
    REPORT_BROWSER_AGENT_RUN,
    { input },
    fetchImpl,
  );
  return data.reportBrowserAgentRun;
}

const STOP_BROWSER_AGENT_RUN = /* GraphQL */ `
  mutation StopBrowserAgentRun($id: String!) {
    stopBrowserAgentRun(id: $id)
  }
`;

/** Ends a run of the caller's own on the server (it was stopped in the extension). */
export async function stopBrowserAgentRun(
  serverUrl: string,
  accessToken: string,
  id: string,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const data = await graphqlCall<{ stopBrowserAgentRun: boolean }>(
    serverUrl,
    accessToken,
    STOP_BROWSER_AGENT_RUN,
    { id },
    fetchImpl,
  );
  return data.stopBrowserAgentRun;
}

const REPAIR_FIELDS = /* GraphQL */ `
  status
  decision
  reason
  needsConfirm
  step {
    target {
      kind
      type
      name
      label
      placeholder
      text
      href
      formLabel
      context
      ordinal
      matches
    }
  }
`;

const REQUEST_BROWSER_REPLAY_REPAIR = /* GraphQL */ `
  mutation RequestBrowserReplayRepair($input: BrowserReplayRepairInput!) {
    requestBrowserReplayRepair(input: $input) {
      ${REPAIR_FIELDS}
    }
  }
`;

/** A step of a workflow run did not find its element: may the workflow analyst look? */
export async function requestBrowserReplayRepair(
  serverUrl: string,
  accessToken: string,
  input: { id: string; index: number; message: string | null },
  fetchImpl: typeof fetch = fetch,
): Promise<RepairAnswer> {
  const data = await graphqlCall<{ requestBrowserReplayRepair: RepairAnswer }>(
    serverUrl,
    accessToken,
    REQUEST_BROWSER_REPLAY_REPAIR,
    { input },
    fetchImpl,
  );
  return data.requestBrowserReplayRepair;
}

const BROWSER_REPLAY_REPAIR = /* GraphQL */ `
  query BrowserReplayRepair($id: String!, $index: Int!) {
    browserReplayRepair(id: $id, index: $index) {
      ${REPAIR_FIELDS}
    }
  }
`;

/** Where the question about a step stands. */
export async function browserReplayRepair(
  serverUrl: string,
  accessToken: string,
  id: string,
  index: number,
  fetchImpl: typeof fetch = fetch,
): Promise<RepairAnswer> {
  const data = await graphqlCall<{ browserReplayRepair: RepairAnswer }>(
    serverUrl,
    accessToken,
    BROWSER_REPLAY_REPAIR,
    { id, index },
    fetchImpl,
  );
  return data.browserReplayRepair;
}

/** The server closed the recording (or never had it): sending more is pointless. */
export function isRecordingClosed(message: string): boolean {
  return /recording is closed|No such recording|at most \d+ events: stop/.test(message);
}
