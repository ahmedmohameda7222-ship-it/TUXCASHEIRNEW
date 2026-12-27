import { useState } from 'react';
import type { DirectPurchase, ReturnDirectPurchaseInput } from '@tux/admin-contracts';
import { AdminDialog } from '../components/overlay/AdminDialog';
import { calculateDirectReturn, purchaseMoney } from './directPurchasePresentation';
import { formatPurchaseMicros, parsePurchaseDecimalMicros } from './purchaseQuantity';

export function DirectPurchaseReturnDialog({
  purchase,
  pending,
  error,
  onClose,
  onSave,
}: {
  purchase: DirectPurchase;
  pending: boolean;
  error: string | null;
  onClose: () => void;
  onSave: (input: ReturnDirectPurchaseInput) => void;
}) {
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [refundFrom, setRefundFrom] = useState<'CASH' | 'OTHER' | null>(null);
  const chosen = purchase.lines.flatMap((line) => {
    const value = quantities[line.id]?.trim();
    return value
      ? [{ lineId: line.id, quantityMicros: parsePurchaseDecimalMicros(value) ?? 0 }]
      : [];
  });
  let preview: { returnMinor: number; refundMinor: number } | null = null;
  try {
    preview = calculateDirectReturn(purchase, chosen);
  } catch {
    /* invalid or empty selection */
  }
  const valid =
    !!preview && reason.trim().length > 0 && (preview.refundMinor === 0 || !!refundFrom);
  return (
    <AdminDialog
      open
      variant="sheet"
      mobilePresentation="fullscreen"
      title="Return items"
      description="Record what actually went back to the supplier. Stock and the supplier balance will update together."
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
      footer={
        <>
          <button
            type="button"
            className="admin-secondary-button"
            disabled={pending}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="button"
            className="admin-primary-button"
            disabled={pending || !valid}
            onClick={() => {
              if (!pending && valid && preview)
                onSave({
                  purchaseId: purchase.id,
                  reason: reason.trim(),
                  lines: chosen,
                  refundFrom: preview.refundMinor > 0 ? refundFrom : null,
                });
            }}
          >
            {pending ? 'Saving…' : 'Record return'}
          </button>
        </>
      }
    >
      <div className="direct-purchase-form">
        {purchase.lines
          .filter((l) => (l.returnedQuantityMicros ?? 0) < l.quantityMicros)
          .map((line) => (
            <label key={line.id} className="admin-field">
              {line.itemName} ({line.purchaseUnitLabel})
              <small>
                {formatPurchaseMicros(line.quantityMicros - (line.returnedQuantityMicros ?? 0))}{' '}
                available to return from this purchase
              </small>
              <input
                inputMode="decimal"
                aria-label={`Return quantity for ${line.itemName}`}
                value={quantities[line.id] ?? ''}
                disabled={pending}
                onChange={(event) => {
                  const value = event.currentTarget.value;
                  setQuantities((current) => ({ ...current, [line.id]: value }));
                }}
                placeholder="0"
              />
            </label>
          ))}
        {chosen.length > 0 && !preview && (
          <p role="alert" className="admin-inline-error">
            Enter valid quantities in the original purchase unit, not more than the remaining
            quantity.
          </p>
        )}
        <label className="admin-field">
          Reason
          <input
            maxLength={500}
            value={reason}
            disabled={pending}
            onChange={(e) => setReason(e.currentTarget.value)}
          />
        </label>
        {preview && (
          <>
            <div className="direct-purchase-total">
              <span>Return value</span>
              <strong>{purchaseMoney(preview.returnMinor)}</strong>
            </div>
            <div className="direct-line-total">
              <span>Deduct from outstanding</span>
              <strong>{purchaseMoney(preview.returnMinor - preview.refundMinor)}</strong>
            </div>
            <div className="direct-line-total">
              <span>Refund received</span>
              <strong>{purchaseMoney(preview.refundMinor)}</strong>
            </div>
            {preview.refundMinor > 0 && (
              <fieldset className="direct-payment-options">
                <legend>Refund received into</legend>
                {(
                  [
                    ['CASH', 'Cash till'],
                    ['OTHER', 'Other / outside till'],
                  ] as const
                ).map(([v, label]) => (
                  <button
                    type="button"
                    className={
                      refundFrom === v
                        ? 'admin-secondary-button is-selected'
                        : 'admin-secondary-button'
                    }
                    key={v}
                    disabled={pending}
                    aria-pressed={refundFrom === v}
                    onClick={() => setRefundFrom(v)}
                  >
                    {label}
                  </button>
                ))}
              </fieldset>
            )}
          </>
        )}
        {error && (
          <p role="alert" className="admin-inline-error">
            {error}
          </p>
        )}
      </div>
    </AdminDialog>
  );
}
