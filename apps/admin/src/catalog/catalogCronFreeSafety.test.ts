import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '../../../..');
const file = (path: string) => readFileSync(resolve(root, path), 'utf8');

describe('Cron-free scheduler safety', () => {
  it('does not offer automatic catalog publication or recurring availability without a runner', () => {
    const review = file('apps/admin/src/catalog/PublishReviewPage.tsx');
    expect(review).not.toContain('<ScheduleEditor');
    expect(review).not.toContain('<RecurringAvailabilityEditor');
    expect(review).not.toContain('Automatic scheduling is unavailable');
    expect(review).not.toContain('Schedule publish');
    expect(review).toContain('Existing schedules');
  });

  it('does not accept new scheduled catalog, availability, or shop-settings commands', () => {
    const catalog = file('apps/admin/api/admin/catalog.ts');
    const settings = file('apps/admin/api/admin/settings-schedule.ts');
    expect(catalog).toContain("code: 'scheduler_unavailable'");
    expect(settings).toContain("error: 'scheduler_unavailable'");
  });

  it('offers no unattended Settings change in Restaurant controls', () => {
    const restaurant = file('apps/admin/src/dashboard/RestaurantControl.tsx');
    expect(restaurant).not.toContain('Schedule change');
    expect(restaurant).not.toContain('settings-schedule');
  });

  it('does not depend on a Cron-specific HTTP bearer secret', () => {
    const scheduler = file('apps/admin/server/catalog/scheduler.ts');
    expect(scheduler).not.toContain('cronSecret');
    expect(scheduler).not.toContain('cron_secret_not_configured');
    expect(scheduler).not.toContain('handleCatalogSchedulerRequest');
  });
});
