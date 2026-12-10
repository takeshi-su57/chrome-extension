import { describe, expect, it, vi } from 'vitest';

import { compareVersions, describeNativeError, fetchLatestRelease } from './updates';

describe('compareVersions', () => {
  it('compares numerically, not as text', () => {
    expect(compareVersions('0.10.0', '0.9.9')).toBe(1);
    expect(compareVersions('0.2.0', '0.2.0')).toBe(0);
    expect(compareVersions('0.2.0', '0.2.1')).toBe(-1);
    expect(compareVersions('1.0', '1.0.0')).toBe(0);
  });
});

describe('fetchLatestRelease', () => {
  it('reads latest.json from the update site, uncached', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(Response.json({ version: '0.3.0', zip: 'x.zip' }));
    expect(await fetchLatestRelease(fetchImpl, 'https://site.example/ext/')).toEqual({
      version: '0.3.0',
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://site.example/ext/latest.json',
      expect.objectContaining({ cache: 'no-store' }),
    );
  });

  it('throws on a bad answer', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response('nope', { status: 404 }));
    await expect(fetchLatestRelease(fetchImpl, 'https://site.example/')).rejects.toThrow('404');
  });
});

describe('describeNativeError', () => {
  it('explains a missing native host', () => {
    expect(describeNativeError('Specified native messaging host not found.')).toMatch(
      /install line/,
    );
  });
});
