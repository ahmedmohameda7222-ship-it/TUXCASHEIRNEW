import {
  assertOrderSnapshotIntegrity,
  instant,
  parseEntityId,
  parseCanonicalRecoveryRecords,
  type ShopId,
  type BusinessDayId,
  type WorkerId,
  type OpenBusinessDay,
  type OrderSnapshot,
  type ExpenseLedgerRecord,
  type WorkerSession,
  type Reconciliation,
} from '@tux/domain';
import type { OperationsDatabase } from '@tux/persistence';

export interface CanonicalDayRecoverySnapshot {
  version: 1;
  dayId: BusinessDayId;
  revision: string;
  fingerprint: string;
  orders: readonly OrderSnapshot[];
  expenses: readonly ExpenseLedgerRecord[];
  sessions: readonly (WorkerSession & { deviceId?: string | null })[];
  workers: readonly { id: WorkerId; shopId: ShopId; displayName: string; active: boolean }[];
  reconciliation: Reconciliation | null;
}
export interface CanonicalBusinessDayRecoveryState {
  day: OpenBusinessDay | null;
  openWorkerCount: number;
  localDayStatus?: 'OPEN' | 'CLOSED' | null;
  snapshot?: CanonicalDayRecoverySnapshot | null;
  openingConfigurationAuthority?: 'NONE' | 'LEGACY' | 'MISSING' | 'CAPTURED';
  openingConfigurationVersion?: number | null;
}
function object(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error('Invalid canonical Business Day response.');
  return value as Record<string, unknown>;
}
function string(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '')
    throw new Error('Missing canonical Business Day identity.');
  return value;
}
export function parseCanonicalDayState(
  value: unknown,
  shopId: ShopId,
): CanonicalBusinessDayRecoveryState {
  const body = object(value);
  if (body.shopId !== shopId)
    throw new Error('Canonical Business Day belongs to a different restaurant.');
  const count = body.openWorkerCount,
    localDayStatus = body.localDayStatus;
  if (
    typeof count !== 'number' ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    (localDayStatus !== null && localDayStatus !== 'OPEN' && localDayStatus !== 'CLOSED')
  )
    throw new Error('Invalid canonical Business Day state.');
  const authority = body.openingConfigurationAuthority,
    version = body.openingConfigurationVersion;
  let opening: Pick<
    CanonicalBusinessDayRecoveryState,
    'openingConfigurationAuthority' | 'openingConfigurationVersion'
  > = {};
  if (authority !== undefined || version !== undefined) {
    if (
      (authority !== 'NONE' &&
        authority !== 'LEGACY' &&
        authority !== 'MISSING' &&
        authority !== 'CAPTURED') ||
      (authority === 'CAPTURED'
        ? typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1
        : version !== null) ||
      (authority === 'NONE') !== (body.openDayId === null)
    )
      throw new Error('Invalid canonical opening configuration authority.');
    opening = {
      openingConfigurationAuthority: authority,
      openingConfigurationVersion: version as number | null,
    };
  }
  if (body.openDayId === null) {
    if (body.openDay !== null || count !== 0 || body.snapshot != null)
      throw new Error('Inconsistent canonical closed Business Day state.');
    return { day: null, openWorkerCount: count, localDayStatus, ...opening };
  }
  const raw = object(body.openDay),
    id = parseEntityId<BusinessDayId>(string(body.openDayId));
  if (
    raw.id !== id ||
    raw.shopId !== shopId ||
    raw.status !== 'OPEN' ||
    raw.endedAt !== null ||
    raw.endedByWorkerId !== null ||
    typeof raw.lastAllocatedDisplayOrderNo !== 'number' ||
    !Number.isSafeInteger(raw.lastAllocatedDisplayOrderNo) ||
    raw.lastAllocatedDisplayOrderNo < 0
  )
    throw new Error('Inconsistent canonical OPEN Business Day.');
  const day: OpenBusinessDay = {
    id,
    shopId,
    status: 'OPEN',
    endedAt: null,
    endedByWorkerId: null,
    startedAt: instant(string(raw.startedAt)),
    startedByWorkerId: parseEntityId<WorkerId>(string(raw.startedByWorkerId)),
    lastAllocatedDisplayOrderNo: raw.lastAllocatedDisplayOrderNo,
  };
  let snapshot: CanonicalDayRecoverySnapshot | null = null;
  if (body.snapshot != null) {
    const src = object(body.snapshot);
    if (
      src.version !== 1 ||
      src.dayId !== id ||
      typeof src.revision !== 'string' ||
      !/^\d+$/.test(src.revision) ||
      typeof src.fingerprint !== 'string' ||
      !/^([a-f0-9]{64})$/i.test(src.fingerprint) ||
      !Array.isArray(src.orders) ||
      !Array.isArray(src.expenses) ||
      !Array.isArray(src.sessions) ||
      !Array.isArray(src.workers) ||
      (src.reconciliation !== null && typeof src.reconciliation !== 'object')
    )
      throw new Error('Incomplete canonical recovery snapshot.');
    // The Edge Function validates full records against the domain parser; the client
    // also checks identities, economic scope, and order integrity before persistence.
    snapshot = {
      ...(src as unknown as CanonicalDayRecoverySnapshot),
      ...parseCanonicalRecoveryRecords(src),
    };
    for (const entry of [...snapshot.orders, ...snapshot.expenses, ...snapshot.sessions]) {
      if (entry.shopId !== shopId || entry.businessDayId !== id)
        throw new Error('Canonical snapshot contains another Business Day.');
      parseEntityId(string(entry.id));
    }
    for (const order of snapshot.orders) assertOrderSnapshotIntegrity(order);
    for (const worker of snapshot.workers) {
      if (worker.shopId !== shopId || typeof worker.active !== 'boolean')
        throw new Error('Invalid canonical worker identity.');
      parseEntityId(string(worker.id));
      string(worker.displayName);
    }
    if (snapshot.sessions.filter((s) => s.endedAt === null).length !== count)
      throw new Error('Incomplete canonical worker session snapshot.');
  }
  return { day, openWorkerCount: count, localDayStatus, snapshot, ...opening };
}

