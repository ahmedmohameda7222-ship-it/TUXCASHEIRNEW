import { useState, type FormEvent } from 'react';
import { moneyMinor, parsePoundsToMinor } from '@tux/domain';
import { formatMoneyMinor, moneyMinorInputValue } from './ordersView';
export type OnlinePaymentMethod = 'CASH' | 'INSTAPAY';
export interface OnlinePaymentAllocationView {
  readonly method: OnlinePaymentMethod;
  readonly amountMinor: number;
}
export interface OnlinePaymentPlanView {
  readonly totalMinor: number;
  readonly allocations: readonly OnlinePaymentAllocationView[];
}
export function readOnlinePaymentPlan(value: {
  readonly requestedTotalMinor?: number | null;
  readonly paymentAllocations?: readonly OnlinePaymentAllocationView[] | null;
}): OnlinePaymentPlanView | null {
  const total = value.requestedTotalMinor,
    rows = value.paymentAllocations;
  if (
    typeof total !== 'number' ||
    !Number.isSafeInteger(total) ||
    total <= 0 ||
    !Array.isArray(rows) ||
    rows.length < 1 ||
    rows.length > 2
  )
    return null;
  const seen = new Set();
  let sum = 0;
  for (const row of rows) {
    if (
      (row.method !== 'CASH' && row.method !== 'INSTAPAY') ||
      seen.has(row.method) ||
      !Number.isSafeInteger(row.amountMinor) ||
      row.amountMinor <= 0
    )
      return null;
    seen.add(row.method);
    sum += row.amountMinor;
  }
  return Number.isSafeInteger(sum) && sum === total
    ? { totalMinor: total, allocations: rows }
    : null;
}
export function onlinePaymentLabel(plan: OnlinePaymentPlanView): string {
  return plan.allocations.length === 2
    ? 'Split payment'
    : plan.allocations[0]?.method === 'CASH'
      ? 'Cash'
      : 'InstaPay';
}
function currency(amount: number): string {
  return formatMoneyMinor(moneyMinor(amount));
}
export function parsePositiveMinor(value: string): number | null {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value.trim())) return null;
  const [whole, fraction = ''] = value.trim().split('.');
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null;
}
export function OnlinePaymentAllocationList({
  plan,
  showTotal = true,
}: {
  readonly plan: OnlinePaymentPlanView;
  readonly showTotal?: boolean;
}) {
  return (
    <dl className="online-payment-allocation">
      {plan.allocations.map((row) => (
        <div key={row.method}>
          <dt>{row.method === 'CASH' ? 'Cash' : 'InstaPay'}</dt>
          <dd>{currency(row.amountMinor)}</dd>
        </div>
      ))}
      {showTotal && (
        <div>
          <dt>Total</dt>
          <dd>
            <strong>{currency(plan.totalMinor)}</strong>
          </dd>
        </div>
      )}
    </dl>
  );
}
export function OnlinePaymentPlanEditor({
  plan,
  busy,
  onChange,
  onCancel,
}: {
  readonly plan: OnlinePaymentPlanView;
  readonly busy: boolean;
  readonly onChange: (allocations: readonly OnlinePaymentAllocationView[]) => void;
  readonly onCancel: () => void;
}) {
  const [mode, setMode] = useState<'CASH' | 'INSTAPAY' | 'MIXED'>(
    plan.allocations.length === 2 ? 'MIXED' : (plan.allocations[0]?.method ?? 'CASH'),
  );
  const [cash, setCash] = useState(
    plan.allocations.length === 2
      ? String((plan.allocations.find((row) => row.method === 'CASH')?.amountMinor ?? 0) / 100)
      : '',
  );
  const [insta, setInsta] = useState(
    plan.allocations.length === 2
      ? String((plan.allocations.find((row) => row.method === 'INSTAPAY')?.amountMinor ?? 0) / 100)
      : '',
  );
  function editAmount(side: 'cash' | 'insta', raw: string) {
    const amount = parsePoundsToMinor(raw);
    const complement =
      amount === null || amount > plan.totalMinor
        ? ''
        : moneyMinorInputValue(moneyMinor(plan.totalMinor - amount));
    if (side === 'cash') {
      setCash(raw);
      setInsta(complement);
    } else {
      setInsta(raw);
      setCash(complement);
    }
  }
  const cashMinor = parsePositiveMinor(cash),
    instaMinor = parsePositiveMinor(insta);
  const valid =
    mode !== 'MIXED' ||
    (cashMinor !== null && instaMinor !== null && cashMinor + instaMinor === plan.totalMinor);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!valid || busy) return;
    const allocations: readonly OnlinePaymentAllocationView[] =
      mode === 'MIXED' && cashMinor !== null && instaMinor !== null
        ? [
            { method: 'CASH', amountMinor: cashMinor },
            { method: 'INSTAPAY', amountMinor: instaMinor },
          ]
        : mode !== 'MIXED'
          ? [{ method: mode, amountMinor: plan.totalMinor }]
          : [];
    if (allocations.length) {
      onChange(allocations);
      onCancel();
    }
  }
  return (
    <form className="online-order-reject-form online-payment-editor" onSubmit={submit}>
      <p className="board-note">
        Change the intended payment. It is not recorded until collection is confirmed.
      </p>
      <fieldset>
        <legend>Payment method</legend>
        <div className="board-choice-row">
          {(['CASH', 'INSTAPAY', 'MIXED'] as const).map((method) => (
            <button
              type="button"
              className={mode === method ? 'board-choice active' : 'board-choice'}
              aria-pressed={mode === method}
              disabled={busy}
              key={method}
              onClick={() => setMode(method)}
            >
              {method === 'CASH' ? 'Cash' : method === 'INSTAPAY' ? 'InstaPay' : 'Split'}
            </button>
          ))}
        </div>
      </fieldset>
      {mode === 'MIXED' ? (
        <div className="online-payment-edit-fields">
          <label>
            Cash amount
            <input
              inputMode="decimal"
              placeholder="Amount"
              value={cash}
              onChange={(event) => editAmount('cash', event.target.value)}
              disabled={busy}
            />
          </label>
          <label>
            InstaPay amount
            <input
              inputMode="decimal"
              placeholder="Amount"
              value={insta}
              onChange={(event) => editAmount('insta', event.target.value)}
              disabled={busy}
            />
          </label>
        </div>
      ) : null}
      <p>
        Total: <strong>{currency(plan.totalMinor)}</strong>
      </p>
      {mode === 'MIXED' && !valid ? (
        <p role="status" className="board-note">
          Both amounts must be positive and add up to the total.
        </p>
      ) : null}
      <div>
        <button className="board-primary-button" type="submit" disabled={busy || !valid}>
          Use this payment plan
        </button>
        <button className="board-quiet-button" type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
