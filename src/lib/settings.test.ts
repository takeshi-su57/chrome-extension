import { beforeEach, describe, expect, it } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';

import {
  DEFAULT_SERVER_URL,
  agentsPageUrl,
  normaliseServerUrl,
  originPattern,
  serverUrlItem,
} from './settings';

describe('normaliseServerUrl', () => {
  it('keeps only the origin', () => {
    expect(normaliseServerUrl(' https://app.example.com/some/path?q=1 ')).toBe(
      'https://app.example.com',
    );
  });

  it('allows http only for localhost', () => {
    expect(normaliseServerUrl('http://localhost:3101')).toBe('http://localhost:3101');
    expect(() => normaliseServerUrl('http://example.com')).toThrow(/https/);
  });

  it('rejects garbage', () => {
    expect(() => normaliseServerUrl('not a url')).toThrow(/valid/);
  });
});

describe('originPattern', () => {
  it('drops the port, which match patterns ignore anyway', () => {
    expect(originPattern('http://localhost:3101')).toBe('http://localhost/*');
  });
});

describe('serverUrlItem', () => {
  beforeEach(() => {
    fakeBrowser.reset();
  });

  it('falls back to the default and persists changes', async () => {
    expect(await serverUrlItem.getValue()).toBe(DEFAULT_SERVER_URL);
    await serverUrlItem.setValue('https://other.example');
    expect(await serverUrlItem.getValue()).toBe('https://other.example');
  });
});

describe('agentsPageUrl', () => {
  it('knows the web app of LuckyPlans servers, and of no other', () => {
    expect(agentsPageUrl('https://v0.api.luckyplans.xyz')).toBe(
      'https://app.luckyplans.xyz/extension/agents',
    );
    expect(agentsPageUrl('http://localhost:3000')).toBeNull();
    expect(agentsPageUrl('https://notluckyplans.xyz')).toBeNull();
    expect(agentsPageUrl('not a url')).toBeNull();
  });
});
