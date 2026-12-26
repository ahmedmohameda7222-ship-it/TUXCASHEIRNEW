import type { EmployeeDetail, StaffFinanceAccountChoice } from '@tux/admin-contracts';
import { estimateStaffMonth } from '@tux/domain';
import { useState } from 'react';
import { AdminMetricStrip } from '../components/layout/AdminMetricStrip';
import { AdminDialog } from '../components/overlay/AdminDialog';
import type { StaffApiCommandDraft } from './useStaff';
import { formatStaffMoney, parseStaffMoneyMinor } from './staffMoney';
const money = (minor: number | null) =>
  minor === null ? 'Unavailable' : `EGP ${formatStaffMoney(minor)}`;
const dateOf = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
export function StaffPaymentPage({
  employee,
  shopId,
  financeAccounts,
  canPay,
  canManage,
  onVerifiedCommand,
  onSensitiveCommand,
}: {
  employee: EmployeeDetail;
  shopId: string;
  financeAccounts: readonly StaffFinanceAccountChoice[];
  canPay: boolean;
  canManage: boolean;
  onVerifiedCommand(command: StaffApiCommandDraft): Promise<unknown>;
  onSensitiveCommand(command: StaffApiCommandDraft, pin: string): Promise<unknown>;
}) {
  const [month, setMonth] = useState(dateOf().slice(0, 7)),
    [payOpen, setPayOpen] = useState(false),
    [settingsOpen, setSettingsOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null),
    [notice, setNotice] = useState<string | null>(null);
  const available = financeAccounts.filter(
    (account) => account.shopId === null || account.shopId === shopId,
  );
  const [account, setAccount] = useState(''),
    [paid, setPaid] = useState(''),
    [paymentDate, setPaymentDate] = useState(dateOf()),
    [actorPin, setActorPin] = useState('');
  const comp = employee.compensation[0];
  const [type, setType] = useState<'HOURLY' | 'PER_SHIFT'>(
      comp?.compensationType === 'PER_SHIFT' ? 'PER_SHIFT' : 'HOURLY',
    ),
    [rate, setRate] = useState(comp ? formatStaffMoney(comp.rateMinor) : ''),
    [payday, setPayday] = useState(comp?.paydayOfMonth ? String(comp.paydayOfMonth) : '');
  const estimate = estimateStaffMonth({
    month,
    shopId,
    attendanceSummaries: employee.attendanceSummaries,
    compensation: employee.compensation,
    payments: employee.payments,
  });
  const payments = employee.payments
    .filter(
      (p) =>
        p.shopId === shopId &&
        p.payPeriodStart <= estimate.periodEnd &&
        p.payPeriodEnd >= estimate.periodStart,
    )
    .sort((a, b) => b.paymentDate.localeCompare(a.paymentDate));
  const paidMinor = parseStaffMoneyMinor(paid),
    rateMinor = parseStaffMoneyMinor(rate),
    day = Number(payday);
  function clearPayment() {
    setPayOpen(false);
    setPaid('');
    setAccount('');
    setActorPin('');
    setError(null);
  }
  return (
    <section className="admin-staff-detail-body" aria-label="Payroll">
      <div className="admin-staff-section-heading">
        <h3>Payroll</h3>
        <label className="admin-field">
          <span className="sr-only">Pay month</span>
          <input
            aria-label="Pay month"
            type="month"
            value={month}
            onChange={(e) => {
              if (e.target.value) setMonth(e.target.value);
            }}
          />
        </label>
      </div>
      <section className="admin-staff-section">
        <div className="admin-staff-section-heading">
          <div>
            <h3>Pay rate</h3>
            <strong>
              {comp
                ? `${money(comp.rateMinor)} ${comp.compensationType === 'HOURLY' ? '/ hour' : comp.compensationType === 'PER_SHIFT' ? '/ shift' : '/ month (legacy)'}`
                : 'Not configured'}
            </strong>
            <p className="admin-staff-muted">
              {comp?.paydayOfMonth
                ? `Pay day: ${comp.paydayOfMonth} of each month`
                : 'Pay day not set'}
            </p>
          </div>
          {canManage ? (
            <button
              className="admin-secondary-button"
              type="button"
              onClick={() => {
                setError(null);
                setSettingsOpen(true);
              }}
            >
              Edit pay
            </button>
          ) : null}
        </div>
      </section>
      <AdminMetricStrip
        compact
        label="Payroll summary"
        metrics={[
          { id: 'due', label: 'Estimated pay', value: money(estimate.estimatedAmountMinor) },
          { id: 'paid', label: 'Paid', value: money(estimate.paidAmountMinor) },
          { id: 'remaining', label: 'Remaining', value: money(estimate.remainingAmountMinor) },
        ]}
      />
      <p className="admin-staff-muted">
        {estimate.workedDays} {estimate.workedDays === 1 ? 'worked day' : 'worked days'} ·{' '}
        {Math.floor(estimate.workedMinutes / 60)}h {estimate.workedMinutes % 60}m
        {estimate.payday
          ? ` · Payday ${new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' }).format(new Date(`${estimate.payday}T00:00:00Z`))}`
          : ''}
      </p>
      {estimate.hasUnallocatedPayments ? (
        <p className="admin-staff-muted">
          Previous payments span multiple months; the remaining amount needs review.
        </p>
      ) : null}
      {estimate.estimatedAmountMinor === null ? (
        <p className="admin-staff-muted">
          Set a valid pay rate for the recorded attendance to calculate wages.
        </p>
      ) : null}
      <div className="admin-staff-section-heading">
        <h3>Payments</h3>
        {canPay && available.length > 0 ? (
          <button
            className="admin-primary-button"
            type="button"
            onClick={() => {
              clearPayment();
              setNotice(null);
              setPaymentDate(dateOf());
              setPayOpen(true);
            }}
          >
            Record payment
          </button>
        ) : null}
      </div>
      {canPay && available.length === 0 ? <p role="alert">No active payment account.</p> : null}
      {notice ? <p role="status">{notice}</p> : null}
      {payments.length ? (
        <ul className="admin-staff-record-list">
          {payments.map((p) => (
            <li key={p.id}>
              <div>
                <strong>{money(p.paidAmountMinor)}</strong>
                <small>
                  {p.paymentDate} ·{' '}
                  {available.find((a) => a.id === p.financeAccountId)?.name ?? 'Payment account'}
                </small>
              </div>
              <span>Recorded</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="admin-staff-muted">No payments for this month.</p>
      )}
      <AdminDialog
        open={settingsOpen}
        variant="sheet"
        title="Edit pay rate"
        onOpenChange={(open) => {
          if (!busy) {
            setSettingsOpen(open);
            setError(null);
          }
        }}
      >
        <form
          className="admin-staff-employee-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (
              busy ||
              rateMinor === null ||
              rateMinor <= 0 ||
              !/^\d{1,2}$/.test(payday) ||
              day < 1 ||
              day > 31
            )
              return;
            setBusy(true);
            setError(null);
            try {
              await onVerifiedCommand({
                type: 'compensation.set',
                employeeId: employee.id,
                shopId,
                compensationType: type,
                rateMinor,
                effectiveFrom: dateOf(),
                paydayOfMonth: day,
              });
              setSettingsOpen(false);
            } catch (e) {
              setError(
                e instanceof Error ? e.message.replaceAll('_', ' ') : 'Could not update pay rate.',
              );
            } finally {
              setBusy(false);
            }
          }}
        >
          <fieldset className="admin-staff-pay-type">
            <legend>Pay type</legend>
            {(['HOURLY', 'PER_SHIFT'] as const).map((value) => (
              <label key={value}>
                <input
                  type="radio"
                  name="edit-pay-type"
                  checked={type === value}
                  onChange={() => setType(value)}
                />
                {value === 'HOURLY' ? 'Hourly' : 'Per shift'}
              </label>
            ))}
          </fieldset>
          <label className="admin-field">
            <span>Rate (EGP)</span>
            <input
              inputMode="decimal"
              value={rate}
              onChange={(e) => setRate(e.target.value)}
              placeholder="Amount"
              required
            />
          </label>
          <label className="admin-field">
            <span>Pay day of month</span>
            <input
              inputMode="numeric"
              value={payday}
              onChange={(e) => setPayday(e.target.value)}
              placeholder="1–31"
              required
            />
          </label>
          {error ? <p role="alert">{error}</p> : null}
          <div className="admin-dialog__actions">
            <button
              className="admin-secondary-button"
              type="button"
              disabled={busy}
              onClick={() => setSettingsOpen(false)}
            >
              Cancel
            </button>
            <button
              className="admin-primary-button"
              type="submit"
              disabled={
                busy ||
                rateMinor === null ||
                rateMinor <= 0 ||
                !/^\d{1,2}$/.test(payday) ||
                day < 1 ||
                day > 31
              }
            >
              {busy ? 'Saving…' : 'Save pay rate'}
            </button>
          </div>
        </form>
      </AdminDialog>
      <AdminDialog
        open={payOpen}
        variant="sheet"
        title="Record staff payment"
        onOpenChange={(open) => {
          if (!open && !busy) clearPayment();
        }}
      >
        <form
          className="admin-staff-employee-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (
              busy ||
              paidMinor === null ||
              paidMinor <= 0 ||
              !account ||
              !paymentDate ||
              !/^\d{4,12}$/.test(actorPin)
            )
              return;
            setBusy(true);
            setError(null);
            try {
              await onSensitiveCommand(
                {
                  type: 'payment.record',
                  employeeId: employee.id,
                  shopId,
                  payPeriodStart: estimate.periodStart,
                  payPeriodEnd: estimate.periodEnd,
                  expectedAmountMinor: estimate.estimatedAmountMinor ?? paidMinor,
                  paidAmountMinor: paidMinor,
                  financeAccountId: account,
                  paymentDate,
                  note: null,
                  reference: null,
                },
                actorPin,
              );
              clearPayment();
              setNotice('Payment recorded in Finance.');
            } catch (e) {
              setError(
                e instanceof Error ? e.message.replaceAll('_', ' ') : 'Could not record payment.',
              );
            } finally {
              setBusy(false);
            }
          }}
        >
          <p className="admin-staff-muted">
            Pay period: {estimate.periodStart} – {estimate.periodEnd}
          </p>
          <label className="admin-field">
            <span>Paid amount (EGP)</span>
            <input
              inputMode="decimal"
              value={paid}
              onChange={(e) => setPaid(e.target.value)}
              placeholder={
                estimate.remainingAmountMinor !== null && estimate.remainingAmountMinor > 0
                  ? formatStaffMoney(estimate.remainingAmountMinor)
                  : 'Amount'
              }
              required
            />
          </label>
          <label className="admin-field">
            <span>Payment account</span>
            <select value={account} onChange={(e) => setAccount(e.target.value)} required>
              <option value="">Choose account</option>
              {available.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
          <label className="admin-field">
            <span>Payment date</span>
            <input
              type="date"
              value={paymentDate}
              onChange={(e) => setPaymentDate(e.target.value)}
              required
            />
          </label>
          <label className="admin-field">
            <span>Your Admin PIN</span>
            <input
              type="password"
              inputMode="numeric"
              autoComplete="current-password"
              maxLength={12}
              value={actorPin}
              onChange={(e) => setActorPin(e.target.value.replace(/\D/g, ''))}
              required
            />
          </label>
          {error ? <p role="alert">{error}</p> : null}
          <div className="admin-dialog__actions">
            <button
              className="admin-secondary-button"
              type="button"
              disabled={busy}
              onClick={clearPayment}
            >
              Cancel
            </button>
            <button
              className="admin-primary-button"
              type="submit"
              disabled={
                busy ||
                paidMinor === null ||
                paidMinor <= 0 ||
                !account ||
                !paymentDate ||
                !/^\d{4,12}$/.test(actorPin)
              }
            >
              {busy ? 'Recording…' : 'Record payment'}
            </button>
          </div>
        </form>
      </AdminDialog>
    </section>
  );
}
