import type { Product } from '@tux/domain';
import { useEffect, useState } from 'react';
import { resolveCatalogProductImageUrl } from './catalogProductImage';
import { formatMoneyMinor } from './ordersView';

export function ProductMedia({ product }: { readonly product: Product }) {
  const url = resolveCatalogProductImageUrl(product);
  return <ProductImageView key={url} url={url} product={product} />;
}

function ProductImageView({
  url,
  product,
}: {
  readonly url: string | null;
  readonly product: Product;
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!failed || !url) return;
    const retry = () => setFailed(false);
    window.addEventListener('online', retry);
    return () => window.removeEventListener('online', retry);
  }, [failed, url]);
  if (url === null || failed) {
    return (
      <div className="product-image-fallback" aria-hidden="true">
        {product.name
          .split(/\s+/)
          .slice(0, 2)
          .map((part) => part.slice(0, 1).toUpperCase())
          .join('')}
      </div>
    );
  }

  return (
    <img
      className="product-image"
      src={url}
      alt=""
      loading="lazy"
      draggable={false}
      referrerPolicy="no-referrer"
      decoding="async"
      onError={() => setFailed(true)}
    />
  );
}

export function ProductCardPresentation({
  product,
  showDescription,
  quantity,
}: {
  readonly product: Product;
  readonly showDescription: boolean;
  readonly quantity?: number;
}) {
  return (
    <div className="product-card-presentation" data-product-presentation="true">
      <div className="product-media" data-product-media="true">
        <ProductMedia product={product} />
        {quantity !== undefined && quantity > 0 ? (
          <span className="product-quantity-badge" aria-label={`${quantity} in current order`}>
            {quantity}
          </span>
        ) : null}
      </div>
      <div className="product-text-price">
        <div className="product-copy">
          <strong>{product.name}</strong>
          {showDescription && product.description?.trim() ? <p>{product.description}</p> : null}
          {product.soldOut ? <em>Sold Out</em> : null}
        </div>
        <strong className="product-price">{formatMoneyMinor(product.priceMinor)}</strong>
      </div>
    </div>
  );
}
