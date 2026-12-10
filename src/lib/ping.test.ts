import { describe, expect, it, vi } from 'vitest';

import { pingServer } from './ping';

describe('pingServer', () => {
  it('reports a reachable server', async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    const result = await pingServer('https://app.example.com', { fetchImpl });
    expect(result).toMatchObject({ ok: true, status: 200 });
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://app.example.com',
      expect.objectContaining({ method: 'HEAD', credentials: 'omit' }),
    );
  });

  it('counts a 404 at the root as up, and a 5xx as down', async () => {
    const notFound = vi.fn().mockResolvedValue(new Response(null, { status: 404 }));
    expect(await pingServer('https://api.example.com', { fetchImpl: notFound })).toMatchObject({
      ok: true,
      status: 404,
    });
    const badGateway = vi.fn().mockResolvedValue(new Response(null, { status: 502 }));
    expect(await pingServer('https://api.example.com', { fetchImpl: badGateway })).toMatchObject({
      ok: false,
      status: 502,
    });
  });

  it('reports a network failure without throwing', async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    const result = await pingServer('https://down.example.com', { fetchImpl });
    expect(result).toMatchObject({ ok: false, status: null, error: 'Failed to fetch' });
  });
});
