import { useEffect, useState, type ReactNode } from 'react';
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

type InspectorTab = 'overview' | 'purchases';

export function InventoryItemPage({
  item,
  actions,
  shopName,
  purchaseHistoryShopId,
  initialTab = 'overview',
}: {
  item: InventoryItemPageItem;
  actions?: ReactNode;
  shopName?: string | undefined;
  purchaseHistoryShopId?: string | undefined;
  initialTab?: InspectorTab;
}) {
  const availableInitialTab =
    initialTab === 'purchases' && purchaseHistoryShopId ? 'purchases' : 'overview';
  const [tab, setTab] = useState<InspectorTab>(availableInitialTab);
  useEffect(() => setTab(availableInitialTab), [item.id, availableInitialTab]);

  const tabs: readonly { key: InspectorTab; label: string }[] = [
    { key: 'overview', label: 'Overview' },
    ...(purchaseHistoryShopId ? [{ key: 'purchases' as const, label: 'Purchase history' }] : []),
  ];

  const threshold = item.lowStockThresholdMicros;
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
        {actions ? <div className="admin-inventory-actions">{actions}</div> : null}
      </header>

      <div
        role="tablist"
        aria-label="Inventory item information"
        className="admin-inventory-inspector-tabs"
      >
        {tabs.map(({ key, label }) => (
          <button
            key={key}
            id={`inventory-tab-${key}`}
            type="button"
            role="tab"
            aria-selected={tab === key}
            aria-controls={`inventory-panel-${key}`}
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
            {label}
          </button>
        ))}
      </div>

      {tab === 'overview' ? (
        <div
          role="tabpanel"
          id="inventory-panel-overview"
          aria-labelledby="inventory-tab-overview"
          className="admin-inventory-inspector-panel"
        >
          <dl className="inventory-balance-grid">
            <div>
              <dt>On hand</dt>
              <dd>{formatInventoryQuantity(item.onHandMicros, item.unitLabel)}</dd>
            </div>
            <div>
              <dt>Reserved</dt>
              <dd>{formatInventoryQuantity(item.reservedMicros, item.unitLabel)}</dd>
            </div>
            <div>
              <dt>Available</dt>
              <dd>{formatInventoryQuantity(item.availableMicros, item.unitLabel)}</dd>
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
        </div>
      ) : null}
      {tab === 'purchases' && purchaseHistoryShopId ? (
        <section
          role="tabpanel"
          id="inventory-panel-purchases"
          aria-labelledby="inventory-tab-purchases"
          className="admin-inventory-inspector-panel"
        >
          <DirectItemPurchaseHistory shopId={purchaseHistoryShopId} itemId={item.id} />
        </section>
      ) : null}
    </section>
  );
}
