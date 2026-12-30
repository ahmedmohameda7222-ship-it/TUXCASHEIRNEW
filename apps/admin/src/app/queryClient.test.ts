import { describe, expect, it, vi } from 'vitest';
import { MutationObserver, onlineManager } from '@tanstack/react-query';

import { AdminApiError } from '../lib/adminApi';
import { queryClient, shouldRetryAdminQuery } from './queryClient';

describe('Admin query retry policy', () => {
  it('fails an offline mutation immediately rather than queuing it for reconnect', async () => {
    onlineManager.setOnline(false);
    const send = vi.fn(async () => {
      throw new TypeError('offline');
    });
    const mutation = new MutationObserver(queryClient, { mutationFn: send });
    try {
      const attempt = mutation.mutate(undefined).catch((error: unknown) => error);
      await expect.poll(() => send.mock.calls.length).toBe(1);
      await expect(attempt).resolves.toEqual(new TypeError('offline'));
      expect(mutation.getCurrentResult().isPaused).toBe(false);
      onlineManager.setOnline(true);
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      onlineManager.setOnline(true);
      queryClient.clear();
    }
  });
  it('refreshes stale workspaces on tab focus or reconnect after external changes', () => {
    expect(queryClient.getDefaultOptions().queries?.refetchOnWindowFocus).toBe(true);
    expect(queryClient.getDefaultOptions().queries?.refetchOnReconnect).toBe(true);
  });

  it.each([400, 401, 403, 404, 409, 422])('does not retry HTTP %i', (status) => {
    expect(shouldRetryAdminQuery(0, new AdminApiError(status, 'rejected'))).toBe(false);
  });

  it('does not retry a read discarded because its session or search changed', () => {
    expect(shouldRetryAdminQuery(0, new DOMException('Session changed', 'AbortError'))).toBe(false);
  });

  it('allows at most one retry for transient failures', () => {
    expect(shouldRetryAdminQuery(0, new AdminApiError(503, 'unavailable'))).toBe(true);
    expect(shouldRetryAdminQuery(1, new AdminApiError(503, 'unavailable'))).toBe(false);
    expect(shouldRetryAdminQuery(0, new Error('network'))).toBe(true);
    expect(shouldRetryAdminQuery(1, new Error('network'))).toBe(false);
  });
});
