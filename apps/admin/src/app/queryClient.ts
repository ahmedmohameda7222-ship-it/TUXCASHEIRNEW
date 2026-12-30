import { QueryClient } from '@tanstack/react-query';

import { AdminApiError } from '../lib/adminApi';

export function shouldRetryAdminQuery(failureCount: number, error: unknown): boolean {
  if (failureCount >= 1 || (error instanceof Error && error.name === 'AbortError')) return false;
  if (error instanceof AdminApiError) return error.status >= 500;
  return true;
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      retry: shouldRetryAdminQuery,
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
    },
    mutations: {
      // Do not pause a mutation and execute it later after reconnect.
      networkMode: 'always',
      retry: false,
    },
  },
});
