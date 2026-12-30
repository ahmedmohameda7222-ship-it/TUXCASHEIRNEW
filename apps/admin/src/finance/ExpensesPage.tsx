import './finance.css';
import { FinanceSectionNav } from './FinanceSectionNav';
import { useState } from 'react';
import {
  EmptyState,
  ErrorState,
  InlineError,
  LoadingState,
} from '../components/feedback/AdminStates';
import { PageScaffold } from '../components/layout/PageScaffold';
import { AdminDialog } from '../components/overlay/AdminDialog';
import { useShopScope, useUnsavedShopDraft } from '../shops/ShopScopeProvider';
import { formatEgp, parseEgpMinor } from './money';
import { useFinance } from './useFinance';
import { useFinanceOperations } from './useFinanceOperations';
import { cairoToday, rangeForPeriod } from './financeDates';
import { AdminMetricStrip } from '../components/layout/AdminMetricStrip';

export function ExpensesPage() {
  const { scope, principal } = useShopScope();
  const shopId = scope.kind === 'shop' ? scope.shopId : undefined;
  const finance = useFinance(shopId, null);
  const [period, setPeriod] = useState<'day' | 'week' | 'month' | 'year'>('month');
  const [date, setDate] = useState(cairoToday());
  const range = rangeForPeriod(period, date);
  const operations = useFinanceOperations(shopId, undefined, ['days', 'expenses', 'categories'], {
    from: range.startDate,
    to: range.endDate,
  });
  const [open, setOpen] = useState(false),
    [amount, setAmount] = useState(''),
    [note, setNote] = useState(''),
    [category, setCategory] = useState(''),
    [account, setAccount] = useState(''),
    [error, setError] = useState<string | null>(null);
  useUnsavedShopDraft(open);
  const [filter, setFilter] = useState<'ALL' | 'MANUAL' | 'EMPLOYEE_SALARY' | 'PURCHASE_PAYMENT'>(
    'ALL',
  );
  const day = operations.daysQuery.data?.days.find((day) => day.status === 'OPEN');
  const accounts = finance.workspaceQuery.data?.accounts.filter((a) => a.active) ?? [];
  const categories = operations.categoriesQuery.data?.categories ?? [];
  const canPost = principal.permissions.includes('finance.adjust');
  const list =
    operations.expensesQuery.data?.expenses.filter(
      (e) => filter === 'ALL' || (e.source ?? 'MANUAL') === filter,
    ) ?? [];
  function submit() {
    if (!shopId) return;
    try {
      const amountMinor = parseEgpMinor(amount);
      if (amountMinor <= 0) throw new Error('Enter a positive amount.');
      if (!note.trim()) throw new Error('Enter a short note.');
      if (!account) throw new Error('Choose an account.');
      if (!day) throw new Error('No open business day.');
      setError(null);
      operations.command.mutate(
        {
          draft: {
            type: 'finance.expense.post',
            shopId,
            businessDayId: day.id,
            amountMinor,
            description: note.trim(),
            reason: note.trim(),
            accountId: account,
            categoryId: category || null,
            receiptReference: null,
            expenseDate: cairoToday(),
          },
        },
        {
          onSuccess: () => {
            setOpen(false);
            setAmount('');
            setNote('');
            setAccount('');
            setCategory('');
          },
        },
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unable to record expense.');
    }
  }
  return (
    <PageScaffold
      title="Finance"
      className="tux-finance-page"
      primaryAction={
        shopId && canPost ? (
          <button
            className="admin-primary-button"
            onClick={() => {
              setError(null);
              operations.command.reset();
              setOpen(true);
            }}
          >
            Record expense
          </button>
        ) : undefined
      }
    >
      <FinanceSectionNav active="expenses" />
      {!shopId ? (
        <EmptyState title="Restaurant unavailable" />
      ) : (
        <section className="tux-finance-flow">
          <div className="tux-finance-list-heading tux-finance-expense-toolbar">
            <h2>Expense history</h2>
            <div className="tux-finance-date-controls">
              <label>
                Source{' '}
                <select
                  aria-label="Expense source"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value as typeof filter)}
                >
                  <option value="ALL">All expenses</option>
                  <option value="MANUAL">Manual</option>
                  <option value="EMPLOYEE_SALARY">Salaries</option>
                  <option value="PURCHASE_PAYMENT">Purchases</option>
                </select>
              </label>
              <label>
                Period
                <select value={period} onChange={(e) => setPeriod(e.target.value as typeof period)}>
                  {(['day', 'week', 'month', 'year'] as const).map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Date
                <input
                  type="date"
                  value={date}
                  onChange={(e) => {
                    if (e.target.value) setDate(e.target.value);
                  }}
                />
              </label>
            </div>
          </div>
          {operations.expensesQuery.isSuccess &&
          operations.expensesQuery.data.paidMinor !== undefined ? (
            <AdminMetricStrip
              label="Expenses by source"
              metrics={[
                {
                  id: 'all',
                  label: 'Total paid',
                  value: formatEgp(operations.expensesQuery.data.paidMinor),
                  onSelect: () => setFilter('ALL'),
                  selected: filter === 'ALL',
                },
                {
                  id: 'manual',
                  label: 'Manual',
                  value:
                    operations.expensesQuery.data.manualMinor === undefined
                      ? null
                      : formatEgp(operations.expensesQuery.data.manualMinor),
                  onSelect: () => setFilter('MANUAL'),
                  selected: filter === 'MANUAL',
                },
                {
                  id: 'salary',
                  label: 'Salaries',
                  value:
                    operations.expensesQuery.data.salaryMinor === undefined
                      ? null
                      : formatEgp(operations.expensesQuery.data.salaryMinor),
                  onSelect: () => setFilter('EMPLOYEE_SALARY'),
                  selected: filter === 'EMPLOYEE_SALARY',
                },
                {
                  id: 'purchase',
                  label: 'Purchases',
                  value:
                    operations.expensesQuery.data.purchaseMinor === undefined
                      ? null
                      : formatEgp(operations.expensesQuery.data.purchaseMinor),
                  onSelect: () => setFilter('PURCHASE_PAYMENT'),
                  selected: filter === 'PURCHASE_PAYMENT',
                },
              ]}
            />
          ) : null}
          {operations.expensesQuery.data?.paidMinor !== undefined &&
          operations.expensesQuery.data?.trackedPaidMinor !== undefined ? (
            <div className="tux-finance-cash">
              <span>Paid outside tracked accounts</span>
              <strong>
                {formatEgp(
                  BigInt(operations.expensesQuery.data.paidMinor) -
                    BigInt(operations.expensesQuery.data.trackedPaidMinor),
                )}
              </strong>
            </div>
          ) : null}
          {operations.expensesQuery.data?.truncated ? (
            <p role="status">
              Showing the latest 500 records. Select a shorter period to view older entries.
            </p>
          ) : null}
          {operations.expensesQuery.isLoading ? <LoadingState title="Loading expenses" /> : null}
          {operations.expensesQuery.isError ? (
            <ErrorState
              title="Expenses unavailable"
              action={
                <button
                  className="admin-secondary-button"
                  onClick={() => void operations.expensesQuery.refetch()}
                >
                  Retry
                </button>
              }
            />
          ) : null}
          {operations.expensesQuery.isSuccess && list.length === 0 ? (
            <EmptyState title="No expenses recorded" />
          ) : null}
          <ul className="tux-finance-ledger-list">
            {list.map((e) => (
              <li key={e.id}>
                <div>
                  <strong>{e.description}</strong>
                  <small>
                    {e.source === 'EMPLOYEE_SALARY'
                      ? 'Salary'
                      : e.source === 'PURCHASE_PAYMENT'
                        ? 'Purchase'
                        : 'Expense'}{' '}
                    ·{' '}
                    {new Date(
                      e.payment_date ? e.payment_date + 'T12:00:00Z' : e.created_at,
                    ).toLocaleDateString('en-EG', {
                      timeZone: 'Africa/Cairo',
                    })}
                  </small>
                  {e.finance_account_id === null && e.paid_from === 'OTHER' ? (
                    <small>Unassigned payment account</small>
                  ) : null}
                </div>
                <strong>{formatEgp(e.amount_minor)}</strong>
              </li>
            ))}
          </ul>
        </section>
      )}
      <AdminDialog
        open={open}
        onOpenChange={setOpen}
        title="Record expense"
        variant="sheet"
        footer={
          <>
            <button className="admin-secondary-button" onClick={() => setOpen(false)}>
              Cancel
            </button>
            <button
              className="admin-primary-button"
              disabled={operations.command.isPending || !day}
              onClick={submit}
            >
              {operations.command.isPending ? 'Saving…' : 'Record expense'}
            </button>
          </>
        }
      >
        <div className="tux-finance-form">
          {!day && !operations.daysQuery.isLoading ? (
            <InlineError>
              No open business day. Open one in Operations before recording expenses.
            </InlineError>
          ) : null}
          <label>
            Amount (EGP)
            <input
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="0.00"
            />
          </label>
          <label>
            Category
            <select value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">Uncategorized</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Note
            <input
              maxLength={500}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="What was purchased?"
            />
          </label>
          <label>
            Account
            <select value={account} onChange={(e) => setAccount(e.target.value)}>
              <option value="">Choose account</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
          {error || operations.command.error ? (
            <InlineError>{error ?? operations.command.error?.message}</InlineError>
          ) : null}
        </div>
      </AdminDialog>
    </PageScaffold>
  );
}
