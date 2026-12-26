import type { AdminInventoryItem, AdminStocktakeSnapshot } from '@tux/admin-contracts';
import { useEffect, useMemo, useRef, useState } from 'react';

import { formatInventoryQuantity } from './InventoryItemPage';
import { formatPurchaseMicros } from '../purchasing/purchaseOrderDraft';
import { parseStocktakeMicros } from './stocktakeQuantity';

const formatQuantity = formatInventoryQuantity;

type CountLine = { inventoryItemId: string; actualCountMicros: number | null };

export function StocktakePage({
  items,
  snapshot,
  pending,
  saving = false,
  posting = false,
  stale = false,
  initialActualByItem,
  onBack,
  onSubmit,
  onSaveDraft,
  onCancelDraft,
}: {
  items: readonly AdminInventoryItem[];
  snapshot: AdminStocktakeSnapshot;
  pending: boolean;
  saving?: boolean;
  posting?: boolean;
  stale?: boolean;
  initialActualByItem?: Readonly<Record<string, number | null>>;
  onBack(): void;
  onSubmit(lines: readonly { inventoryItemId: string; actualCountMicros: number }[]): void;
  onSaveDraft?(lines: readonly CountLine[], onSaved: () => void, onFailed: () => void): void;
  onCancelDraft?(): void;
}) {
  const itemById = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const initiallySaved = () =>
    Object.fromEntries(
      snapshot.lines.map((line) => [
        line.inventoryItemId,
        initialActualByItem?.[line.inventoryItemId] === null ||
        initialActualByItem?.[line.inventoryItemId] === undefined
          ? ''
          : formatPurchaseMicros(initialActualByItem[line.inventoryItemId] ?? 0),
      ]),
    ) as Record<string, string>;
  const [actualByItem, setActualByItem] = useState<Record<string, string>>(initiallySaved);
  const [savedByItem, setSavedByItem] = useState<Record<string, string>>(initiallySaved);
  const [search, setSearch] = useState('');
  const [saveFailed, setSaveFailed] = useState(false);
  const savingRef = useRef(false);

  const parsed = snapshot.lines.map((line) => ({
    line,
    item: itemById.get(line.inventoryItemId),
    actualMicros: parseStocktakeMicros(actualByItem[line.inventoryItemId] ?? ''),
  }));
  const valid =
    parsed.length > 0 && parsed.every((entry) => entry.item && entry.actualMicros !== null);
  const invalidCount = parsed.some(({ line }) => {
    const raw = actualByItem[line.inventoryItemId] ?? '';
    return raw.trim().length > 0 && parseStocktakeMicros(raw) === null;
  });
  const changed = snapshot.lines.some(
    (line) =>
      (actualByItem[line.inventoryItemId] ?? '') !== (savedByItem[line.inventoryItemId] ?? ''),
  );
  const counted = parsed.filter((entry) => entry.actualMicros !== null).length;
  const visible = parsed.filter((entry) =>
    entry.item?.name.toLowerCase().includes(search.trim().toLowerCase()),
  );

  // Protect the short interval before autosave and an uncertain write from
  // accidental SPA navigation, not only a browser refresh.
  useEffect(() => {
    if ((!changed && !saving && !posting) || typeof window === 'undefined') return;
    const currentPath = window.location.pathname + window.location.search + window.location.hash;
    const mayLeave = () =>
      !saving &&
      !posting &&
      !savingRef.current &&
      (!changed ||
        window.confirm(
          'Discard unsaved count values? The saved server draft remains available to resume.',
        ));
    const onUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    const onNavigate = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        !(event.target instanceof Element)
      )
        return;
      const link = event.target.closest('a[href]');
      if (!link || link.hasAttribute('download') || link.getAttribute('target')) return;
      const url = new URL(link.getAttribute('href') ?? '', window.location.href);
      if (
        url.origin !== window.location.origin ||
        url.pathname + url.search + url.hash === currentPath
      )
        return;
      if (!mayLeave()) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    const onPopstate = (event: PopStateEvent) => {
      if (window.location.pathname + window.location.search + window.location.hash === currentPath)
        return;
      if (!mayLeave()) {
        event.stopImmediatePropagation();
        window.history.pushState(window.history.state, '', currentPath);
      }
    };
    window.addEventListener('beforeunload', onUnload);
    document.addEventListener('click', onNavigate, true);
    window.addEventListener('popstate', onPopstate, true);
    return () => {
      window.removeEventListener('beforeunload', onUnload);
      document.removeEventListener('click', onNavigate, true);
      window.removeEventListener('popstate', onPopstate, true);
    };
  }, [changed, saving, posting]);

  const leave = () => {
    if (saving || posting || savingRef.current) return;
    if (
      changed &&
      !window.confirm(
        'Discard unsaved count values? The saved server draft remains available to resume.',
      )
    )
      return;
    onBack();
  };

  // Persist valid partial counts without posting any stock movement. Only the
  // confirmed server response advances the saved snapshot; changes during a
  // request remain dirty and are saved with the next authoritative revision.
  useEffect(() => {
    if (
      !onSaveDraft ||
      !changed ||
      invalidCount ||
      pending ||
      saving ||
      stale ||
      saveFailed ||
      savingRef.current
    )
      return;
    const timeout = window.setTimeout(() => {
      if (savingRef.current) return;
      savingRef.current = true;
      const submitted = { ...actualByItem };
      const lines = snapshot.lines.map((line) => ({
        inventoryItemId: line.inventoryItemId,
        actualCountMicros: parseStocktakeMicros(submitted[line.inventoryItemId] ?? ''),
      }));
      onSaveDraft(
        lines,
        () => {
          savingRef.current = false;
          setSavedByItem(submitted);
        },
        () => {
          savingRef.current = false;
          setSaveFailed(true);
        },
      );
    }, 500);
    return () => window.clearTimeout(timeout);
  }, [
    actualByItem,
    changed,
    invalidCount,
    onSaveDraft,
    pending,
    saving,
    stale,
    saveFailed,
    snapshot.lines,
  ]);

  return (
    <section className="admin-inventory-workflow" aria-labelledby="inventory-stocktake-title">
      <div className="admin-inventory-workflow__header">
        <div>
          <p className="admin-page__eyebrow">Physical stock check · After shift only</p>
          <h2 id="inventory-stocktake-title">Stock count</h2>
        </div>
        <button
          className="admin-secondary-button"
          type="button"
          disabled={saving || posting}
          onClick={leave}
        >
          Back to inventory
        </button>
      </div>

      {stale ? (
        <p className="admin-inventory-note" role="alert">
          Stock changed since the physical count began. This snapshot is stale: reconcile the
          movement, cancel this count, then start a new count. Posting is blocked.
        </p>
      ) : null}
      {invalidCount ? (
        <p className="admin-inventory-note" role="alert">
          A count must be nonnegative with no more than six decimal places in the base unit.
        </p>
      ) : null}
      <div className="admin-stocktake-progress">
        <strong>
          {counted} / {parsed.length} counted
        </strong>
        <span>
          Expected quantities · <span>Captured when this count started</span>
        </span>
      </div>

      <label className="admin-field">
        <span>Search items</span>
        <input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.currentTarget.value)}
        />
      </label>

      <div className="admin-inventory-stocktake-list">
        {visible.map(({ line, item, actualMicros }) => {
          if (!item) return null;
          const variance = actualMicros === null ? null : actualMicros - line.snapshotOnHandMicros;
          const valueVariance =
            variance === null ? null : (variance / 1_000_000) * line.unitCostMinor;
          return (
            <article className="admin-inventory-stocktake-row" key={line.inventoryItemId}>
              <div className="admin-inventory-stocktake-row__title">
                <strong>{item.name}</strong>
                <span>{item.unitLabel}</span>
              </div>
              <dl>
                <div>
                  <dt>Expected stock</dt>
                  <dd>{formatQuantity(line.snapshotOnHandMicros, item.unitLabel)}</dd>
                </div>
                <div>
                  <dt>Reserved</dt>
                  <dd>{formatQuantity(line.snapshotReservedMicros, item.unitLabel)}</dd>
                </div>
              </dl>
              <label className="admin-field">
                <span>Actual count</span>
                <input
                  aria-label={`Actual count for ${item.name}`}
                  inputMode="decimal"
                  value={actualByItem[line.inventoryItemId] ?? ''}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    setActualByItem((current) => ({ ...current, [line.inventoryItemId]: value }));
                  }}
                />
              </label>
              <div className="admin-inventory-variance">
                <span>Difference</span>
                <strong>
                  {variance === null ? '—' : formatQuantity(variance, item.unitLabel)}
                </strong>
                <span>Estimated value difference</span>
                <strong>
                  {valueVariance === null
                    ? '—'
                    : `${new Intl.NumberFormat('en-US', {
                        maximumFractionDigits: 2,
                      }).format(valueVariance / 100)} EGP`}
                </strong>
              </div>
            </article>
          );
        })}
      </div>
      <p className="admin-inventory-muted">Current stock movements remain preserved.</p>
      <div className="admin-inventory-page-actions">
        {onCancelDraft ? (
          <button
            className="admin-secondary-button"
            type="button"
            disabled={pending || saving}
            onClick={() => {
              if (
                !window.confirm(
                  'Cancel this persisted count? This will not change inventory stock.',
                )
              )
                return;
              onCancelDraft();
            }}
          >
            Cancel count
          </button>
        ) : null}
        {saveFailed && onSaveDraft && !stale ? (
          <button
            className="admin-secondary-button"
            type="button"
            disabled={pending || saving || invalidCount}
            onClick={() => setSaveFailed(false)}
          >
            Retry saving
          </button>
        ) : null}
        <button
          className="admin-primary-button"
          type="button"
          disabled={!valid || pending || saving || stale || changed || saveFailed}
          onClick={() => {
            if (!valid || changed || stale || saveFailed || savingRef.current) return;
            onSubmit(
              parsed.map(({ line, actualMicros }) => ({
                inventoryItemId: line.inventoryItemId,
                actualCountMicros: actualMicros!,
              })),
            );
          }}
        >
          Post stock count
        </button>
      </div>
      {onSaveDraft ? (
        <p className="admin-inventory-muted" role={saveFailed ? 'alert' : 'status'}>
          {saveFailed
            ? 'Count could not be saved. Your values are still here. Retry before posting.'
            : stale
              ? 'This count cannot be posted.'
              : saving || changed
                ? 'Saving count automatically…'
                : 'Count saved. Stock changes only when you post.'}
        </p>
      ) : null}
    </section>
  );
}
