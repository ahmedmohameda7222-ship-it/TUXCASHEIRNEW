import { describe, expect, it, vi } from 'vitest';
import { createOrderStore } from '../../api/admin/orders';
import type { AdminSupabaseClient } from '../supabaseAdmin';

const shopId = '11111111-1111-4111-8111-111111111111';
const businessId = '22222222-2222-4222-8222-222222222222';
const employeeId = '33333333-3333-4333-8333-333333333333';
const onlineId = '44444444-4444-4444-8444-444444444444';
const posId = '55555555-5555-4555-8555-555555555555';
const requestId = '66666666-6666-4666-8666-666666666666';
const rejectedId = '77777777-7777-4777-8777-777777777777';
const base = {
  shop_id: shopId,
  display_order_no: 83,
  status: 'DONE',
  operational_revision: 1,
  created_at: '2026-01-01T10:00:00Z',
  total_minor: 12500,
  items_subtotal_minor: 12500,
  discount_minor: 0,
  service_charge_minor: 0,
  tax_minor: 0,
  final_delivery_fee_minor: 0,
  order_type_behavior_snapshot: 'TAKE_AWAY',
  order_type_label_snapshot: 'Take away',
};
const online = { ...base, id: onlineId, source: 'ONLINE' };
const pos = {
  ...base,
  id: posId,
  source: 'POS',
  pos_order_number: '7',
  snapshot_display_order_label: 'POS-7',
};
const rejected = {
  ...base,
  id: rejectedId,
  status: 'REJECTED',
  accepted_order_id: null,
  rejection_reason: 'internal_reason',
  customer_name: 'Fixture customer',
  normalized_phone: '01000000000',
};
const map = {
  requestId,
  acceptedOrderId: onlineId,
  onlineOrderNumber: 'ON-7',
  customerRejectionReason: null,
};
const rejectedMap = {
  requestId: rejectedId,
  acceptedOrderId: null,
  onlineOrderNumber: 'ON-8',
  customerRejectionReason: 'Kitchen closed',
};
const input = { shopId, businessId, employeeId };
function setup(rows: unknown[] = [online, pos]) {
  const select = vi.fn(async (table: string) => {
    if (table === 'business_shops') return [{ shop_id: shopId }];
    if (table === 'orders') return rows;
    if (table === 'online_order_requests') return [rejected];
    if (table === 'payments') return [];
    return [];
  });
  const rpc = vi.fn(async (_name: string, args: Record<string, unknown>) => {
    if (args['p_order_number'] === 'ON-9') return [];
    if ((args['p_request_ids'] as string[] | undefined)?.includes(rejectedId)) return [rejectedMap];
    return [map];
  });
  return {
    store: createOrderStore({ select, rpc } as unknown as AdminSupabaseClient),
    select,
    rpc,
  };
}
describe('Admin order identities', () => {
  it('uses the authoritative ON and POS identities even with equal internal counters, no duplicated rows', async () => {
    const { store, rpc } = setup();
    const result = await store.searchOrders(input);
    expect(result.rows.map((row) => [row.id, row.displayOrderLabel])).toEqual([
      [onlineId, 'ON-7'],
      [posId, 'POS-7'],
    ]);
    expect(rpc).toHaveBeenCalledWith(
      'read_tux_admin_online_order_numbers_v1',
      expect.objectContaining({ p_shop_id: shopId, p_order_ids: [onlineId] }),
    );
  });
  it('uses exact prefixed searches without matching unrelated phone or technical sequence', async () => {
    const { store, select } = setup([]);
    await store.searchOrders({ ...input, query: 'ON-7' });
    await store.searchOrders({ ...input, query: 'POS-7' });
    const queries = (select.mock.calls as unknown as Array<[string, URLSearchParams]>)
      .filter(([table]) => table === 'orders')
      .map(([, query]) => query);
    expect(queries[0]?.get('id')).toBe(`eq.${onlineId}`);
    expect(queries[0]?.get('source')).toBe('eq.ONLINE');
    expect(queries[0]?.get('or')).toBeNull();
    expect(queries[1]?.get('source')).toBe('eq.POS');
    expect(queries[1]?.get('snapshot_json->>posOrderNumber')).toBe('eq.7');
    expect(queries[1]?.get('or')).toBeNull();
    expect(await store.searchOrders({ ...input, query: 'ON-9' })).toEqual({
      shopId,
      rows: [],
      nextCursor: null,
    });
  });
  it('returns all scoped matches for a reused online number using bounded keyset search', async () => {
    const secondOrderId = '88888888-8888-4888-8888-888888888888';
    const secondRequestId = '99999999-9999-4999-8999-999999999999';
    const { store, select, rpc } = setup([
      { ...online, created_at: '2026-01-02T10:00:00Z' },
      { ...online, id: secondOrderId },
    ]);
    rpc.mockResolvedValueOnce([
      map,
      { ...map, requestId: secondRequestId, acceptedOrderId: secondOrderId },
    ]);
    const result = await store.searchOrders({ ...input, query: 'ON-7', limit: 1 });
    expect(result.rows.map((row) => [row.id, row.displayOrderLabel])).toEqual([[onlineId, 'ON-7']]);
    expect(result.nextCursor).not.toBeNull();
    expect(rpc).toHaveBeenCalledWith(
      'search_tux_admin_online_order_references_v2',
      expect.objectContaining({ p_shop_id: shopId, p_order_number: 'ON-7', p_limit: 2 }),
    );
    const query = (select.mock.calls as unknown as Array<[string, URLSearchParams]>).find(
      ([table]) => table === 'orders',
    )?.[1];
    expect(query?.get('id')).toBe(`in.(${onlineId},${secondOrderId})`);
    rpc.mockResolvedValueOnce([
      { ...map, requestId: secondRequestId, acceptedOrderId: secondOrderId },
    ]);
    select.mockImplementationOnce(async (table: string) =>
      table === 'business_shops' ? [{ shop_id: shopId }] : [],
    );
    await store.searchOrders({ ...input, query: 'ON-7', cursor: result.nextCursor, limit: 1 });
    expect(rpc).toHaveBeenLastCalledWith(
      'search_tux_admin_online_order_references_v2',
      expect.objectContaining({ p_before_id: onlineId, p_limit: 2 }),
    );
  });
  it('retains a real rejected request and reason without materializing a POS order', async () => {
    const { store } = setup([]);
    const result = await store.listOnlineOrderRequests({
      shopId,
      businessId,
      status: 'REJECTED',
      from: null,
      to: null,
      limit: 1,
    });
    expect(result.rows[0]).toMatchObject({
      onlineOrderNumber: 'ON-8',
      customerRejectionReason: 'Kitchen closed',
      acceptedOrderId: null,
      status: 'REJECTED',
    });
  });
  it('keeps pre-existing legacy labels rather than synthesizing a POS identity', async () => {
    const { store, rpc } = setup([
      { ...pos, pos_order_number: null, snapshot_display_order_label: 'TUX-83' },
    ]);
    expect((await store.searchOrders(input)).rows[0]?.displayOrderLabel).toBe('TUX-83');
    expect(rpc).not.toHaveBeenCalled();
  });
  it('refuses another scope before reading private references, and rejects an unrequested mapping', async () => {
    const { store, select, rpc } = setup();
    select.mockResolvedValueOnce([]);
    await expect(store.searchOrders(input)).rejects.toThrow('shop_forbidden');
    expect(rpc).not.toHaveBeenCalled();
    rpc.mockResolvedValueOnce([{ ...map, acceptedOrderId: posId }]);
    await expect(store.searchOrders(input)).rejects.toThrow('orders_backend_contract_invalid');
  });
  it('preserves canonical reference through the single UUID order detail route', async () => {
    const { store, rpc } = setup([online]);
    const result = await store.getOrderDetail({ ...input, orderId: onlineId });
    expect(result).toMatchObject({
      id: onlineId,
      displayOrderLabel: 'ON-7',
      displayOrderNo: 83,
      totalMinor: 12500,
    });
    expect(rpc).toHaveBeenCalledWith(
      'read_tux_admin_online_order_numbers_v1',
      expect.objectContaining({ p_shop_id: shopId, p_order_ids: [onlineId] }),
    );
  });
});
