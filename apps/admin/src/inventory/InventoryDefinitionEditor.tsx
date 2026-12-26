import type {
  AdminInventoryDefinitionCommand,
  AdminInventoryItem,
  AdminInventoryUnitConversion,
} from '@tux/admin-contracts';
import { useEffect, useState, type FormEvent } from 'react';
import {
  INVENTORY_BASE_UNIT_OPTIONS,
  INVENTORY_PACKAGE_UNIT_SUGGESTIONS,
  inventoryUnitOptions,
  inventoryUnitIdentity,
  isStandardInventoryUnit,
  inventoryUnitFactor,
  convertInventoryMicros,
  convertBaseToInventoryMicros,
} from '@tux/domain';
import { formatPurchaseMicros, parsePurchaseDecimalMicros } from '../purchasing/purchaseQuantity';

type DefinitionInput = Pick<
  AdminInventoryDefinitionCommand,
  'type' | 'entityId' | 'expectedVersion' | 'payload'
>;

type ConversionDraft = {
  id: string | null;
  expectedVersion: number | null;
  label: string;
  baseQuantity: string;
  contentUnit: string;
};

function conversionToDraft(
  conversion: AdminInventoryUnitConversion,
  unitLabel: string,
): ConversionDraft {
  return {
    id: conversion.id,
    expectedVersion: conversion.definitionVersion,
    label: conversion.purchaseUnitLabel,
    baseQuantity: formatPurchaseMicros(conversion.baseMicrosPerPurchaseUnit),
    contentUnit: unitLabel,
  };
}

function thresholdMicros(value: string): number | null | undefined {
  if (!value.trim()) return null;
  if (/^0(?:\.0{1,6})?$/.test(value.trim())) return 0;
  return parsePurchaseDecimalMicros(value) ?? undefined;
}

