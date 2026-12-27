import { useEffect } from 'react';
import { useQueryClient, type Query } from '@tanstack/react-query';
import { useShopScope } from '../shops/ShopScopeProvider';
import { adminFetch } from '../lib/adminApi';
import {
  isRevisionAffectedQuery,
  parseAdminRevisionMap,
  startAdminRevisionProbe,
} from './adminRevisionProbe';

/** One foreground probe for the authenticated restaurant, independent of route. */
export function AdminRevisionProbe() {
  const { scope, principal, hasUnsavedDrafts } = useShopScope();
  const client = useQueryClient();
  const shopId = scope.kind === 'shop' ? scope.shopId : undefined;
  const namespace = `${principal.businessId}:${principal.employeeId}`;
  useEffect(() => {
    if (!shopId) return;
    const blocked = () => hasUnsavedDrafts() || client.isMutating() > 0;
    const controller = startAdminRevisionProbe({
      available: () => document.visibilityState === 'visible' && navigator.onLine !== false,
      blocked,
      read: async (signal) =>
        parseAdminRevisionMap(
          await adminFetch<unknown>('/api/admin/session?revisions=1', {
            signal,
            cache: 'no-store',
          }),
          shopId,
        ),
      refresh: async (scopes) => {
        const predicate = ({ queryKey }: Query) =>
          isRevisionAffectedQuery(queryKey, shopId, namespace, scopes);
        if (client.isFetching({ predicate }) || blocked()) return false;
        // Never cancel an authoritative fetch or erase local draft/form state.
        // Inactive matching caches are only marked stale.
        await client.invalidateQueries(
          { predicate, refetchType: 'active' },
          {
            cancelRefetch: false,
            throwOnError: true,
          },
        );
        return true;
      },
    });
    const onVisibility = () =>
      document.visibilityState === 'visible' ? controller.wake(true) : controller.pause();
    const online = () => controller.wake(true);
    const offline = () => controller.pause();
    const focus = () => controller.wake(false);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('online', online);
    window.addEventListener('offline', offline);
    window.addEventListener('focus', focus);
    return () => {
      controller.stop();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', online);
      window.removeEventListener('offline', offline);
      window.removeEventListener('focus', focus);
    };
  }, [shopId, namespace, client, hasUnsavedDrafts]);
  return null;
}
