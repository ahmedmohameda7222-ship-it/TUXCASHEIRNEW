import { businessDayRequiresRecovery, instant, type Instant } from '@tux/domain';
/** Only trusted native main-process boot identity and monotonic clock may feed
 * this authority. Never derive from Date.now or browser/client request values. */
export interface NativeClockSample {
  readonly bootIdentity: string;
  readonly monotonicMs: number;
}
export interface ManagedClockAnchor {
  readonly businessDayId: string;
  readonly startedAt: Instant;
  readonly serverNow: Instant;
  readonly bootIdentity: string;
  readonly sentMonotonicMs: number;
  readonly receivedMonotonicMs: number;
}
export type ManagedClockDecision =
  | {
      readonly state: 'CONTINUE_EXISTING' | 'RECOVERY_REQUIRED';
      readonly earliest: Instant;
      readonly latest: Instant;
    }
  | { readonly state: 'TIME_REVALIDATION_REQUIRED' };
function validSample(s: NativeClockSample) {
  return (
    typeof s.bootIdentity === 'string' &&
    s.bootIdentity.length >= 16 &&
    s.bootIdentity.length <= 256 &&
    Number.isSafeInteger(s.monotonicMs) &&
    s.monotonicMs >= 0
  );
}
export function createManagedClockAnchor(input: {
  businessDayId: string;
  startedAt: Instant;
  serverNow: Instant;
  sent: NativeClockSample;
  received: NativeClockSample;
}): ManagedClockAnchor {
  if (
    !validSample(input.sent) ||
    !validSample(input.received) ||
    input.sent.bootIdentity !== input.received.bootIdentity ||
    input.received.monotonicMs < input.sent.monotonicMs ||
    input.received.monotonicMs - input.sent.monotonicMs > 60000 ||
    Date.parse(input.serverNow) < Date.parse(input.startedAt)
  )
    throw Error('Server time could not be anchored.');
  return {
    businessDayId: input.businessDayId,
    startedAt: instant(input.startedAt),
    serverNow: instant(input.serverNow),
    bootIdentity: input.sent.bootIdentity,
    sentMonotonicMs: input.sent.monotonicMs,
    receivedMonotonicMs: input.received.monotonicMs,
  };
}
export function managedClockDecision(
  anchor: ManagedClockAnchor,
  dayId: string,
  now: NativeClockSample,
): ManagedClockDecision {
  if (
    dayId !== anchor.businessDayId ||
    !validSample(now) ||
    now.bootIdentity !== anchor.bootIdentity ||
    !Number.isSafeInteger(anchor.sentMonotonicMs) ||
    !Number.isSafeInteger(anchor.receivedMonotonicMs) ||
    anchor.sentMonotonicMs < 0 ||
    anchor.receivedMonotonicMs < anchor.sentMonotonicMs ||
    anchor.receivedMonotonicMs - anchor.sentMonotonicMs > 60000 ||
    now.monotonicMs < anchor.receivedMonotonicMs
  )
    return { state: 'TIME_REVALIDATION_REQUIRED' };
  try {
    const server = Date.parse(anchor.serverNow);
    const earliest = instant(new Date(server + now.monotonicMs - anchor.receivedMonotonicMs)),
      latest = instant(new Date(server + now.monotonicMs - anchor.sentMonotonicMs));
    const lower = businessDayRequiresRecovery(anchor.startedAt, earliest),
      upper = businessDayRequiresRecovery(anchor.startedAt, latest);
    if (lower !== upper) return { state: 'TIME_REVALIDATION_REQUIRED' };
    return { state: lower ? 'RECOVERY_REQUIRED' : 'CONTINUE_EXISTING', earliest, latest };
  } catch {
    return { state: 'TIME_REVALIDATION_REQUIRED' };
  }
}
