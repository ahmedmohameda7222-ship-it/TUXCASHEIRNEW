import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { FinanceAccountBalance } from '@tux/admin-contracts';
import { adminFetch } from '../lib/adminApi';
import { AdminDialog } from '../components/overlay/AdminDialog';
import { ErrorState, InlineError, LoadingState } from '../components/feedback/AdminStates';
import { useFinanceOperations } from './useFinanceOperations';
import { formatEgp, parseEgpMinor } from './money';
import { cairoToday } from './financeDates';

type Distribution = {
  batchId: string;
  accountId: string;
  accountName: string;
  date: string;
  totalMinor: number;
  allocations: { employeeId: string; displayName: string; amountMinor: number }[];
};
type Distributions = {
  owners: { employeeId: string; displayName: string }[];
  distributions: Distribution[];
};
export function ProfitDistribution({
  shopId,
  accounts,
  open,
  onClose,
  onOpen,
  ownerId,
  canRecord,
}: {
  shopId: string;
  accounts: readonly FinanceAccountBalance[];
  open: boolean;
  onClose(): void;
  onOpen(): void;
  ownerId: string;
  canRecord: boolean;
}) {
  const query = useQuery({
    queryKey: ['admin', 'finance', shopId, 'distributions', ownerId],
    queryFn: () =>
      adminFetch<Distributions>(
        '/api/admin/finance?' + new URLSearchParams({ shopId, view: 'distributions' }),
      ),
  });
  const operations = useFinanceOperations(shopId, undefined, []);
  const [source, setSource] = useState(''),
    [amounts, setAmounts] = useState<Record<string, string>>({}),
    [error, setError] = useState<string | null>(null);
  function allocations() {
    return (query.data?.owners ?? []).map((o) => ({
      employeeId: o.employeeId,
      amountMinor: parseEgpMinor(amounts[o.employeeId] || '0'),
    }));
  }
  let total: number | null = null;
  try {
    const values = allocations();
    if (values.every((a) => a.amountMinor >= 0)) {
      const sum = values.reduce((sum, a) => sum + BigInt(a.amountMinor), 0n);
      if (sum <= BigInt(Number.MAX_SAFE_INTEGER)) total = Number(sum);
    }
  } catch {
    /* invalid input not totaled */
  }
  function submit() {
    try {
      if (!source) throw new Error('Choose a source account.');
      if (total === null || total <= 0)
        throw new Error('Enter valid nonnegative allocations with a positive total.');
      setError(null);
      operations.command.mutate(
        {
          draft: {
            type: 'finance.distribution.record',
            shopId,
            accountId: source,
            allocations: allocations().filter((a) => a.amountMinor > 0),
          },
        },
        {
          onSuccess: () => {
            setAmounts({});
            setSource('');
            onClose();
          },
        },
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Distribution failed.');
    }
  }
  return (
    <>
      <section className="tux-finance-flow">
        <div className="tux-finance-list-heading">
          <h2>Profit distributions</h2>
          {canRecord ? (
            <button className="admin-secondary-button" onClick={onOpen}>
              Profit distribution
            </button>
          ) : null}
        </div>
        {query.isLoading ? <LoadingState title="Loading distributions" /> : null}
        {query.isError ? (
          <ErrorState
            title="Profit distributions unavailable"
            action={
              <button className="admin-secondary-button" onClick={() => void query.refetch()}>
                Retry
              </button>
            }
          />
        ) : null}
        {query.isSuccess && query.data.distributions.length === 0 ? (
          <p className="tux-finance-empty-row" role="status">
            No distributions yet
          </p>
        ) : null}
        {query.data?.distributions.map((d) => (
          <article key={d.batchId} className="tux-finance-day">
            <div className="tux-finance-cash">
              <strong>
                {d.date} · {d.accountName}
              </strong>
              <strong>{formatEgp(d.totalMinor)}</strong>
            </div>
            <ul className="tux-finance-ledger-list">
              {d.allocations.map((a) => (
                <li key={a.employeeId}>
                  <span>{a.displayName}</span>
                  <strong>{formatEgp(a.amountMinor)}</strong>
                </li>
              ))}
            </ul>
          </article>
        ))}
      </section>
      <AdminDialog
        open={open && canRecord}
        onOpenChange={(next) => {
          if (!next) onClose();
        }}
        title="Record profit distribution"
        variant="sheet"
        mobilePresentation="fullscreen"
        footer={
          <>
            <button className="admin-secondary-button" onClick={onClose}>
              Cancel
            </button>
            <button
              className="admin-primary-button"
              disabled={
                operations.command.isPending ||
                !query.isSuccess ||
                total === null ||
                total <= 0 ||
                !source
              }
              onClick={submit}
            >
              {operations.command.isPending ? 'Saving…' : 'Record distribution'}
            </button>
          </>
        }
      >
        <div className="tux-finance-form">
          <small>{cairoToday()}</small>
          <label>
            Source account
            <select value={source} onChange={(e) => setSource(e.target.value)}>
              <option value="">Choose account</option>
              {accounts
                .filter((a) => a.active && a.accountType !== 'PENDING_SETTLEMENT')
                .map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
            </select>
          </label>
          {query.data?.owners.map((o) => (
            <label key={o.employeeId}>
              {o.displayName}
              <input
                inputMode="decimal"
                placeholder="0.00"
                value={amounts[o.employeeId] ?? ''}
                onChange={(e) =>
                  setAmounts((prev) => ({ ...prev, [o.employeeId]: e.target.value }))
                }
              />
            </label>
          ))}
          <div className="tux-finance-cash">
            <strong>Total</strong>
            <strong>{total === null ? 'Invalid amount' : formatEgp(total)}</strong>
          </div>
          {error || operations.command.error ? (
            <InlineError>{error ?? operations.command.error?.message}</InlineError>
          ) : null}
        </div>
      </AdminDialog>
    </>
  );
}
