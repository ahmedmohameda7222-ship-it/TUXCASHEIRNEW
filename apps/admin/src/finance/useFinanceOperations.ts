import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';

import { useAdminSession } from '../auth/useAdminSession';
import { AdminApiError, adminFetch } from '../lib/adminApi';
import { createRetainedCommandIds } from '../lib/retainedCommandIds';

export type FinanceDayRow = {
  readonly id: string;
  readonly shop_id: string;
  readonly status: 'OPEN' | 'CLOSED';
  readonly started_at: string;
  readonly ended_at: string | null;
};
export type FinanceOperationDraft = Readonly<Record<string, unknown>> & {
  readonly type: string;
  readonly shopId: string;
};

export type FinanceOperationsView = 'days' | 'expenses' | 'categories' | 'owner-summary';

export function useFinanceOperations(
  shopId: string | undefined,
  _businessDayId: string | undefined,
  views: readonly FinanceOperationsView[],
  expenseRange?: { from: string; to: string },
) {
  const session = useAdminSession();
  const cache = useQueryClient();
  const namespace =
    session.state.status === 'authenticated'
      ? `${session.state.session.principal.businessId}:${session.state.session.principal.employeeId}`
      : 'unauthenticated';
  const commands = useMemo(() => createRetainedCommandIds(namespace), [namespace]);
  const path = (view: string, extra = '') =>
    `/api/admin/finance?shopId=${encodeURIComponent(shopId!)}&view=${view}${extra}`;

  const daysQuery = useQuery({
    queryKey: ['admin', 'finance-ops', namespace, shopId, 'days'],
    enabled: Boolean(shopId && views.includes('days')),
    queryFn: () => adminFetch<{ days: FinanceDayRow[] }>(path('days')),
  });
  const expensesQuery = useQuery({
    queryKey: ['admin', 'finance-ops', namespace, shopId, 'expenses', expenseRange],
    enabled:
      session.state.status === 'authenticated' && Boolean(shopId && views.includes('expenses')),
    refetchInterval: 30000,
    refetchIntervalInBackground: false,
    queryFn: () =>
      adminFetch<{
        paidMinor?: number;
        trackedPaidMinor?: number;
        manualMinor?: number;
        salaryMinor?: number;
        purchaseMinor?: number;
        truncated?: boolean;
        expenses: Array<{
          id: string;
          shop_id: string;
          business_day_id: string;
          description: string;
          amount_minor: number;
          created_at: string;
          source?: 'MANUAL' | 'EMPLOYEE_SALARY' | 'PURCHASE_PAYMENT';
          finance_account_id?: string | null;
          paid_from?: string | null;
          payment_date?: string | null;
        }>;
      }>(path('expenses', expenseRange ? '&' + new URLSearchParams(expenseRange) : '')),
  });
  const categoriesQuery = useQuery({
    queryKey: ['admin', 'finance-ops', namespace, shopId, 'categories'],
    enabled: Boolean(shopId && views.includes('categories')),
    queryFn: () =>
      adminFetch<{ categories: Array<{ id: string; name: string }> }>(path('categories')),
  });
  const ownerSummaryQuery = useQuery({
    queryKey: ['admin', 'finance-ops', namespace, shopId, 'owner-summary'],
    enabled: Boolean(shopId && views.includes('owner-summary')),
    queryFn: () =>
      adminFetch<{
        summaries: Array<{
          id: string;
          business_day_id: string;
          summary: Readonly<Record<string, unknown>>;
          generated_at: string;
        }>;
      }>(path('owner-summary')),
  });

  const command = useMutation({
    mutationFn: async (input: { draft: FinanceOperationDraft }) => {
      if (session.state.status !== 'authenticated') throw new Error('session_required');
      const { draft } = input;
      const token = session.state.session.csrfToken;
      const commandId = commands.forIntent(draft.type, draft);
      try {
        const result = await adminFetch<Readonly<Record<string, unknown>>>(
          '/api/admin/finance',
          {
            method: 'POST',
            body: JSON.stringify({
              ...draft,
              commandId,
            }),
          },
          token,
        );
        if (result['state'] !== 'PENDING_APPROVAL') {
          commands.complete(draft.type, draft);
        }
        return result;
      } catch (error) {
        if (
          error instanceof AdminApiError &&
          error.status < 500 &&
          error.status !== 408 &&
          error.status !== 429
        ) {
          commands.complete(draft.type, draft);
        }
        throw error;
      }
    },
    onSuccess: async () => {
      await Promise.all([
        cache.invalidateQueries({ queryKey: ['admin', 'finance-ops', namespace, shopId] }),
        cache.invalidateQueries({ queryKey: ['admin', 'finance', shopId] }),
        cache.invalidateQueries({ queryKey: ['admin', 'reports', namespace] }),
      ]);
    },
  });
  return {
    daysQuery,
    expensesQuery,
    categoriesQuery,
    ownerSummaryQuery,
    command,
  };
}

/** Fetches only Owner Summary. Other Finance views stay disabled. */
export function useOwnerSummary(shopId: string | undefined) {
  return useFinanceOperations(shopId, undefined, ['owner-summary']).ownerSummaryQuery;
}
