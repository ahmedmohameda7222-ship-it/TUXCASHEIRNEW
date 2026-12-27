import { useEffect, useId, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { MoreHorizontal } from 'lucide-react';
import type { AdminInventoryItemHistory, AdminInventoryMovement } from '@tux/admin-contracts';
import { adminFetch } from '../lib/adminApi';
import { inventoryStatus, inventoryStatusLabel } from './inventoryPresentation';
import { DirectItemPurchaseHistory } from '../purchasing/DirectItemPurchaseHistory';
import '../purchasing/directPurchasing.css';

export type InventoryItemPageItem = {
  id: string;
  name: string;
  unitLabel: string;
  trackingMode: string;
  active: boolean;
  onHandMicros: number;
  reservedMicros: number;
  availableMicros: number;
  weightedUnitCostMinor: number | null;
  lowStockThresholdMicros?: number | null;
};

export function formatInventoryMicros(micros: number): string {
  if (!Number.isSafeInteger(micros)) throw new Error('invalid_inventory_micros');
  const magnitude = BigInt(Math.abs(micros));
  const whole = (magnitude / 1_000_000n).toLocaleString('en-US');
  const fraction = String(magnitude % 1_000_000n)
    .padStart(6, '0')
    .replace(/0+$/, '');
  return `${micros < 0 ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`;
}

export function formatInventoryCost(minor: number | null): string {
  if (minor == null) return 'Not recorded';
  return new Intl.NumberFormat('en-EG', {
    style: 'currency',
    currency: 'EGP',
    maximumFractionDigits: 6,
  }).format(minor / 100);
}

export function formatInventoryQuantity(micros: number, unitLabel: string): string {
  return `${formatInventoryMicros(micros)} ${unitLabel}`;
}

type InspectorTab = 'overview' | 'movements' | 'purchases';

function StockMovementHistory({ shopId, item }: { shopId: string; item: InventoryItemPageItem }) {
  const query = useQuery({
    queryKey: ['admin', 'inventory', shopId, 'movement-history', item.id],
    queryFn: async ({ signal }) => {
      const result = await adminFetch<AdminInventoryItemHistory>(
        `/api/admin/inventory?shopId=${encodeURIComponent(shopId)}&inventoryItemId=${encodeURIComponent(item.id)}`,
        { signal },
      );
      if (result.inventoryItemId !== item.id || !Array.isArray(result.history))
        throw new Error('Movement history unavailable');
      const history: readonly AdminInventoryMovement[] = result.history;
      return history;
    },
    staleTime: 5000,
  });
  const signed = (quantity: number) =>
    (quantity > 0 ? '+' : '') + formatInventoryQuantity(quantity, item.unitLabel);
  return (
    <section aria-label="Stock movement history" className="inventory-movement-history">
      {query.isPending ? <p role="status">Loading stock movements…</p> : null}
      {query.isError ? (
        <div role="alert">
          <p>Could not verify stock movements.</p>
          <button
            className="admin-secondary-button"
            type="button"
            onClick={() => void query.refetch()}
          >
            Retry
          </button>
        </div>
      ) : null}
      {query.data?.length === 0 ? (
        <p className="admin-inventory-muted">No recorded stock movements.</p>
      ) : null}
      {query.data?.length ? (
        <>
          <p className="admin-inventory-muted">Latest recorded movements (up to 50).</p>
          <ul>
            {query.data.map((movement) => (
              <li key={movement.id}>
                <div>
                  <strong>
                    {movement.movementType
                      .toLowerCase()
                      .replaceAll('_', ' ')
                      .replace(/^./, (c) => c.toUpperCase())}
                  </strong>
                  {movement.reasonLabel ? <span>{movement.reasonLabel}</span> : null}
                  <time dateTime={movement.createdAt}>
                    {new Intl.DateTimeFormat('en-GB', {
                      dateStyle: 'medium',
                      timeStyle: 'short',
                      timeZone: 'Africa/Cairo',
                    }).format(new Date(movement.createdAt))}
                  </time>
                </div>
                <div>
                  <strong>{signed(movement.quantityDeltaMicros)}</strong>
                  {movement.reservedDeltaMicros !== 0 ? (
                    <span>Reserved {signed(movement.reservedDeltaMicros)}</span>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

export function InventoryItemPage({
  item,
  actions,
  managementActions,
  movementHistoryShopId,
  shopName,
  purchaseHistoryShopId,
  initialTab = 'overview',
}: {
  item: InventoryItemPageItem;
  actions?: ReactNode;
  managementActions?: ReactNode;
  movementHistoryShopId?: string | undefined;
  shopName?: string | undefined;
  purchaseHistoryShopId?: string | undefined;
  initialTab?: InspectorTab;
}) {
  const availableInitialTab =
    initialTab === 'purchases' && purchaseHistoryShopId
      ? 'purchases'
      : initialTab === 'movements' && movementHistoryShopId
        ? 'movements'
        : 'overview';
  const [tab, setTab] = useState<InspectorTab>(availableInitialTab);
  useEffect(() => setTab(availableInitialTab), [item.id, availableInitialTab]);

  const tabs: readonly { key: InspectorTab; label: string; shortLabel?: string }[] = [
    { key: 'overview', label: 'Overview' },
    ...(movementHistoryShopId
      ? [{ key: 'movements' as const, label: 'Stock movements', shortLabel: 'Movements' }]
      : []),
    ...(purchaseHistoryShopId
      ? [{ key: 'purchases' as const, label: 'Purchase history', shortLabel: 'Purchases' }]
      : []),
  ];

  const threshold = item.lowStockThresholdMicros;
  const status = inventoryStatus(item);
  const id = useId();
  return (
    <section className="admin-inventory-item" aria-labelledby="inventory-item-title">
      <header className="admin-inventory-item__header">
        <div>
          <h2 id="inventory-item-title">{item.name}</h2>
          <span className="admin-inventory-inspector-meta">
            {!item.active ? 'Unavailable · ' : ''}
            {item.unitLabel} ·{' '}
            {item.trackingMode === 'RECIPE_TRACKED' ? 'Recipe tracked' : 'Bulk / manual'}
            {shopName ? ` · ${shopName}` : ''}
          </span>
        </div>
      </header>
      <section
        role={tab === 'overview' ? 'tabpanel' : undefined}
        id={`${id}-overview`}
        aria-labelledby={tab === 'overview' ? `${id}-tab-overview` : 'inventory-item-title'}
        className="admin-inventory-inspector-panel"
      >
        <dl className="inventory-balance-grid">
          <div className="inventory-available-primary">
            <dt>Available</dt>
            <dd>{formatInventoryQuantity(item.availableMicros, item.unitLabel)}</dd>
            <dd
              className={`admin-inventory-status inventory-available-status admin-inventory-status--${status.toLowerCase()}`}
            >
              {inventoryStatusLabel(status)}
            </dd>
          </div>
          <div>
            <dt>On hand</dt>
            <dd>{formatInventoryQuantity(item.onHandMicros, item.unitLabel)}</dd>
          </div>
          <div>
            <dt>Reserved</dt>
            <dd>{formatInventoryQuantity(item.reservedMicros, item.unitLabel)}</dd>
          </div>
        </dl>
        <dl className="admin-inventory-definition-overview">
          <div>
            <dt>Low-stock threshold</dt>
            <dd>
              {threshold == null
                ? 'Not configured'
                : formatInventoryQuantity(threshold, item.unitLabel)}
            </dd>
          </div>
          <div>
            <dt>Average cost per {item.unitLabel}</dt>
            <dd>{formatInventoryCost(item.weightedUnitCostMinor)}</dd>
          </div>
        </dl>
        {actions ? <div className="admin-inventory-actions">{actions}</div> : null}
      </section>
      <div
        role="tablist"
        aria-label="Inventory item information"
        className="admin-inventory-inspector-tabs"
      >
        {tabs.map(({ key, label, shortLabel }) => (
          <button
            key={key}
            id={`${id}-tab-${key}`}
            type="button"
            role="tab"
            aria-label={label}
            aria-selected={tab === key}
            aria-controls={`${id}-${key}`}
            tabIndex={tab === key ? 0 : -1}
            className={tab === key ? 'is-selected' : ''}
            onClick={() => setTab(key)}
            onKeyDown={(event) => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
              event.preventDefault();
              const index = tabs.findIndex((entry) => entry.key === tab);
              const next =
                event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? tabs.length - 1
                    : (index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
              setTab(tabs[next]!.key);
              const buttons =
                event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
                  '[role="tab"]',
                );
              buttons?.[next]?.focus();
            }}
          >
            {shortLabel ?? label}
          </button>
        ))}
      </div>

      {tab === 'movements' && movementHistoryShopId ? (
        <section
          role="tabpanel"
          id={`${id}-movements`}
          aria-labelledby={`${id}-tab-movements`}
          className="admin-inventory-inspector-panel"
        >
          <StockMovementHistory shopId={movementHistoryShopId} item={item} />
        </section>
      ) : null}
      {tab === 'purchases' && purchaseHistoryShopId ? (
        <section
          role="tabpanel"
          id={`${id}-purchases`}
          aria-labelledby={`${id}-tab-purchases`}
          className="admin-inventory-inspector-panel"
        >
          <DirectItemPurchaseHistory shopId={purchaseHistoryShopId} itemId={item.id} />
        </section>
      ) : null}
      {managementActions ? (
        <details
          key={item.id}
          className="inventory-more-actions"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.stopPropagation();
              event.currentTarget.open = false;
              event.currentTarget.querySelector('summary')?.focus();
            }
          }}
          onClick={(event) => {
            if ((event.target as HTMLElement).closest('button')) {
              event.currentTarget.open = false;
              event.currentTarget.querySelector('summary')?.focus();
            }
          }}
        >
          <summary>
            <MoreHorizontal size={20} aria-hidden="true" /> More actions
          </summary>
          <div>{managementActions}</div>
        </details>
      ) : null}
    </section>
  );
}
