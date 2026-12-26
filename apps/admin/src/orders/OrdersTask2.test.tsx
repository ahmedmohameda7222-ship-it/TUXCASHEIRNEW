import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildOrderSearchUrl } from './useOrders';

describe('Orders read-only workspace', () => {
  it('mounts the real OrdersPage at /orders', async () => {
    const source = await readFile(resolve('apps/admin/src/app/routes.tsx'), 'utf8');
    expect(source).toContain('const OrdersPage = lazy(() =>');
    expect(source).toContain("import('../orders/OrdersPage')");
    expect(source).toContain('default: module.OrdersPage');
    expect(source).toContain("if (route.path === '/orders') return <OrdersPage />;");
  });

  it('builds shop-scoped search filters for the trusted Orders BFF', () => {
    const url = buildOrderSearchUrl({
      shopId: 'shop-a',
      query: 'Mona',
      statuses: ['ACTIVE', 'DONE'],
      source: 'POS',
      from: '2026-09-01T00:00:00.000Z',
      to: '2026-09-22T23:59:59.999Z',
      cursor: null,
      limit: 50,
    });
    expect(url).toContain('/api/admin/orders?');
    expect(url).toContain('shopId=shop-a');
    expect(url).toContain('q=Mona');
    expect(url).toContain('status=ACTIVE');
    expect(url).toContain('status=DONE');
    expect(url).toContain('source=POS');
    expect(url).toContain('from=2026-09-01T00%3A00%3A00.000Z');
  });
});
