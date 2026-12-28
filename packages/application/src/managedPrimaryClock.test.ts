import { expect, it } from 'vitest';
import { instant } from '@tux/domain';
import { createManagedClockAnchor, managedClockDecision } from './managedPrimaryClock';
it('same trusted boot continues through process restart; network ambiguity and different boot require time revalidation, exact Cairo cutoff forces recovery', () => {
  const bootIdentity = 'trusted-windows-boot-A',
    day = 'canonical-day';
  const anchor = createManagedClockAnchor({
    businessDayId: day,
    startedAt: instant('2026-12-27T13:00:00Z'),
    serverNow: instant('2026-12-28T03:59:50Z'),
    sent: { bootIdentity, monotonicMs: 1000 },
    received: { bootIdentity, monotonicMs: 3000 },
  });
  expect(
    managedClockDecision(JSON.parse(JSON.stringify(anchor)), day, {
      bootIdentity,
      monotonicMs: 9000,
    }).state,
  ).toBe('CONTINUE_EXISTING');
  expect(managedClockDecision(anchor, day, { bootIdentity, monotonicMs: 11000 }).state).toBe(
    'TIME_REVALIDATION_REQUIRED',
  );
  expect(managedClockDecision(anchor, day, { bootIdentity, monotonicMs: 13000 }).state).toBe(
    'RECOVERY_REQUIRED',
  );
  expect(
    managedClockDecision(anchor, day, { bootIdentity: 'trusted-windows-boot-B', monotonicMs: 9000 })
      .state,
  ).toBe('TIME_REVALIDATION_REQUIRED');
  expect(managedClockDecision(anchor, day, { bootIdentity, monotonicMs: 2000 }).state).toBe(
    'TIME_REVALIDATION_REQUIRED',
  );
  expect(
    managedClockDecision(anchor, 'different-day', { bootIdentity, monotonicMs: 9000 }).state,
  ).toBe('TIME_REVALIDATION_REQUIRED');
});
