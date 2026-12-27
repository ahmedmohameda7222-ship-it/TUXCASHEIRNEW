import { describe, expect, it, vi } from 'vitest';
import type { AdminSupabaseClient } from '../supabaseAdmin.js';
import { readDailyCloseWithLateAdjustments } from './lateOfflineAdjustments';
const id = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`;
const shopId = id(1),
  actor = id(2),
  closed = id(3),
  otherClosed = id(4),
  open = id(5);
const source = {
  ok: true,
  days: [
    {
      businessDayId: closed,
      businessDayStatus: 'CLOSED',
      netSalesMinor: 12345,
      cashExpectedMinor: 10000,
      cashActualMinor: 9950,
      cashVarianceMinor: -50,
      reconciliation: { lines: [{ expectedMinor: 10000, actualMinor: 9950 }] },
    },
    { businessDayId: otherClosed, businessDayStatus: 'CLOSED', netSalesMinor: 0 },
    { businessDayId: open, businessDayStatus: 'OPEN' },
  ],
  variance: { lifetime: { count: 1 } },
};
const adjustment = {
  conflictId: id(6),
  orderId: id(7),
  totalMinor: 2345,
  recordedAt: '2026-12-27T10:00:00+00:00',
  ownerEmployeeId: actor,
  ownerDisplayName: 'Ahmed',
  orderNo: 42,
};
const makeClient = (late: unknown) =>
  ({ rpc: vi.fn(async () => ({ close: source, late })) }) as unknown as Pick<
    AdminSupabaseClient,
    'rpc'
  >;
const owner = { role: 'OWNER', employeeId: actor };
describe('Daily Close supplemental late offline adjustment authority', () => {
  it('uses one stable actor/shop/date snapshot and preserves original facts', async () => {
    const client = makeClient({ ok: true, byDay: { [closed]: [adjustment], [otherClosed]: [] } });
    const result = await readDailyCloseWithLateAdjustments(
      client,
      owner,
      shopId,
      '2026-12-01',
      '2026-12-27',
    );
    expect(client.rpc).toHaveBeenCalledTimes(1);
    expect(client.rpc).toHaveBeenCalledWith('read_admin_daily_close_with_offline_adjustments_v1', {
      p_actor_employee_id: actor,
      p_shop_id: shopId,
      p_start_date: '2026-12-01',
      p_end_date: '2026-12-27',
    });
    expect(result).toEqual({
      ...source,
      days: [
        {
          ...source.days[0],
          lateOfflineAdjustments: {
            status: 'available',
            totalMinor: 2345,
            adjustments: [adjustment],
          },
        },
        {
          ...source.days[1],
          lateOfflineAdjustments: { status: 'available', totalMinor: 0, adjustments: [] },
        },
        source.days[2],
      ],
    });
    expect(source.days[0]).not.toHaveProperty('lateOfflineAdjustments');
  });
  it('never exposes owner-only data to nonowners even if the wrapper unexpectedly includes it', async () => {
    const client = makeClient({ ok: true, byDay: { [closed]: [adjustment], [otherClosed]: [] } });
    const result = await readDailyCloseWithLateAdjustments(
      client,
      { ...owner, role: 'STAFF' },
      shopId,
      null,
      null,
    );
    expect(client.rpc).toHaveBeenCalledTimes(1);
    expect(result.days).toMatchObject([
      { lateOfflineAdjustments: { status: 'restricted' } },
      { lateOfflineAdjustments: { status: 'restricted' } },
      source.days[2],
    ]);
    expect(JSON.stringify(result)).not.toContain(adjustment.conflictId);
  });
  it.each([
    { ok: true, byDay: { [closed]: [] } },
    { ok: false, code: 'permission_forbidden' },
    { ok: true, byDay: { [closed]: [adjustment], [otherClosed]: [adjustment] } },
    { ok: true, byDay: { [closed]: [{ ...adjustment, totalMinor: -1 }], [otherClosed]: [] } },
  ])('treats partial, forbidden, duplicate or invalid rows as unavailable', async (response) => {
    const result = await readDailyCloseWithLateAdjustments(
      makeClient(response),
      owner,
      shopId,
      null,
      null,
    );
    expect(result.days).toMatchObject([
      { lateOfflineAdjustments: { status: 'unavailable' } },
      { lateOfflineAdjustments: { status: 'unavailable' } },
      source.days[2],
    ]);
    expect(result).toMatchObject({ variance: source.variance });
  });
  it('falls back to legacy close without claiming zero or separately observed adjustments', async () => {
    const client = {
      rpc: vi
        .fn()
        .mockRejectedValueOnce(new Error('RPC unavailable'))
        .mockResolvedValueOnce(source),
    } as unknown as Pick<AdminSupabaseClient, 'rpc'>;
    const result = await readDailyCloseWithLateAdjustments(client, owner, shopId, null, null);
    expect(client.rpc).toHaveBeenCalledTimes(2);
    expect(client.rpc).toHaveBeenNthCalledWith(2, 'finance_daily_close_v1', {
      p_actor_employee_id: actor,
      p_shop_id: shopId,
      p_start_date: null,
      p_end_date: null,
    });
    expect(result.days).toMatchObject([
      { ...source.days[0], lateOfflineAdjustments: { status: 'unavailable' } },
      { ...source.days[1], lateOfflineAdjustments: { status: 'unavailable' } },
      source.days[2],
    ]);
  });
  it('does not re-query on an authoritative denial from the stable wrapper', async () => {
    const denial = { ok: false, code: 'permission_forbidden' };
    const client = { rpc: vi.fn(async () => ({ close: denial, late: null })) } as unknown as Pick<
      AdminSupabaseClient,
      'rpc'
    >;
    expect(await readDailyCloseWithLateAdjustments(client, owner, shopId, null, null)).toEqual(
      denial,
    );
    expect(client.rpc).toHaveBeenCalledTimes(1);
  });
});
