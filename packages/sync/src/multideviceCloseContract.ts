// Explicit opt-in close transport contract. No production activation.
import { parseEntityId } from '@tux/domain';

export const CLOSE_STATES = [
  'CLOSE_PREPARING',
  'FINAL_SEAL_REQUESTED',
  'JOURNAL_VERIFIED',
  'CLOSED',
] as const;
export type CloseState = (typeof CLOSE_STATES)[number];
export interface CloseCount {
  readonly paymentMethodId: string;
  readonly actualMinor: number;
  readonly varianceReason?: string;
}
export interface CloseStatus {
  readonly businessDayId: string;
  readonly epoch: number;
  readonly sealId: string;
  readonly state: CloseState;
  readonly activeOrderCount: number;
  readonly pendingCommandCount: number;
  readonly registeredDraftCount: number;
  readonly conflictCount: number;
  readonly requiresPreviousDayClose: boolean;
  readonly primaryProofReceived: boolean;
}
export interface ClosePreview {
  readonly businessDayId: string;
  readonly epoch: number;
  readonly sealId: string;
  readonly state: 'JOURNAL_VERIFIED';
  readonly fingerprint: string;
  readonly methods: readonly {
    readonly paymentMethodId: string;
    readonly label: string;
    readonly logicType: 'CASH' | 'DIGITAL' | 'CARD';
    readonly expectedMinor: number;
  }[];
}
export function closeObject(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid close response.');
  return value as Record<string, unknown>;
}
export function closeUuid(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Invalid close identity.');
  return parseEntityId(value);
}
export function closeInteger(value: unknown, min = 0, max = 999999999999999): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max)
    throw new Error('Invalid close amount or counter.');
  return value;
}
export function closeDigest(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value))
    throw new Error('Invalid close digest.');
  return value;
}
export function closeCounts(value: unknown): readonly CloseCount[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 100)
    throw new Error('Invalid actual counts.');
  const ids = new Set<string>();
  return value.map((item) => {
    const row = closeObject(item),
      id = closeUuid(row['paymentMethodId']);
    if (
      ids.has(id) ||
      Object.keys(row).some(
        (key) => !['paymentMethodId', 'actualMinor', 'varianceReason'].includes(key),
      )
    )
      throw new Error('Duplicate or invalid actual count.');
    ids.add(id);
    const reason = row['varianceReason'];
    if (reason !== undefined && (typeof reason !== 'string' || reason.length > 500))
      throw new Error('Invalid variance reason.');
    return {
      paymentMethodId: id,
      actualMinor: closeInteger(row['actualMinor']),
      ...(reason === undefined ? {} : { varianceReason: reason }),
    };
  });
}
export function closeStatus(value: unknown, dayId: string, sealId?: string): CloseStatus {
  const x = closeObject(value),
    seal = closeUuid(x['sealId']),
    state = x['state'];
  if (
    x['businessDayId'] !== dayId ||
    (sealId !== undefined && seal !== sealId) ||
    !CLOSE_STATES.includes(state as CloseState) ||
    typeof x['requiresPreviousDayClose'] !== 'boolean' ||
    typeof x['primaryProofReceived'] !== 'boolean'
  )
    throw new Error('Close status scope mismatch.');
  return {
    businessDayId: dayId,
    sealId: seal,
    epoch: closeInteger(x['epoch'], 1),
    state: state as CloseState,
    activeOrderCount: closeInteger(x['activeOrderCount']),
    pendingCommandCount: closeInteger(x['pendingCommandCount']),
    registeredDraftCount: closeInteger(x['registeredDraftCount']),
    conflictCount: closeInteger(x['conflictCount']),
    requiresPreviousDayClose: x['requiresPreviousDayClose'],
    primaryProofReceived: x['primaryProofReceived'],
  };
}
export function closePreview(value: unknown, dayId: string, sealId: string): ClosePreview {
  const x = closeObject(value),
    methods = x['methods'];
  if (
    x['businessDayId'] !== dayId ||
    x['sealId'] !== sealId ||
    x['state'] !== 'JOURNAL_VERIFIED' ||
    !Array.isArray(methods) ||
    methods.length < 1 ||
    methods.length > 100
  )
    throw new Error('Close preview scope mismatch.');
  const ids = new Set<string>();
  const parsed = methods.map((item) => {
    const m = closeObject(item),
      id = closeUuid(m['paymentMethodId']),
      logic = m['logicType'];
    if (
      ids.has(id) ||
      !['CASH', 'DIGITAL', 'CARD'].includes(String(logic)) ||
      typeof m['label'] !== 'string' ||
      !m['label'].trim()
    )
      throw new Error('Invalid reconciliation method.');
    ids.add(id);
    return {
      paymentMethodId: id,
      label: m['label'],
      logicType: logic as 'CASH' | 'DIGITAL' | 'CARD',
      expectedMinor: closeInteger(m['expectedMinor'], -999999999999999),
    };
  });
  return {
    businessDayId: dayId,
    sealId,
    epoch: closeInteger(x['epoch'], 1),
    state: 'JOURNAL_VERIFIED',
    fingerprint: closeDigest(x['fingerprint']),
    methods: parsed,
  };
}
export function closedOutcome(value: unknown, dayId: string, sealId: string) {
  const x = closeObject(value),
    at = x['endedAt'];
  if (
    x['businessDayId'] !== dayId ||
    x['sealId'] !== sealId ||
    x['state'] !== 'CLOSED' ||
    typeof at !== 'string' ||
    !Number.isFinite(Date.parse(at))
  )
    throw new Error('Canonical close outcome scope mismatch.');
  return {
    state: 'CLOSED' as const,
    businessDayId: dayId,
    sealId,
    reconciliationId: closeUuid(x['reconciliationId']),
    endedAt: at,
  };
}
