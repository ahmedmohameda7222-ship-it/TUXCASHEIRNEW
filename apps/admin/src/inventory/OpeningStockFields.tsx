import { useId } from 'react';
import {
  convertBaseToInventoryMicros,
  convertInventoryMicros,
  inventoryUnitOptions,
} from '@tux/domain';
import { formatPurchaseMicros } from '../purchasing/purchaseQuantity';
import {
  type OpeningStockDraft,
  type OpeningStockUnits,
  openingStockUnit,
  parseOptionalNonnegativeMicros,
} from './openingStock';

export function OpeningStockFields({
  baseUnit,
  conversions,
  draft,
  onChange,
  onError,
  pending,
  optional,
}: {
  baseUnit: string;
  conversions?: OpeningStockUnits;
  draft: OpeningStockDraft;
  onChange(next: OpeningStockDraft): void;
  onError(error: string | null): void;
  pending: boolean;
  optional: boolean;
}) {
  const headingId = useId(),
    helpId = useId();
  const options = inventoryUnitOptions(baseUnit, conversions);
  const selected = openingStockUnit(baseUnit, conversions, draft.unit);
  return (
    <section
      aria-labelledby={optional ? headingId : undefined}
      className={optional ? 'admin-form-grid admin-inventory-opening-stock' : 'admin-form-grid'}
    >
      {optional ? <h3 id={headingId}>Opening stock (optional)</h3> : null}
      <div className="admin-form-grid admin-inventory-threshold-fields">
        <label>
          Opening quantity ({selected?.label || baseUnit.trim() || 'units'})
          <input
            value={draft.quantity}
            inputMode="decimal"
            placeholder="0"
            disabled={pending || !baseUnit.trim()}
            onChange={(event) => onChange({ ...draft, quantity: event.currentTarget.value })}
          />
        </label>
        {options.length > 1 ? (
          <label>
            Opening stock unit
            <select
              aria-label="Opening stock unit"
              value={selected?.label}
              disabled={pending}
              onChange={(event) => {
                const next = options.find((option) => option.label === event.currentTarget.value);
                if (!next) return;
                const raw = parseOptionalNonnegativeMicros(draft.quantity);
                if (raw === undefined) {
                  onError('Enter a valid opening quantity before changing its unit.');
                  return;
                }
                let quantity = draft.quantity;
                if (raw !== null && selected) {
                  const base = convertInventoryMicros(raw, selected.baseMicrosPerUnit);
                  const converted =
                    base === null
                      ? null
                      : convertBaseToInventoryMicros(base, next.baseMicrosPerUnit);
                  if (converted === null) {
                    onError(
                      'This opening quantity cannot be represented exactly in the selected unit.',
                    );
                    return;
                  }
                  quantity = formatPurchaseMicros(converted);
                }
                onChange({ ...draft, quantity, unit: next.label });
                onError(null);
              }}
            >
              {options.map((option) => (
                <option key={option.label} value={option.label}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
      <label>
        Opening unit cost (EGP / {baseUnit.trim() || 'base unit'})
        <input
          value={draft.cost}
          inputMode="decimal"
          placeholder="Unknown"
          disabled={pending || !baseUnit.trim()}
          aria-describedby={helpId}
          onChange={(event) => onChange({ ...draft, cost: event.currentTarget.value })}
        />
      </label>
      <small id={helpId} className="admin-inventory-muted">
        Leave cost blank if unknown; enter 0 only for known zero cost. Opening stock is not a
        purchase and does not create a cash expense.
      </small>
    </section>
  );
}
