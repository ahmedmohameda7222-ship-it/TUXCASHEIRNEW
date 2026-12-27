import type { AdminInventoryDefinitionCommand, AdminInventoryItem } from '@tux/admin-contracts';
import { useEffect, useState, type FormEvent } from 'react';
import {
  INVENTORY_BASE_UNIT_OPTIONS,
  inventoryUnitOptions,
  inventoryUnitIdentity,
  isStandardInventoryUnit,
  convertInventoryMicros,
  convertBaseToInventoryMicros,
} from '@tux/domain';
import { formatPurchaseMicros } from '../purchasing/purchaseQuantity';
import { OpeningStockFields } from './OpeningStockFields';
import {
  emptyOpeningStock,
  parseOpeningStockDraft,
  parseOptionalNonnegativeMicros as thresholdMicros,
} from './openingStock';

type DefinitionInput = Pick<
  AdminInventoryDefinitionCommand,
  'type' | 'entityId' | 'expectedVersion' | 'payload'
>;

export function InventoryDefinitionEditor({
  item,
  pending,
  onCommand,
  onClose,
  onCreated,
  closeLabel = 'Close',
  existingItems = [],
  onDirtyChange,
  allowOpeningStock = false,
}: {
  item: AdminInventoryItem | null;
  pending: boolean;
  onCommand(input: DefinitionInput, onSuccess: (entityId?: string, version?: number) => void): void;
  onClose(): void;
  onCreated?(id: string): void;
  closeLabel?: string;
  existingItems?: readonly Pick<AdminInventoryItem, 'id' | 'name'>[];
  onDirtyChange?(dirty: boolean): void;
  allowOpeningStock?: boolean;
}) {
  const [name, setName] = useState(item?.name ?? '');
  const [unitLabel, setUnitLabel] = useState(item?.unitLabel ?? '');
  const [customBase, setCustomBase] = useState(false);
  const [countBundle, setCountBundle] = useState<'dozen' | 'half dozen' | null>(null);
  const [trackingMode, setTrackingMode] = useState(item?.trackingMode ?? 'RECIPE_TRACKED');
  const [threshold, setThreshold] = useState(
    item?.lowStockThresholdMicros === null || item?.lowStockThresholdMicros === undefined
      ? ''
      : formatPurchaseMicros(item.lowStockThresholdMicros),
  );
  const [thresholdUnit, setThresholdUnit] = useState(item?.unitLabel ?? '');
  const [opening, setOpening] = useState(emptyOpeningStock);
  const thresholdOptions = inventoryUnitOptions(unitLabel, item?.conversions);
  const selectedThresholdUnit =
    thresholdOptions.find((option) => option.label === thresholdUnit) ?? thresholdOptions[0];
  const [error, setError] = useState<string | null>(null);
  const formState = JSON.stringify([
    name,
    unitLabel,
    trackingMode,
    threshold,
    thresholdUnit,
    opening,
  ]);
  const [savedFormState, setSavedFormState] = useState(formState);
  useEffect(() => {
    onDirtyChange?.(formState !== savedFormState);
  }, [formState, savedFormState, onDirtyChange]);

  // The parent keys the editor by item ID. A polling response must never
  // reset typed fields; the original version is retained until a confirmed save.
  const [expectedVersion, setExpectedVersion] = useState(item?.definitionVersion ?? null);
  const versionConflict =
    item?.definitionVersion !== undefined &&
    expectedVersion !== null &&
    item.definitionVersion !== expectedVersion;

  function submitItem(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (versionConflict) return;
    const entered = thresholdMicros(threshold);
    const micros =
      entered === null
        ? null
        : entered === undefined || !selectedThresholdUnit
          ? undefined
          : (convertInventoryMicros(entered, selectedThresholdUnit.baseMicrosPerUnit) ?? undefined);
    if (
      customBase &&
      INVENTORY_BASE_UNIT_OPTIONS.some(
        (unit) => inventoryUnitIdentity(unit) === inventoryUnitIdentity(unitLabel),
      )
    ) {
      setError('This unit is already in the list. Choose it directly.');
      return;
    }
    if (!name.trim() || !unitLabel.trim() || micros === undefined) {
      setError('Enter valid item details and a non-negative threshold with up to 6 decimals.');
      return;
    }
    if (
      existingItems.some(
        (candidate) =>
          candidate.id !== item?.id &&
          candidate.name.trim().toLocaleLowerCase('en') === name.trim().toLocaleLowerCase('en'),
      )
    ) {
      setError('An inventory item with this name already exists. Select the existing item.');
      return;
    }
    const openingResult =
      item || !allowOpeningStock
        ? { ok: true as const, payload: null }
        : parseOpeningStockDraft(opening, unitLabel, undefined, true);
    if (!openingResult.ok) {
      setError(openingResult.error);
      return;
    }
    setError(null);
    onCommand(
      {
        type: item ? 'item.update' : 'item.create',
        entityId: item?.id ?? null,
        expectedVersion,
        payload: {
          name: name.trim(),
          unitLabel: unitLabel.trim(),
          trackingMode,
          lowStockThresholdMicros: micros,
          ...(openingResult.payload ?? {}),
        },
      },
      (entityId, version) => {
        if (item && version !== undefined) setExpectedVersion(version);
        setSavedFormState(formState);
        if (!item && entityId) {
          if (onCreated) onCreated(entityId);
          else onClose();
        }
      },
    );
  }

  return (
    <section
      className="admin-inventory-definition-editor admin-form-grid"
      aria-label={item ? 'Edit inventory item' : 'Add inventory item'}
    >
      <header className="admin-inventory-definition-heading">
        <h2>{item ? 'Edit inventory item' : 'Add inventory item'}</h2>
        <button
          className="admin-secondary-button"
          type="button"
          disabled={pending}
          onClick={onClose}
        >
          {closeLabel}
        </button>
      </header>
      {versionConflict ? (
        <p role="status">
          This item changed elsewhere. Close and reopen before editing its definition. Your typed
          values are retained until then.
        </p>
      ) : null}
      <form className="admin-form-grid" onSubmit={submitItem}>
        <label>
          Item name
          <input
            value={name}
            required
            maxLength={160}
            disabled={pending}
            onChange={(event) => setName(event.currentTarget.value)}
          />
        </label>
        <label>
          Inventory unit
          {item ? (
            <input
              value={unitLabel}
              readOnly
              aria-label="Inventory unit"
              aria-describedby="inventory-unit-help"
            />
          ) : (
            <select
              aria-label="Inventory unit"
              value={customBase ? '__custom' : (countBundle ?? unitLabel)}
              required
              disabled={pending}
              onChange={(event) => {
                const selected = event.currentTarget.value;
                if (
                  (opening.quantity.trim() || opening.cost.trim()) &&
                  !window.confirm(
                    'Changing the inventory unit clears the opening quantity and cost. Continue?',
                  )
                )
                  return;
                setCustomBase(selected === '__custom');
                const bundle = selected === 'dozen' || selected === 'half dozen' ? selected : null;
                setCountBundle(bundle);
                // Represent bundles in whole pieces so a recipe can always use one piece
                // exactly (1/12 of a dozen is not an integer-micro quantity).
                setUnitLabel(selected === '__custom' ? '' : bundle ? 'piece' : selected);
                setThreshold('');
                setThresholdUnit(selected === '__custom' ? '' : selected);
                setOpening(emptyOpeningStock(selected === '__custom' ? '' : selected));
                setError(null);
              }}
            >
              <option value="">Choose unit</option>
              <optgroup label="Weight, volume and count">
                {INVENTORY_BASE_UNIT_OPTIONS.filter(isStandardInventoryUnit).map((unit) => (
                  <option value={unit} key={unit}>
                    {unit === 'dozen'
                      ? 'dozen (12 pieces)'
                      : unit === 'half dozen'
                        ? 'half dozen (6 pieces)'
                        : unit}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Restaurant units">
                {INVENTORY_BASE_UNIT_OPTIONS.filter((unit) => !isStandardInventoryUnit(unit)).map(
                  (unit) => (
                    <option value={unit} key={unit}>
                      {unit}
                    </option>
                  ),
                )}
              </optgroup>
              <option value="__custom">Custom unit</option>
            </select>
          )}
        </label>
        {customBase && !item ? (
          <label>
            Custom unit name
            <input
              required
              maxLength={80}
              value={unitLabel}
              placeholder="e.g. scoop"
              disabled={pending}
              onChange={(event) => setUnitLabel(event.currentTarget.value)}
            />
          </label>
        ) : null}
        <small id="inventory-unit-help" className="admin-inventory-muted">
          {countBundle
            ? `Stock is counted in pieces for exact recipes. 1 ${countBundle} = ${countBundle === 'dozen' ? 12 : 6} pieces; purchase and stock entries accept both.`
            : 'Compatible measurements convert automatically. Existing stock keeps its original unit.'}
        </small>
        <label>
          Tracking mode
          <select
            value={trackingMode}
            disabled={pending}
            onChange={(event) => setTrackingMode(event.currentTarget.value)}
          >
            <option value="RECIPE_TRACKED">Recipe tracked</option>
            <option value="BULK_MANUAL">Bulk / manual</option>
          </select>
        </label>
        <div className="admin-form-grid admin-inventory-threshold-fields">
          <label>
            Low-stock limit ({selectedThresholdUnit?.label || unitLabel.trim() || 'units'})
            <input
              value={threshold}
              inputMode="decimal"
              placeholder="Optional"
              disabled={pending}
              onChange={(event) => setThreshold(event.currentTarget.value)}
            />
          </label>
          {thresholdOptions.length > 1 ? (
            <label>
              Threshold unit
              <select
                aria-label="Threshold unit"
                value={selectedThresholdUnit?.label}
                disabled={pending}
                onChange={(event) => {
                  const next = thresholdOptions.find(
                    (option) => option.label === event.currentTarget.value,
                  );
                  if (!next) return;
                  const input = thresholdMicros(threshold);
                  if (input === undefined) return;
                  if (input !== null && selectedThresholdUnit) {
                    const base = convertInventoryMicros(
                      input,
                      selectedThresholdUnit.baseMicrosPerUnit,
                    );
                    const converted =
                      base === null
                        ? null
                        : convertBaseToInventoryMicros(base, next.baseMicrosPerUnit);
                    if (converted === null) {
                      setError(
                        'This threshold cannot be represented exactly in the selected unit.',
                      );
                      return;
                    }
                    setThreshold(formatPurchaseMicros(converted));
                  }
                  setThresholdUnit(next.label);
                  setError(null);
                }}
              >
                {thresholdOptions.map((unit) => (
                  <option key={unit.label} value={unit.label}>
                    {unit.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <small className="admin-inventory-muted">
            Alerts at or below the limit. Zero available means out of stock.
          </small>
        </div>
        {!item && allowOpeningStock ? (
          <OpeningStockFields
            baseUnit={unitLabel}
            draft={opening}
            onChange={setOpening}
            onError={setError}
            pending={pending}
            optional
          />
        ) : null}
        {error ? <p role="alert">{error}</p> : null}
        <div className="admin-inventory-item-save">
          <button
            className="admin-primary-button"
            type="submit"
            disabled={pending || versionConflict}
          >
            {item ? 'Save item' : 'Create inventory item'}
          </button>
        </div>
      </form>
    </section>
  );
}
