import { useEffect, useState, useCallback, useRef } from 'react';
import { authClient } from './client';

export type AuthSessionResult = Awaited<ReturnType<typeof authClient.getSession>>;
export type AuthSessionData = AuthSessionResult['data'];

const AUTH_CHANGE_EVENT = 'orqestra:auth-change';

/**
 * Dispatches an auth state change event across the application and concurrent browser tabs.
 */
export function notifyAuthChange() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(AUTH_CHANGE_EVENT));
    try {
      // Trigger cross-tab storage event
      localStorage.setItem('orqestra_auth_pulse', String(Date.now()));
    } catch {
      // localStorage may be restricted or blocked in private mode
    }
  }
}

export function useAuthSession() {
  const lastSessionCheckAt = useRef(0);
  const [state, setState] = useState<{
    data: AuthSessionData;
    isPending: boolean;
    error: Error | null;
  }>({
    data: null,
    isPending: true,
    error: null,
  });

  const checkSession = useCallback(async (isMounted: () => boolean, refresh = false) => {
    try {
      const result = refresh
        ? await authClient.getSession({ query: { disableCookieCache: true } })
        : await authClient.getSession();
      if (!isMounted()) return;
      lastSessionCheckAt.current = Date.now();
      setState((current) => {
        if (result.error && current.data?.session) {
          return { ...current, isPending: false, error: null };
        }
        return {
          data: result.data,
          isPending: false,
          error: result.error ? new Error(result.error.message) : null,
        };
      });
    } catch (error: unknown) {
      if (!isMounted()) return;
      setState((current) => ({
        data: current.data,
        isPending: false,
        error: current.data?.session
          ? null
          : error instanceof Error
            ? error
            : new Error('Unable to check the authentication session.'),
      }));
    }
  }, []);

  useEffect(() => {
    let active = true;
    const isMounted = () => active;

    void checkSession(isMounted);

    const handleAuthChange = () => {
      void checkSession(isMounted);
    };

    const handleVisibility = () => {
      if (
        document.visibilityState === 'visible' &&
        Date.now() - lastSessionCheckAt.current > 5 * 60 * 1000
      ) {
        void checkSession(isMounted, true);
      }
    };

    const handleStorage = (event: StorageEvent) => {
      if (event.key === 'orqestra_auth_pulse') {
        void checkSession(isMounted);
      }
    };

    window.addEventListener(AUTH_CHANGE_EVENT, handleAuthChange);
    window.addEventListener('storage', handleStorage);
    document.addEventListener('visibilitychange', handleVisibility);
    const refreshTimer = window.setInterval(() => {
      void checkSession(isMounted, true);
    }, 15 * 60 * 1000);

    return () => {
      active = false;
      window.removeEventListener(AUTH_CHANGE_EVENT, handleAuthChange);
      window.removeEventListener('storage', handleStorage);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.clearInterval(refreshTimer);
    };
  }, [checkSession]);

  const refetch = useCallback(() => {
    const active = true;
    return checkSession(() => active);
  }, [checkSession]);

  return { ...state, refetch };
}
