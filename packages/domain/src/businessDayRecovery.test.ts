import { describe, expect, it } from 'vitest';
import { businessDayActivityBlockMessage, businessDayRequiresRecovery } from './businessDay';

describe('forgotten business day recovery boundary (Cairo)', () => {
  it('permits a genuine overnight service and same-day service', () => {
    expect(businessDayRequiresRecovery('2026-12-20T10:00:00Z', '2026-12-20T22:30:00Z')).toBe(false); // 00:30 Cairo
    expect(businessDayRequiresRecovery('2026-12-20T10:00:00Z', '2026-12-21T03:59:59Z')).toBe(false); // before 06:00
    expect(businessDayRequiresRecovery('2026-12-20T23:00:00Z', '2026-12-21T07:00:00Z')).toBe(true); // late opening must still close at 06:00
  });
  it('requires explicit close next service morning, not calendar rollover', () => {
    expect(businessDayRequiresRecovery('2026-12-20T10:00:00Z', '2026-12-21T04:00:00Z')).toBe(true);
    expect(businessDayRequiresRecovery('2026-12-20T10:00:00Z', '2026-12-23T12:00:00Z')).toBe(true);
  });
  it('handles Cairo summer offset using the actual timezone', () => {
    expect(businessDayRequiresRecovery('2026-08-20T10:00:00Z', '2026-08-21T02:59:59Z')).toBe(false);
    expect(businessDayRequiresRecovery('2026-08-20T10:00:00Z', '2026-08-21T03:00:00Z')).toBe(true);
  });
});

it('keeps 15:00 to 03:00 Cairo shift valid; prevents forgotten close at 06:00 or following day', () => {
  expect(businessDayRequiresRecovery('2026-12-27T13:00:00Z', '2026-12-28T01:00:00Z')).toBe(false);
  expect(businessDayRequiresRecovery('2026-12-27T13:00:00Z', '2026-12-28T04:00:00Z')).toBe(true);
  expect(businessDayRequiresRecovery('2026-12-27T13:00:00Z', '2026-12-28T13:00:00Z')).toBe(true);
});

it('rejects a backwards workstation clock before the active day opened', () => {
  expect(businessDayRequiresRecovery('2026-12-27T13:00:00Z', '2026-12-27T12:59:59Z')).toBe(true);
  expect(businessDayRequiresRecovery('2026-12-27T13:00:00Z', '2026-12-27T13:00:00Z')).toBe(false);
  expect(businessDayActivityBlockMessage('2026-12-27T13:00:00Z', '2026-12-27T12:59:59Z')).toMatch(
    /Correct the device date and time.*Do not close or reset/,
  );
});

it('uses the 06:00 Cairo service date even when a day started after midnight', () => {
  const start = '2026-12-28T00:46:03.354Z'; // 02:46 Cairo
  expect(businessDayRequiresRecovery(start, '2026-12-28T03:59:59.999Z')).toBe(false);
  expect(businessDayRequiresRecovery(start, '2026-12-28T04:00:00.000Z')).toBe(true);
  expect(businessDayRequiresRecovery(start, '2026-12-28T11:00:00.000Z')).toBe(true);
  expect(businessDayRequiresRecovery('2026-12-28T04:00:00Z', '2026-12-28T10:00:00Z')).toBe(false);
  expect(businessDayRequiresRecovery('2026-12-27T13:00:00Z', '2026-12-29T02:00:00Z')).toBe(true);
});
