import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as AdminAuthService from '../adminAuthService.js';

import { handleAdvancedFinance } from './financeOperationsApi.js';
import type { AdminRequest, AdminResponse } from '../http.js';

const shopId = '32000000-0000-4000-8000-000000000001';
const otherShopId = '32000000-0000-4000-8000-000000000002';
const businessDayId = '32000000-0000-4000-8000-000000000003';
const reconciliationId = '32000000-0000-4000-8000-000000000004';
const paymentMethodId = '32000000-0000-4000-8000-000000000005';
let dayStatus: 'OPEN' | 'CLOSED' = 'CLOSED';
let invalidLine = false;
let hasReconciliation = true;

const state = vi.hoisted(() => ({
  permissions: ['finance.view'],
  shops: ['32000000-0000-4000-8000-000000000001'],
}));
vi.mock('../env.js', () => ({
  getAdminServerEnv: () => ({
    supabaseUrl: 'https://mock.supabase.test',
    serviceRoleKey: 'mock-service-role-key',
  }),
}));
vi.mock('../adminAuthService.js', async (importOriginal) => ({
  ...(await importOriginal<typeof AdminAuthService>()),
  loadAdminSession: async () => ({
    principal: {
      employeeId: 'employee',
      businessId: 'business',
      role: 'STAFF',
      permissions: state.permissions,
      shopIds: state.shops,
    },
  }),
}));

function captureResponse() {
  let status = 200;
  let body = '';
  const response = {
    get statusCode() {
      return status;
    },
    set statusCode(value: number) {
      status = value;
    },
    setHeader() {
      return response;
    },
    end(value?: unknown) {
      body = String(value ?? '');
      return response;
    },
  } as unknown as AdminResponse;
  return {
    response,
    status: () => status,
    json: () => JSON.parse(body) as Record<string, unknown>,
    raw: () => body,
  };
}
function request(shop: string): AdminRequest {
  return {
    method: 'GET',
    url: `/api/admin/finance?view=owner-summary&shopId=${shop}`,
    headers: { cookie: `tux_admin_session=${'ab'.repeat(32)}` },
  } as unknown as AdminRequest;
}

