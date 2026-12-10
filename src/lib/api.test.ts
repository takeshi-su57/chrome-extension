import { describe, expect, it, vi } from 'vitest';

import { graphqlHttpUrl, graphqlWsUrl, publishBrowserShare, signInWithPassword } from './api';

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
