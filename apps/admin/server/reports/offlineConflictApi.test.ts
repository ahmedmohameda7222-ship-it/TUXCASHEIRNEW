import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Auth from '../adminAuthService.js';
import type { AdminRole, AdminOfflineConflict } from '@tux/admin-contracts';
import type { AdminRequest, AdminResponse } from '../http.js';
import { handleReportsRequest } from './reportApi.js';
const shop = '11111111-1111-4111-8111-111111111111',
  actor = '22222222-2222-4222-8222-222222222222',
  conflictId = '33333333-3333-4333-8333-333333333333',
  commandId = '44444444-4444-4444-8444-444444444444',
  moveId = '55555555-5555-4555-8555-555555555555';
const state = vi.hoisted(() => ({ role: 'OWNER' as AdminRole, csrf: vi.fn(), fetch: vi.fn() }));
vi.mock('../env.js', () => ({
  getAdminServerEnv: () => ({ supabaseUrl: 'https://mock.supabase.test', serviceRoleKey: 'mock' }),
}));
vi.mock('../adminAuthService.js', async (original) => ({
  ...(await original<typeof Auth>()),
  loadAdminSession: async () => ({
    principal: {
      employeeId: actor,
      businessId: actor,
      role: state.role,
      permissions: ['reports.view'],
      shopIds: [shop],
    },
  }),
  requireSessionCsrf: state.csrf,
}));
const conflict: AdminOfflineConflict = {
  id: conflictId,
  kind: 'STOCK_SHORTAGE',
  status: 'UNRESOLVED',
  orderId: actor,
  businessDayId: actor,
  businessDayDate: '2026-12-26',
  displayOrderNo: 12,
  localRevision: 2,
  localStatus: 'DONE',
  canonicalStatus: null,
  totalMinor: 12345,
  detectedAt: '2026-12-27T13:00:00Z',
  dayClosed: true,
  availableDecisions: ['CONFIRM_LOCAL_SALE_FROM_COUNT'],
  reason: 'Stock shortage',
  resolvedAt: null,
  inventoryRequirements: [
    {
      inventoryItemId: shop,
      itemName: 'Beef',
      unitLabel: 'kg',
      requiredMicros: 150000,
      candidates: [
        {
          movementId: moveId,
          createdAt: '2026-12-27T12:00:00Z',
          remainingMicros: 200000,
          note: 'Counted actual stock',
        },
      ],
    },
  ],
};
const home = {
  ok: true,
  shopId: shop,
  today: '2026-12-27',
  asOf: '2026-12-27T13:00:00Z',
  day: null,
  netSalesMinor: 0,
  paidOrderCount: 0,
  paymentMethods: [],
  activeOrderCount: 0,
  pendingOnlineCount: 0,
  lowStockCount: 0,
  outOfStockCount: 0,
  staff: [],
};
const body = {
  view: 'resolve-offline-conflict',
  shopId: shop,
  conflictId,
  commandId,
  decision: 'CONFIRM_LOCAL_SALE_FROM_COUNT',
  expectedLocalRevision: 2,
  note: ' Verified physical tender and count. ',
  countAllocations: [{ movementId: moveId, quantityMicros: 150000 }],
};
function req(method: 'GET' | 'POST', url: string, value?: unknown, origin = 'https://admin.test') {
  return {
    method,
    url,
    body: value,
    headers: {
      cookie: `tux_admin_session=${'ab'.repeat(32)}`,
      origin,
      host: 'admin.test',
      'x-tux-admin-csrf': 'csrf',
    },
  } as unknown as AdminRequest;
}
function capture() {
  let status = 200,
    json = '';
  const response = {
    get statusCode() {
      return status;
    },
    set statusCode(v: number) {
      status = v;
    },
    setHeader() {
      return response;
    },
    end(v: unknown) {
      json = String(v);
      return response;
    },
  } as unknown as AdminResponse;
  return { response, status: () => status, json: () => JSON.parse(json) };
}
beforeEach(() => {
  state.role = 'OWNER';
  state.fetch.mockReset();
  state.csrf.mockReset();
  vi.stubGlobal('fetch', state.fetch);
});
afterEach(() => vi.unstubAllGlobals());
describe('Owner offline conflict BFF', () => {
  it('exposes unresolved evidence only, strips hidden fields and disables awaiting actions', async () => {
    state.fetch.mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          conflicts: [
            { ...conflict, secret: 'ignore' },
            { ...conflict, id: commandId, status: 'AWAITING_EVIDENCE' },
            { ...conflict, id: moveId, status: 'RESOLVED' },
          ],
        }),
      ),
    );
    const c = capture();
    await handleReportsRequest(
      req('GET', '/api/admin/reports?view=offline-conflicts&shopId=' + shop),
      c.response,
    );
    expect(c.status()).toBe(200);
    expect(c.json().conflicts).toEqual([
      conflict,
      { ...conflict, id: commandId, status: 'AWAITING_EVIDENCE', availableDecisions: [] },
    ]);
    expect(JSON.parse(String(state.fetch.mock.calls[0]?.[1]?.body))).toEqual({
      p_actor_employee_id: actor,
      p_shop_id: shop,
    });
  });
  it('Home keeps independently verified data if conflict read fails', async () => {
    state.fetch.mockImplementation(
      async (url: string) =>
        new Response(
          JSON.stringify(
            url.includes('read_admin_home_v1') ? home : { ok: false, code: 'unavailable' },
          ),
        ),
    );
    const c = capture();
    await handleReportsRequest(
      req('GET', '/api/admin/reports?view=home&shopId=' + shop),
      c.response,
    );
    expect(c.status()).toBe(200);
    expect(c.json()).toMatchObject({ ok: true, offlineConflicts: null });
    expect(state.fetch).toHaveBeenCalledTimes(2);
  });
  it('nonowner cannot read or resolve even if backend sends hidden conflict fields', async () => {
    state.role = 'MANAGER';
    state.fetch.mockResolvedValue(
      new Response(JSON.stringify({ ...home, offlineConflicts: [conflict] })),
    );
    const c = capture();
    await handleReportsRequest(
      req('GET', '/api/admin/reports?view=home&shopId=' + shop),
      c.response,
    );
    expect(c.json()).not.toHaveProperty('offlineConflicts');
    expect(state.fetch).toHaveBeenCalledTimes(1);
    state.fetch.mockClear();
    for (const request of [
      req('GET', '/api/admin/reports?view=offline-conflicts&shopId=' + shop),
      req('POST', '/api/admin/reports', body),
    ]) {
      const r = capture();
      await handleReportsRequest(request, r.response);
      expect(r.status()).toBe(403);
    }
    expect(state.fetch).not.toHaveBeenCalled();
  });
  it('posts exact authenticated decision and safe count allocations after CSRF', async () => {
    state.fetch.mockResolvedValue(
      new Response(JSON.stringify({ ok: true, conflictId, idempotentReplay: true })),
    );
    const c = capture();
    await handleReportsRequest(req('POST', '/api/admin/reports', body), c.response);
    expect(c.status()).toBe(200);
    expect(c.json()).toEqual({ ok: true, conflictId, idempotentReplay: true });
    expect(state.csrf).toHaveBeenCalledWith(expect.anything(), 'csrf');
    expect(JSON.parse(String(state.fetch.mock.calls[0]?.[1]?.body))).toEqual({
      p_actor_employee_id: actor,
      p_shop_id: shop,
      p_conflict_id: conflictId,
      p_command_id: commandId,
      p_decision: 'CONFIRM_LOCAL_SALE_FROM_COUNT',
      p_expected_local_revision: 2,
      p_note: 'Verified physical tender and count.',
      p_count_allocations: body.countAllocations,
    });
  });
  it.each([
    { ...body, shopId: actor },
    { ...body, p_actor_employee_id: actor },
    { ...body, note: ' ' },
    { ...body, expectedLocalRevision: -1 },
    { ...body, countAllocations: [{ movementId: moveId, quantityMicros: 1.5 }] },
    { ...body, countAllocations: [...body.countAllocations, ...body.countAllocations] },
    { ...body, decision: 'CONFIRM_CANONICAL' },
    { ...body, countAllocations: [] },
  ])('rejects invalid/unauthorized input %j', async (value) => {
    const c = capture();
    await handleReportsRequest(req('POST', '/api/admin/reports', value), c.response);
    expect([400, 403]).toContain(c.status());
    expect(state.fetch).not.toHaveBeenCalled();
  });
  it('rejects cross-origin and preserves count conflict status', async () => {
    const denied = capture();
    await handleReportsRequest(
      req('POST', '/api/admin/reports', body, 'https://evil.test'),
      denied.response,
    );
    expect(denied.status()).toBe(403);
    expect(state.fetch).not.toHaveBeenCalled();
    state.fetch.mockResolvedValue(
      new Response(JSON.stringify({ ok: false, code: 'count_allocation_conflict' })),
    );
    const c = capture();
    await handleReportsRequest(req('POST', '/api/admin/reports', body), c.response);
    expect(c.status()).toBe(409);
    expect(c.json()).toEqual({ error: 'count_allocation_conflict' });
  });
});
