import type { DirectPurchase } from '@tux/admin-contracts';
import { Link } from 'wouter';
import { useDirectPurchaseWorkspace } from './useDirectPurchasing';
import {
  itemPriceChange,
  itemPurchaseHistory,
  purchaseDate,
  purchaseMoney,
} from './directPurchasePresentation';
import { formatPurchaseMicros } from './purchaseQuantity';
import { EmptyState, ErrorState, LoadingState } from '../components/feedback/AdminStates';

export function ItemPurchaseHistoryList({
  purchases,
  itemId,
  truncated,
  onSelectPurchase,
  loadMore,
  loadingMore = false,
  loadError = false,
}: {
  purchases: readonly DirectPurchase[];
  itemId: string;
  truncated?: boolean;
  onSelectPurchase?: (id: string) => void;
  loadMore?: () => void;
  loadingMore?: boolean;
  loadError?: boolean;
}) {
  const entries = itemPurchaseHistory(purchases, itemId);
  const price = itemPriceChange(entries);
  if (!entries.length)
    return (
      <EmptyState
        title="No purchase history yet"
        description="Recorded purchases of this item will appear here."
      />
    );
  return (
    <section className="direct-item-history" aria-label="Purchase history">
      <dl className="direct-price-metrics direct-price-comparison">
        <div>
          <dt>Last price {price.unit ? `/ ${price.unit}` : ''}</dt>
          <dd>{purchaseMoney(price.latest)}</dd>
        </div>
        <div>
          <dt>Previous price</dt>
          <dd>{purchaseMoney(price.previous)}</dd>
        </div>
        <div>
          <dt>Price change</dt>
          <dd
            className={
              price.percentage === null || price.percentage === 0
                ? ''
                : price.percentage > 0
                  ? 'direct-price-increase'
                  : 'direct-price-decrease'
            }
          >
            {price.percentage === null
              ? '—'
              : `${price.percentage > 0 ? '+' : ''}${price.percentage}%`}
          </dd>
        </div>
      </dl>
      <div className="direct-history-list">
        {entries.map(({ purchase, line }) => (
          <article key={line.id} className="direct-history-row">
            <div>
              <strong>
                {formatPurchaseMicros(line.quantityMicros)} {line.purchaseUnitLabel}
              </strong>
              <small>
                {purchase.supplierName ?? 'No supplier'} · {purchase.actorName}
              </small>
              <small>{purchaseDate(purchase.createdAt)}</small>
              {purchase.status === 'CANCELLED' && (
                <small className="direct-cancelled">
                  Cancelled ·{' '}
                  {purchase.cancelledAt ? purchaseDate(purchase.cancelledAt) : 'Date unavailable'}
                </small>
              )}
              {!!line.returnedQuantityMicros && (
                <small>
                  Returned {formatPurchaseMicros(line.returnedQuantityMicros)}{' '}
                  {line.purchaseUnitLabel}
                </small>
              )}
              {purchase.legacy && <small>Legacy receipt</small>}
            </div>
            <div>
              <strong>{purchaseMoney(line.totalMinor)}</strong>
              <small>
                {purchaseMoney(line.baseUnitCostMinor)} / {line.unitLabel}
              </small>
              {onSelectPurchase ? (
                <button
                  className="admin-quiet-button"
                  type="button"
                  onClick={() => onSelectPurchase(purchase.id)}
                >
                  View purchase
                </button>
              ) : (
                <Link href={`/purchasing/${purchase.id}`} className="direct-purchase-link">
                  View purchase
                </Link>
              )}
            </div>
          </article>
        ))}
      </div>
      {truncated && <p className="direct-muted">Showing the most recent records.</p>}
      {loadError && (
        <p role="alert" className="admin-inline-error">
          Earlier purchases could not load. Retry below.
        </p>
      )}
      {loadMore && (
        <button
          type="button"
          className="admin-secondary-button"
          disabled={loadingMore}
          onClick={loadMore}
        >
          {loadingMore ? 'Loading…' : 'Load earlier purchases'}
        </button>
      )}
    </section>
  );
}

export function DirectItemPurchaseHistory({ shopId, itemId }: { shopId: string; itemId: string }) {
  const history = useDirectPurchaseWorkspace(shopId, itemId);
  if (history.isLoading) return <LoadingState title="Loading purchase history" />;
  if (!history.data)
    return (
      <ErrorState
        title="Purchase history unavailable"
        action={
          <button
            type="button"
            className="admin-secondary-button"
            onClick={() => void history.refetch()}
          >
            Retry
          </button>
        }
      />
    );
  return (
    <ItemPurchaseHistoryList
      purchases={history.data.purchases}
      itemId={itemId}
      loadError={history.isFetchNextPageError}
      {...(history.hasNextPage
        ? { loadMore: () => void history.fetchNextPage(), loadingMore: history.isFetchingNextPage }
        : {})}
      {...(history.data.truncated === undefined ? {} : { truncated: history.data.truncated })}
    />
  );
}
