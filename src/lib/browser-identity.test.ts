import { beforeEach, describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';

import {
  browserIdItem,
  browserIdentity,
  browserLabelItem,
  cleanBrowserLabel,
  defaultBrowserLabel,
} from './browser-identity';

describe('browser identity', () => {
  beforeEach(() => {
    fakeBrowser.reset();
  });

  it('makes an id once and keeps it', async () => {
    const first = await browserIdentity();
    expect(first.browserId).toMatch(/^[0-9a-f-]{36}$/);
    expect(await browserIdItem.getValue()).toBe(first.browserId);
    expect((await browserIdentity()).browserId).toBe(first.browserId);
  });

  it('uses the name the person gave, else a default', async () => {
    expect((await browserIdentity()).browserLabel).toMatch(/^Chrome/);
    await browserLabelItem.setValue('  Work   laptop ');
    expect((await browserIdentity()).browserLabel).toBe('Work laptop');
  });

  it('tidies a typed name and names the platform', () => {
    expect(cleanBrowserLabel(`a\n${'b'.repeat(100)}`)).toHaveLength(60);
    expect(defaultBrowserLabel({ userAgentData: { platform: 'Windows' } })).toBe(
      'Chrome on Windows',
    );
    expect(defaultBrowserLabel({ platform: 'MacIntel' })).toBe('Chrome on macOS');
    expect(defaultBrowserLabel({ platform: 'Linux x86_64' })).toBe('Chrome on Linux');
    expect(defaultBrowserLabel({})).toBe('Chrome');
  });
});
