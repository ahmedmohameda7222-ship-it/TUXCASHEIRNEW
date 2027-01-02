import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Plus, X } from 'lucide-react';
import { resolvePurchasePrice, type PurchasePriceDraft } from '@tux/domain';
import type {
  AdminPurchasingInventoryItem,
  AdminSupplier,
  CreateDirectPurchaseInput,
  DirectPurchaseLineInput,
} from '@tux/admin-contracts';
import { PurchaseChoice } from './PurchaseChoice';
import { PurchaseInventoryItemEditor } from './PurchaseInventoryItemEditor';
import {
  calculateDirectPurchaseTotal,
  purchaseMoney,
  validateDirectPurchase,
} from './directPurchasePresentation';
import { parsePurchaseDecimalMicros, parsePurchaseMoneyMinor } from './purchaseQuantity';

type Row = {
  key: number;
  inventoryItemId: string;
  purchaseUnitLabel: string;
} & PurchasePriceDraft;
const emptyLine = (key: number): Row => ({
  key,
  inventoryItemId: '',
  purchaseUnitLabel: '',
  quantity: '',
  price: '',
  totalPrice: '',
  priceBasis: 'unit',
});

export function DirectPurchaseForm({
  shopId,
  items,
  suppliers,
  owner,
  canAddItem,
  pending,
  error,
  onDirty,
  onCancel,
  onSave,
  onRefreshItems,
}: {
  shopId: string;
  items: readonly AdminPurchasingInventoryItem[];
  suppliers: readonly AdminSupplier[];
  owner: boolean;
  canAddItem: boolean;
  pending: boolean;
  error: string | null;
  onDirty: (dirty: boolean) => void;
  onCancel: () => void;
  onSave: (input: CreateDirectPurchaseInput) => void;
  onRefreshItems: () => void;
}) {
  const next = useRef(2);
  const [lines, setLines] = useState<Row[]>([emptyLine(1)]);
  const [removedLine, setRemovedLine] = useState<{ row: Row; index: number } | null>(null);
  const [supplierId, setSupplierId] = useState('');
  const [note, setNote] = useState('');
  const [paymentMode, setPaymentMode] = useState<'full' | 'partial' | 'unpaid'>('full');
  const [paid, setPaid] = useState('');
  const [paidFrom, setPaidFrom] = useState<'CASH' | 'OTHER' | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [addingFor, setAddingFor] = useState<number | null>(null);
  const dirty =
    lines.some((row) => row.inventoryItemId || row.quantity || row.price || row.totalPrice) ||
    lines.length > 1 ||
    !!supplierId ||
    !!note ||
    paymentMode !== 'full' ||
    paidFrom !== null ||
    !!paid ||
    addingFor !== null;
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  const prices = lines.map((row) =>
    resolvePurchasePrice(row, parsePurchaseDecimalMicros, parsePurchaseMoneyMinor),
  );
  const inputLines: DirectPurchaseLineInput[] = lines.map((row, index) => ({
    inventoryItemId: row.inventoryItemId,
    purchaseUnitLabel: row.purchaseUnitLabel,
    quantityMicros: parsePurchaseDecimalMicros(row.quantity) ?? 0,
    unitCostMinor: prices[index]?.unitCostMinor ?? -1,
    ...(prices[index]?.totalCostMinor !== undefined
      ? { totalCostMinor: prices[index]!.totalCostMinor }
      : {}),
  }));
  let total: number | null = null;
  try {
    total = calculateDirectPurchaseTotal(inputLines);
  } catch {
    /* incomplete draft */
  }
  const paidAmountMinor =
    paymentMode === 'full'
      ? (total ?? -1)
      : paymentMode === 'unpaid'
        ? 0
        : (parsePurchaseMoneyMinor(paid) ?? -1);
  const input: CreateDirectPurchaseInput = {
    supplierId: supplierId || null,
    note: note.trim() || null,
    lines: inputLines,
    paidAmountMinor,
    paidFrom: paidAmountMinor > 0 ? paidFrom : null,
  };
  const validation = validateDirectPurchase(input, items, owner);
  const update = (key: number, changes: Partial<Row>) =>
    setLines((rows) => rows.map((row) => (row.key === key ? { ...row, ...changes } : row)));
  function submit(e: FormEvent) {
    e.preventDefault();
    setSubmitted(true);
    if (!pending && validation === null) onSave(input);
  }
  if (addingFor !== null)
    return (
      <PurchaseInventoryItemEditor
        shopId={shopId}
        purchasingItems={items}
        onBack={() => setAddingFor(null)}
        onRefreshPurchasing={onRefreshItems}
        onUse={(id, base) => {
          update(addingFor, {
            inventoryItemId: id,
            purchaseUnitLabel: base,
            quantity: '',
            price: '',
            totalPrice: '',
            priceBasis: 'unit',
          });
          setAddingFor(null);
        }}
      />
    );
  return (
    <section className="direct-purchase-detail direct-purchase-editor" aria-label="Record purchase">
      <header className="direct-detail-header">
        <div>
          <h2>Record purchase</h2>
          <p>Items you actually bought. Saving updates stock and costs.</p>
        </div>
      </header>
      <form className="direct-purchase-form" onSubmit={submit}>
        <PurchaseChoice
          label={
            <>
              Supplier <small>(optional for paid purchases)</small>
            </>
          }
          name="Supplier"
          placeholder="No supplier"
          options={suppliers
            .filter((s) => s.active)
            .map((s) => ({
              id: s.id,
              label: s.name,
              searchText: [s.contactName, s.phone].filter(Boolean).join(' '),
            }))}
          value={supplierId}
          disabled={pending}
          onChange={setSupplierId}
        />
        <section className="direct-form-section" aria-label="Purchased items">
          <h3>Items purchased</h3>
          {lines.map((row, index) => {
            const item = items.find((i) => i.id === row.inventoryItemId);
            const finance = prices[index];
            return (
              <div key={row.key} className="direct-line-card">
                <div className="direct-line-heading">
                  <strong>Item {index + 1}</strong>
                  {lines.length > 1 && (
                    <button
                      type="button"
                      className="admin-icon-button"
                      aria-label={`Remove item ${index + 1}`}
                      disabled={pending}
                      onClick={() => {
                        setRemovedLine({ row, index });
                        setLines((rows) => rows.filter((r) => r.key !== row.key));
                      }}
                    >
                      <X size={18} />
                    </button>
                  )}
                </div>
                <PurchaseChoice
                  label="Inventory item"
                  name={`Inventory item ${index + 1}`}
                  placeholder="Choose item"
                  options={items.map((i) => ({ id: i.id, label: i.name }))}
                  value={row.inventoryItemId}
                  disabled={pending}
                  onChange={(id) => {
                    const selected = items.find((i) => i.id === id);
                    update(row.key, {
                      inventoryItemId: selected?.id ?? '',
                      purchaseUnitLabel: selected?.purchaseUnits[0]?.label ?? '',
                      price: '',
                      totalPrice: '',
                      priceBasis: 'unit',
                    });
                  }}
                />
                {canAddItem && (
                  <button
                    className="admin-secondary-button direct-inline-add"
                    type="button"
                    disabled={pending}
                    onClick={() => setAddingFor(row.key)}
                  >
                    <Plus size={16} /> New inventory item
                  </button>
                )}
                <div className="direct-two-columns">
                  <label className="admin-field">
                    Quantity
                    <input
                      aria-label={`Quantity ${index + 1}`}
                      inputMode="decimal"
                      value={row.quantity}
                      placeholder="Quantity"
                      disabled={pending}
                      onChange={(e) => update(row.key, { quantity: e.currentTarget.value })}
                    />
                  </label>
                  <label className="admin-field">
                    Unit
                    <select
                      aria-label={`Unit ${index + 1}`}
                      value={row.purchaseUnitLabel}
                      disabled={pending || !item}
                      onChange={(e) =>
                        update(row.key, {
                          purchaseUnitLabel: e.currentTarget.value,
                          price: '',
                          totalPrice: '',
                          priceBasis: 'unit',
                        })
                      }
                    >
                      {(item?.purchaseUnits ?? []).map((u) => (
                        <option key={u.label} value={u.label}>
                          {u.label}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <label className="admin-field">
                  Price per {row.purchaseUnitLabel || 'unit'} (EGP)
                  <input
                    aria-label={`Unit price ${index + 1}`}
                    inputMode="decimal"
                    value={row.priceBasis === 'unit' ? row.price : (finance?.unitText ?? '')}
                    placeholder="0.00"
                    disabled={pending}
                    onChange={(e) =>
                      update(row.key, {
                        price: e.currentTarget.value,
                        priceBasis: 'unit',
                        totalPrice: '',
                      })
                    }
                  />
                </label>
                <label className="admin-field">
                  Total cost (EGP)
                  <input
                    aria-label={`Total cost ${index + 1} (EGP)`}
                    inputMode="decimal"
                    placeholder="0.00"
                    disabled={pending}
                    value={row.priceBasis === 'total' ? row.totalPrice : (finance?.totalText ?? '')}
                    onChange={(e) =>
                      update(row.key, {
                        totalPrice: e.currentTarget.value,
                        priceBasis: 'total',
                        price: '',
                      })
                    }
                  />
                </label>
              </div>
            );
          })}
          {removedLine && (
            <div className="direct-undo-row" role="status">
              <span>Item removed from this draft.</span>
              <button
                type="button"
                className="admin-secondary-button"
                disabled={pending || lines.length >= 100}
                onClick={() => {
                  setLines((rows) => [
                    ...rows.slice(0, removedLine.index),
                    removedLine.row,
                    ...rows.slice(removedLine.index),
                  ]);
                  setRemovedLine(null);
                }}
              >
                Undo
              </button>
            </div>
          )}
          <button
            type="button"
            className="admin-secondary-button"
            disabled={pending || lines.length >= 100}
            onClick={() => setLines((rows) => [...rows, emptyLine(next.current++)])}
          >
            <Plus size={18} /> Add another item
          </button>
        </section>
        <section className="direct-form-section" aria-label="Payment">
          <h3>Payment</h3>
          <div className="direct-purchase-total">
            <span>Total purchase</span>
            <strong>{purchaseMoney(total)}</strong>
          </div>
          {owner && (
            <fieldset className="direct-payment-options direct-payment-status">
              <legend>Payment status</legend>
              {(
                [
                  ['full', 'Paid in full'],
                  ['partial', 'Partial payment'],
                  ['unpaid', 'Unpaid'],
                ] as const
              ).map(([v, label]) => (
                <button
                  key={v}
                  type="button"
                  className={
                    paymentMode === v
                      ? 'admin-secondary-button is-selected'
                      : 'admin-secondary-button'
                  }
                  aria-label={label}
                  aria-pressed={paymentMode === v}
                  disabled={pending}
                  onClick={() => setPaymentMode(v)}
                >
                  {v === 'full' ? 'Paid' : v === 'partial' ? 'Partial' : label}
                </button>
              ))}
            </fieldset>
          )}
          {owner && paymentMode === 'partial' && (
            <label className="admin-field">
              Paid now (EGP)
              <input
                inputMode="decimal"
                value={paid}
                placeholder="0.00"
                disabled={pending}
                onChange={(e) => setPaid(e.currentTarget.value)}
              />
            </label>
          )}
          {paymentMode !== 'unpaid' && (
            <fieldset className="direct-payment-options">
              <legend>Paid from</legend>
              {(
                [
                  ['CASH', 'Cash from till'],
                  ['OTHER', 'Other / outside till'],
                ] as const
              ).map(([v, label]) => (
                <button
                  key={v}
                  type="button"
                  className={
                    paidFrom === v ? 'admin-secondary-button is-selected' : 'admin-secondary-button'
                  }
                  aria-pressed={paidFrom === v}
                  disabled={pending}
                  onClick={() => setPaidFrom(v)}
                >
                  {label}
                </button>
              ))}
            </fieldset>
          )}
          {total !== null && paidAmountMinor >= 0 && paidAmountMinor <= total && (
            <div className="direct-line-total">
              <span>Remaining amount</span>
              <strong>{purchaseMoney(total - paidAmountMinor)}</strong>
            </div>
          )}
        </section>
        <label className="admin-field">
          Note <small>(optional)</small>
          <textarea
            maxLength={500}
            rows={2}
            value={note}
            disabled={pending}
            onChange={(e) => setNote(e.currentTarget.value)}
          />
        </label>
        {(error || (submitted && validation)) && (
          <p role="alert" className="admin-inline-error">
            {error ?? validation}
          </p>
        )}
        <div className="direct-form-footer">
          <button
            type="button"
            className="admin-secondary-button"
            disabled={pending}
            onClick={onCancel}
          >
            Cancel
          </button>
          <button type="submit" className="admin-primary-button" disabled={pending}>
            {pending ? 'Saving…' : 'Save purchase'}
          </button>
        </div>
      </form>
    </section>
  );
}
