import { describe, expect, it, vi } from 'vitest';

import { hasNewerBuildOnDisk, workInProgress } from './self-update';

const url = 'chrome-extension://id/manifest.json';

describe('hasNewerBuildOnDisk', () => {
  it('is true when the version on disk differs', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(Response.json({ version: '0.2.1' }));
    expect(
      await hasNewerBuildOnDisk({ runningVersion: '0.2.0', manifestUrl: url, fetchImpl }),
    ).toBe(true);
    expect(fetchImpl).toHaveBeenCalledWith(url, { cache: 'no-store' });
  });

  it('is false when it is the same build', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(Response.json({ version: '0.2.0' }));
    expect(
      await hasNewerBuildOnDisk({ runningVersion: '0.2.0', manifestUrl: url, fetchImpl }),
    ).toBe(false);
  });

  it('is false while the manifest is unreadable (for example mid-copy)', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('{"vers'));
    expect(
      await hasNewerBuildOnDisk({ runningVersion: '0.2.0', manifestUrl: url, fetchImpl }),
    ).toBe(false);
  });
});

describe('workInProgress', () => {
  const idle = { run: null, replay: null, recording: null };
  it('is a run or a replay that is running, or a recording', () => {
    expect(workInProgress(idle)).toBe(false);
    expect(workInProgress({ ...idle, run: { status: 'running' } })).toBe(true);
    expect(workInProgress({ ...idle, replay: { status: 'running' } })).toBe(true);
    expect(workInProgress({ ...idle, recording: { id: 'r1' } })).toBe(true);
  });
  it('is not one that ended: its state is kept for the side panel', () => {
    expect(
      workInProgress({ ...idle, run: { status: 'done' }, replay: { status: 'stopped' } }),
    ).toBe(false);
  });
});