export class CanonicalTransportUnavailableError extends Error {}
export class CanonicalPendingEventsError extends Error {}

const canonicalSnapshotConflicts = {
  active_orders_need_original_device:
    'This Business Day has active orders that must be recovered on the original device. Open Operations there to continue and synchronize. Do not clear local records or pending events.',
  unsupported_financial_history:
    'This Business Day has financial history that needs review on the original device. Contact an owner before continuing. Do not clear local records or pending events.',
  missing_or_stale_canonical_records:
    'The server could not verify complete Business Day history. Reconnect the original device and synchronize, or contact an owner. Do not clear local records or pending events.',
} as const;

export class CanonicalSnapshotIncompleteError extends Error {
  constructor(public readonly reason: keyof typeof canonicalSnapshotConflicts) {
    super(canonicalSnapshotConflicts[reason]);
    this.name = 'CanonicalSnapshotIncompleteError';
  }
}

async function readCanonicalSnapshotConflict(
  response: Response,
): Promise<CanonicalSnapshotIncompleteError | null> {
  if (response.status !== 409) return null;
  try {
    const body = object(await response.json());
    if (body.error !== 'canonical_snapshot_incomplete') return null;
    const reason = body.reason;
    // Never echo arbitrary backend fields or reinterpret a conflict as offline.
    if (
      reason === 'active_orders_need_original_device' ||
      reason === 'unsupported_financial_history' ||
      reason === 'missing_or_stale_canonical_records'
    ) {
      return new CanonicalSnapshotIncompleteError(reason);
    }
  } catch {
    // Malformed/unrecognized responses retain the generic fail-closed diagnostic.
  }
  return null;
}
export class CanonicalConfigurationPendingError extends Error {
  constructor(public readonly minimumVersion?: number) {
    super(
      minimumVersion === undefined
        ? 'Updated Business Day configuration authority is required. Reconnect after the server update; keep local data.'
        : 'Could not refresh restaurant data. Reconnect and try again. Your local records are safe.',
    );
  }
}
/** Only genuine transport failures permit verified offline work. Any malformed or
 * authoritative response revokes the prior offline verification. */