const calls: string[] = [];
beforeEach(() => {
  state.permissions = ['finance.view'];
  state.shops = [shopId];
  calls.length = 0;
  dayStatus = 'CLOSED';
  invalidLine = false;
  hasReconciliation = true;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      );
      calls.push(url.toString());
      if (url.pathname.endsWith('/rpc/finance_day_report_v1')) {
        return Response.json({
          ok: true,
          shopId,
          businessDayId,
          businessDayStatus: dayStatus,
          paymentBreakdown: { Cash: 10000 },
        });
      }
      if (url.pathname.endsWith('/rest/v1/reconciliations')) {
        return Response.json(
          hasReconciliation
            ? [
                {
                  id: reconciliationId,
                  shop_id: shopId,
                  business_day_id: businessDayId,
                  created_at: '2026-10-25T19:00:00Z',
                },
              ]
            : [],
        );
      }
      if (url.pathname.endsWith('/rest/v1/reconciliation_lines')) {
        return Response.json([
          {
            reconciliation_id: reconciliationId,
            shop_id: invalidLine ? otherShopId : shopId,
            payment_method_id: paymentMethodId,
            payment_method_label_snapshot: 'Cash',
            logic_type_snapshot: 'CASH',
            expected_minor: 12000,
            actual_minor: 11650,
            difference_minor: -350,
            variance_reason: 'Short count',
          },
        ]);
      }
      if (url.pathname.endsWith('/rest/v1/daily_owner_summaries')) {
        return Response.json([
          {
            id: 'summary-one',
            business_day_id: 'day-one',
            generated_at: '2026-10-09T12:00:00Z',
            summary: {
              netSalesMinor: 20000,
              estimatedOperatingProfitMinor: 9000,
              orderCount: 10,
              lowStockCount: 8,
              wasteCostMinor: 700,
              pendingApprovalCount: 2,
              majorPostedRefundCount: 1,
              failedOnlineOrderCount: 3,
              sections: ['Inventory', 'Operations', 'Profit'],
              futureSecret: { staffNames: ['hidden'] },
            },
          },
        ]);
      }
      return Response.json({ error: 'unexpected query' }, { status: 500 });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('Owner Summary direct HTTP authorization', () => {
  it('masks protected domains even when the browser calls Finance BFF directly', async () => {
    const response = captureResponse();
    await handleAdvancedFinance(request(shopId), response.response);
    expect(response.status()).toBe(200);
    expect(response.raw()).toContain('estimatedOperatingProfitMinor');
    for (const field of [
      'netSalesMinor',
      'orderCount',
      'lowStockCount',
      'wasteCostMinor',
      'pendingApprovalCount',
      'majorPostedRefundCount',
      'failedOnlineOrderCount',
      'sections',
      'futureSecret',
      'staffNames',
    ]) {
      expect(response.raw()).not.toContain(field);
    }
    expect(calls.length).toBe(1);
    const query = new URL(calls[0]!);
    expect(query.searchParams.get('business_id')).toBe('eq.business');
    expect(query.searchParams.get('shop_id')).toBe(`eq.${shopId}`);
  });

  it("never reads or returns another shop's summaries", async () => {
    const response = captureResponse();
    await handleAdvancedFinance(request(otherShopId), response.response);
    expect(response.status()).toBe(403);
    expect(response.json()).toEqual({ error: 'shop_forbidden' });
    expect(calls).toEqual([]);
  });

  it('preserves full authorized domains for a fully-permitted principal', async () => {
    state.permissions = [
      'finance.view',
      'reports.view',
      'orders.view',
      'inventory.view',
      'approvals.review',
    ];
    const response = captureResponse();
    await handleAdvancedFinance(request(shopId), response.response);
    expect(response.status()).toBe(200);
    const rows = response.json()['summaries'] as Array<Record<string, unknown>>;
    const summary = rows[0]!['summary'] as Record<string, unknown>;
    expect(summary['netSalesMinor']).toBe(20000);
    expect(summary['orderCount']).toBe(10);
    expect(summary['lowStockCount']).toBe(8);
    expect(summary).not.toHaveProperty('pendingApprovalCount');
    expect(summary).not.toHaveProperty('sections');
  });
});

function dayRequest(shop: string): AdminRequest {
  const req = request(shop);
  req.url = `/api/admin/finance?view=day&shopId=${shop}&businessDayId=${businessDayId}`;
  return req;
}

describe('Finance day actual counts from Operations authority', () => {
  it('reads the original closed-day count, scoped by shop and day', async () => {
    const response = captureResponse();
    await handleAdvancedFinance(dayRequest(shopId), response.response);
    expect(response.status()).toBe(200);
    expect(response.json()).toMatchObject({
      operationsReconciliation: {
        countedAt: '2026-10-25T19:00:00Z',
        lines: [
          {
            paymentMethodId,
            label: 'Cash',
            logicType: 'CASH',
            expectedMinor: 12000,
            actualMinor: 11650,
            varianceMinor: -350,
            reason: 'Short count',
          },
        ],
      },
    });
    expect(calls).toHaveLength(3);
    const header = new URL(calls[1]!);
    expect(header.searchParams.get('shop_id')).toBe(`eq.${shopId}`);
    expect(header.searchParams.get('business_day_id')).toBe(`eq.${businessDayId}`);
    const line = new URL(calls[2]!);
    expect(line.searchParams.get('shop_id')).toBe(`eq.${shopId}`);
    expect(line.searchParams.get('reconciliation_id')).toBe(`eq.${reconciliationId}`);
  });
  it('never queries physical reconciliation for an open day', async () => {
    dayStatus = 'OPEN';
    const response = captureResponse();
    await handleAdvancedFinance(dayRequest(shopId), response.response);
    expect(response.status()).toBe(200);
    expect(response.json()).toHaveProperty('operationsReconciliation', null);
    expect(calls).toHaveLength(1);
  });
  it('fails closed on a crossed shop row instead of leaking or presenting it', async () => {
    invalidLine = true;
    const response = captureResponse();
    await handleAdvancedFinance(dayRequest(shopId), response.response);
    expect(response.status()).toBe(502);
    expect(response.raw()).not.toContain('Short count');
  });
  it('returns unavailable instead of assuming zero if the close has not synced', async () => {
    hasReconciliation = false;
    const response = captureResponse();
    await handleAdvancedFinance(dayRequest(shopId), response.response);
    expect(response.status()).toBe(200);
    expect(response.json()).toHaveProperty('operationsReconciliation', null);
    expect(calls).toHaveLength(2);
  });
  it('never reads cross-shop physical counts without authorization', async () => {
    const response = captureResponse();
    await handleAdvancedFinance(dayRequest(otherShopId), response.response);
    expect(response.status()).toBe(403);
    expect(calls).toEqual([]);
  });
});

it('Finance daily close drilldown preserves exact allocation and authoritative ON label', async () => {
  const orderId = '32000000-0000-4000-8000-000000000088';
  const reqId = '32000000-0000-4000-8000-000000000089';
  const original = {
    ok: true,
    totalCount: 1,
    orders: [{ orderId, orderNo: 83, netMinor: 40001, allocatedMinor: 40001, refundMinor: 0 }],
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = new URL(
        typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      );
      if (url.pathname.endsWith('/rpc/finance_daily_close_orders_v1'))
        return Response.json(original);
      if (url.pathname.endsWith('/rest/v1/orders'))
        return Response.json([
          { id: orderId, shop_id: shopId, source: 'ONLINE', display_order_no: 83 },
        ]);
      if (url.pathname.endsWith('/rpc/read_tux_admin_online_order_numbers_v1'))
        return Response.json([
          {
            requestId: reqId,
            acceptedOrderId: orderId,
            onlineOrderNumber: 'ON-7',
            customerRejectionReason: null,
          },
        ]);
      return Response.json({ error: 'unexpected' }, { status: 500 });
    }),
  );
  const captured = captureResponse();
  const req = request(shopId);
  req.url = `/api/admin/finance?view=daily-close-orders&shopId=${shopId}&businessDayId=${businessDayId}`;
  await handleAdvancedFinance(req, captured.response);
  expect(captured.status()).toBe(200);
  expect(captured.json()).toEqual({
    ...original,
    orders: [{ ...original.orders[0], displayOrderLabel: 'ON-7' }],
  });
});
