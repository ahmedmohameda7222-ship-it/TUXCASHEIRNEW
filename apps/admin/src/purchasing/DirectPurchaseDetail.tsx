import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { DirectPurchase, ReturnDirectPurchaseInput } from '@tux/admin-contracts';
import { AdminDialog } from '../components/overlay/AdminDialog';
import { DirectItemPurchaseHistory } from './DirectItemPurchaseHistory';
import { DirectPurchaseReturnDialog } from './DirectPurchaseReturnDialog';
import {
  paymentLabel,
  purchaseDate,
  purchaseMoney,
  purchaseReference,
} from './directPurchasePresentation';
import {
  formatPurchaseMicros,
  formatPurchaseMoneyMinor,
  parsePurchaseMoneyMinor,
} from './purchaseQuantity';

export function DirectPurchaseDetail({
  purchase,
  owner,
  pending,
  error,
  onPay,
  onCancel,
  onReturn,
  onResetError,
}: {
  purchase: DirectPurchase;
  owner: boolean;
  pending: boolean;
  error: string | null;
  onPay: (amount: number, source: 'CASH' | 'OTHER', onSuccess: () => void) => void;
  onCancel: (reason: string, onSuccess: () => void) => void;
  onReturn: (input: ReturnDirectPurchaseInput, onSuccess: () => void) => void;
  onResetError: () => void;
}) {
  const [historyItem, setHistoryItem] = useState<{ id: string; name: string } | null>(null);
  const [action, setAction] = useState<'pay' | 'cancel' | 'return' | null>(null);
  const [amount, setAmount] = useState('');
  const [paidFrom, setPaidFrom] = useState<'CASH' | 'OTHER' | null>(null);
  const [reason, setReason] = useState('');
  const cancelled = purchase.status === 'CANCELLED';
  const canModify = owner && !purchase.legacy && !cancelled;
  const canCancel = canModify && !purchase.returns?.length;
  const canReturn =
    canModify &&
    purchase.lines.some((line) => (line.returnedQuantityMicros ?? 0) < line.quantityMicros);
  const canPay = canModify && (purchase.outstandingMinor ?? 0) > 0;
  const paymentAmount = parsePurchaseMoneyMinor(amount);
  const validPayment =
    paymentAmount !== null &&
    paymentAmount > 0 &&
    paymentAmount <= (purchase.outstandingMinor ?? 0) &&
    !!paidFrom;
  if (historyItem)
    return (
      <section className="direct-purchase-detail" aria-label="Item purchase history">
        <button
          className="admin-secondary-button"
          type="button"
          onClick={() => setHistoryItem(null)}
        >
          ← Back to purchase
        </button>
        <h2>{historyItem.name}</h2>
        <DirectItemPurchaseHistory shopId={purchase.shopId} itemId={historyItem.id} />
      </section>
    );
  return (
    <section className="direct-purchase-detail" aria-label="Purchase detail">
      <header className="direct-detail-header">
        <div>
          <h2>{purchaseReference(purchase)}</h2>
          <p>{purchaseDate(purchase.createdAt)}</p>
        </div>
        <span
          className={`direct-status ${cancelled ? 'is-cancelled' : (purchase.outstandingMinor ?? 0) > 0 ? 'is-due' : 'is-paid'}`}
        >
          {paymentLabel(purchase)}
        </span>
      </header>
      {purchase.legacy && (
        <p className="direct-muted">
          Historical receipt. Payment information was not recorded by the old workflow.
        </p>
      )}
      {cancelled && (
        <div className="direct-cancelled-notice" role="status">
          <strong>Cancelled</strong>
          <span>
            {purchase.cancelledAt ? purchaseDate(purchase.cancelledAt) : ''} ·{' '}
            {purchase.cancelledByName ?? 'Unknown'}
          </span>
          <span>{purchase.cancelReason}</span>
        </div>
      )}
      <dl className="direct-detail-facts">
        <div>
          <dt>Supplier</dt>
          <dd>{purchase.supplierName ?? 'No supplier'}</dd>
        </div>
        <div>
          <dt>Recorded by</dt>
          <dd>
            {purchase.actorName} · {purchase.actorKind === 'OPERATIONS' ? 'Operations' : 'Admin'}
          </dd>
        </div>
      </dl>
      <div className="direct-purchase-total">
        <span>Total purchase</span>
        <strong>{purchaseMoney(purchase.totalMinor)}</strong>
      </div>
      {!!purchase.returnedMinor && (
        <div className="direct-line-total">
          <span>Returned</span>
          <strong>{purchaseMoney(purchase.returnedMinor)}</strong>
          <span>Net value</span>
          <strong>{purchaseMoney(purchase.totalMinor - purchase.returnedMinor)}</strong>
        </div>
      )}
      <dl className="direct-price-metrics">
        <div>
          <dt>Paid</dt>
          <dd>{purchaseMoney(purchase.paidMinor)}</dd>
        </div>
        <div>
          <dt>Remaining</dt>
          <dd>{purchaseMoney(purchase.outstandingMinor)}</dd>
        </div>
      </dl>
      <h3>Items purchased</h3>
      <div className="direct-history-list">
        {purchase.lines.map((line) => (
          <button
            type="button"
            className="direct-history-row direct-item-action"
            key={line.id}
            onClick={() => setHistoryItem({ id: line.inventoryItemId, name: line.itemName })}
          >
            <div>
              <strong>{line.itemName}</strong>
              <small>
                {formatPurchaseMicros(line.quantityMicros)} {line.purchaseUnitLabel} ·{' '}
                {purchaseMoney(line.unitCostMinor)} / {line.purchaseUnitLabel}
              </small>
              {!!line.returnedQuantityMicros && (
                <small>
                  Returned {formatPurchaseMicros(line.returnedQuantityMicros)}{' '}
                  {line.purchaseUnitLabel}
                </small>
              )}
              {line.purchaseUnitLabel !== line.unitLabel && (
                <small>
                  {purchaseMoney(line.baseUnitCostMinor)} / {line.unitLabel}
                </small>
              )}
            </div>
            <div>
              <strong>{purchaseMoney(line.totalMinor)}</strong>
              <small>
                Purchase history <ChevronRight size={14} />
              </small>
            </div>
          </button>
        ))}
      </div>
      {purchase.note && (
        <div className="direct-purchase-note">
          <h3>Note</h3>
          <p>{purchase.note}</p>
        </div>
      )}
      {purchase.payments.length > 0 && (
        <section aria-label="Payment history">
          <h3>Payments</h3>
          <div className="direct-history-list">
            {purchase.payments.map((payment) => (
              <article key={payment.id} className="direct-history-row">
                <div>
                  <strong>
                    {payment.amountMinor < 0
                      ? 'Reversal'
                      : payment.paidFrom === 'CASH'
                        ? 'Cash from till'
                        : 'Outside till'}
                  </strong>
                  <small>
                    {payment.actorName} · {purchaseDate(payment.createdAt)}
                  </small>
                </div>
                <strong>{purchaseMoney(payment.amountMinor)}</strong>
              </article>
            ))}
          </div>
        </section>
      )}
      {!!purchase.returns?.length && (
        <section aria-label="Return history">
          <h3>Returns</h3>
          <div className="direct-history-list">
            {purchase.returns.map((r) => (
              <article key={r.id} className="direct-history-row">
                <div>
                  <strong>{r.reason}</strong>
                  <small>
                    {r.actorName} · {purchaseDate(r.createdAt)}
                  </small>
                  <small>Refund {purchaseMoney(r.refundMinor)}</small>
                </div>
                <strong>{purchaseMoney(r.totalMinor)}</strong>
              </article>
            ))}
          </div>
        </section>
      )}
      {(canPay || canCancel || canReturn) && (
        <div className="direct-detail-actions">
          {canPay && (
            <button
              type="button"
              className="admin-primary-button"
              disabled={pending}
              onClick={() => {
                onResetError();
                setAmount(formatPurchaseMoneyMinor(purchase.outstandingMinor ?? 0));
                setPaidFrom(null);
                setAction('pay');
              }}
            >
              Record payment
            </button>
          )}
          {canReturn && (
            <button
              type="button"
              className="admin-secondary-button"
              disabled={pending}
              onClick={() => {
                onResetError();
                setAction('return');
              }}
            >
              Return items
            </button>
          )}
          {canCancel && (
            <button
              type="button"
              className="admin-secondary-button direct-destructive-text"
              disabled={pending}
              onClick={() => {
                onResetError();
                setReason('');
                setAction('cancel');
              }}
            >
              Cancel purchase
            </button>
          )}
        </div>
      )}
      {action === 'return' && (
        <DirectPurchaseReturnDialog
          purchase={purchase}
          pending={pending}
          error={error}
          onClose={() => setAction(null)}
          onSave={(input) => onReturn(input, () => setAction(null))}
        />
      )}
      {action && action !== 'return' && (
        <AdminDialog
          open
          variant="sheet"
          title={action === 'pay' ? 'Record payment' : 'Cancel purchase'}
          description={
            action === 'pay'
              ? 'Settle all or part of the remaining balance. Stock stays unchanged.'
              : 'Correct a mistaken purchase. Stock and recorded payments will be reversed together; the cancelled record stays in history.'
          }
          onOpenChange={(open) => {
            if (!open && !pending) setAction(null);
          }}
          footer={
            <>
              <button
                className="admin-secondary-button"
                type="button"
                disabled={pending}
                onClick={() => setAction(null)}
              >
                Back
              </button>
              <button
                type="button"
                className={action === 'pay' ? 'admin-primary-button' : 'admin-destructive-button'}
                disabled={pending || (action === 'pay' ? !validPayment : !reason.trim())}
                onClick={() => {
                  if (action === 'pay' && validPayment && paidFrom && paymentAmount !== null)
                    onPay(paymentAmount, paidFrom, () => setAction(null));
                  if (action === 'cancel' && reason.trim())
                    onCancel(reason.trim(), () => setAction(null));
                }}
              >
                {pending ? 'Saving…' : action === 'pay' ? 'Save payment' : 'Confirm cancellation'}
              </button>
            </>
          }
        >
          {action === 'pay' ? (
            <div className="direct-purchase-form">
              <div className="direct-line-total">
                <span>Outstanding</span>
                <strong>{purchaseMoney(purchase.outstandingMinor)}</strong>
              </div>
              <label className="admin-field">
                Amount (EGP)
                <input
                  inputMode="decimal"
                  value={amount}
                  placeholder="0.00"
                  disabled={pending}
                  onChange={(event) => setAmount(event.currentTarget.value)}
                />
              </label>
              <fieldset className="direct-payment-options">
                <legend>Paid from</legend>
                {(
                  [
                    ['CASH', 'Cash from till'],
                    ['OTHER', 'Other / outside till'],
                  ] as const
                ).map(([v, label]) => (
                  <button
                    type="button"
                    key={v}
                    className={
                      paidFrom === v
                        ? 'admin-secondary-button is-selected'
                        : 'admin-secondary-button'
                    }
                    aria-pressed={paidFrom === v}
                    disabled={pending}
                    onClick={() => setPaidFrom(v)}
                  >
                    {label}
                  </button>
                ))}
              </fieldset>
            </div>
          ) : (
            <label className="admin-field">
              <span>Cancellation reason</span>
              <input
                maxLength={160}
                value={reason}
                disabled={pending}
                onChange={(e) => setReason(e.currentTarget.value)}
                placeholder="Explain why this record was incorrect"
              />
            </label>
          )}
          {error && (
            <p className="admin-inline-error" role="alert">
              {error}
            </p>
          )}
        </AdminDialog>
      )}
    </section>
  );
}
