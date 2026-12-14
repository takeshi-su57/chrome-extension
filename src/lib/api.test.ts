import { describe, expect, it, vi } from 'vitest';

import {
  browserShareCommandsSubscription,
  graphqlHttpUrl,
  graphqlWsUrl,
  isUnknownToServer,
  pendingBrowserShareCommands,
  publishBrowserShare,
  reportBrowserShareCommand,
  signInWithPassword,
} from './api';

describe('GraphQL URLs', () => {
  it('maps https to wss and http to ws', () => {
    expect(graphqlHttpUrl('https://api.example.com')).toBe('https://api.example.com/graphql');
    expect(graphqlWsUrl('https://api.example.com')).toBe('wss://api.example.com/graphql');
    expect(graphqlWsUrl('http://localhost:3998')).toBe('ws://localhost:3998/graphql');
  });
});

describe('signInWithPassword', () => {
  it('returns the sign-in result', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(
      Response.json({
        data: {
          signInWithPassword: { status: 'Active', accessToken: 'jwt', displayName: 'Ann' },
        },
      }),
    );
    const result = await signInWithPassword('https://api.example.com', 'a@b.c', 'pw', fetchImpl);
    expect(result).toEqual({ status: 'Active', accessToken: 'jwt', displayName: 'Ann' });
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.example.com/graphql');
    expect(JSON.parse(init.body as string)).toMatchObject({
      variables: { email: 'a@b.c', password: 'pw' },
    });
  });

  it('throws the server error message', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(Response.json({ errors: [{ message: 'Wrong email or password.' }] }));
    await expect(
      signInWithPassword('https://api.example.com', 'a@b.c', 'bad', fetchImpl),
    ).rejects.toThrow('Wrong email or password.');
  });
});

describe('publishBrowserShare', () => {
  it('posts the input with the bearer token', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(Response.json({ data: { publishBrowserShare: true } }));
    const input = { sharing: false, tabs: [] };
    await publishBrowserShare('https://api.example.com', 'jwt', input, fetchImpl);
    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.example.com/graphql');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer jwt');
    const body = JSON.parse(init.body as string) as { query: string; variables: unknown };
    expect(body.query).toContain('publishBrowserShare(input: $input)');
    expect(body.variables).toEqual({ input });
  });

  it('throws the server error message', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(Response.json({ errors: [{ message: 'Forbidden' }] }));
    await expect(
      publishBrowserShare('https://api.example.com', 'jwt', { sharing: true, tabs: [] }, fetchImpl),
    ).rejects.toThrow('Forbidden');
  });
});

describe('browser share commands', () => {
  it('asks for the commands the server still waits on', async () => {
    const command = { id: 'c1', type: 'highlight', tabId: null, ref: 'e4', issuedAt: 'now' };
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(Response.json({ data: { pendingBrowserShareCommands: [command] } }));
    await expect(
      pendingBrowserShareCommands('https://api.example.com', 'jwt', 'control', fetchImpl),
    ).resolves.toEqual([command]);
    const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer jwt');
    expect(JSON.parse(init.body as string)).toMatchObject({ variables: {} });
  });

  it('asks only for this browser’s commands from a server that tells browsers apart', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(Response.json({ data: { pendingBrowserShareCommands: [] } }));
    await pendingBrowserShareCommands(
      'https://api.example.com',
      'jwt',
      'browsers',
      fetchImpl,
      'b1',
    );
    const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string) as { query: string; variables: unknown };
    expect(body.query).toContain('pendingBrowserShareCommands(browserId: $browserId)');
    expect(body.variables).toEqual({ browserId: 'b1' });
    expect(browserShareCommandsSubscription('browsers')).toContain(
      'browserShareCommands(browserId: $browserId)',
    );
    expect(browserShareCommandsSubscription('control')).not.toContain('browserId');
  });

  it('answers a command, and throws the server’s message when refused', async () => {
    const ok = vi
      .fn()
      .mockResolvedValue(Response.json({ data: { reportBrowserShareCommand: true } }));
    await reportBrowserShareCommand('https://api.example.com', 'jwt', { id: 'c1', ok: true }, ok);
    const [, init] = ok.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toMatchObject({
      variables: { input: { id: 'c1', ok: true } },
    });
    const refused = vi
      .fn()
      .mockResolvedValue(Response.json({ errors: [{ message: 'Unauthorized' }], data: null }));
    await expect(
      reportBrowserShareCommand('https://api.example.com', 'jwt', { id: 'c1', ok: true }, refused),
    ).rejects.toThrow('Unauthorized');
  });

  it('recognises a server that is older than this extension', () => {
    expect(
      isUnknownToServer('Field "elements" is not defined by type "BrowserSnapshotInput".'),
    ).toBe(true);
    expect(isUnknownToServer('Cannot query field "id" on type "BrowserShareCommand".')).toBe(true);
    expect(isUnknownToServer('Unauthorized')).toBe(false);
    expect(browserShareCommandsSubscription()).toContain('targetText value pageId');
    expect(browserShareCommandsSubscription('control')).toContain('targetText value pageId');
    expect(browserShareCommandsSubscription('elements')).toContain('id type tabId ref issuedAt');
    expect(browserShareCommandsSubscription('elements')).not.toContain('pageId');
    expect(browserShareCommandsSubscription('legacy')).not.toMatch(/\bid\b|\bref\b/);
  });
});
