import type { AdminInventoryItem } from '@tux/admin-contracts';
import { useId, useState } from 'react';
import { convertInventoryMicros, inventoryUnitOptions } from '@tux/domain';

import { AdminDialog } from '../components/overlay/AdminDialog';
import { formatInventoryQuantity } from './InventoryItemPage';
import { parseInventoryMicros } from './inventoryQuantityInput';

export function AdjustStockSheet({
  item,
  pending,
  onCancel,
  onSubmit,
}: {
  item: AdminInventoryItem;
  pending: boolean;
  onCancel(): void;
  onSubmit(input: {
    quantityDeltaMicros: number;
    reason: string;
    note: string | null;
    requesterPin?: string;
  }): void;
}) {
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState('');
  const [unitLabel, setUnitLabel] = useState(item.unitLabel.trim() || item.unitLabel);
  const units = inventoryUnitOptions(item.unitLabel, item.conversions);
  const unit = units.find((option) => option.label === unitLabel) ?? units[0];
  const [note, setNote] = useState('');
  const enteredMicros = parseInventoryMicros(quantity, true);
  const micros =
    enteredMicros === null || !unit
      ? null
      : convertInventoryMicros(enteredMicros, unit.baseMicrosPerUnit);
  const validReason = reason.trim().length > 0 && reason.trim().length <= 160;
  const exceedsAvailable = micros !== null && micros + item.availableMicros < 0;
  const exceedsRange =
    micros !== null &&
    (!Number.isSafeInteger(item.availableMicros + micros) ||
      !Number.isSafeInteger(item.onHandMicros + micros));

  const quantityError =
    quantity.trim() === ''
      ? null
      : enteredMicros === null
        ? 'Enter a nonzero stock change with up to six decimal places.'
        : micros === null
          ? 'The quantity cannot be represented exactly in the stock unit.'
          : exceedsRange
            ? 'Resulting stock exceeds the supported exact quantity range. Enter a smaller change.'
            : exceedsAvailable
              ? `Not enough available stock. Maximum removal: ${formatInventoryQuantity(item.availableMicros, item.unitLabel)}.`
              : null;
  const quantityErrorId = useId();
  return (
    <AdminDialog
      open
      variant="sheet"
      title="Adjust stock"
      description={item.name}
      onOpenChange={(open) => {
        if (!open && !pending) onCancel();
      }}
      footer={
        <>
          <button
            className="admin-primary-button"
            type="button"
            disabled={
              pending || micros === null || !validReason || exceedsAvailable || exceedsRange
            }
            onClick={() => {
              if (pending || micros === null || !validReason || exceedsAvailable || exceedsRange)
                return;
              onSubmit({
                quantityDeltaMicros: micros,
                reason: reason.trim(),
                note: note.trim() || null,
              });
            }}
          >
            Post adjustment
          </button>
          <button
            className="admin-secondary-button"
            type="button"
            disabled={pending}
            onClick={onCancel}
          >
            Cancel
          </button>
        </>
      }
    >
      <label className="admin-field">
        <span>Quantity change ({unit?.label ?? item.unitLabel})</span>
        <input
          aria-label="Quantity change"
          aria-invalid={quantityError ? true : undefined}
          aria-describedby={quantityError ? quantityErrorId : undefined}
          inputMode="decimal"
          placeholder={`0.5 ${unit?.label ?? item.unitLabel}`}
          value={quantity}
          disabled={pending}
          onChange={(event) => setQuantity(event.target.value)}
        />
        {quantityError ? (
          <span id={quantityErrorId} className="inventory-inline-quantity-error" role="alert">
            {quantityError}
          </span>
        ) : null}
      </label>
      {units.length > 1 ? (
        <label className="admin-select-field">
          <span>Unit</span>
          <select
            aria-label="Quantity unit"
            value={unit?.label}
            onChange={(event) => setUnitLabel(event.target.value)}
            disabled={pending}
          >
            {units.map((option) => (
              <option key={option.label} value={option.label}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {unit && unit.label !== item.unitLabel && micros !== null ? (
        <p className="admin-inventory-note" role="status">
          {`Stock change: ${formatInventoryQuantity(micros, item.unitLabel)}`}
        </p>
      ) : null}
      <dl className="admin-stock-preview" aria-label="Available stock preview">
        <div>
          <dt>Current</dt>
          <dd>{formatInventoryQuantity(item.availableMicros, item.unitLabel)}</dd>
        </div>
        <div>
          <dt>Requested</dt>
          <dd>{micros === null ? '—' : formatInventoryQuantity(micros, item.unitLabel)}</dd>
        </div>
        <div>
          <dt>Result</dt>
          <dd>
            {micros === null || exceedsAvailable || exceedsRange
              ? '—'
              : formatInventoryQuantity(item.availableMicros + micros, item.unitLabel)}
          </dd>
        </div>
      </dl>
      <label className="admin-field">
        <span>
          Adjustment reason <small>(required)</small>
        </span>
        <input
          aria-label="Adjustment reason"
          type="text"
          required
          maxLength={160}
          value={reason}
          placeholder="Write what happened"
          onChange={(event) => setReason(event.target.value)}
          disabled={pending}
        />
      </label>
      <label className="admin-field">
        <span>Note</span>
        <textarea maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} />
      </label>
    </AdminDialog>
  );
}