export async function fetchCanonicalResponse(fetcher: () => Promise<Response>): Promise<Response> {
  let response: Response;
  try {
    response = await fetcher();
  } catch (cause) {
    throw new CanonicalTransportUnavailableError(
      'Canonical Business Day authority is temporarily unreachable.',
      { cause },
    );
  }
  if ([502, 503, 504].includes(response.status))
    throw new CanonicalTransportUnavailableError(
      'Canonical Business Day authority is temporarily unavailable.',
    );
  if (!response.ok) {
    const conflict = await readCanonicalSnapshotConflict(response);
    if (conflict !== null) throw conflict;
    throw new Error(
      'Canonical Business Day verification failed (HTTP ' +
        response.status +
        '). Preserve local events.',
    );
  }
  return response;
}
const CONFLICT =
  'A different canonical Business Day is open or the local day is not confirmed. Preserve all local records and pending events. Reconnect the original device or contact an owner to reconcile the original day.';
function stable(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value !== null && typeof value === 'object')
    return (
      '{' +
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => JSON.stringify(k) + ':' + stable(v))
        .join(',') +
      '}'
    );
  return JSON.stringify(value) ?? 'null';
}
function historicalWorkerSession(session: WorkerSession): WorkerSession {
  return {
    id: session.id,
    shopId: session.shopId,
    businessDayId: session.businessDayId,
    workerId: session.workerId,
    startedAt: session.startedAt,
    endedAt: session.endedAt,
  };
}
function mismatchGroups<T extends { id: string }>(
  kind: string,
  local: readonly T[],
  remote: readonly T[],
  classify: (left: T, right: T) => string = () => kind + ' facts',
): string[] {
  const localById = new Map(local.map((record) => [record.id, record]));
  const remoteById = new Map(remote.map((record) => [record.id, record]));
  const result: string[] = [];
  for (const id of [...new Set([...localById.keys(), ...remoteById.keys()])].sort()) {
    const left = localById.get(id);
    const right = remoteById.get(id);
    if (!left) result.push('missing local ' + kind + ': ' + id);
    else if (!right) result.push('local-only ' + kind + ': ' + id);
    else if (stable(left) !== stable(right)) result.push(classify(left, right) + ': ' + id);
  }
  if (localById.size !== local.length || remoteById.size !== remote.length)
    result.push('duplicate ' + kind + ' identities');
  return result;
}
function classifyOrderMismatch(left: OrderSnapshot, right: OrderSnapshot): string {
  const categories: string[] = [];
  const groups = (order: OrderSnapshot) => {
    const {
      payments,
      items,
      itemsSubtotalMinor,
      discountMinor,
      deliveryFeeMinor,
      serviceChargeMinor,
      taxMinor,
      totalMinor,
      checkoutSnapshot,
      rewardReservationId,
      appliedRewardSnapshot,
      status,
      lifecycle,
      ...metadata
    } = order;
    return {
      'order payments': payments,
      'order items': items,
      'order totals/checkout': {
        itemsSubtotalMinor,
        discountMinor,
        deliveryFeeMinor,
        serviceChargeMinor,
        taxMinor,
        totalMinor,
        checkoutSnapshot,
        rewardReservationId,
        appliedRewardSnapshot,
      },
      'order lifecycle': { status, lifecycle },
      'order metadata': metadata,
    };
  };
  const lhs = groups(left),
    rhs = groups(right);
  for (const key of Object.keys(lhs) as (keyof typeof lhs)[])
    if (stable(lhs[key]) !== stable(rhs[key])) categories.push(key);
  return categories.join(', ') || 'order facts';
}
const FAR_FUTURE = instant('9999-12-31T23:59:59Z');
export async function assertSafeOfflineDay(
  database: OperationsDatabase,
  shopId: ShopId,
): Promise<void> {
  await database.transaction(async (tx) => {
    const local = await tx.businessDays.getOpenForShop(shopId);
    if (local?.status !== 'OPEN')
      throw new Error(
        'Connect to the server before starting a new Business Day. Offline sign-in requires a previously verified open day.',
      );
    if (!/^[a-f0-9]{64}$/i.test((await tx.businessDays.getCanonicalVerification(local.id)) ?? ''))
      throw new Error('Connect to verify this local Business Day before offline recovery.');
    const status = await tx.outbox.getDeliveryStatus(shopId);
    if (status.lastError?.includes('Canonical Business Day') || status.quarantinedCount > 0)
      throw new Error(CONFLICT);
    const pending = await tx.outbox.listPending(FAR_FUTURE, 100000, shopId);
    if (
      pending.length !== status.pendingCount ||
      pending.some(
        (e) =>
          e.eventType === 'BUSINESS_DAY_STARTED' ||
          e.eventType === 'BUSINESS_DAY_CLOSED' ||
          (e.businessDayId !== null && e.businessDayId !== local.id),
      )
    )
      throw new Error(CONFLICT);
  });
}
/** Compare identities before any new START; only a complete, quiescent canonical
 * snapshot may populate an empty device. Never overwrite local or queued history. */
