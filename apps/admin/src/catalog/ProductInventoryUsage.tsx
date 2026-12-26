import { useState } from 'react';
import { X, Plus } from 'lucide-react';
import { estimateRecipeCostMinor } from './catalogRecipeCost';
import {
  formatQuantityMicrosForInput,
  parseQuantityToMicros,
  type ProductAdvancedModel,
} from './catalogAdvancedDraft';

export function ProductInventoryUsage({
  inventoryItems,
  quantities,
  readOnly,
  onQuantityChange,
}: {
  inventoryItems: ProductAdvancedModel['inventoryItems'];
  quantities: Record<string, string>;
  readOnly: boolean;
  onQuantityChange(itemId: string, value: string): void;
}) {
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const rows = inventoryItems.map((item) => ({
    ...item,
    quantity:
      quantities[item.inventoryItemId] ??
      (item.quantityMicros === null ? '0' : formatQuantityMicrosForInput(item.quantityMicros)),
  }));
  // A deliberately opened empty row must remain mounted while the owner types.
  const [newRows, setNewRows] = useState<string[]>([]);
  const linked = rows.filter(
    (item) =>
      newRows.includes(item.inventoryItemId) ||
      (item.quantity.trim() !== '' && !/^0(?:\.0{1,6})?$/.test(item.quantity.trim())),
  );
  const estimate = estimateRecipeCostMinor(linked);
  const available = rows.filter(
    (item) =>
      item.active &&
      !linked.some((row) => row.inventoryItemId === item.inventoryItemId) &&
      item.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  return (
    <>
      <p className="admin-field__help">
        Ingredients used for one product. Stock and costs are managed in Inventory.
      </p>
      {linked.length === 0 ? (
        <p className="admin-catalog-empty-recipe">No ingredients linked yet.</p>
      ) : (
        <div className="admin-catalog-recipe-list">
          {linked.map((item) => {
            let invalid = false;
            try {
              parseQuantityToMicros(item.quantity);
            } catch {
              invalid = true;
            }
            return (
              <div key={item.inventoryItemId} className="admin-catalog-recipe-row">
                <span>
                  {item.name}
                  {!item.active ? <small>Archived</small> : null}
                </span>
                <input
                  type="text"
                  inputMode="decimal"
                  aria-label={`${item.name} quantity in ${item.unitLabel}`}
                  aria-invalid={invalid || undefined}
                  disabled={readOnly || !item.active}
                  value={item.quantity}
                  onChange={(e) => {
                    setNewRows((current) =>
                      current.includes(item.inventoryItemId)
                        ? current
                        : [...current, item.inventoryItemId],
                    );
                    onQuantityChange(item.inventoryItemId, e.currentTarget.value);
                  }}
                />
                <small>{item.unitLabel}</small>
                <button
                  type="button"
                  className="admin-icon-button"
                  aria-label={`Remove ${item.name}`}
                  disabled={readOnly}
                  onClick={() => {
                    setNewRows((current) => current.filter((id) => id !== item.inventoryItemId));
                    onQuantityChange(item.inventoryItemId, '0');
                  }}
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>
      )}
      {estimate !== null ? (
        <p className="admin-catalog-cost-estimate">
          <span>Estimated ingredient cost</span>
          <strong>
            {new Intl.NumberFormat('en-EG', { style: 'currency', currency: 'EGP' }).format(
              estimate / 100,
            )}
          </strong>
        </p>
      ) : null}
      {!readOnly &&
      rows.some(
        (item) =>
          item.active && !linked.some((row) => row.inventoryItemId === item.inventoryItemId),
      ) ? (
        <div className="admin-catalog-ingredient-picker">
          {!adding ? (
            <button
              type="button"
              className="admin-secondary-button"
              onClick={() => setAdding(true)}
            >
              <Plus size={16} aria-hidden="true" />
              Add ingredient
            </button>
          ) : (
            <>
              <label className="admin-field">
                <span>Find ingredient</span>
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.currentTarget.value)}
                  placeholder="Search inventory"
                />
              </label>
              <label className="admin-field">
                <span>Select ingredient</span>
                <select
                  value=""
                  aria-label="Select ingredient"
                  onChange={(e) => {
                    const id = e.currentTarget.value;
                    if (!id) return;
                    setNewRows((current) => [...current, id]);
                    onQuantityChange(id, '');
                    setQuery('');
                    setAdding(false);
                  }}
                >
                  <option value="">Choose ingredient</option>
                  {available.map((item) => (
                    <option key={item.inventoryItemId} value={item.inventoryItemId}>
                      {item.name} · {item.unitLabel}
                    </option>
                  ))}
                </select>
              </label>
              {available.length === 0 ? (
                <p className="admin-field__help">No matching ingredients.</p>
              ) : null}
              <button
                type="button"
                className="admin-secondary-button"
                onClick={() => {
                  setAdding(false);
                  setQuery('');
                }}
              >
                Cancel ingredient selection
              </button>
            </>
          )}
        </div>
      ) : null}
    </>
  );
}
