import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authClient } from '@/auth/client';
import { fetchWithAuth } from '@/auth/request';

vi.mock('@/auth/client', () => ({
  authClient: { getSession: vi.fn() },
}));

describe('authenticated API requests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('refreshes an expired JWT and retries the request once', async () => {
    vi.mocked(authClient.getSession)
      .mockResolvedValueOnce({
        data: { session: { token: 'expired-token' } },
        error: null,
      } as Awaited<ReturnType<typeof authClient.getSession>>)
      .mockResolvedValueOnce({
        data: { session: { token: 'fresh-token' } },
        error: null,
      } as Awaited<ReturnType<typeof authClient.getSession>>);

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('expired', { status: 401 }))
      .mockResolvedValueOnce(new Response('{"ok":true}', { status: 200 }));

    const response = await fetchWithAuth('/api/workspace', {
      method: 'PUT',
      body: '{"payload":{}}',
    });

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get('Authorization')).toBe('Bearer expired-token');
    expect(new Headers(fetchMock.mock.calls[1]?.[1]?.headers).get('Authorization')).toBe('Bearer fresh-token');
    expect(authClient.getSession).toHaveBeenNthCalledWith(2, {
      query: { disableCookieCache: true },
    });
  });
});
