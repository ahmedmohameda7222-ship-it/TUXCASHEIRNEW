import type { QueryClient } from '@tanstack/react-query';
import { isRevisionAffectedQuery, type RevisionMap, type Scope } from './adminRevisionProbe';

/** A slow list/detail read must not delay an independent authoritative balance or
 * KPI. Remember the queries refreshed for this exact revision, but do not accept
 * the revision until every affected query has become safe to invalidate. */
export function createAdminRevisionQueryRefresh(input: {
  client: QueryClient;
  shopId: string;
  namespace: string;
  blocked: () => boolean;
}) {
  type Attempt = { key: string; completed: Set<string> };
  let attempt: Attempt | undefined;
  return {
    reset() {
      attempt = undefined;
    },
    async refresh(scopes: readonly Scope[], latest: RevisionMap): Promise<boolean> {
      if (input.blocked()) return false;
      const key = scopes.map((scope) => `${scope}:${latest[scope]}`).join('|');
      if (attempt?.key !== key) attempt = { key, completed: new Set<string>() };
      const current = attempt;
      const pending = input.client.getQueryCache().findAll({
        predicate: (query) =>
          isRevisionAffectedQuery(query.queryKey, input.shopId, input.namespace, scopes) &&
          !current.completed.has(query.queryHash),
      });
      const idle = new Set(
        pending
          .filter((query) => query.state.fetchStatus === 'idle')
          .map((query) => query.queryHash),
      );
      if (idle.size > 0) {
        // Inactive caches become stale; active idle queries fetch exactly once.
        // An older request already in flight is deferred, never cancelled or
        // treated as proof that it observed the latest committed revision.
        await input.client.invalidateQueries(
          { predicate: (query) => idle.has(query.queryHash), refetchType: 'active' },
          { cancelRefetch: false, throwOnError: true },
        );
        if (attempt !== current) return false;
        for (const hash of idle) current.completed.add(hash);
      }
      if (pending.some((query) => !current.completed.has(query.queryHash))) return false;
      attempt = undefined;
      return true;
    },
  };
}
