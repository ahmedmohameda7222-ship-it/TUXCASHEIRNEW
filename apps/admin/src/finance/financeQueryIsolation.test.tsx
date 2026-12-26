import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { useOwnerSummary, useFinanceOperations } from './useFinanceOperations';
import { useFinance } from './useFinance';

const mock = vi.hoisted(() => ({
  requests: [] as string[],
  keys: [] as unknown[][],
  polling: [] as Array<{
    key: unknown[];
    interval: number | undefined;
    inBackground: boolean | undefined;
  }>,
  principal: 'employee-one',
}));
vi.mock('@tanstack/react-query', () => ({
  useQuery: (options: {
    enabled: boolean;
    queryFn: () => Promise<unknown>;
    queryKey: unknown[];
    refetchInterval?: number;
    refetchIntervalInBackground?: boolean;
  }) => {
    if (options.enabled) {
      mock.keys.push(options.queryKey);
      mock.polling.push({
        key: options.queryKey,
        interval: options.refetchInterval,
        inBackground: options.refetchIntervalInBackground,
      });
      void options.queryFn();
    }
    return { data: undefined, isLoading: false, isError: false, refetch: vi.fn() };
  },
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock('../auth/useAdminSession', () => ({
  useAdminSession: () => ({
    state: {
      status: 'authenticated',
      session: { principal: { businessId: 'business-one', employeeId: mock.principal } },
    },
  }),
}));
vi.mock('../lib/adminApi', () => ({
  AdminApiError: class extends Error {},
  adminFetch: (path: string) => {
    mock.requests.push(path);
    return Promise.resolve(
      path.includes('view=account-history')
        ? { accountId: 'account-one', movements: [] }
        : { summaries: [] },
    );
  },
}));

function OwnerSummaryConsumer() {
  useOwnerSummary('32000000-0000-4000-8000-000000000001');
  return <div>Owner Summary</div>;
}

function MoneyConsumer() {
  useFinance('32000000-0000-4000-8000-000000000001', 'account-one');
  return <div>Money</div>;
}

function ExpensesConsumer() {
  useFinanceOperations('32000000-0000-4000-8000-000000000001', undefined, ['expenses']);
  return <div>Expenses</div>;
}
describe('Finance query activation', () => {
  it('only foreground-refreshes visible balance, account history and expenses every 30 seconds', () => {
    mock.polling.length = 0;
    renderToStaticMarkup(<MoneyConsumer />);
    renderToStaticMarkup(<ExpensesConsumer />);
    expect(mock.polling).toHaveLength(3);
    for (const entry of mock.polling) {
      expect(entry.interval).toBe(30000);
      expect(entry.inBackground).toBe(false);
    }
  });
  it('isolates cached balances and account movement history by authenticated principal', () => {
    mock.keys.length = 0;
    mock.principal = 'employee-one';
    renderToStaticMarkup(<MoneyConsumer />);
    const first = mock.keys.splice(0);
    mock.principal = 'employee-two';
    renderToStaticMarkup(<MoneyConsumer />);
    expect(first).toHaveLength(2);
    expect(mock.keys).toHaveLength(2);
    expect(first[0]).not.toEqual(mock.keys[0]);
    expect(first[1]).not.toEqual(mock.keys[1]);
  });

  it('issues only one Owner Summary GET with no incidental Finance requests', () => {
    mock.requests.length = 0;
    renderToStaticMarkup(<OwnerSummaryConsumer />);
    expect(mock.requests).toHaveLength(1);
    expect(mock.requests[0]).toContain('view=owner-summary');
    for (const unrelated of [
      'days',
      'day-history',
      'expenses',
      'categories',
      'settlements',
      'recurring',
    ]) {
      expect(mock.requests[0]).not.toContain(`view=${unrelated}`);
    }
  });
});
