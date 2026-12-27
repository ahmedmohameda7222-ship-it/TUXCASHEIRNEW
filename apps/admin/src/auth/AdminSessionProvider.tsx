import type { AdminSessionResponse } from '@tux/admin-contracts';
import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type PropsWithChildren,
} from 'react';

import { AdminApiError, adminFetch } from '../lib/adminApi';
import { queryClient } from '../app/queryClient';

type LoadingState = { status: 'loading' };
type UnauthenticatedState = { status: 'unauthenticated' };
type AuthenticatedState = { status: 'authenticated'; session: AdminSessionResponse };
type UnavailableState = { status: 'unavailable'; reason: 'connection' | 'server' | 'restricted' };
export type AdminSessionState =
  LoadingState | UnauthenticatedState | AuthenticatedState | UnavailableState;

export type AdminSessionContextValue = {
  state: AdminSessionState;
  login(pin: string): Promise<void>;
  logout(): Promise<void>;
  reauthenticate(pin: string): Promise<void>;
  refresh(): Promise<void>;
};

export const AdminSessionContext = createContext<AdminSessionContextValue | null>(null);

export async function loadAdminSessionBootstrap(): Promise<
  AuthenticatedState | UnauthenticatedState | UnavailableState
> {
  try {
    const session = await adminFetch<AdminSessionResponse>('/api/admin/session');
    return { status: 'authenticated', session };
  } catch (error) {
    if (error instanceof AdminApiError && error.status === 401)
      return { status: 'unauthenticated' };
    return {
      status: 'unavailable',
      reason:
        error instanceof TypeError
          ? 'connection'
          : error instanceof AdminApiError && error.status === 403
            ? 'restricted'
            : 'server',
    };
  }
}

export function AdminSessionProvider({ children }: PropsWithChildren) {
  const [state, setState] = useState<AdminSessionState>({ status: 'loading' });

  const refresh = useCallback(async () => {
    if (state.status === 'unavailable') setState({ status: 'loading' });
    const next = await loadAdminSessionBootstrap();
    // A transient read failure must not discard an active screen or unsaved
    // form. Writes are still network- and server-authorized.
    if (
      next.status === 'unavailable' &&
      next.reason !== 'restricted' &&
      state.status === 'authenticated'
    ) {
      throw new Error('Unable to verify your Admin session. Check your connection.');
    }
    if (
      next.status === 'unauthenticated' ||
      (next.status === 'unavailable' && next.reason === 'restricted') ||
      (next.status === 'authenticated' &&
        state.status === 'authenticated' &&
        (next.session.principal.employeeId !== state.session.principal.employeeId ||
          next.session.principal.businessId !== state.session.principal.businessId))
    )
      queryClient.clear();
    setState(next);
  }, [state]);

  useEffect(() => {
    let active = true;
    void loadAdminSessionBootstrap().then((next) => {
      if (active) setState(next);
    });
    return () => {
      active = false;
    };
  }, []);

  const login = useCallback(async (pin: string) => {
    const session = await adminFetch<AdminSessionResponse>('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({ pin }),
    });
    queryClient.clear();
    setState({ status: 'authenticated', session });
  }, []);

  const logout = useCallback(async () => {
    if (state.status === 'authenticated') {
      await adminFetch<{ ok: true }>(
        '/api/admin/logout',
        { method: 'POST' },
        state.session.csrfToken,
      );
    }
    queryClient.clear();
    setState({ status: 'unauthenticated' });
  }, [state]);

  const reauthenticate = useCallback(
    async (pin: string) => {
      if (state.status !== 'authenticated') throw new Error('admin_session_required');
      await adminFetch<{ ok: true; reauthenticatedAt: string }>(
        '/api/admin/reauth',
        { method: 'POST', body: JSON.stringify({ pin }) },
        state.session.csrfToken,
      );
    },
    [state],
  );

  const value = useMemo<AdminSessionContextValue>(
    () => ({ state, login, logout, reauthenticate, refresh }),
    [state, login, logout, reauthenticate, refresh],
  );

  return <AdminSessionContext.Provider value={value}>{children}</AdminSessionContext.Provider>;
}
