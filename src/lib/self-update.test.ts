import { describe, expect, it, vi } from 'vitest';

import { hasNewerBuildOnDisk } from './self-update';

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
