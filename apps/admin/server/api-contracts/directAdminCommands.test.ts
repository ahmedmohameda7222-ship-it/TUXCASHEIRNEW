import { ADMIN_PERMISSIONS } from '@tux/admin-contracts';
import { describe, expect, it, vi } from 'vitest';
import type { AdminSessionContext } from '../adminAuthService.js';
import type { AdminSupabaseClient } from '../supabaseAdmin.js';
import { executeOwnerWithdrawalCommand } from '../finance/financeOwnerWithdrawalRoute.js';
import { executeCashierReconciliationCommand } from '../finance/financeCashierReconciliationRoute.js';
import { executeFinanceSnapshotCommand } from '../finance/financeSnapshotRoute.js';
import { executeCatalogPricePublish } from '../catalog/catalogPricePublishRoute.js';

const shopId = '11111111-1111-4111-8111-111111111111';
const businessId = '22222222-2222-4222-8222-222222222222';
const employeeId = '33333333-3333-4333-8333-333333333333';
const commandId = '44444444-4444-4444-8444-444444444444';
const base = { shopId, commandId, amountMinor: 500, reason: 'QA' };
const context = {
  principal: {
    employeeId,
    businessId,
    shopIds: [shopId],
    permissions: ADMIN_PERMISSIONS,
    role: 'OWNER',
  },
} as unknown as AdminSessionContext;
const previewBase = { ok: true, businessId, shopId, approvalRequired: false, ruleId: null };
function fixture(preview: unknown, receipt: unknown = { ok: true, commandId }) {
  const rpc = vi.fn().mockResolvedValueOnce(preview).mockResolvedValueOnce(receipt);
  return { rpc, client: { rpc } as unknown as AdminSupabaseClient };
}
describe('direct owner commands after administrative workflow retirement', () => {
  it('owner withdrawal preserves actor, amount, and idempotent command identity', async () => {
    const accountId = 'account';
    const f = fixture({ ...previewBase, accountId });
    expect(await executeOwnerWithdrawalCommand(f.client, context, { ...base, accountId })).toEqual({
      ok: true,
      commandId,
    });
    expect(f.rpc).toHaveBeenNthCalledWith(
      2,
      'execute_finance_management_v1',
      expect.objectContaining({
        p_actor_employee_id: employeeId,
        p_shop_id: shopId,
        p_command_id: commandId,
        p_action: 'OWNER_WITHDRAWAL',
        p_payload: { fromAccountId: accountId, amountMinor: 500, reason: 'QA' },
      }),
    );
    expect(f.rpc).toHaveBeenCalledTimes(2);
  });
  it('fails closed until migration when an active approval rule remains', async () => {
    const f = fixture({
      ...previewBase,
      accountId: 'account',
      approvalRequired: true,
      ruleId: 'old-rule',
    });
    expect(
      await executeOwnerWithdrawalCommand(f.client, context, { ...base, accountId: 'account' }),
    ).toEqual({ ok: false, code: 'approval_retirement_migration_required' });
    expect(f.rpc).toHaveBeenCalledTimes(1);
  });
  it('rejects unauthorized and cross-shop money movements before calling the database', async () => {
    const f = fixture({});
    const unauthorized = { ...context, principal: { ...context.principal, permissions: [] } };
    await expect(
      executeOwnerWithdrawalCommand(f.client, unauthorized, { ...base, accountId: 'account' }),
    ).rejects.toThrow('permission_forbidden');
    await expect(
      executeOwnerWithdrawalCommand(f.client, context, {
        ...base,
        shopId: 'other',
        accountId: 'account',
      }),
    ).rejects.toThrow('shop_forbidden');
    expect(f.rpc).not.toHaveBeenCalled();
  });
  it('retains cashier variance validation and direct authoritative posting', async () => {
    const input = {
      shopId,
      commandId,
      businessDayId: 'day',
      cashierWorkerId: 'cashier',
      actualMinor: 250,
      reason: 'QA',
    };
    const f = fixture(
      {
        ...previewBase,
        businessDayId: 'day',
        cashierWorkerId: 'cashier',
        expectedMinor: 350,
        varianceMinor: 100,
      },
      { ok: true, reconciliationId: 'posted' },
    );
    expect(await executeCashierReconciliationCommand(f.client, context, input)).toEqual({
      ok: true,
      reconciliationId: 'posted',
    });
    expect(f.rpc).toHaveBeenNthCalledWith(
      2,
      'finance_reconcile_cashier_v1',
      expect.objectContaining({ p_command_id: commandId, p_actual_minor: 250 }),
    );
    const bad = fixture({
      ...previewBase,
      businessDayId: 'day',
      cashierWorkerId: 'cashier',
      expectedMinor: 350,
      varianceMinor: 99,
    });
    expect(await executeCashierReconciliationCommand(bad.client, context, input)).toEqual({
      ok: false,
      code: 'finance_cashier_preview_scope_invalid',
    });
    expect(bad.rpc).toHaveBeenCalledTimes(1);
  });
  it('direct snapshot adjustment retains identity and rejects a different snapshot', async () => {
    const input = { ...base, snapshotId: 'snapshot' };
    const f = fixture(
      { ...previewBase, snapshotId: 'snapshot', expectedAdjustmentCount: 0 },
      { ok: true, adjustmentId: 'posted' },
    );
    expect(await executeFinanceSnapshotCommand(f.client, context, input)).toEqual({
      ok: true,
      adjustmentId: 'posted',
    });
    expect(f.rpc).toHaveBeenNthCalledWith(
      2,
      'finance_adjust_snapshot_v1',
      expect.objectContaining({
        p_command_id: commandId,
        p_amount_minor: 500,
        p_snapshot_id: 'snapshot',
      }),
    );
    const bad = fixture({ ...previewBase, snapshotId: 'other', expectedAdjustmentCount: 0 });
    expect(await executeFinanceSnapshotCommand(bad.client, context, input)).toEqual({
      ok: false,
      code: 'finance_snapshot_scope_invalid',
    });
    expect(bad.rpc).toHaveBeenCalledTimes(1);
  });
  it('publishes the exact reviewed catalog version without an intermediate approval request', async () => {
    const input = { shopId, draftId: 'draft', expectedDraftRevision: 3, expectedVersion: 7 };
    const f = fixture(
      { ok: true, shopId, maxPriceDeltaMinor: 50, candidateFingerprint: 'a'.repeat(32) },
      { ok: true, draftId: 'draft', publishVersion: 8, operationsConfigurationVersion: 9 },
    );
    expect(await executeCatalogPricePublish(f.client, context, input)).toEqual({
      ok: true,
      draftId: 'draft',
      publishVersion: 8,
      operationsConfigurationVersion: 9,
    });
    expect(f.rpc).toHaveBeenNthCalledWith(2, 'publish_catalog_draft_v1', {
      p_employee_id: employeeId,
      p_draft_id: 'draft',
      p_expected_draft_revision: 3,
      p_expected_base_publish_version: 7,
    });
    const bad = fixture({
      ok: true,
      shopId: 'other',
      maxPriceDeltaMinor: 50,
      candidateFingerprint: 'a'.repeat(32),
    });
    expect(await executeCatalogPricePublish(bad.client, context, input)).toEqual({
      ok: false,
      code: 'catalog_price_preview_invalid',
    });
    expect(bad.rpc).toHaveBeenCalledTimes(1);
  });
});
