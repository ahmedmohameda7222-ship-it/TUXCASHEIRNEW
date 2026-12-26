import type { CatalogCategorySummary, CatalogProductDetail } from '@tux/admin-contracts';
import { useEffect, useState } from 'react';

import { AvailabilityStatus } from './AvailabilityStatus';
import { formatEgpMinor } from './ProductEditor';

export type CatalogStatusFilter = 'all' | 'available' | 'sold-out' | 'archived';

export function filterCatalogProducts(
  products: readonly CatalogProductDetail[],
  search: string,
  status: CatalogStatusFilter,
  categoryId: string,
  categories: readonly CatalogCategorySummary[] = [],
): CatalogProductDetail[] {
  const query = search.trim().toLocaleLowerCase();
  const categoryNames = new Map(categories.map((category) => [category.id, category.name]));
  return products.filter((product) => {
    if (categoryId && product.categoryId !== categoryId) return false;
    if (status === 'available' && (!product.active || product.soldOut)) return false;
    if (status === 'sold-out' && (!product.active || !product.soldOut)) return false;
    if (status === 'archived' && product.active) return false;
    if (!query) return true;
    return [
      product.name,
      product.slug ?? '',
      product.description ?? '',
      categoryNames.get(product.categoryId) ?? '',
    ].some((value) => value.toLocaleLowerCase().includes(query));
  });
}

function CatalogProductThumbnail({ product }: { product: CatalogProductDetail }) {
  const [image, setImage] = useState<{
    shopId: string;
    imageKey: string;
    publicUrl: string;
  } | null>(null);

  useEffect(() => {
    if (!product.imageKey) return;
    let cancelled = false;
    const imageKey = product.imageKey;
    const query = new URLSearchParams({ shopId: product.shopId, imageKey });
    void fetch(`/api/admin/catalog-image?${query.toString()}`, {
      credentials: 'same-origin',
    })
      .then(async (response): Promise<string | null> => {
        if (!response.ok) return null;
        const data: unknown = await response.json();
        if (
          typeof data !== 'object' ||
          data === null ||
          !('publicUrl' in data) ||
          typeof data.publicUrl !== 'string'
        ) {
          return null;
        }
        const url = new URL(data.publicUrl);
        return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
      })
      .then((publicUrl) => {
        if (!cancelled && publicUrl) {
          setImage({ shopId: product.shopId, imageKey, publicUrl });
        }
      })
      .catch(() => {
        // A temporarily unavailable preview must not hide or change the product.
      });
    return () => {
      cancelled = true;
    };
  }, [product.shopId, product.imageKey]);

  const imageMatchesProduct =
    image?.shopId === product.shopId && image.imageKey === product.imageKey;

  return (
    <span className="admin-product-row__monogram" aria-hidden="true">
      {imageMatchesProduct ? (
        <img
          src={image.publicUrl}
          alt=""
          width={56}
          height={56}
          loading="lazy"
          onError={() => setImage(null)}
        />
      ) : (
        product.name.trim().slice(0, 2).toLocaleUpperCase()
      )}
    </span>
  );
}

export function ProductList({
  products,
  selectedProductId,
  onSelectProduct,
  reordering,
  onMove,
}: {
  products: readonly CatalogProductDetail[];
  selectedProductId: string | null;
  onSelectProduct(id: string): void;
  reordering?: boolean;
  onMove?(id: string, direction: -1 | 1): void;
}) {
  return (
    <section className="admin-catalog-list" aria-label="Products">
      <div className="admin-catalog-list__columns" aria-hidden="true">
        <span>Product</span>
        <span>Price</span>
        <span>Status</span>
        <span />
      </div>
      {products.length === 0 ? (
        <p className="admin-catalog-empty-recipe">No products in this view.</p>
      ) : (
        products.map((product, index) => (
          <div key={product.id} className="admin-catalog-product-line">
            <button
              type="button"
              className={`admin-product-row${selectedProductId === product.id ? ' is-selected' : ''}`}
              aria-pressed={selectedProductId === product.id}
              onClick={() => onSelectProduct(product.id)}
            >
              <span className="admin-product-row__main">
                <CatalogProductThumbnail product={product} />
                <span className="admin-product-row__identity">
                  <strong>{product.name}</strong>
                  {product.bestSeller ? <small>Best seller</small> : null}
                </span>
              </span>
              <strong className="admin-product-row__price">
                EGP {formatEgpMinor(product.priceMinor)}
              </strong>
              <AvailabilityStatus active={product.active} soldOut={product.soldOut} />
              <span aria-hidden="true" className="admin-product-row__chevron">
                ›
              </span>
            </button>
            {reordering && (
              <div className="admin-catalog-reorder">
                <button
                  className="admin-icon-button"
                  type="button"
                  aria-label={`Move up ${product.name}`}
                  disabled={index === 0}
                  onClick={() => onMove?.(product.id, -1)}
                >
                  ↑
                </button>
                <button
                  className="admin-icon-button"
                  type="button"
                  aria-label={`Move down ${product.name}`}
                  disabled={index === products.length - 1}
                  onClick={() => onMove?.(product.id, 1)}
                >
                  ↓
                </button>
              </div>
            )}
          </div>
        ))
      )}
    </section>
  );
}
