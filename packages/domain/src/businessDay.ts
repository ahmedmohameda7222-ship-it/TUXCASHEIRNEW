import { DomainInvariantError } from './errors.ts';
import type { BusinessDayId, ShopId, WorkerId } from './ids.ts';
import type { Instant } from './time.ts';

export type { BusinessDayId } from './ids.ts';

interface BusinessDayBase {
  readonly id: BusinessDayId;
  readonly shopId: ShopId;
  readonly startedAt: Instant;
  readonly startedByWorkerId: WorkerId;
  readonly lastAllocatedDisplayOrderNo: number;
}

export interface OpenBusinessDay extends BusinessDayBase {
  readonly status: 'OPEN';
  readonly endedAt: null;
  readonly endedByWorkerId: null;
}

export interface ClosedBusinessDay extends BusinessDayBase {
  readonly status: 'CLOSED';
  readonly endedAt: Instant;
  readonly endedByWorkerId: WorkerId;
}

export type BusinessDay = OpenBusinessDay | ClosedBusinessDay;

export function createOpenBusinessDay(
  input: Omit<
    OpenBusinessDay,
    'status' | 'endedAt' | 'endedByWorkerId' | 'lastAllocatedDisplayOrderNo'
  >,
  options: { readonly sequenceStart: number } = { sequenceStart: 1 },
): OpenBusinessDay {
  if (!Number.isSafeInteger(options.sequenceStart) || options.sequenceStart <= 0) {
    throw new RangeError(
      'Business Day display order sequence start must be a positive safe integer.',
    );
  }

  return {
    ...input,
    status: 'OPEN',
    endedAt: null,
    endedByWorkerId: null,
    lastAllocatedDisplayOrderNo: options.sequenceStart - 1,
  };
}

export function allocateDisplayOrderNo(day: OpenBusinessDay): {
  readonly businessDay: OpenBusinessDay;
  readonly displayOrderNo: number;
} {
  const next = day.lastAllocatedDisplayOrderNo + 1;
  if (!Number.isSafeInteger(next) || next <= 0) {
    throw new DomainInvariantError('Display order number allocation overflowed its safe range.');
  }
  return {
    displayOrderNo: next,
    businessDay: { ...day, lastAllocatedDisplayOrderNo: next },
  };
}

export function closeBusinessDay(
  day: OpenBusinessDay,
  endedAt: Instant,
  endedByWorkerId: WorkerId,
): ClosedBusinessDay {
  if (endedAt < day.startedAt) {
    throw new DomainInvariantError('A Business Day cannot end before it starts.');
  }
  return { ...day, status: 'CLOSED', endedAt, endedByWorkerId };
}

/** Cairo service dates run from 06:00 local time to 05:59:59.999 the next
 * calendar day. Any still-open earlier service date must be reconciled, even
 * when that day was opened after midnight or fewer than twelve hours ago.
 * Existing orders may still be settled and the operator can reconcile explicitly.
 */
const cairoBusinessClock = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Africa/Cairo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  hourCycle: 'h23',
});
function cairoServiceDate(value: number): number {
  const parts = Object.fromEntries(
    cairoBusinessClock.formatToParts(new Date(value)).map((part) => [part.type, part.value]),
  );
  // Subtract a CALENDAR day from the local date, never six elapsed UTC hours:
  // Cairo summer-time transitions must not move the 06:00 wall-clock boundary.
  return Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day) - (Number(parts.hour) < 6 ? 1 : 0),
  );
}
export function businessDayRequiresRecovery(startedAt: string, now: string): boolean {
  const start = Date.parse(startedAt),
    current = Date.parse(now);
  if (!Number.isFinite(start) || !Number.isFinite(current)) return false;
  // A backwards workstation clock cannot generate new activity predating its
  // own Business Day. Exact previously committed receipt recovery runs first.
  return current < start || cairoServiceDate(current) > cairoServiceDate(start);
}
export const BUSINESS_DAY_RECOVERY_MESSAGE =
  'Previous Business Day is still open. Complete End Day before recording new activity.';

export function businessDayActivityBlockMessage(startedAt: string, now: string): string | null {
  if (Date.parse(now) < Date.parse(startedAt)) {
    return 'Device clock precedes this Business Day. Correct the device date and time before retrying. Do not close or reset the day.';
  }
  return businessDayRequiresRecovery(startedAt, now) ? BUSINESS_DAY_RECOVERY_MESSAGE : null;
}
