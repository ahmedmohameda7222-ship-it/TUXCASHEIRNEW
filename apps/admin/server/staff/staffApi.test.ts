import { describe, expect, it } from 'vitest';

import {
  staffPinSchema,
  staffCompensationCommandSchema,
  requiresRecentStaffReauth,
} from './staffApi';

describe('Workforce Staff API PIN validation', () => {
  it('accepts the canonical numeric PIN format', () => {
    expect(staffPinSchema.safeParse('482731').success).toBe(true);
    expect(staffPinSchema.safeParse('1234').success).toBe(true);
    expect(staffPinSchema.safeParse('123456789012').success).toBe(true);
  });

  it('rejects non-numeric and escaped lookalike values', () => {
    expect(staffPinSchema.safeParse('12ab').success).toBe(false);
    expect(staffPinSchema.safeParse(String.raw`\dddd`).success).toBe(false);
    expect(staffPinSchema.safeParse('123').success).toBe(false);
    expect(staffPinSchema.safeParse('1234567890123').success).toBe(false);
  });
});

describe('Staff monthly payday and payment command', () => {
  const base = {
    type: 'compensation.set',
    employeeId: '11111111-1111-4111-8111-111111111111',
    shopId: '22222222-2222-4222-8222-222222222222',
    commandId: '33333333-3333-4333-8333-333333333333',
    rateMinor: 12000,
    effectiveFrom: '2026-02-01',
  };
  it('accepts a per-shift rate and a calendar payday, but invalid days and types fail', () => {
    expect(
      staffCompensationCommandSchema.safeParse({
        ...base,
        compensationType: 'PER_SHIFT',
        paydayOfMonth: 31,
      }).success,
    ).toBe(true);
    expect(
      staffCompensationCommandSchema.safeParse({
        ...base,
        compensationType: 'HOURLY',
        paydayOfMonth: 0,
      }).success,
    ).toBe(false);
    expect(
      staffCompensationCommandSchema.safeParse({
        ...base,
        compensationType: 'HOURLY',
        paydayOfMonth: 32,
      }).success,
    ).toBe(false);
    expect(
      staffCompensationCommandSchema.safeParse({ ...base, compensationType: 'DAY' }).success,
    ).toBe(false);
  });
  it('requires owner self-reauth for actual payment, not a compensation estimate setting', () => {
    expect(requiresRecentStaffReauth('payment.record')).toBe(true);
    expect(requiresRecentStaffReauth('compensation.set')).toBe(false);
  });
});
