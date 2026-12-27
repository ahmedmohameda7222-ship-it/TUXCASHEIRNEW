import { describe, expect, it, vi } from 'vitest';
import {
  inventoryCommandSchema,
  executeInventoryCommand,
  loadInventoryItemRows,
  loadInventoryWorkspace,
} from '../../api/admin/inventory.js';
import type { AdminSessionContext } from '../adminAuthService.js';
import type { AdminSupabaseClient } from '../supabaseAdmin.js';
import { ADMIN_PERMISSIONS } from '@tux/admin-contracts';

const shopId = '11111111-1111-4111-8111-111111111111',
  employeeId = '22222222-2222-4222-8222-222222222222',
  entityId = '33333333-3333-4333-8333-333333333333';
const command = {
  type: 'item.delete',
  shopId,
  entityId,
  expectedVersion: 2,
  payload: {},
  commandId: 'delete-ingredient',
};
const context = (role: string) =>
  ({
    principal: { employeeId, shopIds: [shopId], permissions: ADMIN_PERMISSIONS, role },
  }) as unknown as AdminSessionContext;

describe('Inventory delete authority', () => {
  it('accepts explicit opening values only on new or specifically uninitialized inventory items', async () => {
    const create = {
      type: 'item.create',
      shopId,
      entityId: null,
      expectedVersion: null,
      commandId: 'opening-item',
      payload: {
        name: 'Beef',
        unitLabel: 'kg',
        trackingMode: 'RECIPE_TRACKED',
        lowStockThresholdMicros: 500000,
        openingQuantityMicros: 1000000,
        openingUnitCostMinor: 8000,
      },
    };
    expect(inventoryCommandSchema.safeParse(create).success).toBe(true);
    expect(
      inventoryCommandSchema.safeParse({
        ...create,
        payload: { ...create.payload, openingUnitCostMinor: null },
      }).success,
    ).toBe(true);
    expect(
      inventoryCommandSchema.safeParse({
        ...create,
        payload: { ...create.payload, openingUnitCostMinor: 0 },
      }).success,
    ).toBe(true);
    expect(
      inventoryCommandSchema.safeParse({
        ...create,
        payload: { ...create.payload, openingQuantityMicros: 0 },
      }).success,
    ).toBe(false);
    expect(
      inventoryCommandSchema.safeParse({
        ...create,
        payload: { ...create.payload, openingQuantityMicros: 1.5 },
      }).success,
    ).toBe(false);
    expect(
      inventoryCommandSchema.safeParse({
        ...create,
        type: 'item.update',
        entityId,
        expectedVersion: 1,
      }).success,
    ).toBe(false);
    const existing = {
      type: 'item.opening-stock',
      shopId,
      entityId,
      expectedVersion: 1,
      commandId: 'existing',
      payload: { openingQuantityMicros: 1000000, openingUnitCostMinor: null },
    };
    expect(inventoryCommandSchema.safeParse(existing).success).toBe(true);
    const rpc = vi.fn().mockResolvedValue({ ok: true });
    await expect(
      executeInventoryCommand(
        { rpc } as unknown as AdminSupabaseClient,
        context('ADMIN'),
        inventoryCommandSchema.parse(existing),
      ),
    ).rejects.toThrow('owner_access_forbidden');
    expect(rpc).not.toHaveBeenCalled();
    await executeInventoryCommand(
      { rpc } as unknown as AdminSupabaseClient,
      context('OWNER'),
      inventoryCommandSchema.parse(existing),
    );
    expect(rpc).toHaveBeenCalledWith(
      'manage_inventory_definition_v1',
      expect.objectContaining({
        p_action: 'item.opening-stock',
        p_entity_id: entityId,
        p_payload: existing.payload,
      }),
    );
  });
  it('reads canonical existing-opening eligibility and preserves explicit SQL NULL cost', async () => {
    const item = (id: string) => ({
      id,
      shop_id: shopId,
      name: id,
      unit_label: 'kg',
      tracking_mode: 'RECIPE_TRACKED',
      active: true,
      definition_version: 1,
      low_stock_threshold_micros: null,
    });
    const select = vi.fn(async (table: string, query: URLSearchParams) => {
      if (Number(query.get('offset') ?? 0) > 0) return [];
      if (table === 'inventory_items')
        return [item('uninitialized'), item('unknown'), item('free')];
      if (table === 'inventory_cost_state')
        return [
          { inventory_item_id: 'unknown', weighted_unit_cost_minor: null },
          { inventory_item_id: 'free', weighted_unit_cost_minor: 0 },
        ];
      return [];
    });
    const rpc = vi.fn(async (name: string, _args: unknown, query: URLSearchParams) =>
      name === 'read_inventory_opening_eligible_v1' && Number(query.get('offset') ?? 0) === 0
        ? [{ inventory_item_id: 'uninitialized' }]
        : [],
    );
    const directory = await loadInventoryWorkspace(
      { select, rpc } as unknown as AdminSupabaseClient,
      context('OWNER'),
      shopId,
      'directory',
    );
    expect(
      directory.items.map((item) => [item.weightedUnitCostMinor, item.openingStockEligible]),
    ).toEqual([
      [null, true],
      [null, false],
      [0, false],
    ]);
  });
  it('permits only a version-fenced exact identity', () => {
    expect(inventoryCommandSchema.safeParse(command).success).toBe(true);
    expect(inventoryCommandSchema.safeParse({ ...command, expectedVersion: null }).success).toBe(
      false,
    );
    expect(
      inventoryCommandSchema.safeParse({ ...command, payload: { active: false } }).success,
    ).toBe(false);
  });
  it('routes owner deletion to trusted command and rejects admin archive/delete bypass', async () => {
    const rpc = vi.fn().mockResolvedValue({ ok: true });
    const client = { rpc } as unknown as AdminSupabaseClient;
    await expect(
      executeInventoryCommand(client, context('ADMIN'), inventoryCommandSchema.parse(command)),
    ).rejects.toThrow('owner_access_forbidden');
    await expect(
      executeInventoryCommand(
        client,
        context('ADMIN'),
        inventoryCommandSchema.parse({ ...command, type: 'item.archive' }),
      ),
    ).rejects.toThrow('owner_access_forbidden');
    expect(rpc).not.toHaveBeenCalled();
    await executeInventoryCommand(client, context('OWNER'), inventoryCommandSchema.parse(command));
    expect(rpc).toHaveBeenCalledWith(
      'manage_inventory_definition_v1',
      expect.objectContaining({
        p_employee_id: employeeId,
        p_shop_id: shopId,
        p_action: 'item.delete',
        p_entity_id: entityId,
        p_expected_version: 2,
        p_command_id: command.commandId,
      }),
    );
  });
  it('does not present absent canonical cost as a known zero in the Inventory directory', async () => {
    const item = (id: string) => ({
      id,
      shop_id: shopId,
      name: id,
      unit_label: 'kg',
      tracking_mode: 'RECIPE_TRACKED',
      active: true,
      definition_version: 1,
      low_stock_threshold_micros: null,
    });
    const select = vi.fn(async (table: string, query: URLSearchParams) => {
      if (Number(query.get('offset') ?? '0') > 0) return [];
      if (table === 'inventory_items') return [item('unknown'), item('free')];
      if (table === 'inventory_cost_state')
        return [{ inventory_item_id: 'free', weighted_unit_cost_minor: 0 }];
      return [];
    });
    const rpc = vi.fn().mockResolvedValue([]);
    const result = await loadInventoryWorkspace(
      { select, rpc } as unknown as AdminSupabaseClient,
      context('OWNER'),
      shopId,
      'directory',
    );
    expect(result.items.map((row) => row.weightedUnitCostMinor)).toEqual([null, 0]);
  });
  it('omits deleted identities from current stock directory without removing historic lookup', async () => {
    const select = vi.fn().mockResolvedValue([]);
    await loadInventoryItemRows({ select } as unknown as AdminSupabaseClient, shopId);
    expect(select.mock.calls[0]?.[1].get('deleted_at')).toBe('is.null');
  });
});
