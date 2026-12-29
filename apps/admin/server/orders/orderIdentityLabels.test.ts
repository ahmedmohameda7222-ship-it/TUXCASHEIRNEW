import { describe, expect, it, vi } from 'vitest';
import type { AdminSupabaseClient } from '../supabaseAdmin';
import {
  attachOrderDisplayLabels,
  readOrderDisplayLabels,
  labelsForAuthorizedRows,
} from './orderIdentityLabels';
const shop = '11111111-1111-4111-8111-111111111111',
  online = '22222222-2222-4222-8222-222222222222',
  pos = '33333333-3333-4333-8333-333333333333',
  legacy = '44444444-4444-4444-8444-444444444444',
  req = '55555555-5555-4555-8555-555555555555';
const rows = [
  { id: online, shop_id: shop, source: 'ONLINE' as const, display_order_no: 83 },
  {
    id: pos,
    shop_id: shop,
    source: 'POS' as const,
    display_order_no: 83,
    pos_order_number: '7',
    snapshot_display_order_label: 'POS-7',
  },
  { id: legacy, shop_id: shop, source: 'POS' as const, display_order_no: 42 },
];
const ref = {
  requestId: req,
  acceptedOrderId: online,
  onlineOrderNumber: 'ON-7',
  customerRejectionReason: null,
};
function fixture() {
  const select = vi.fn(async () => rows);
  const rpc = vi.fn(async () => [ref]);
  return { select, rpc, client: { select, rpc } as unknown as AdminSupabaseClient };
}
describe('cross-workspace display references', () => {
  it('decorates existing scoped rows without changing payment amounts/count/UUID or creating orders', async () => {
    const { client, select, rpc } = fixture();
    const original = {
      ok: true,
      totalCount: 3,
      orders: [
        { orderId: online, orderNo: 83, netMinor: 40001 },
        { orderId: pos, orderNo: 83, netMinor: 53999 },
        { orderId: legacy, orderNo: 42, netMinor: 100 },
      ],
    };
    const result = await attachOrderDisplayLabels(client, shop, original);
    expect(result).toEqual({
      ...original,
      orders: original.orders.map((row, i) => ({
        ...row,
        displayOrderLabel: ['ON-7', 'POS-7', '#42'][i],
      })),
    });
    const query = (select.mock.calls as unknown as [string, URLSearchParams][])[0]?.[1];
    expect(query?.get('shop_id')).toBe(`eq.${shop}`);
    expect(query?.get('id')).toBe(`in.(${online},${pos},${legacy})`);
    expect(query?.get('select')).not.toContain('customer_name');
    expect(query?.get('select')).not.toContain('total_minor');
    expect(rpc).toHaveBeenCalledWith('read_tux_admin_online_order_numbers_v1', {
      p_shop_id: shop,
      p_request_ids: [],
      p_order_ids: [online],
      p_order_number: null,
    });
    expect(original.orders[0]).not.toHaveProperty('displayOrderLabel');
  });
  it('withholds unexpected scope, extra IDs or duplicate metadata before any display', async () => {
    const { client, select, rpc } = fixture();
    select.mockResolvedValueOnce([{ ...rows[0]!, shop_id: 'other' }]);
    await expect(readOrderDisplayLabels(client, shop, [online])).rejects.toThrow(
      'orders_backend_contract_invalid',
    );
    expect(rpc).not.toHaveBeenCalled();
    select.mockResolvedValueOnce([rows[1]!]);
    await expect(readOrderDisplayLabels(client, shop, [online])).rejects.toThrow(
      'orders_backend_contract_invalid',
    );
  });
  it('decorates distinct immutable online rows with the same daily display reference', async () => {
    const { client, rpc } = fixture();
    const secondOrder = '66666666-6666-4666-8666-666666666666';
    const secondRequest = '77777777-7777-4777-8777-777777777777';
    rpc.mockResolvedValueOnce([
      ref,
      { ...ref, requestId: secondRequest, acceptedOrderId: secondOrder },
    ]);
    expect(
      await labelsForAuthorizedRows(client, shop, [rows[0]!, { ...rows[0]!, id: secondOrder }]),
    ).toEqual(
      new Map([
        [online, 'ON-7'],
        [secondOrder, 'ON-7'],
      ]),
    );
  });
  it('returns unauthorized response unchanged without an identity query and empty rows without an RPC', async () => {
    const { client, select, rpc } = fixture();
    const denied = { ok: false, code: 'permission_forbidden' };
    expect(await attachOrderDisplayLabels(client, shop, denied)).toBe(denied);
    expect(
      await attachOrderDisplayLabels(client, shop, { ok: true, totalCount: 0, orders: [] }),
    ).toEqual({ ok: true, totalCount: 0, orders: [] });
    expect(select).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });
  it('never promotes legacy counter into new identity', async () => {
    const { client } = fixture();
    expect(
      await labelsForAuthorizedRows(client, shop, [
        { ...rows[2]!, snapshot_display_order_label: 'LEGACY-42' },
      ]),
    ).toEqual(new Map([[legacy, 'LEGACY-42']]));
  });
});
