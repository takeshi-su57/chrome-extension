/**
 * Self-update for an unpacked install (Windows guide in docs/releasing.md).
 *
 * There, Chrome loads the extension from a folder that a scheduled task
 * refreshes with each release. Chrome keeps running the old code until the
 * extension reloads, so we compare the version on disk with the running one
 * and reload when they differ. Policy (packed) installs update through
 * Chrome itself and skip this.
 */
export async function diskVersion(fetchImpl: typeof fetch, manifestUrl: string): Promise<string> {
  const res = await fetchImpl(manifestUrl, { cache: 'no-store' });
  const manifest = (await res.json()) as { version?: unknown };
  if (typeof manifest.version !== 'string') throw new Error('manifest.json has no version');
  return manifest.version;
}

/** True when the folder holds a newer build than the one running. */
export async function hasNewerBuildOnDisk({
  runningVersion,
  manifestUrl,
  fetchImpl = fetch,
}: {
  runningVersion: string;
  manifestUrl: string;
  fetchImpl?: typeof fetch;
}): Promise<boolean> {
  try {
    const onDisk = await diskVersion(fetchImpl, manifestUrl);
    return onDisk !== runningVersion;
  } catch {
    // Mid-copy or unreadable: try again at the next check.
    return false;
  }
}
