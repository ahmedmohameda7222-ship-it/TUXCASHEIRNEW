import fs from 'node:fs';
import { describe, expect, it } from 'vitest';

const contracts = fs.readFileSync('packages/admin-contracts/src/settings.ts', 'utf8');
const scheduleApi = fs.readFileSync('apps/admin/api/admin/settings-schedule.ts', 'utf8');
const restaurant = fs.readFileSync('apps/admin/src/dashboard/RestaurantControl.tsx', 'utf8');

describe('durable SHOP_CONFIG schedule outcomes', () => {
  it('projects durable SHOP_CONFIG jobs through the trusted settings workspace boundary', () => {
    expect(contracts).toContain('AdminShopConfigSchedule');
    expect(contracts).toContain('shopConfigSchedules');
    expect(scheduleApi).toContain("'scheduled_config_changes'");
    expect(scheduleApi).toContain("change_kind: 'eq.SHOP_CONFIG'");
    expect(scheduleApi).toContain(
      "requirePermission(context.principal, 'settings.manage', shopId)",
    );
    expect(scheduleApi).toContain('business_id: `eq.${context.principal.businessId}`');
    expect(scheduleApi).toContain('shop_id: `eq.${shopId}`');
  });
  it('does not expose new scheduled changes in restaurant UI', () => {
    expect(restaurant).not.toContain('settings-schedule');
    expect(restaurant).not.toContain('Schedule change');
  });
});
