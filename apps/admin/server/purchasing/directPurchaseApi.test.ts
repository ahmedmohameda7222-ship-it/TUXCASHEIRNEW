import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminRequest, AdminResponse } from '../http';
import type * as AdminAuthService from '../adminAuthService';
import type * as SupabaseAdmin from '../supabaseAdmin';

const { rpc, loadSession, csrf } = vi.hoisted(() => ({
  rpc: vi.fn(),
  loadSession: vi.fn(),
  csrf: vi.fn(),
}));
vi.mock('../adminAuthService.js', async (importOriginal) => ({
  ...(await importOriginal<typeof AdminAuthService>()),
  loadAdminSession: loadSession,
  requireSessionCsrf: csrf,
}));
vi.mock('../env.js', () => ({ getAdminServerEnv: () => ({}) }));
vi.mock('../supabaseAdmin.js', async (importOriginal) => ({
  ...(await importOriginal<typeof SupabaseAdmin>()),
  AdminSupabaseClient: class {
    rpc = rpc;
  },
}));
import handler from '../../api/admin/purchasing';

const shopId = '10000000-0000-4000-8000-000000000001';
const employee = '20000000-0000-4000-8000-000000000001';
const itemId = '30000000-0000-4000-8000-000000000001';
const purchaseId = '40000000-0000-4000-8000-000000000001';
const token = 'a'.repeat(64);

function request(
  method: string,
  url: string,
  body?: unknown,
  cookie = 'tux_admin_session=' + token,
) {
  return {
    method,
    url,
    body,
    headers: {
      host: 'tux.test',
      origin: 'https://tux.test',
      cookie,
      'x-tux-admin-csrf': 'csrf-token',
    },
  } as unknown as AdminRequest;
}
function capture() {
  let payload = '';
  const response = {
    statusCode: 200,
    setHeader() {
      return this;
    },
    end(value: string) {
      payload = value;
      return this;
    },
  } as unknown as AdminResponse;
  return { response, status: () => response.statusCode, json: () => JSON.parse(payload) };
}
beforeEach(() => {
  vi.resetAllMocks();
  loadSession.mockResolvedValue({
    principal: { employeeId: employee, shopIds: [shopId], role: 'OWNER' },
  });
});

describe('authenticated direct purchasing BFF', () => {
  it('scopes exact history and offset lookup to authenticated employee', async () => {
    rpc.mockResolvedValue({ shopId, purchases: [] });
    const output = capture();
    await handler(
      request(
        'GET',
        '/api/admin/purchasing?view=direct&shopId=' +
          shopId +
          '&inventoryItemId=' +
          itemId +
          '&purchaseId=' +
          purchaseId +
          '&offset=500',
      ),
      output.response,
    );
    expect(output.status()).toBe(200);
    expect(rpc).toHaveBeenCalledWith('admin_direct_purchase_workspace_v1', {
      p_employee_id: employee,
      p_shop_id: shopId,
      p_inventory_item_id: itemId,
      p_purchase_id: purchaseId,
      p_offset: 500,
    });
  });
  it('rejects unauthenticated direct workspace before the service RPC', async () => {
    const output = capture();
    await handler(
      request('GET', '/api/admin/purchasing?view=direct&shopId=' + shopId, undefined, ''),
      output.response,
    );
    expect(output.status()).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
  });
  it('sends validated creation with server-derived actor and requires CSRF', async () => {
    rpc.mockResolvedValue({ ok: true, purchaseId });
    const cmd = {
      type: 'purchase.create',
      shopId,
      commandId: 'purchase-command',
      supplierId: null,
      note: null,
      lines: [
        {
          inventoryItemId: itemId,
          purchaseUnitLabel: 'kg',
          quantityMicros: 1_000_000,
          unitCostMinor: 1200,
        },
      ],
      paidAmountMinor: 1200,
      paidFrom: 'OTHER',
    };
    const output = capture();
    await handler(request('POST', '/api/admin/purchasing', cmd), output.response);
    expect(output.status()).toBe(200);
    expect(csrf).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith('admin_direct_purchase_command_v1', {
      p_employee_id: employee,
      p_shop_id: shopId,
      p_payload: cmd,
    });
    rpc.mockClear();
    const exact = {
      ...cmd,
      lines: [
        { ...cmd.lines[0]!, quantityMicros: 3_000_000, unitCostMinor: 3333, totalCostMinor: 10000 },
      ],
      paidAmountMinor: 10000,
    };
    const exactOutput = capture();
    await handler(request('POST', '/api/admin/purchasing', exact), exactOutput.response);
    expect(exactOutput.status()).toBe(200);
    expect(rpc).toHaveBeenCalledWith('admin_direct_purchase_command_v1', {
      p_employee_id: employee,
      p_shop_id: shopId,
      p_payload: exact,
    });
    rpc.mockClear();
    const mismatch = capture();
    await handler(
      request('POST', '/api/admin/purchasing', {
        ...exact,
        lines: [{ ...exact.lines[0]!, unitCostMinor: 3334 }],
      }),
      mismatch.response,
    );
    expect(mismatch.status()).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
    const invalid = capture();
    await handler(
      request('POST', '/api/admin/purchasing', { ...cmd, actorId: 'forged' }),
      invalid.response,
    );
    expect(invalid.status()).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });
  it('retires old PO mutations after session/CSRF without forwarding RPC', async () => {
    const output = capture();
    await handler(
      request('POST', '/api/admin/purchasing', { type: 'po.receive', shopId }),
      output.response,
    );
    expect(output.status()).toBe(410);
    expect(output.json()).toEqual({ ok: false, code: 'purchase_order_workflow_retired' });
    expect(csrf).toHaveBeenCalledTimes(1);
    expect(rpc).not.toHaveBeenCalled();
  });
  it('reports server owner-only rejection and no success on return', async () => {
    rpc.mockResolvedValue({ ok: false, code: 'owner_required' });
    const cmd = {
      type: 'purchase.return',
      shopId,
      commandId: 'return',
      purchaseId,
      reason: 'wrong item',
      lines: [{ lineId: itemId, quantityMicros: 1_000_000 }],
      refundFrom: 'OTHER',
    };
    const output = capture();
    await handler(request('POST', '/api/admin/purchasing', cmd), output.response);
    expect(output.status()).toBe(403);
    expect(output.json()).toEqual({ ok: false, code: 'owner_required' });
  });
});
