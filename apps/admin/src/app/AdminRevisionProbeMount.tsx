import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useShopScope } from '../shops/ShopScopeProvider';
import { adminFetch } from '../lib/adminApi';
import { useAdminSession } from '../auth/useAdminSession';
import { registerAdminPwaDraftGuard } from './registerAdminPwa';
import { startAdminRealtimeHints } from './adminRealtimeHints';
import {
  parseAdminRevisionMap,
  startAdminRevisionProbe,
  type RevisionMap,
} from './adminRevisionProbe';
import { createAdminRevisionQueryRefresh } from './adminRevisionQueryRefresh';

/** One foreground probe for the authenticated restaurant, independent of route. */
export function AdminRevisionProbe() {
  const { scope, principal, hasUnsavedDrafts } = useShopScope();
  const client = useQueryClient();
  const { state: auth } = useAdminSession();
  const csrfToken = auth.status === 'authenticated' ? auth.session.csrfToken : undefined;
  const shopId = scope.kind === 'shop' ? scope.shopId : undefined;
  const namespace = `${principal.businessId}:${principal.employeeId}`;
  useEffect(() => registerAdminPwaDraftGuard(hasUnsavedDrafts), [hasUnsavedDrafts]);
  useEffect(() => {
    if (!shopId) return;
    const blocked = () => hasUnsavedDrafts() || client.isMutating() > 0;
    const refresh = createAdminRevisionQueryRefresh({ client, shopId, namespace, blocked });
    let latest: RevisionMap | undefined;
    const controller = startAdminRevisionProbe({
      available: () => document.visibilityState === 'visible' && navigator.onLine !== false,
      blocked,
      read: async (signal) => {
        try {
          latest = parseAdminRevisionMap(
            await adminFetch<unknown>('/api/admin/session?revisions=1', {
              signal,
              cache: 'no-store',
            }),
            shopId,
          );
          return latest;
        } catch (error) {
          refresh.reset();
          throw error;
        }
      },
      refresh: (scopes) => (latest ? refresh.refresh(scopes, latest) : Promise.resolve(false)),
    });
    const realtime = csrfToken
      ? startAdminRealtimeHints({
          shopId,
          available: () => document.visibilityState === 'visible' && navigator.onLine !== false,
          readLease: (signal) =>
            adminFetch<unknown>(
              '/api/admin/session?realtime=1',
              { method: 'POST', signal, cache: 'no-store' },
              csrfToken,
            ),
          onHint: () => controller.wake(false),
          onReconnect: () => controller.wake(false),
        })
      : undefined;
    const onVisibility = () => {
      refresh.reset();
      if (document.visibilityState === 'visible') {
        controller.wake(true);
        realtime?.wake();
      } else {
        controller.pause();
        realtime?.pause();
      }
    };
    const online = () => {
      refresh.reset();
      controller.wake(true);
      realtime?.wake();
    };
    const offline = () => {
      refresh.reset();
      controller.pause();
      realtime?.pause();
    };
    const focus = () => controller.wake(false);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    window.addEventListener('focus', focus);
    return () => {
      realtime?.stop();
      controller.stop();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offline);
      window.removeEventListener('focus', focus);
    };
  }, [shopId, namespace, client, hasUnsavedDrafts, csrfToken]);
  return null;
}
