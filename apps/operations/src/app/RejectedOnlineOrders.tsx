import { useCallback, useEffect, useRef, useState } from 'react';
import {
  parseRejectedOnlineOrderSnapshot,
  type RejectedOnlineOrderRequest,
} from '@tux/application';
import { subscribeCanonicalRefresh } from './canonicalRefresh';

async function getRejected(
  shopId: string,
  signal: AbortSignal,
): Promise<readonly RejectedOnlineOrderRequest[]> {
  const desktop = window.tuxDesktop?.onlineOrders as
    { listRejected?: () => Promise<unknown> } | undefined;
  if (window.tuxDesktop) {
    if (!desktop?.listRejected) throw new Error('Rejected orders unavailable on this version.');
    return parseRejectedOnlineOrderSnapshot(await desktop.listRejected(), shopId).requests;
  }
  const response = await fetch('/api/online-order-operations?status=REJECTED&limit=100', {
    method: 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
    headers: {
      accept: 'application/json',
      'x-tux-online-order-reference': '1',
      'x-tux-online-payment-intent': '1',
    },
  });
  if (!response.ok) throw new Error('Rejected orders unavailable.');
  return parseRejectedOnlineOrderSnapshot(await response.json(), shopId).requests;
}

/** Separate authoritative request history; never represented by POS Orders. */
export function useRejectedOnlineOrders(shopId?: string) {
  const [requests, setRequests] = useState<readonly RejectedOnlineOrderRequest[]>([]);
  const [unavailable, setUnavailable] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    if (!shopId) return;
    controller.current?.abort();
    const next = new AbortController();
    controller.current = next;
    const timer = window.setTimeout(() => next.abort(), 10000);
    try {
      const rows = await getRejected(shopId, next.signal);
      if (controller.current === next && !next.signal.aborted) {
        setRequests(rows);
        setUnavailable(false);
      }
    } catch {
      if (controller.current === next) setUnavailable(true);
    } finally {
      window.clearTimeout(timer);
    }
  }, [shopId]);
  useEffect(() => {
    setRequests([]);
    setUnavailable(false);
    if (!shopId) return;
    void refresh();
    const off = subscribeCanonicalRefresh(shopId, 'ONLINE_ORDERS', () => void refresh());
    const online = () => void refresh();
    window.addEventListener('online', online);
    return () => {
      controller.current?.abort();
      controller.current = null;
      off();
      window.removeEventListener('online', online);
    };
  }, [shopId, refresh]);
  return { requests, unavailable, refresh };
}

export function RejectedOnlineOrderList({
  requests,
  query,
  unavailable,
  onRetry,
}: {
  readonly requests: readonly RejectedOnlineOrderRequest[];
  readonly query: string;
  readonly unavailable: boolean;
  readonly onRetry: () => void;
}) {
  const normalized = query.trim().replace(/^#/, '').toUpperCase();
  const visible = requests.filter(
    (row) => !normalized || row.onlineOrderNumber?.includes(normalized),
  );
  return (
    <section className="online-rejected-list" aria-label="Rejected online orders">
      {unavailable ? (
        <p role="status" className="board-note">
          Could not refresh rejected orders.{' '}
          <button className="board-quiet-button" type="button" onClick={onRetry}>
            Retry
          </button>
        </p>
      ) : null}
      {requests.length === 100 ? (
        <p className="board-note">Showing the latest 100 rejected requests.</p>
      ) : null}
      {visible.length === 0 ? (
        <p className="board-empty">No matching rejected orders</p>
      ) : (
        visible.map((row) => (
          <article className="online-rejected-card" key={row.requestId}>
            <header>
              <strong>{row.onlineOrderNumber ?? 'Online order'}</strong>
              <time>
                {new Date(row.resolvedAt).toLocaleString([], {
                  day: 'numeric',
                  month: 'short',
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </time>
            </header>
            <dl>
              <dt>Customer</dt>
              <dd>{row.customerName}</dd>
              <dt>Contact number</dt>
              <dd>{row.normalizedPhone ?? 'Not provided'}</dd>
              <dt>Fulfillment</dt>
              <dd>{row.fulfillmentPreference === 'DELIVERY' ? 'Delivery' : 'Pickup'}</dd>
              <dt>Reason</dt>
              <dd>{row.customerRejectionReason ?? 'No customer-facing reason recorded'}</dd>
            </dl>
          </article>
        ))
      )}
    </section>
  );
}
