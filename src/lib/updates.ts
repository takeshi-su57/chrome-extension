/**
 * "Is this the latest version?" and "Update now".
 * The update site (GitHub Pages, docs/releasing.md) publishes latest.json
 * with every release; Pages allows cross-origin reads, so no permission is
 * needed to fetch it.
 */
export const UPDATE_SITE = __UPDATE_SITE__;

/** The native messaging host install.ps1 registers on Windows. */
export const NATIVE_UPDATER = 'xyz.luckyplans.updater';

export interface LatestRelease {
  version: string;
}

export interface UpdateInfo {
  current: string;
  latest: string | null;
  updateAvailable: boolean;
  /** 'development' = unpacked folder (Windows route), 'admin' = policy install. */
  installType: string;
  checkedAt: string;
  error?: string;
}

export type UpdateNowResult =
  { ok: true; message: string; restarting: boolean } | { ok: false; message: string };

/** Compares dotted versions numerically: -1, 0 or 1. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

export async function fetchLatestRelease(
  fetchImpl: typeof fetch = fetch,
  site: string = UPDATE_SITE,
): Promise<LatestRelease> {
  const res = await fetchImpl(new URL('latest.json', site).toString(), {
    cache: 'no-store',
    credentials: 'omit',
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`Update site answered HTTP ${String(res.status)}.`);
  const body = (await res.json()) as { version?: unknown };
  if (typeof body.version !== 'string') throw new Error('latest.json has no version.');
  return { version: body.version };
}

export function describeNativeError(message: string): string {
  if (/not found|not registered|forbidden/i.test(message)) {
    return 'The Windows updater is not set up on this PC. Run the install line from docs/releasing.md again.';
  }
  return message;
}