export function InventoryDefinitionEditor({
  item,
  pending,
  onCommand,
  onClose,
  onCreated,
  closeLabel = 'Close',
  existingItems = [],
  purchaseUnitsOnly = false,
  onDirtyChange,
}: {
  item: AdminInventoryItem | null;
  pending: boolean;
  onCommand(input: DefinitionInput, onSuccess: (entityId?: string, version?: number) => void): void;
  onClose(): void;
  onCreated?(id: string): void;
  closeLabel?: string;
  existingItems?: readonly Pick<AdminInventoryItem, 'id' | 'name'>[];
  purchaseUnitsOnly?: boolean;
  onDirtyChange?(dirty: boolean): void;
}) {
  const [name, setName] = useState(item?.name ?? '');
  const [unitLabel, setUnitLabel] = useState(item?.unitLabel ?? '');
  const [customBase, setCustomBase] = useState(false);
  const [trackingMode, setTrackingMode] = useState(item?.trackingMode ?? 'RECIPE_TRACKED');
  const [threshold, setThreshold] = useState(
    item?.lowStockThresholdMicros === null || item?.lowStockThresholdMicros === undefined
      ? ''
      : formatPurchaseMicros(item.lowStockThresholdMicros),
  );
  const [thresholdUnit, setThresholdUnit] = useState(item?.unitLabel ?? '');
  const thresholdOptions = inventoryUnitOptions(unitLabel, item?.conversions);
  const selectedThresholdUnit =
    thresholdOptions.find((option) => option.label === thresholdUnit) ?? thresholdOptions[0];
  const [conversion, setConversion] = useState<ConversionDraft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const formState = JSON.stringify([name, unitLabel, trackingMode, threshold, thresholdUnit]);
  const [savedFormState, setSavedFormState] = useState(formState);
  useEffect(() => {
    onDirtyChange?.((!purchaseUnitsOnly && formState !== savedFormState) || conversion !== null);
  }, [formState, savedFormState, conversion, onDirtyChange, purchaseUnitsOnly]);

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

  function submitConversion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!item || !conversion) return;
    const inputMicros = parsePurchaseDecimalMicros(conversion.baseQuantity);
    const factor = inventoryUnitFactor(item.unitLabel, conversion.contentUnit);
    const baseMicrosPerPurchaseUnit =
      inputMicros === null || factor === null ? null : convertInventoryMicros(inputMicros, factor);
    if (
      !baseMicrosPerPurchaseUnit ||
      !conversion.label.trim() ||
      isStandardInventoryUnit(conversion.label) ||
      inventoryUnitIdentity(conversion.label) === inventoryUnitIdentity(item.unitLabel)
    ) {
      setError(
        'Enter a custom packaging name and a positive quantity. Standard units are automatic.',
      );
      return;
    }
    const duplicate = (item.conversions ?? []).some(
      (existing) =>
        existing.id !== conversion.id &&
        existing.purchaseUnitLabel.trim().toLocaleLowerCase('en') ===
          conversion.label.trim().toLocaleLowerCase('en'),
    );
    if (duplicate) {
      setError('This packaging unit already exists. Edit it instead.');
      return;
    }
    setError(null);
    onCommand(
      {
        type: conversion.id ? 'conversion.update' : 'conversion.create',
        entityId: conversion.id,
        expectedVersion: conversion.expectedVersion,
        payload: {
          ...(conversion.id ? {} : { inventoryItemId: item.id }),
          purchaseUnitLabel: conversion.label.trim(),
          baseMicrosPerPurchaseUnit,
        },
      },
      () => setConversion(null),
    );
  }

  return (
    <section
      className="admin-inventory-definition-editor admin-form-grid"
      aria-label={item ? 'Edit inventory item' : 'Add inventory item'}
    >
      <header className="admin-inventory-definition-heading">
        <h2>
          {purchaseUnitsOnly && item
            ? item.name
            : item
              ? 'Edit inventory item'
              : 'Add inventory item'}
        </h2>
        <button
          className="admin-secondary-button"
          type="button"
          disabled={pending || (purchaseUnitsOnly && conversion !== null)}
          onClick={onClose}
        >
          {closeLabel}
        </button>
      </header>
      {versionConflict && !purchaseUnitsOnly ? (
        <p role="status">
          This item changed elsewhere. Close and reopen before editing its definition. Your typed
          values are retained until then.
        </p>
      ) : null}
      {!purchaseUnitsOnly ? (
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
                value={customBase ? '__custom' : unitLabel}
                required
                disabled={pending}
                onChange={(event) => {
                  const selected = event.currentTarget.value;
                  setCustomBase(selected === '__custom');
                  setUnitLabel(selected === '__custom' ? '' : selected);
                  setThreshold('');
                  setThresholdUnit(selected === '__custom' ? '' : selected);
                }}
              >
                <option value="">Choose unit</option>
                {INVENTORY_BASE_UNIT_OPTIONS.map((unit) => (
                  <option value={unit} key={unit}>
                    {unit}
                  </option>
                ))}
                <option value="__custom">Other unit</option>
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
                disabled={pending}
                onChange={(event) => setUnitLabel(event.currentTarget.value)}
              />
            </label>
          ) : null}
          <small id="inventory-unit-help" className="admin-inventory-muted">
            Compatible units convert automatically. Existing stock records keep their original unit.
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
      ) : null}
      {item ? (
        <section
          className="admin-inventory-packaging admin-form-grid"
          aria-labelledby="inventory-units-title"
        >
          <div>
            <h3 id="inventory-units-title">Automatic units</h3>
            <p className="admin-inventory-muted">
              {inventoryUnitOptions(item.unitLabel)
                .map((unit) => unit.label)
                .join(' · ')}
              . Enter any compatible size without a manual conversion.
            </p>
          </div>
          <div>
            <h3>Packaging</h3>
            <p className="admin-inventory-muted">
              Define the contents of a package once for future entries.
            </p>
          </div>
          {(item.conversions ?? [])
            .filter((entry) => entry.active && !isStandardInventoryUnit(entry.purchaseUnitLabel))
            .map((entry) => (
              <div className="admin-inventory-unit-row" key={entry.id}>
                <div>
                  <strong>{entry.purchaseUnitLabel}</strong>
                  <small>
                    1 {entry.purchaseUnitLabel} ={' '}
                    {formatPurchaseMicros(entry.baseMicrosPerPurchaseUnit)} {item.unitLabel}
                  </small>
                </div>
                <button
                  className="admin-secondary-button"
                  type="button"
                  disabled={pending}
                  onClick={() => setConversion(conversionToDraft(entry, item.unitLabel))}
                >
                  Edit
                </button>
              </div>
            ))}
          {!conversion ? (
            <button
              className="admin-secondary-button"
              type="button"
              disabled={pending || !item.active}
              onClick={() =>
                setConversion({
                  id: null,
                  expectedVersion: null,
                  label: '',
                  baseQuantity: '',
                  contentUnit: item.unitLabel,
                })
              }
            >
              Add packaging
            </button>
          ) : (
            <form
              className="admin-form-grid admin-inventory-package-form"
              onSubmit={submitConversion}
            >
              <label>
                Packaging name
                <input
                  required
                  list="inventory-package-units"
                  maxLength={120}
                  value={conversion.label}
                  disabled={pending}
                  onChange={(event) => {
                    const label = event.currentTarget.value;
                    setConversion((current) => (current ? { ...current, label } : current));
                  }}
                />
              </label>
              <datalist id="inventory-package-units">
                {INVENTORY_PACKAGE_UNIT_SUGGESTIONS.map((unit) => (
                  <option key={unit} value={unit} />
                ))}
              </datalist>
              <label>
                Quantity in one package
                <input
                  required
                  inputMode="decimal"
                  value={conversion.baseQuantity}
                  placeholder="Quantity"
                  disabled={pending}
                  onChange={(event) => {
                    const baseQuantity = event.currentTarget.value;
                    setConversion((current) => (current ? { ...current, baseQuantity } : current));
                  }}
                />
              </label>
              <label>
                Contents unit
                <select
                  aria-label="Contents unit"
                  value={conversion.contentUnit}
                  disabled={pending}
                  onChange={(event) => {
                    const contentUnit = event.currentTarget.value;
                    setConversion((current) => (current ? { ...current, contentUnit } : current));
                  }}
                >
                  {inventoryUnitOptions(item.unitLabel).map((unit) => (
                    <option key={unit.label} value={unit.label}>
                      {unit.label}
                    </option>
                  ))}
                </select>
              </label>
              <div className="admin-inventory-definition-actions">
                <button className="admin-primary-button" type="submit" disabled={pending}>
                  Save packaging
                </button>
                <button
                  className="admin-secondary-button"
                  type="button"
                  disabled={pending}
                  onClick={() => setConversion(null)}
                >
                  Cancel
                </button>
              </div>
            </form>
          )}
        </section>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
    </section>
  );
}
