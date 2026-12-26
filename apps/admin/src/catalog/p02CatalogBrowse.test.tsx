import type { CatalogCategorySummary, CatalogProductDetail } from '@tux/admin-contracts';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { ProductList, filterCatalogProducts } from './ProductList';

const product = {
  id: 'p1',
  shopId: 'shop-1',
  categoryId: 'cat-1',
  slug: 'burger',
  name: 'Double smash burger',
  description: null,
  priceMinor: 12900,
  imageKey: null,
  family: null,
  bestSeller: false,
  active: true,
  soldOut: false,
  isCombo: false,
  sortOrder: 10,
} as CatalogProductDetail;
const category = { id: 'cat-1', name: 'Burgers', active: true } as CatalogCategorySummary;

describe('catalog browse regression', () => {
  it('renders distinct product identity, price and availability without redundant category column', () => {
    const html = renderToStaticMarkup(
      <ProductList products={[product]} selectedProductId={null} onSelectProduct={vi.fn()} />,
    );
    expect(html).toContain('Double smash burger');
    expect(html).toContain('EGP 129.00');
    expect(html).toContain('Available');
    expect(html).not.toContain('Category</span>');
  });
  it('combines category and sold-out filters without leaking archived products', () => {
    const sold = { ...product, id: 'p2', soldOut: true },
      archived = { ...sold, id: 'p3', active: false };
    expect(
      filterCatalogProducts([product, sold, archived], '', 'sold-out', 'cat-1').map((p) => p.id),
    ).toEqual(['p2']);
    expect(
      filterCatalogProducts([product, sold, archived], '', 'all', 'cat-1').map((p) => p.id),
    ).toEqual(['p1', 'p2']);
  });
  it('search includes the authorized category label', () => {
    expect(filterCatalogProducts([product], 'Burgers', 'all', '', [category])).toEqual([product]);
  });
  it('reordering exposes individually named controls and a selected record state', () => {
    const html = renderToStaticMarkup(
      <ProductList
        products={[product, { ...product, id: 'p2', name: 'Second Burger' }]}
        selectedProductId={product.id}
        onSelectProduct={vi.fn()}
        reordering
        onMove={vi.fn()}
      />,
    );
    expect(html).toContain('Move up Double smash burger');
    expect(html).toContain('Move down Second Burger');
    expect(html).toContain('aria-pressed="true"');
  });
});
