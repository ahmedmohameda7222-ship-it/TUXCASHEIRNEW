import { useState } from 'react';
import {
  inventoryUnitOptions,
  convertInventoryMicros,
  convertBaseToInventoryMicros,
} from '@tux/domain';
import { X, Plus } from 'lucide-react';
import { formatEgp } from '../finance/money';
import { estimateRecipeCostMinor } from './catalogRecipeCost';
import {
  formatQuantityMicrosForInput,
  parseQuantityToMicros,
  type ProductAdvancedModel,
} from './catalogAdvancedDraft';

type Ingredient = ProductAdvancedModel['inventoryItems'][number];
function RecipeQuantityInput({
  item,
  quantity,
  readOnly,
  onChange,
}: {
  item: Ingredient;
  quantity: string;
  readOnly: boolean;
  onChange(value: string): void;
}) {
  const options = item.unitOptions ?? inventoryUnitOptions(item.unitLabel);
  const [chosen, setChosen] = useState(item.unitLabel);
  const selected = options.find((option) => option.label === chosen) ?? options[0]!;
  const [edit, setEdit] = useState<{ raw: string; canonical: string; unit: string } | null>(null);
  let baseMicros: number | null = null;
  if (/^0(?:\.0{1,6})?$/.test(quantity.trim())) baseMicros = 0;
  else
    try {
      baseMicros = parseQuantityToMicros(quantity);
    } catch {
      /* invalid input is intentionally unsaved */
    }
  const shown =
    baseMicros === null
      ? null
      : convertBaseToInventoryMicros(baseMicros, selected.baseMicrosPerUnit);
  const display =
    edit?.canonical === quantity && edit.unit === selected.label
      ? edit.raw
      : shown === null
        ? quantity
        : shown === 0
          ? '0'
          : formatQuantityMicrosForInput(shown);
  const invalid =
    (quantity.trim() !== '' && baseMicros === null) || (shown === null && baseMicros !== null);
  return (
    <>
      <input
        type="text"
        inputMode="decimal"
        aria-label={`${item.name} quantity in ${selected.label}`}
        aria-invalid={invalid || undefined}
        disabled={readOnly || !item.active}
        value={display}
        placeholder="Quantity"
        onChange={(e) => {
          const raw = e.currentTarget.value;
          let canonical = raw.trim() === '' ? '' : 'invalid';
          if (/^0(?:\.0{1,6})?$/.test(raw.trim())) canonical = '0';
          else
            try {
              const base = convertInventoryMicros(
                parseQuantityToMicros(raw),
                selected.baseMicrosPerUnit,
              );
              if (base !== null && base > 0) canonical = formatQuantityMicrosForInput(base);
            } catch {
              /* keep invalid input and block Publish */
            }
          setEdit({ raw, canonical, unit: selected.label });
          onChange(canonical);
        }}
      />
      <select
        aria-label={`${item.name} unit`}
        value={selected.label}
        disabled={readOnly || !item.active}
        onChange={(e) => {
          setChosen(e.currentTarget.value);
          setEdit(null);
        }}
      >
        {options.map((option) => (
          <option
            key={option.label}
            value={option.label}
            disabled={
              baseMicros !== null &&
              convertBaseToInventoryMicros(baseMicros, option.baseMicrosPerUnit) === null
            }
          >
            {option.label}
          </option>
        ))}
      </select>
    </>
  );
}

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
            return (
              <div key={item.inventoryItemId} className="admin-catalog-recipe-row">
                <span>
                  {item.name}
                  {!item.active ? <small>Unavailable</small> : null}
                </span>
                <RecipeQuantityInput
                  item={item}
                  quantity={item.quantity}
                  readOnly={readOnly}
                  onChange={(value) => {
                    setNewRows((current) =>
                      current.includes(item.inventoryItemId)
                        ? current
                        : [...current, item.inventoryItemId],
                    );
                    onQuantityChange(item.inventoryItemId, value);
                  }}
                />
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
          <strong>{formatEgp(estimate)} / product</strong>
        </p>
      ) : linked.length ? (
        <p className="admin-catalog-cost-estimate">
          <span>Estimated ingredient cost</span>
          <strong>Unavailable</strong>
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
