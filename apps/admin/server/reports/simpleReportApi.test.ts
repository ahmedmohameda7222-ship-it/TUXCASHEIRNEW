import { describe, expect, it, vi } from 'vitest';
import type { AdminSessionPrincipal } from '@tux/admin-contracts';
import type { AdminSupabaseClient } from '../supabaseAdmin.js';
import {
  readSimpleReport,
  handleSimpleReportRead,
  handleSimpleReportPdf,
} from './simpleReportApi.js';
import { renderSimpleReportPdf } from './simpleReportPdf.js';
vi.mock('./simpleReportPdf.js', () => ({
  renderSimpleReportPdf: vi.fn(async () => Buffer.from('%PDF')),
}));
import type { AdminResponse } from '../http.js';
const shop = '20000000-0000-4000-8000-000000000001';
const owner: AdminSessionPrincipal = {
  businessId: 'business',
  employeeId: 'owner',
  role: 'OWNER',
  permissions: [
    'reports.view',
    'orders.view',
    'catalog.view',
    'inventory.view',
    'purchasing.view',
    'finance.view',
  ],
  shopIds: [shop],
};
const sales = {
  ok: true,
  area: 'sales',
  shopId: shop,
  fromDate: '2026-12-20',
  toDate: '2026-12-20',
  netSalesMinor: 14700,
  paidOrderCount: 2,
  totalOrderCount: 2,
  averageOrderMinor: 7350,
  daily: [],
  hourly: [],
  fulfillment: [],
  sources: [],
};
const input = {
  shopId: shop,
  area: 'sales' as const,
  fromDate: '2026-12-20',
  toDate: '2026-12-20',
};
describe('Simplified report authority', () => {
  it('reads one canonical scoped result shared by report and PDF', async () => {
    const rpc = vi.fn(async () => sales);
    expect(await readSimpleReport({ rpc } as unknown as AdminSupabaseClient, owner, input)).toEqual(
      sales,
    );
    expect(rpc).toHaveBeenCalledExactlyOnceWith('simple_report_v1', {
      p_actor: 'owner',
      p_shop: shop,
      p_area: 'sales',
      p_from: input.fromDate,
      p_to: input.toDate,
    });
  });
  it('fails closed on crossed shop results before any rendering', async () => {
    const rpc = vi.fn(async () => ({ ...sales, shopId: 'other-shop' }));
    await expect(
      readSimpleReport({ rpc } as unknown as AdminSupabaseClient, owner, input),
    ).rejects.toThrow('report_scope_mismatch');
  });
  it('requires purchasing authority for combined inventory and purchasing facts', async () => {
    const rpc = vi.fn();
    const viewer: AdminSessionPrincipal = {
      ...owner,
      role: 'STAFF',
      permissions: ['reports.view', 'inventory.view'],
    };
    await expect(
      readSimpleReport({ rpc } as unknown as AdminSupabaseClient, viewer, {
        ...input,
        area: 'inventory-consumption',
      }),
    ).rejects.toThrow();
    expect(rpc).not.toHaveBeenCalled();
  });
  it('does not call SQL for reversed periods', async () => {
    const rpc = vi.fn();
    await expect(
      readSimpleReport({ rpc } as unknown as AdminSupabaseClient, owner, {
        ...input,
        fromDate: '2026-12-22',
      }),
    ).rejects.toThrow('report_range_invalid');
    expect(rpc).not.toHaveBeenCalled();
  });
  it('rejects unsafe integer aggregates before rendering', async () => {
    const rpc = vi.fn(async () => ({ ...sales, netSalesMinor: 9007199254740992 }));
    await expect(
      readSimpleReport({ rpc } as unknown as AdminSupabaseClient, owner, input),
    ).rejects.toThrow('report_amount_out_of_range');
  });
  it('PDF category selects matching rows and recomputes both totals with a truthful selected label', async () => {
    const products = {
      ok: true,
      area: 'products',
      shopId: shop,
      fromDate: input.fromDate,
      toDate: input.toDate,
      revenueMinor: 3000,
      unitsSold: 5,
      rows: [
        { productId: '1', name: 'Burger', category: 'Burgers', unitsSold: 2, revenueMinor: 2000 },
        { productId: '2', name: 'Fries', category: null, unitsSold: 3, revenueMinor: 1000 },
      ],
    };
    const rpc = vi.fn(async () => products);
    const select = vi.fn(async () => [{ id: shop, name: 'TUX Maadi' }]);
    const response = { setHeader: vi.fn(), end: vi.fn() } as unknown as AdminResponse;
    await handleSimpleReportPdf(
      { rpc, select } as unknown as AdminSupabaseClient,
      owner,
      { ...input, area: 'products', view: 'simple-pdf', category: null },
      response,
    );
    expect(renderSimpleReportPdf).toHaveBeenLastCalledWith(
      { ...products, rows: [products.rows[1]], revenueMinor: 1000, unitsSold: 3 },
      expect.objectContaining({ shopName: 'TUX Maadi', categoryLabel: 'Uncategorized' }),
    );
    expect(response.end).toHaveBeenCalledWith(Buffer.from('%PDF'));
  });
  it('passes selected sales group and pagination to the canonical drilldown', async () => {
    const rpc = vi.fn(async () => ({ ok: true, totalCount: 1, orders: [] }));
    const response = { setHeader: vi.fn(), end: vi.fn() } as unknown as AdminResponse;
    await handleSimpleReportRead(
      { rpc } as unknown as AdminSupabaseClient,
      owner,
      new URLSearchParams({
        view: 'simple-orders',
        shopId: shop,
        from: input.fromDate,
        to: input.toDate,
        groupType: 'hourly',
        groupKey: '13',
        offset: '50',
      }),
      response,
    );
    expect(rpc).toHaveBeenCalledExactlyOnceWith('simple_report_orders_v1', {
      p_actor: 'owner',
      p_shop: shop,
      p_from: input.fromDate,
      p_to: input.toDate,
      p_group_type: 'hourly',
      p_group_key: '13',
      p_offset: 50,
    });
  });
});
