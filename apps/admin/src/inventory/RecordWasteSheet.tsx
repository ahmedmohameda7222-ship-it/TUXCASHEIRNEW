import type { AdminInventoryItem } from '@tux/admin-contracts';
import { useId, useState } from 'react';
import { convertInventoryMicros, inventoryUnitOptions } from '@tux/domain';

import { AdminDialog } from '../components/overlay/AdminDialog';
import { formatInventoryQuantity } from './InventoryItemPage';
import { parseInventoryMicros } from './inventoryQuantityInput';

export function RecordWasteSheet({
  item,
  pending,
  onCancel,
  onSubmit,
}: {
  item: AdminInventoryItem;
  pending: boolean;
  onCancel(): void;
  onSubmit(input: { quantityMicros: number; reason: string; note: string | null }): void;
}) {
  const [quantity, setQuantity] = useState('');
  const [reason, setReason] = useState('');
  const [unitLabel, setUnitLabel] = useState(item.unitLabel.trim() || item.unitLabel);
  const units = inventoryUnitOptions(item.unitLabel, item.conversions);
  const unit = units.find((option) => option.label === unitLabel) ?? units[0];
  const [note, setNote] = useState('');
  const enteredMicros = parseInventoryMicros(quantity, false);
  const micros =
    enteredMicros === null || !unit
      ? null
      : convertInventoryMicros(enteredMicros, unit.baseMicrosPerUnit);
  const validReason = reason.trim().length > 0 && reason.trim().length <= 160;
  const exceedsAvailable = micros !== null && micros > item.availableMicros;

  const quantityError =
    quantity.trim() === ''
      ? null
      : enteredMicros === null
        ? 'Enter a positive waste quantity with up to six decimal places.'
        : micros === null
          ? 'The quantity cannot be represented exactly in the stock unit.'
          : exceedsAvailable
            ? `Not enough available stock. Maximum removal: ${formatInventoryQuantity(item.availableMicros, item.unitLabel)}.`
            : null;
  const quantityErrorId = useId();
  return (
    <AdminDialog
      open
      variant="sheet"
      title="Record waste"
      description={item.name}
      onOpenChange={(open) => {
        if (!open && !pending) onCancel();
      }}
      footer={
        <>
          <button
            className="admin-primary-button"
            type="button"
            disabled={pending || micros === null || !validReason || exceedsAvailable}
            onClick={() => {
              if (pending || micros === null || !validReason || exceedsAvailable) return;
              onSubmit({
                quantityMicros: micros,
                reason: reason.trim(),
                note: note.trim() || null,
              });
            }}
          >
            Post waste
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
        <span>Waste quantity ({unit?.label ?? item.unitLabel})</span>
        <input
          aria-label="Waste quantity"
          aria-invalid={quantityError ? true : undefined}
          aria-describedby={quantityError ? quantityErrorId : undefined}
          inputMode="decimal"
          placeholder={`0.25 ${unit?.label ?? item.unitLabel}`}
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
          {`Stock removed: ${formatInventoryQuantity(micros, item.unitLabel)}`}
        </p>
      ) : null}
      <dl className="admin-stock-preview" aria-label="Available stock preview">
        <div>
          <dt>Current</dt>
          <dd>{formatInventoryQuantity(item.availableMicros, item.unitLabel)}</dd>
        </div>
        <div>
          <dt>Requested</dt>
          <dd>{micros === null ? '—' : formatInventoryQuantity(-micros, item.unitLabel)}</dd>
        </div>
        <div>
          <dt>Result</dt>
          <dd>
            {micros === null || exceedsAvailable
              ? '—'
              : formatInventoryQuantity(item.availableMicros - micros, item.unitLabel)}
          </dd>
        </div>
      </dl>
      <label className="admin-field">
        <span>
          Waste reason <small>(required)</small>
        </span>
        <input
          aria-label="Waste reason"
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