export async function reconcileCanonicalDayRecovery(input: {
  database: OperationsDatabase;
  shopId: ShopId;
  readCanonicalState: (
    localDayId: BusinessDayId | null,
  ) => Promise<CanonicalBusinessDayRecoveryState>;
  drainLocalOutbox: () => Promise<void>;
  requireOpeningAuthority?: boolean;
}): Promise<{ existingDay: boolean }> {
  const { database, shopId } = input;
  const local = await database.transaction((tx) => tx.businessDays.getOpenForShop(shopId));
  try {
    await input.drainLocalOutbox();
    const canonical = await input.readCanonicalState(local?.id ?? null);
    return await database.transaction(async (tx) => {
      const current = await tx.businessDays.getOpenForShop(shopId);
      if ((current?.id ?? null) !== (local?.id ?? null)) throw new Error(CONFLICT);
      const remote = canonical.day;
      const delivery = await tx.outbox.getDeliveryStatus(shopId);
      const verifyOpeningConfiguration = async () => {
        if (!input.requireOpeningAuthority) return;
        const authority = canonical.openingConfigurationAuthority;
        if (authority === 'MISSING') throw new CanonicalConfigurationPendingError();
        if (authority === undefined) {
          const prior =
            current === null ? null : await tx.businessDays.getCanonicalVerification(current.id);
          if (!prior || !/^(?:RECOVERY_ONLY:)?[a-f0-9]{64}$/i.test(prior))
            throw new CanonicalConfigurationPendingError();
        }
        if (authority === 'CAPTURED') {
          const minimumVersion = canonical.openingConfigurationVersion;
          if (!minimumVersion || !Number.isSafeInteger(minimumVersion) || minimumVersion < 1)
            throw new Error('Invalid opening configuration version.');
          const configuration = await tx.configuration.getForShop(shopId);
          if (!configuration || configuration.version < minimumVersion)
            throw new CanonicalConfigurationPendingError(minimumVersion);
        }
      };
      if (current !== null) {
        if (remote === null || remote.id !== current.id) throw new Error(CONFLICT);
        // A shared ID is not a license to overwrite unsynced or historical records.
        if (delivery.quarantinedCount > 0 || delivery.lastError?.includes('Canonical Business Day'))
          throw new Error(CONFLICT);
        if (delivery.pendingCount !== 0)
          throw new CanonicalPendingEventsError(
            'Synchronize all pending local Business Day events before resuming online. Do not clear local events.',
          );
        const snapshot = canonical.snapshot;
        if (snapshot == null || snapshot.dayId !== remote.id)
          throw new Error('Complete canonical recovery snapshot is required.');
        if (snapshot.reconciliation !== null)
          throw new Error(
            'This day already has reconciliation records. Reconnect the original device before continuing.',
          );
        const parsedLocal = parseCanonicalRecoveryRecords({
          orders: await tx.orders.listByBusinessDay(remote.id),
          expenses: await tx.expenses.listByBusinessDay(remote.id),
          sessions: (await tx.workerSessions.listByBusinessDay(remote.id)).map((value) => ({
            ...value,
            deviceId: null,
          })),
          reconciliation: null,
        });
        const mismatches = [
          ...(remote.lastAllocatedDisplayOrderNo !== current.lastAllocatedDisplayOrderNo
            ? ['receipt sequence']
            : []),
          ...mismatchGroups('order', parsedLocal.orders, snapshot.orders, classifyOrderMismatch),
          ...mismatchGroups('expense', parsedLocal.expenses, snapshot.expenses),
          ...mismatchGroups(
            'worker session',
            parsedLocal.sessions.map(historicalWorkerSession),
            snapshot.sessions.map(historicalWorkerSession),
          ),
        ];
        if (mismatches.length > 0) {
          // Diagnostic contains internal record identifiers and categories only, never raw
          // customer/operator details, credentials, notes or monetary values.
          const detail =
            mismatches.slice(0, 5).join('; ') +
            (mismatches.length > 5 ? '; plus ' + (mismatches.length - 5) + ' more' : '');
          throw new Error(
            'Local Business Day history differs from the canonical snapshot. Day ' +
              remote.id +
              '; ' +
              detail +
              '. Contact an owner with these identifiers for review. ' +
              'Keep all local records and pending events. Do not reset or reconcile incomplete totals.',
          );
        }
        await verifyOpeningConfiguration();
        const prior = await tx.businessDays.getCanonicalVerification(remote.id);
        await tx.businessDays.putCanonicalVerification(
          remote.id,
          prior?.startsWith('RECOVERY_ONLY:') || prior === 'RECOVERY_ONLY_CONFLICT'
            ? 'RECOVERY_ONLY:' + snapshot.fingerprint
            : snapshot.fingerprint,
        );
        return { existingDay: true };
      }
      if (delivery.pendingCount !== 0 || delivery.quarantinedCount !== 0)
        throw new Error(
          'Synchronize all pending local Business Day events before starting or recovering another day. Do not clear local events.',
        );
      await verifyOpeningConfiguration();
      if (remote === null) return { existingDay: false };
      if ((await tx.businessDays.getById(remote.id)) !== null)
        throw new Error(
          'Canonical Business Day already exists locally. Do not reopen locally closed history.',
        );
      const snapshot = canonical.snapshot;
      if (snapshot == null || snapshot.dayId !== remote.id)
        throw new Error('Complete canonical recovery snapshot is required.');
      if (canonical.openWorkerCount !== 0 || snapshot.sessions.some((s) => s.endedAt === null))
        throw new Error(
          'The original device still has an active worker session. Reconnect it to complete the Business Day before recovery.',
        );
      if (snapshot.orders.some((order) => order.status === 'ACTIVE'))
        throw new Error(
          'Active orders need their original inventory reservations. Reconnect the original device before recovery.',
        );
      if (snapshot.reconciliation !== null)
        throw new Error(
          'This day already has reconciliation records. Recover on the original device before making further changes.',
        );
      // Import only immutable history, no new START or outbox; historical workers
      // are intentionally inactive with a non-verifiable credential placeholder.
      for (const worker of snapshot.workers) {
        if ((await tx.workers.getById(worker.id)) === null)
          await tx.workers.put({
            ...worker,
            active: false,
            pinHash: 'canonical-history-not-a-credential',
          });
      }
      await tx.businessDays.put(remote);
      for (const session of snapshot.sessions) {
        await tx.workerSessions.put(historicalWorkerSession(session));
      }
      for (const order of snapshot.orders) await tx.orders.insert(order);
      for (const expense of snapshot.expenses) {
        if ((await tx.expenses.getById(expense.id)) !== null)
          throw new Error('Canonical expense identity already exists locally.');
        await tx.expenses.put(expense);
      }
      await tx.businessDays.putCanonicalVerification(
        remote.id,
        'RECOVERY_ONLY:' + snapshot.fingerprint,
      );
      return { existingDay: true };
    });
  } catch (cause) {
    if (
      local !== null &&
      !(cause instanceof CanonicalTransportUnavailableError) &&
      !(cause instanceof CanonicalPendingEventsError) &&
      !(cause instanceof CanonicalConfigurationPendingError)
    ) {
      await database.transaction(async (tx) => {
        const current = await tx.businessDays.getOpenForShop(shopId);
        if (current?.id === local.id) {
          const previous = await tx.businessDays.getCanonicalVerification(local.id);
          await tx.businessDays.putCanonicalVerification(
            local.id,
            previous?.startsWith('RECOVERY_ONLY:') || previous === 'RECOVERY_ONLY_CONFLICT'
              ? 'RECOVERY_ONLY_CONFLICT'
              : 'CONFLICT',
          );
        }
      });
    }
    throw cause;
  }
}
