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
