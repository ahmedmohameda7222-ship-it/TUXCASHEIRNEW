import { isAdminPermission, isAdminRole, type AdminSessionResponse } from '@tux/admin-contracts';
import {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useRef,
  type PropsWithChildren,
} from 'react';

import {
  AdminApiError,
  adminFetch,
  advanceAdminSessionEpoch,
  subscribeAdminSessionRevocation,
} from '../lib/adminApi';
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

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseAdminSessionResponse(value: unknown): AdminSessionResponse {
  if (
    !record(value) ||
    typeof value.csrfToken !== 'string' ||
    value.csrfToken.length !== 64 ||
    value.csrfToken.trim() !== value.csrfToken ||
    !record(value.principal)
  ) {
    throw new AdminApiError(502, 'admin_session_response_invalid');
  }
  const p = value.principal;
  if (
    !isNonEmptyString(p.employeeId) ||
    !isNonEmptyString(p.businessId) ||
    !isNonEmptyString(p.role) ||
    !isAdminRole(p.role) ||
    !Array.isArray(p.permissions) ||
    !p.permissions.every(
      (permission) => typeof permission === 'string' && isAdminPermission(permission),
    ) ||
    !Array.isArray(p.shopIds) ||
    !p.shopIds.every(isNonEmptyString) ||
    (p.displayName !== undefined && typeof p.displayName !== 'string') ||
    (p.shopSummaries !== undefined &&
      (!Array.isArray(p.shopSummaries) ||
        !p.shopSummaries.every(
          (shop) =>
            record(shop) &&
            isNonEmptyString(shop.id) &&
            isNonEmptyString(shop.name) &&
            typeof shop.active === 'boolean' &&
            typeof shop.temporaryClosed === 'boolean',
        )))
  ) {
    throw new AdminApiError(502, 'admin_session_response_invalid');
  }
  return value as unknown as AdminSessionResponse;
}

export async function loadAdminSessionBootstrap(): Promise<
  AuthenticatedState | UnauthenticatedState | UnavailableState
> {
  try {
    const session = parseAdminSessionResponse(await adminFetch<unknown>('/api/admin/session'));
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

  const generation = useRef(0);

  const invalidateSession = useCallback(() => {
    generation.current += 1;
    advanceAdminSessionEpoch();
    queryClient.clear();
    setState({ status: 'unauthenticated' });
  }, []);

  useEffect(() => subscribeAdminSessionRevocation(invalidateSession), [invalidateSession]);

  const refresh = useCallback(async () => {
    const currentGeneration = generation.current;
    if (state.status === 'unavailable') setState({ status: 'loading' });
    const next = await loadAdminSessionBootstrap();
    if (generation.current !== currentGeneration) return;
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
          next.session.principal.businessId !== state.session.principal.businessId ||
          next.session.principal.role !== state.session.principal.role ||
          next.session.principal.permissions.join(',') !==
            state.session.principal.permissions.join(',') ||
          next.session.principal.shopIds.join(',') !== state.session.principal.shopIds.join(',')))
    ) {
      generation.current += 1;
      advanceAdminSessionEpoch();
      queryClient.clear();
    }
    setState(next);
  }, [state]);

  useEffect(() => {
    let active = true;
    const currentGeneration = generation.current;
    void loadAdminSessionBootstrap().then((next) => {
      if (active && generation.current === currentGeneration) setState(next);
    });
    return () => {
      active = false;
    };
  }, []);

  const login = useCallback(async (pin: string) => {
    const session = parseAdminSessionResponse(
      await adminFetch<unknown>('/api/admin/login', {
        method: 'POST',
        body: JSON.stringify({ pin }),
      }),
    );
    generation.current += 1;
    advanceAdminSessionEpoch();
    queryClient.clear();
    setState({ status: 'authenticated', session });
  }, []);

  const logout = useCallback(async () => {
    const currentGeneration = generation.current;
    if (state.status === 'authenticated') {
      try {
        await adminFetch<{ ok: true }>(
          '/api/admin/logout',
          { method: 'POST' },
          state.session.csrfToken,
        );
      } catch (error) {
        if (generation.current !== currentGeneration) return;
        if (!(error instanceof AdminApiError && error.status === 401)) throw error;
        // Already revoked/expired; locally lock and do not show a false logout failure.
      }
    }
    if (generation.current === currentGeneration) invalidateSession();
  }, [state, invalidateSession]);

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
