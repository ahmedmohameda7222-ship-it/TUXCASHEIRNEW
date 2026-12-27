import { useState } from 'react';
import type { AdminSupplier, AdminPurchasingInventoryItem } from '@tux/admin-contracts';
import { AdminDialog } from '../components/overlay/AdminDialog';
export type PurchaseFilters = {
  status: string;
  supplier: string;
  item: string;
  from: string;
  to: string;
};
export const emptyPurchaseFilters: PurchaseFilters = {
  status: 'all',
  supplier: 'all',
  item: 'all',
  from: '',
  to: '',
};
export function PurchaseFilterDialog({
  initial,
  suppliers,
  items,
  onApply,
  onClose,
}: {
  initial: PurchaseFilters;
  suppliers: readonly AdminSupplier[];
  items: readonly AdminPurchasingInventoryItem[];
  onApply(filters: PurchaseFilters): void;
  onClose(): void;
}) {
  const [draft, setDraft] = useState(initial);
  const invalid = !!draft.from && !!draft.to && draft.from > draft.to;
  const change = (name: keyof PurchaseFilters, value: string) =>
    setDraft((current) => ({ ...current, [name]: value }));
  return (
    <AdminDialog
      open
      variant="sheet"
      title="Purchase filters"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      footer={
        <>
          <button
            className="admin-secondary-button"
            type="button"
            onClick={() => setDraft(emptyPurchaseFilters)}
          >
            Reset
          </button>
          <button
            className="admin-primary-button"
            type="button"
            disabled={invalid}
            onClick={() => onApply(draft)}
          >
            Apply filters
          </button>
        </>
      }
    >
      <label className="admin-field">
        <span>Payment status</span>
        <select value={draft.status} onChange={(e) => change('status', e.currentTarget.value)}>
          <option value="all">All records</option>
          <option value="recorded">Recorded</option>
          <option value="paid">Paid</option>
          <option value="due">Outstanding</option>
          <option value="cancelled">Cancelled</option>
        </select>
      </label>
      <label className="admin-field">
        <span>Supplier</span>
        <select value={draft.supplier} onChange={(e) => change('supplier', e.currentTarget.value)}>
          <option value="all">All suppliers</option>
          {suppliers.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      <label className="admin-field">
        <span>Inventory item</span>
        <select value={draft.item} onChange={(e) => change('item', e.currentTarget.value)}>
          <option value="all">All items</option>
          {items.map((i) => (
            <option key={i.id} value={i.id}>
              {i.name}
            </option>
          ))}
        </select>
      </label>
      <div className="admin-form-grid direct-purchase-filter-dates">
        <label>
          From
          <input
            type="date"
            value={draft.from}
            onChange={(e) => change('from', e.currentTarget.value)}
          />
        </label>
        <label>
          To
          <input
            type="date"
            value={draft.to}
            min={draft.from || undefined}
            onChange={(e) => change('to', e.currentTarget.value)}
          />
        </label>
      </div>
      {invalid ? <p role="alert">End date must be on or after the start date.</p> : null}
    </AdminDialog>
  );
}
