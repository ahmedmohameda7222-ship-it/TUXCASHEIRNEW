import { describe, expect, it } from 'vitest';
import { estimateStaffMonth } from './staffPayroll.js';

const session = (overrides = {}) => ({
  shopId: 'shop',
  businessDayId: 'day1',
  businessDayStartedAt: '2026-02-01T10:00:00Z',
  actualStartsAt: '2026-02-01T10:00:00Z',
  actualEndsAt: '2026-02-01T14:00:00Z',
  ...overrides,
});
const rate = (overrides = {}) => ({
  compensationType: 'HOURLY',
  rateMinor: 6000,
  paydayOfMonth: 31,
  effectiveFrom: '2026-01-01',
  version: 1,
  ...overrides,
});
const payment = (overrides = {}) => ({
  shopId: 'shop',
  payPeriodStart: '2026-02-01',
  payPeriodEnd: '2026-02-28',
  paidAmountMinor: 10000,
  ...overrides,
});

describe('TUX estimated earned pay for an actual Cairo work month', () => {
  it('deduplicates overlapping actual sessions, ignores open/aborted and foreign-shop sessions, and clamps payday', () => {
    const result = estimateStaffMonth({
      month: '2026-02',
      shopId: 'shop',
      compensation: [rate()],
      payments: [payment()],
      attendanceSummaries: [
        session(),
        session({ actualStartsAt: '2026-02-01T12:00:00Z', actualEndsAt: '2026-02-01T16:00:00Z' }),
        session({ actualStartsAt: '2026-02-01T17:00:00Z', actualEndsAt: '2026-02-01T19:00:00Z' }),
        session({ businessDayId: 'open', actualEndsAt: null }),
        session({ businessDayId: 'aborted', actualEndsAt: '2026-02-01T10:00:00Z' }),
        session({ shopId: 'other' }),
      ],
    });
    expect(result).toMatchObject({
      periodStart: '2026-02-01',
      periodEnd: '2026-02-28',
      workedMinutes: 480,
      workedDays: 1,
      estimatedAmountMinor: 48000,
      paidAmountMinor: 10000,
      remainingAmountMinor: 38000,
      payday: '2026-02-28',
    });
  });
  it('uses the effective rate for each day, not the current rate applied retroactively', () => {
    const result = estimateStaffMonth({
      month: '2026-02',
      shopId: 'shop',
      payments: [],
      attendanceSummaries: [
        session(),
        session({ actualStartsAt: '2026-02-01T15:00:00Z', actualEndsAt: '2026-02-01T17:00:00Z' }),
        session({
          businessDayId: 'day2',
          businessDayStartedAt: '2026-02-20T10:00:00Z',
          actualStartsAt: '2026-02-20T10:00:00Z',
          actualEndsAt: '2026-02-20T12:00:00Z',
        }),
      ],
      compensation: [
        rate({ compensationType: 'PER_SHIFT', rateMinor: 25000 }),
        rate({
          compensationType: 'PER_SHIFT',
          rateMinor: 30000,
          effectiveFrom: '2026-02-15',
          version: 2,
        }),
        rate({
          compensationType: 'PER_SHIFT',
          rateMinor: 32000,
          effectiveFrom: '2026-02-15',
          version: 3,
        }),
      ],
    });
    expect(result).toMatchObject({
      workedDays: 2,
      workedMinutes: 480,
      estimatedAmountMinor: 57000,
    });
  });
  it('attributes overnight work to the actual business-day month and never guesses legacy monthly wages', () => {
    const overnight = session({
      businessDayStartedAt: '2026-02-28T20:00:00Z',
      actualStartsAt: '2026-02-28T23:00:00Z',
      actualEndsAt: '2026-03-01T04:30:00Z',
    });
    expect(
      estimateStaffMonth({
        month: '2026-02',
        shopId: 'shop',
        payments: [],
        attendanceSummaries: [overnight],
        compensation: [rate({ compensationType: 'MONTHLY' })],
      }),
    ).toMatchObject({
      workedDays: 1,
      workedMinutes: 330,
      estimatedAmountMinor: null,
      remainingAmountMinor: null,
    });
  });
  it('reports an unavailable estimate when a real closed session cannot be attributed, without counting it as a paid shift', () => {
    expect(
      estimateStaffMonth({
        month: '2026-02',
        shopId: 'shop',
        payments: [],
        attendanceSummaries: [
          session({ businessDayId: undefined, businessDayStartedAt: undefined }),
        ],
        compensation: [rate()],
      }),
    ).toMatchObject({ workedDays: 0, estimatedAmountMinor: null, remainingAmountMinor: null });
  });
  it('uses exact recorded monthly payments and marks ambiguous legacy overlapping periods', () => {
    const result = estimateStaffMonth({
      month: '2026-02',
      shopId: 'shop',
      attendanceSummaries: [session()],
      compensation: [rate()],
      payments: [
        payment(),
        payment({
          paidAmountMinor: 7000,
          payPeriodStart: '2026-02-15',
          payPeriodEnd: '2026-03-15',
        }),
        payment({ shopId: 'other' }),
      ],
    });
    expect(result).toMatchObject({
      paidAmountMinor: 10000,
      hasUnallocatedPayments: true,
      remainingAmountMinor: null,
    });
  });
  it('requires a valid calendar month and never fabricates compensation', () => {
    expect(() =>
      estimateStaffMonth({
        month: '2026-13',
        shopId: 'shop',
        attendanceSummaries: [],
        compensation: [],
        payments: [],
      }),
    ).toThrow('invalid_staff_month');
    expect(
      estimateStaffMonth({
        month: '2026-02',
        shopId: 'shop',
        attendanceSummaries: [],
        compensation: [],
        payments: [],
      }),
    ).toMatchObject({ workedDays: 0, estimatedAmountMinor: null, payday: null });
  });
});
