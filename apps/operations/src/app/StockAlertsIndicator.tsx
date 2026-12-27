import { subscribeCanonicalRefresh } from './canonicalRefresh';
import type { OperationsStockAlerts } from '@tux/application';
import { useEffect, useRef, useState } from 'react';
import type { OperationsBulkStockClient } from './sessionClient';
import './stockAlerts.css';

const READ_INTERVAL_MS = 5_000;
const STOCK_STALE_MS = 45_000;
const quantity = new Intl.NumberFormat(undefined, { maximumFractionDigits: 6 });

export function StockAlertsDisclosure({
  snapshot,
  stale,
}: {
  snapshot: OperationsStockAlerts | null;
  stale: boolean;
}) {
  const disclosure = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const dismissOutside = (event: PointerEvent) => {
      const details = disclosure.current;
      if (details?.open && event.target instanceof Node && !details.contains(event.target))
        details.open = false;
    };
    const dismissEscape = (event: KeyboardEvent) => {
      const details = disclosure.current;
      if (event.key === 'Escape' && details?.open) {
        details.open = false;
        details.querySelector('summary')?.focus();
      }
    };
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('keydown', dismissEscape);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('keydown', dismissEscape);
    };
  }, []);
  const items = snapshot?.items ?? [];
  if (snapshot?.verifiedAt && items.length === 0 && !stale) return null;
  const out = items.filter((item) => item.status === 'OUT_OF_STOCK').length;
  const low = items.length - out;
  const severity = out > 0 ? 'critical' : low > 0 ? 'warning' : 'unknown';
  const label = items.length
    ? [out ? `${out} out of stock` : '', low ? `${low} low stock` : ''].filter(Boolean).join(' · ')
    : 'Stock status unavailable';
  return (
    <details ref={disclosure} className="operations-stock-alerts" data-severity={severity}>
      <summary
        aria-label={label + (stale && items.length ? ' · Last synced stock' : '')}
        title={label}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 3 22 20H2L12 3Zm0 6v5m0 3v.2" />
        </svg>
        <span className="stock-alert-count" aria-hidden="true">
          {out > 0 ? `${out} out` : low > 0 ? `${low} low` : '!'}
        </span>
        <span className="stock-alert-sr" role="status">
          {label}
        </span>
      </summary>
      <section className="operations-stock-alert-panel" aria-label="Stock alerts">
        <header>
          <h2>Stock alerts</h2>
          <p>{label}</p>
        </header>
        {stale ? (
          <p className="stock-alert-stale">
            {snapshot?.verifiedAt
              ? 'Last synced stock. Quantities may have changed.'
              : 'Stock status unavailable until inventory sync completes.'}
          </p>
        ) : null}
        {items.length > 0 ? (
          <ul>
            {items.map((item) => (
              <li
                key={item.id}
                data-severity={item.status === 'OUT_OF_STOCK' ? 'critical' : 'warning'}
              >
                <div>
                  <strong>{item.name}</strong>
                  <span>
                    {quantity.format(item.availableMicros / 1_000_000)} {item.unitLabel} available
                  </span>
                </div>
                <b>{item.status === 'OUT_OF_STOCK' ? 'Out of stock' : 'Low stock'}</b>
              </li>
            ))}
          </ul>
        ) : null}
        {out > 0 ? (
          <p className="stock-alert-note">
            Notify the owner. If a recipe ingredient is unavailable, the affected order cannot be
            placed until stock is available.
          </p>
        ) : low > 0 ? (
          <p className="stock-alert-note">Notify the owner before these items run out.</p>
        ) : null}
      </section>
    </details>
  );
}

export function StockAlertsIndicator({
  client,
  shopId,
}: {
  shopId?: string;
  client: Pick<OperationsBulkStockClient, 'loadStockAlerts'>;
}) {
  const [snapshot, setSnapshot] = useState<OperationsStockAlerts | null>(null);
  const [stale, setStale] = useState(true);
  useEffect(() => {
    let disposed = false;
    let reading = false;
    let pending = false;
    const refresh = async () => {
      if (disposed) return;
      if (reading || document.visibilityState === 'hidden') {
        pending = true;
        return;
      }
      pending = false;
      reading = true;
      try {
        const result = await client.loadStockAlerts();
        if (disposed) return;
        if (result.ok && result.value.verifiedAt !== null) {
          setSnapshot(result.value);
          setStale(Date.now() - Date.parse(result.value.verifiedAt) > STOCK_STALE_MS);
        } else setStale(true);
      } catch {
        if (!disposed) setStale(true);
      } finally {
        reading = false;
        if (pending && !disposed) void refresh();
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), READ_INTERVAL_MS);
    document.addEventListener('visibilitychange', refresh);
    const unsubscribe = subscribeCanonicalRefresh(shopId, 'INVENTORY', () => void refresh());
    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
      unsubscribe();
    };
  }, [client, shopId]);
  return <StockAlertsDisclosure snapshot={snapshot} stale={stale} />;
}
