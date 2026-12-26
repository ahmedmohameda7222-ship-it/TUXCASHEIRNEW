/** Earned-pay suggestion only. No accounting or payment is posted by this function. */
export type StaffMonthAttendance = {
  readonly shopId: string;
  readonly businessDayId?: string | undefined;
  readonly businessDayStartedAt?: string | undefined;
  readonly actualStartsAt: string | null;
  readonly actualEndsAt: string | null;
};
export type StaffMonthRate = {
  readonly compensationType: string;
  readonly rateMinor: number;
  readonly effectiveFrom: string;
  readonly version: number;
  readonly paydayOfMonth?: number | null | undefined;
};
export type StaffMonthPayment = {
  readonly shopId: string;
  readonly payPeriodStart: string;
  readonly payPeriodEnd: string;
  readonly paidAmountMinor: number;
};
export type StaffMonthEstimate = {
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly workedMinutes: number;
  readonly workedDays: number;
  readonly estimatedAmountMinor: number | null;
  readonly paidAmountMinor: number;
  readonly remainingAmountMinor: number | null;
  readonly payday: string | null;
  readonly hasUnallocatedPayments: boolean;
};

const dateFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Cairo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
function cairoDay(timestamp: string): string | null {
  const parsed = new Date(timestamp);
  if (!Number.isFinite(parsed.getTime())) return null;
  const parts = dateFormat.formatToParts(parsed);
  const part = (type: string) => parts.find((value) => value.type === type)?.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}
function nonnegativeMinor(value: number): bigint {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError('invalid_staff_amount');
  return BigInt(value);
}
function toSafeNumber(value: bigint): number {
  const converted = Number(value);
  if (!Number.isSafeInteger(converted)) throw new RangeError('staff_pay_estimate_overflow');
  return converted;
}

type Interval = readonly [start: number, end: number];
function mergedIntervals(intervals: readonly Interval[]): Interval[] {
  const merged: Interval[] = [];
  for (const [start, end] of [...intervals].sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) merged[merged.length - 1] = [last[0], Math.max(last[1], end)];
    else merged.push([start, end]);
  }
  return merged;
}
function duration(intervals: readonly Interval[]): number {
  return intervals.reduce((total, [start, end]) => total + end - start, 0);
}

export function estimateStaffMonth(input: {
  readonly month: string;
  readonly shopId: string;
  readonly attendanceSummaries: readonly StaffMonthAttendance[];
  readonly compensation: readonly StaffMonthRate[];
  readonly payments: readonly StaffMonthPayment[];
}): StaffMonthEstimate {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(input.month) || Number(input.month.slice(0, 4)) < 1000)
    throw new RangeError('invalid_staff_month');
  const daysInMonth = new Date(
    Date.UTC(Number(input.month.slice(0, 4)), Number(input.month.slice(5)), 0),
  ).getUTCDate();
  const periodStart = `${input.month}-01`;
  const periodEnd = `${input.month}-${daysInMonth}`;
  const rates = [...input.compensation].sort(
    (a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom) || b.version - a.version,
  );
  const effectiveRate = (day: string) => rates.find((rate) => rate.effectiveFrom <= day);
  const monthEndRate = effectiveRate(periodEnd);
  const payday = monthEndRate?.paydayOfMonth;
  const due =
    typeof payday === 'number' && Number.isInteger(payday) && payday >= 1 && payday <= 31
      ? `${input.month}-${String(Math.min(payday, daysInMonth)).padStart(2, '0')}`
      : null;
  const groups = new Map<string, { day: string; intervals: Interval[] }>();
  let ambiguous = false;
  for (const session of input.attendanceSummaries) {
    if (session.shopId !== input.shopId || !session.actualStartsAt || !session.actualEndsAt)
      continue;
    const start = Date.parse(session.actualStartsAt),
      end = Date.parse(session.actualEndsAt);
    // Open, reversed, zero-duration and sub-minute login-only sessions are not paid work.
    if (!Number.isFinite(start) || !Number.isFinite(end) || end - start < 60_000) continue;
    const date = session.businessDayStartedAt ? cairoDay(session.businessDayStartedAt) : null;
    if (!date || !session.businessDayId) {
      if (cairoDay(session.actualStartsAt)?.startsWith(input.month)) ambiguous = true;
      continue;
    }
    if (date < periodStart || date > periodEnd) continue;
    const group = groups.get(session.businessDayId);
    if (group && group.day !== date) {
      ambiguous = true;
      continue;
    }
    if (group) group.intervals.push([start, end]);
    else groups.set(session.businessDayId, { day: date, intervals: [[start, end]] });
  }
  let amountNumerator = 0n;
  let workedDays = 0;
  let workedMinutes = 0;
  let totalUnmergedDuration = 0;
  const dayIntervals: Interval[] = [];
  for (const group of groups.values()) {
    const intervals = mergedIntervals(group.intervals);
    const milliseconds = duration(intervals);
    totalUnmergedDuration += milliseconds;
    dayIntervals.push(...intervals);
    const minutes = Math.floor(milliseconds / 60_000);
    if (minutes < 1) continue;
    workedDays++;
    workedMinutes += minutes;
    const rate = effectiveRate(group.day);
    if (!rate || (rate.compensationType !== 'HOURLY' && rate.compensationType !== 'PER_SHIFT')) {
      ambiguous = true;
      continue;
    }
    const minor = nonnegativeMinor(rate.rateMinor);
    amountNumerator += rate.compensationType === 'HOURLY' ? BigInt(minutes) * minor : 60n * minor;
  }
  // Cross-business-day overlap implies invalid canonical timing: do not propose pay twice.
  const uniqueDuration = duration(mergedIntervals(dayIntervals));
  if (uniqueDuration < totalUnmergedDuration) {
    ambiguous = true;
    workedMinutes = Math.floor(uniqueDuration / 60_000);
  }
  if (!monthEndRate || (!workedDays && monthEndRate.compensationType === 'MONTHLY'))
    ambiguous = true;
  const estimate = ambiguous ? null : toSafeNumber((amountNumerator + 30n) / 60n);
  let paid = 0n,
    hasUnallocatedPayments = false;
  for (const payment of input.payments) {
    if (payment.shopId !== input.shopId) continue;
    if (payment.payPeriodStart === periodStart && payment.payPeriodEnd === periodEnd)
      paid += nonnegativeMinor(payment.paidAmountMinor);
    else if (payment.payPeriodStart <= periodEnd && payment.payPeriodEnd >= periodStart)
      hasUnallocatedPayments = true;
  }
  const paidAmountMinor = toSafeNumber(paid);
  return {
    periodStart,
    periodEnd,
    workedDays,
    workedMinutes,
    estimatedAmountMinor: estimate,
    paidAmountMinor,
    remainingAmountMinor:
      estimate === null || hasUnallocatedPayments ? null : Math.max(0, estimate - paidAmountMinor),
    payday: due,
    hasUnallocatedPayments,
  };
}
