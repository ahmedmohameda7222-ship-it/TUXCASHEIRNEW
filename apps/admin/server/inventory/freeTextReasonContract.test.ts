import { describe, expect, it, vi } from 'vitest';
import type { AdminSessionContext } from '../adminAuthService.js';
import type { AdminSupabaseClient } from '../supabaseAdmin.js';
import { ADMIN_PERMISSIONS } from '@tux/admin-contracts';
import { inventoryCommandSchema, executeInventoryCommand } from '../../api/admin/inventory.js';

const shopId = '11111111-1111-4111-8111-111111111111';
const inventoryItemId = '22222222-2222-4222-8222-222222222222';
const employeeId = '33333333-3333-4333-8333-333333333333';
const businessId = '44444444-4444-4444-8444-444444444444';
const reasonCodeId = '55555555-5555-4555-8555-555555555555';
const context = {
  principal: {
    employeeId,
    businessId,
    shopIds: [shopId],
    permissions: ADMIN_PERMISSIONS,
    role: 'OWNER',
  },
} as unknown as AdminSessionContext;
const common = {
  shopId,
  inventoryItemId,
  commandId: 'test-adjust-reason',
  note: null,
  emergencyNegativeOverride: false,
};
const adjustment = { ...common, type: 'adjust' as const, quantityDeltaMicros: 500_000 };
const waste = { ...common, type: 'waste' as const, quantityMicros: 250_000 };

function clientFixture() {
  const rpc = vi.fn().mockResolvedValue({ ok: true, movementId: 'movement-1' });
  return { rpc, client: { rpc } as unknown as AdminSupabaseClient };
}

describe('inventory free-text reason boundary', () => {
  it('accepts and trims a required reason independently of optional note, without legacy reason setup', () => {
    expect(
      inventoryCommandSchema.parse({ ...adjustment, reason: '  Count correction  ' }),
    ).toMatchObject({ reason: 'Count correction', note: null });
    expect(
      inventoryCommandSchema.parse({ ...waste, reason: 'Spoilage', note: '  Fridge failure  ' }),
    ).toMatchObject({ reason: 'Spoilage', note: 'Fridge failure' });
    for (const command of [adjustment, waste]) {
      for (const reason of ['', ' \t\n ', 'x'.repeat(161), null]) {
        expect(inventoryCommandSchema.safeParse({ ...command, reason }).success).toBe(false);
      }
      expect(inventoryCommandSchema.safeParse(command).success).toBe(false);
      expect(
        inventoryCommandSchema.safeParse({ ...command, reason: 'Reason', reasonCodeId }).success,
      ).toBe(false);
    }
  });

  it('calls the new trusted posting RPCs with canonical actor, actual text, note and retry key', async () => {
    const { rpc, client } = clientFixture();
    await executeInventoryCommand(
      client,
      context,
      inventoryCommandSchema.parse({ ...adjustment, reason: 'Count correction' }),
    );
    await executeInventoryCommand(
      client,
      context,
      inventoryCommandSchema.parse({ ...waste, reason: 'Spoiled', note: 'Fridge' }),
    );
    expect(rpc).toHaveBeenNthCalledWith(1, 'post_inventory_adjustment_v2', {
      p_employee_id: employeeId,
      p_shop_id: shopId,
      p_inventory_item_id: inventoryItemId,
      p_quantity_delta_micros: 500_000,
      p_reason_text: 'Count correction',
      p_note: null,
      p_command_id: common.commandId,
      p_emergency_negative_override: false,
    });
    expect(rpc).toHaveBeenNthCalledWith(
      2,
      'post_inventory_waste_v2',
      expect.objectContaining({
        p_quantity_micros: 250_000,
        p_reason_text: 'Spoiled',
        p_note: 'Fridge',
      }),
    );
  });

  it('keeps coded legacy clients working without interpreting an ID as free text', async () => {
    const { rpc, client } = clientFixture();
    await executeInventoryCommand(
      client,
      context,
      inventoryCommandSchema.parse({ ...adjustment, reasonCodeId }),
    );
    expect(rpc).toHaveBeenCalledWith(
      'post_inventory_adjustment_v1',
      expect.objectContaining({ p_reason_code_id: reasonCodeId }),
    );
    expect(rpc.mock.calls[0]?.[1]).not.toHaveProperty('p_reason_text');
  });

  it('removes negative override even for an owner, while accepting the old false wire value', () => {
    for (const command of [adjustment, waste]) {
      expect(
        inventoryCommandSchema.safeParse({
          ...command,
          reason: 'Reason',
          emergencyNegativeOverride: true,
        }).success,
      ).toBe(false);
      const { emergencyNegativeOverride, ...withoutOverride } = command;
      expect(emergencyNegativeOverride).toBe(false);
      expect(inventoryCommandSchema.parse({ ...withoutOverride, reason: 'Reason' })).toMatchObject({
        emergencyNegativeOverride: false,
      });
    }
  });

  it('rejects unauthorized and cross-shop writes before RPC', async () => {
    const { rpc, client } = clientFixture();
    for (const principal of [
      { ...context.principal, permissions: [] },
      { ...context.principal, shopIds: [] },
    ]) {
      await expect(
        executeInventoryCommand(
          client,
          { ...context, principal } as AdminSessionContext,
          inventoryCommandSchema.parse({
            ...adjustment,
            reason: 'Correction',
            emergencyNegativeOverride: false,
          }),
        ),
      ).rejects.toThrow();
    }
    expect(rpc).not.toHaveBeenCalled();
  });
});
