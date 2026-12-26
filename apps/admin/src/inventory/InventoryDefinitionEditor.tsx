import type {
  AdminInventoryDefinitionCommand,
  AdminInventoryItem,
  AdminInventoryUnitConversion,
} from '@tux/admin-contracts';
import { useState, type FormEvent } from 'react';
import { formatPurchaseMicros, parsePurchaseDecimalMicros } from '../purchasing/purchaseOrderDraft';

type DefinitionInput = Pick<
  AdminInventoryDefinitionCommand,
  'type' | 'entityId' | 'expectedVersion' | 'payload'
>;

type ConversionDraft = {
  id: string | null;
  expectedVersion: number | null;
  label: string;
  baseQuantity: string;
};

function conversionToDraft(conversion: AdminInventoryUnitConversion): ConversionDraft {
  return {
    id: conversion.id,
    expectedVersion: conversion.definitionVersion,
    label: conversion.purchaseUnitLabel,
    baseQuantity: formatPurchaseMicros(conversion.baseMicrosPerPurchaseUnit),
  };
}

function thresholdMicros(value: string): number | null | undefined {
  if (!value.trim()) return null;
  if (value.trim() === '0') return 0;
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
}: {
  item: AdminInventoryItem | null;
  pending: boolean;
  onCommand(input: DefinitionInput, onSuccess: (entityId?: string, version?: number) => void): void;
  onClose(): void;
  onCreated?(id: string): void;
  closeLabel?: string;
  existingItems?: readonly Pick<AdminInventoryItem, 'id' | 'name'>[];
  purchaseUnitsOnly?: boolean;
}) {
  const [name, setName] = useState(item?.name ?? '');
  const [unitLabel, setUnitLabel] = useState(item?.unitLabel ?? '');
  const [trackingMode, setTrackingMode] = useState(item?.trackingMode ?? 'RECIPE_TRACKED');
  const [threshold, setThreshold] = useState(
    item?.lowStockThresholdMicros === null || item?.lowStockThresholdMicros === undefined
      ? ''
      : formatPurchaseMicros(item.lowStockThresholdMicros),
  );
  const [conversion, setConversion] = useState<ConversionDraft | null>(null);
  const [error, setError] = useState<string | null>(null);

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
    const micros = thresholdMicros(threshold);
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
      setError(
        'An inventory item with this name already exists. Select or restore the existing item.',
      );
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
    const baseMicrosPerPurchaseUnit = parsePurchaseDecimalMicros(conversion.baseQuantity);
    if (
      !baseMicrosPerPurchaseUnit ||
      !conversion.label.trim() ||
      conversion.label.trim().toLocaleLowerCase('en') ===
        item.unitLabel.trim().toLocaleLowerCase('en')
    ) {
      setError('Enter a valid purchase unit and positive base-unit quantity.');
      return;
    }
    const duplicate = (item.conversions ?? []).some(
      (existing) =>
        existing.id !== conversion.id &&
        existing.purchaseUnitLabel.trim().toLocaleLowerCase('en') ===
          conversion.label.trim().toLocaleLowerCase('en'),
    );
    if (duplicate) {
      setError(
        'A purchase unit with this label already exists. Edit or restore the existing unit.',
      );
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
      className="admin-card admin-form-grid"
      aria-label={item ? 'Edit inventory item' : 'Add inventory item'}
    >
      <div className="admin-inventory-list__header">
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
      </div>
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
            Base unit
            <input
              value={unitLabel}
              required
              maxLength={80}
              placeholder="g, kg, piece"
              disabled={pending}
              onChange={(event) => setUnitLabel(event.currentTarget.value)}
            />
          </label>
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
          {item ? (
            <p className="admin-inventory-muted">
              After an item is used in recipes, purchasing or stock history, its base unit and
              tracking mode cannot be changed. Archive it and create a replacement instead.
            </p>
          ) : null}
          <label>
            Low-stock limit ({unitLabel.trim() || 'base units'})
            <input
              value={threshold}
              inputMode="decimal"
              placeholder="Optional"
              disabled={pending}
              onChange={(event) => setThreshold(event.currentTarget.value)}
            />
            <small className="admin-inventory-muted">
              A low-stock alert appears when available stock is at or below this quantity. Zero
              available means out of stock.
            </small>
          </label>
          <button
            className="admin-primary-button"
            type="submit"
            disabled={pending || versionConflict}
          >
            {item ? 'Save item' : 'Create inventory item'}
          </button>
        </form>
      ) : null}
      {item ? (
        <>
          {!purchaseUnitsOnly ? (
            <button
              className="admin-secondary-button"
              type="button"
              disabled={pending || versionConflict}
              onClick={() =>
                onCommand(
                  {
                    type: item.active ? 'item.archive' : 'item.restore',
                    entityId: item.id,
                    expectedVersion,
                    payload: {},
                  },
                  (_id, version) => {
                    if (version !== undefined) setExpectedVersion(version);
                  },
                )
              }
            >
              {item.active ? 'Archive inventory item' : 'Restore inventory item'}
            </button>
          ) : null}
          <section className="admin-form-grid" aria-labelledby="inventory-purchase-units-title">
            <h3 id="inventory-purchase-units-title">Purchase units</h3>
            <p>Base unit: {item.unitLabel}. Conversion updates apply to future purchases only.</p>
            {(item.conversions ?? []).map((entry) => (
              <div className="admin-inventory-list__header" key={entry.id}>
                <div>
                  <strong>{entry.purchaseUnitLabel}</strong>
                  <small>
                    1 {entry.purchaseUnitLabel} ={' '}
                    {formatPurchaseMicros(entry.baseMicrosPerPurchaseUnit)} {item.unitLabel} ·{' '}
                    {entry.active ? 'Active' : 'Archived'}
                  </small>
                </div>
                <div className="admin-inventory-page-actions">
                  <button
                    className="admin-secondary-button"
                    type="button"
                    disabled={pending}
                    onClick={() => setConversion(conversionToDraft(entry))}
                  >
                    Edit
                  </button>
                  <button
                    className="admin-secondary-button"
                    type="button"
                    disabled={pending}
                    onClick={() =>
                      onCommand(
                        {
                          type: entry.active ? 'conversion.archive' : 'conversion.restore',
                          entityId: entry.id,
                          expectedVersion: entry.definitionVersion,
                          payload: {},
                        },
                        () => undefined,
                      )
                    }
                  >
                    {entry.active ? 'Archive' : 'Restore'}
                  </button>
                </div>
              </div>
            ))}
            <button
              className="admin-secondary-button"
              type="button"
              disabled={pending || !item.active}
              onClick={() =>
                setConversion({ id: null, expectedVersion: null, label: '', baseQuantity: '' })
              }
            >
              Add purchase unit
            </button>
            {conversion ? (
              <form className="admin-form-grid" onSubmit={submitConversion}>
                <label>
                  Purchase unit label
                  <input
                    required
                    maxLength={120}
                    value={conversion.label}
                    disabled={pending}
                    onChange={(event) => {
                      const label = event.currentTarget.value;
                      setConversion((current) => (current ? { ...current, label } : current));
                    }}
                  />
                </label>
                <label>
                  Base units per purchase unit
                  <input
                    required
                    inputMode="decimal"
                    value={conversion.baseQuantity}
                    disabled={pending}
                    onChange={(event) => {
                      const baseQuantity = event.currentTarget.value;
                      setConversion((current) =>
                        current ? { ...current, baseQuantity } : current,
                      );
                    }}
                  />
                </label>
                <button className="admin-primary-button" type="submit" disabled={pending}>
                  Save purchase unit
                </button>
                <button
                  className="admin-secondary-button"
                  type="button"
                  disabled={pending}
                  onClick={() => setConversion(null)}
                >
                  Cancel purchase unit
                </button>
              </form>
            ) : null}
          </section>
        </>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
    </section>
  );
}
