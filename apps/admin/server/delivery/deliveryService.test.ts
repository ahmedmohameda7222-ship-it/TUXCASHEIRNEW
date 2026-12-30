import { describe, expect, it, vi } from 'vitest';
import type { AdminSupabaseClient } from '../supabaseAdmin.js';
import { createDeliveryStore, zoneCommandSchema } from './deliveryApi.js';
const shopId = '10000000-0000-4000-8000-000000000001';
const zoneId = '20000000-0000-4000-8000-000000000001';
const employeeId = '30000000-0000-4000-8000-000000000001';

describe('zone-only delivery authority', () => {
  it('queries only nondeleted, scoped zones and does not fetch riders or orders', async () => {
    const select = vi.fn().mockResolvedValue([
      {
        id: zoneId,
        shop_id: shopId,
        name: 'Maadi',
        fee_minor: '2500',
        active: true,
        sort_order: 2,
        admin_version: 7,
      },
    ]);
    const result = await createDeliveryStore({
      select,
    } as unknown as AdminSupabaseClient).loadWorkspace(shopId);
    expect(select).toHaveBeenCalledTimes(1);
    const [table, query] = select.mock.calls[0] as [string, URLSearchParams];
    expect(table).toBe('delivery_zones');
    expect(query.get('shop_id')).toBe('eq.' + shopId);
    expect(query.get('deleted_at')).toBe('is.null');
    expect(result).toEqual({
      shopId,
      zones: [
        {
          id: zoneId,
          shopId,
          name: 'Maadi',
          feeMinor: 2500,
          version: 7,
          active: true,
          sortOrder: 2,
        },
      ],
    });
  });
  it('rejects malformed GPS, branch and fee overrides but permits a valid polygon', () => {
    const input = {
      type: 'delivery.zone.upsert',
      shopId,
      zoneId: null,
      expectedVersion: null,
      name: ' Maadi ',
      feeMinor: 2500,
      active: true,
    };
    expect(zoneCommandSchema.parse(input)).toMatchObject({ name: 'Maadi' });
    for (const extra of [
      { boundary: {} },
      { priority: 1 },
      { fallbackShopId: shopId },
      { minimumOrderMinor: 9 },
      { finalFeeMinor: 1 },
    ]) {
      expect(zoneCommandSchema.safeParse({ ...input, ...extra }).success).toBe(false);
    }
    expect(zoneCommandSchema.safeParse({ ...input, feeMinor: -1 }).success).toBe(false);
    expect(
      zoneCommandSchema.safeParse({
        ...input,
        boundary: {
          kind: 'POLYGON',
          points: [
            { latitude: 30, longitude: 31 },
            { latitude: 30.01, longitude: 31 },
            { latitude: 30, longitude: 31.01 },
          ],
        },
      }).success,
    ).toBe(true);
  });
  it('sends authenticated actor and explicit version in one mutation RPC', async () => {
    const rpc = vi.fn().mockResolvedValue({ ok: true, version: 8, zoneId });
    const store = createDeliveryStore({ rpc } as unknown as AdminSupabaseClient);
    await store.mutate(employeeId, {
      type: 'delivery.zone.delete',
      shopId,
      zoneId,
      expectedVersion: 7,
    });
    expect(rpc).toHaveBeenCalledWith('manage_admin_delivery_zone_v3', {
      p_employee_id: employeeId,
      p_shop_id: shopId,
      p_zone_id: zoneId,
      p_expected_version: 7,
      p_name: null,
      p_fee_minor: null,
      p_active: null,
      p_delete: true,
      p_boundary: null,
    });
  });
  it('distinguishes omitted native boundary from explicit manual conversion and polygon edits', async () => {
    const rpc = vi.fn().mockResolvedValue({ ok: true, version: 8, zoneId });
    const store = createDeliveryStore({ rpc } as unknown as AdminSupabaseClient);
    const command = {
      type: 'delivery.zone.upsert',
      shopId,
      zoneId,
      expectedVersion: 7,
      name: 'Updated fee',
      feeMinor: 3200,
      active: true,
    };
    const args = {
      p_employee_id: employeeId,
      p_shop_id: shopId,
      p_zone_id: zoneId,
      p_expected_version: 7,
      p_name: 'Updated fee',
      p_fee_minor: 3200,
      p_active: true,
      p_delete: false,
    };
    await store.mutate(employeeId, zoneCommandSchema.parse(command));
    expect(rpc).toHaveBeenNthCalledWith(1, 'manage_admin_delivery_zone_v2', args);
    await store.mutate(employeeId, zoneCommandSchema.parse({ ...command, boundary: null }));
    expect(rpc).toHaveBeenNthCalledWith(2, 'manage_admin_delivery_zone_v3', {
      ...args,
      p_boundary: null,
    });
    const polygon = {
      kind: 'POLYGON',
      points: [
        { latitude: 30, longitude: 31 },
        { latitude: 30.02, longitude: 31 },
        { latitude: 30, longitude: 31.02 },
      ],
    };
    await store.mutate(employeeId, zoneCommandSchema.parse({ ...command, boundary: polygon }));
    expect(rpc).toHaveBeenNthCalledWith(3, 'manage_admin_delivery_zone_v3', {
      ...args,
      p_boundary: polygon,
    });
    expect(rpc).toHaveBeenCalledTimes(3);
  });
});

describe('owner POS custom fee command', () => {
  it('requires explicit geometry and a positive manual cap, and routes only the new option through v4', async () => {
    const cmd = {
      type: 'delivery.zone.upsert',
      shopId,
      zoneId,
      expectedVersion: 7,
      name: 'Custom Zone',
      feeMinor: 8000,
      active: true,
      customFeeAllowed: true,
      boundary: null,
    };
    expect(zoneCommandSchema.safeParse({ ...cmd, boundary: undefined }).success).toBe(false);
    expect(zoneCommandSchema.safeParse({ ...cmd, feeMinor: 0 }).success).toBe(false);
    expect(
      zoneCommandSchema.safeParse({
        ...cmd,
        boundary: {
          kind: 'POLYGON',
          points: [
            { latitude: 29, longitude: 31 },
            { latitude: 30, longitude: 31 },
            { latitude: 29, longitude: 32 },
          ],
        },
      }).success,
    ).toBe(false);
    const rpc = vi.fn().mockResolvedValue({ ok: true, version: 8, zoneId });
    await createDeliveryStore({ rpc } as unknown as AdminSupabaseClient).mutate(
      employeeId,
      zoneCommandSchema.parse(cmd),
    );
    expect(rpc).toHaveBeenCalledWith(
      'manage_admin_delivery_zone_v4',
      expect.objectContaining({
        p_employee_id: employeeId,
        p_custom_fee_allowed: true,
        p_fee_minor: 8000,
        p_boundary: null,
        p_expected_version: 7,
      }),
    );
  });
});
