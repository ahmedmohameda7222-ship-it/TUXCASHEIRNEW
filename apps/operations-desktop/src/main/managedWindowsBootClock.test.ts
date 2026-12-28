import { describe, expect, it } from 'vitest';
import { createWindowsBootClock, windowsClockDecision } from './managedWindowsBootClock';
import { createManagedClockAnchor } from '@tux/application';
import { instant } from '@tux/domain';
const boot = '12345678-1234-abcd-5678-0123456789ab';
const day = 'day-id';
describe('trusted Windows boot clock', () => {
  it('uses kernel boot identity and ticks, surviving process restart and suspend without wall time', () => {
    const first = createWindowsBootClock(() => `${boot}|123456789`);
    expect(first()).toEqual({ bootIdentity: `windows-kernel:${boot}`, monotonicMs: 123456789 });
    const restarted = createWindowsBootClock(() => `${boot}|127056789`);
    expect(restarted()).toEqual({ bootIdentity: `windows-kernel:${boot}`, monotonicMs: 127056789 });
  });
  it('fails closed on unavailable, malformed, impossible or regressing native results', () => {
    for (const value of [
      'garbage',
      '00000000-0000-0000-0000-000000000000|10',
      `${boot}|-1`,
      `${boot}|9007199254740992`,
      `${boot}|10\nother`,
    ])
      expect(() => createWindowsBootClock(() => value)()).toThrow(
        'Windows clock authority unavailable',
      );
    expect(() =>
      createWindowsBootClock(() => {
        throw Error('internal');
      })(),
    ).toThrow('Windows clock authority unavailable');
    const seq = [`${boot}|1000`, `${boot}|999`];
    const sample = createWindowsBootClock(() => seq.shift()!);
    sample();
    expect(() => sample()).toThrow('Windows clock authority unavailable');
  });
  it('refuses cross-boot anchor and ambiguous 06:00 Cairo tick uncertainty; requires close just after cutoff', () => {
    const anchor = createManagedClockAnchor({
      businessDayId: day,
      startedAt: instant('2026-12-27T13:00:00Z'),
      serverNow: instant('2026-12-28T03:59:59.990Z'),
      sent: { bootIdentity: `windows-kernel:${boot}`, monotonicMs: 1000 },
      received: { bootIdentity: `windows-kernel:${boot}`, monotonicMs: 1000 },
    });
    expect(
      windowsClockDecision(anchor, day, {
        bootIdentity: `windows-kernel:${boot}`,
        monotonicMs: 1000,
      }).state,
    ).toBe('TIME_REVALIDATION_REQUIRED');
    expect(
      windowsClockDecision(anchor, day, {
        bootIdentity: `windows-kernel:${boot}`,
        monotonicMs: 1100,
      }).state,
    ).toBe('RECOVERY_REQUIRED');
    expect(
      windowsClockDecision(anchor, day, {
        bootIdentity: 'windows-kernel:00000000-0000-0000-0000-000000000001',
        monotonicMs: 5000,
      }).state,
    ).toBe('TIME_REVALIDATION_REQUIRED');
  });
});
