import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

function source(path: string): string {
  return readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
}

function sourceOrEmpty(path: string): string {
  try {
    return source(path);
  } catch {
    return '';
  }
}

const migrationPath =
  '../../../../supabase/migrations/20260910122100_admin_plan2_final_review_round7_hardening.sql';
const round14MigrationPaths = [
  '../../../../supabase/migrations/20260910122900_admin_plan2_final_review_round14_hardening.sql',
  '../../../../supabase/migrations/20260910123000_admin_plan2_round14_sequence_followup.sql',
];

describe('Plan 2 final review round 7 regressions', () => {
  it('captures restaurant row and settings CAS when the editor opens', () => {
    const restaurant = source('../dashboard/RestaurantControl.tsx');
    expect(restaurant).toContain('setBase(workspace)');
    expect(restaurant).toContain('expectedSettingsVersion: base.settingsVersion');
    expect(restaurant).toContain('setWeeklyRow(row)');
    expect(restaurant).toContain('setSpecialRow(row)');
    expect(restaurant).toContain('publishRestaurant: true');
  });

  it('uses second precision in the public hours authority', () => {
    const migration = sourceOrEmpty(migrationPath).toLowerCase();

    expect(migration).toContain('catalog_public_online_ordering_open_v1');
    expect(migration).toContain('catalog_public_local_second_v1');
    expect(migration).toContain('v_second_of_day');
    expect(migration).toContain('extract(second from v_local)');
  });

  it('retains durable SHOP_CONFIG records and authorized reads without an obsolete settings UI', () => {
    const contracts = source('../../../../packages/admin-contracts/src/settings.ts');
    const scheduleApi = source('../../api/admin/settings-schedule.ts');
    const restaurant = source('../dashboard/RestaurantControl.tsx');
    expect(contracts).toContain('AdminShopConfigSchedule');
    expect(scheduleApi).toContain("'scheduled_config_changes'");
    expect(scheduleApi).toContain("change_kind: 'eq.SHOP_CONFIG'");
    expect(restaurant).not.toContain('settings-schedule');
  });

  it('requires additive round 14 lineage hardening for accepted SHOP_CONFIG schedules', () => {
    const migration = round14MigrationPaths.map(sourceOrEmpty).join('\n').toLowerCase();

    expect(migration).toContain('settings_publication_kind');
    expect(migration).toContain("'emergency_operational_state'");
    expect(migration).toContain("'scheduled_settings_publish'");
    expect(migration).toContain("'scheduled_online_orders_state'");
    expect(migration).toContain('apply_scheduled_shop_config_change_v1');
    expect(migration).toMatch(
      /'emergency_operational_state',\s+'scheduled_settings_publish',\s+'scheduled_online_orders_state'/,
    );
    expect(migration).not.toContain("last_error = 'replaced_by_reschedule'");
  });
});
