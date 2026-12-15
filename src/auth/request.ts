import { authClient } from './client';

async function readSessionToken(forceRefresh = false): Promise<string | null> {
  try {
    const result = forceRefresh
      ? await authClient.getSession({ query: { disableCookieCache: true } })
      : await authClient.getSession();
    return result.data?.session?.token ?? null;
  } catch {
    return null;
  }
}

export async function getAuthHeaders(forceRefresh = false): Promise<Record<string, string>> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = await readSessionToken(forceRefresh);
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

/** Refresh a stale short-lived Neon JWT once, then retry the same API request. */
export async function fetchWithAuth(
  input: RequestInfo | URL,
  init: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  const sessionHeaders = await getAuthHeaders();
  for (const [key, value] of Object.entries(sessionHeaders)) {
    if (!headers.has(key) || key.toLowerCase() === 'authorization') headers.set(key, value);
  }

  const requestInit: RequestInit = {
    ...init,
    headers,
    credentials: init.credentials ?? 'include',
    cache: init.cache ?? 'no-store',
  };
  const response = await fetch(input, requestInit);
  if (response.status !== 401) return response;

  const refreshedHeaders = await getAuthHeaders(true);
  const refreshedToken = refreshedHeaders.Authorization;
  if (!refreshedToken || refreshedToken === headers.get('Authorization')) return response;

  const retryHeaders = new Headers(headers);
  retryHeaders.set('Authorization', refreshedToken);
  return fetch(input, { ...requestInit, headers: retryHeaders });
}
