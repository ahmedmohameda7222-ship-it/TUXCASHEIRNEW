import { describe, it, expect, vi } from 'vitest';
import {
  instant,
  parseEntityId,
  createOpenBusinessDay,
  type ShopId,
  type WorkerId,
  type BusinessDayId,
} from '@tux/domain';
import type { OperationsDatabase, OperationsTransaction } from '@tux/persistence';
import {
  assertSafeOfflineDay,
  reconcileCanonicalDayRecovery,
  CanonicalTransportUnavailableError,
  CanonicalConfigurationPendingError,
  fetchCanonicalResponse,
} from './canonicalDayRecovery';

const shopId = parseEntityId<ShopId>('11111111-1111-4111-8111-111111111111');
const workerId = parseEntityId<WorkerId>('22222222-2222-4222-8222-222222222222');
const day = createOpenBusinessDay({
  shopId,
  startedByWorkerId: workerId,
  startedAt: instant('2026-12-27T13:00:00Z'),
  id: parseEntityId<BusinessDayId>('33333333-3333-4333-8333-333333333333'),
});
const otherDay = {
  ...day,
  id: parseEntityId<BusinessDayId>('44444444-4444-4444-8444-444444444444'),
};
function fixture(
  local = day as typeof day | null,
  pendingCount = 0,
  lastError: string | null = null,
) {
  const tx = {
    configuration: { getForShop: vi.fn(async () => ({ version: 1 })) },
    businessDays: {
      getOpenForShop: vi.fn(async () => local),
      getById: vi.fn(async () => null),
      getCanonicalVerification: vi.fn(async () => 'a'.repeat(64) as string | null),
      putCanonicalVerification: vi.fn(),
      put: vi.fn(),
    },
    outbox: {
      getDeliveryStatus: vi.fn(async () => ({ pendingCount, quarantinedCount: 0, lastError })),
      listPending: vi.fn(async () => []),
    },
    orders: { listByBusinessDay: vi.fn(async () => []), insert: vi.fn() },
    workers: { getById: vi.fn(async () => null), put: vi.fn() },
    expenses: { put: vi.fn(), listByBusinessDay: vi.fn(async () => []) },
    workerSessions: { put: vi.fn(), listByBusinessDay: vi.fn(async () => []) },
  };
  const database: OperationsDatabase = {
    transaction: async (work) => work(tx as unknown as OperationsTransaction),
  };
  return { tx, database };
}
describe('canonical business day recovery', () => {
  it('requires current opening configuration before activating and preserves pending local history', async () => {
    const { database, tx } = fixture();
    const snapshot = {
      version: 1 as const,
      dayId: day.id,
      revision: '1',
      fingerprint: 'b'.repeat(64),
      orders: [],
      expenses: [],
      sessions: [],
      workers: [],
      reconciliation: null,
    };
    const input = {
      database,
      shopId,
      requireOpeningAuthority: true,
      drainLocalOutbox: async () => {},
      readCanonicalState: async () => ({
        day,
        openWorkerCount: 0,
        snapshot,
        openingConfigurationAuthority: 'CAPTURED' as const,
        openingConfigurationVersion: 2,
      }),
    };
    await expect(reconcileCanonicalDayRecovery(input)).rejects.toBeInstanceOf(
      CanonicalConfigurationPendingError,
    );
    expect(tx.businessDays.putCanonicalVerification).not.toHaveBeenCalled();
    expect(tx.businessDays.put).not.toHaveBeenCalled();
    tx.configuration.getForShop.mockResolvedValue({ version: 2 });
    await expect(reconcileCanonicalDayRecovery(input)).resolves.toEqual({ existingDay: true });
    expect(tx.businessDays.putCanonicalVerification).toHaveBeenCalledWith(
      day.id,
      snapshot.fingerprint,
    );
  });
  it('does not open a fresh day through an older server without opening authority', async () => {
    const { database, tx } = fixture(null);
    await expect(
      reconcileCanonicalDayRecovery({
        database,
        shopId,
        requireOpeningAuthority: true,
        drainLocalOutbox: async () => {},
        readCanonicalState: async () => ({ day: null, openWorkerCount: 0 }),
      }),
    ).rejects.toBeInstanceOf(CanonicalConfigurationPendingError);
    expect(tx.businessDays.put).not.toHaveBeenCalled();
  });
  it('keeps already verified offline day resumable through a mid-day configuration change', async () => {
    const { database, tx } = fixture();
    await expect(assertSafeOfflineDay(database, shopId)).resolves.toBeUndefined();
    expect(tx.businessDays.putCanonicalVerification).not.toHaveBeenCalled();
  });
  it('blocks offline start after a lost START confirmation without clearing its day', async () => {
    const { database, tx } = fixture();
    tx.businessDays.getCanonicalVerification.mockResolvedValue(null);
    await expect(assertSafeOfflineDay(database, shopId)).rejects.toThrow();
    expect(tx.businessDays.put).not.toHaveBeenCalled();
  });
  it('invalidates prior verified marker when authenticated snapshot is incomplete or malformed', async () => {
    const { database, tx } = fixture();
    await expect(
      reconcileCanonicalDayRecovery({
        database,
        shopId,
        drainLocalOutbox: async () => {},
        readCanonicalState: async () => {
          throw new Error('HTTP409 canonical_snapshot_incomplete');
        },
      }),
    ).rejects.toThrow('HTTP409');
    expect(tx.businessDays.putCanonicalVerification).toHaveBeenCalledWith(day.id, 'CONFLICT');
  });
  it('preserves verified marker when transport is unavailable', async () => {
    const { database, tx } = fixture();
    await expect(
      reconcileCanonicalDayRecovery({
        database,
        shopId,
        drainLocalOutbox: async () => {},
        readCanonicalState: async () => {
          throw new CanonicalTransportUnavailableError('offline');
        },
      }),
    ).rejects.toThrow('offline');
    expect(tx.businessDays.putCanonicalVerification).not.toHaveBeenCalled();
  });
  it('preserves both open day and all pending events when canonical disagrees', async () => {
    const { database, tx } = fixture(otherDay, 2);
    await expect(
      reconcileCanonicalDayRecovery({
        database,
        shopId,
        drainLocalOutbox: async () => {},
        readCanonicalState: async () => ({ day, openWorkerCount: 1, localDayStatus: null }),
      }),
    ).rejects.toThrow(/different|conflict|original/i);
    expect(tx.businessDays.put).not.toHaveBeenCalled();
  });
  it('never adopts identity-only snapshot on a fresh install', async () => {
    const { database, tx } = fixture(null);
    await expect(
      reconcileCanonicalDayRecovery({
        database,
        shopId,
        drainLocalOutbox: async () => {},
        readCanonicalState: async () => ({ day, openWorkerCount: 0, localDayStatus: null }),
      }),
    ).rejects.toThrow(/snapshot/i);
    expect(tx.businessDays.put).not.toHaveBeenCalled();
  });
  it('allows same canonical day without generating a new start', async () => {
    const { database, tx } = fixture();
    await expect(
      reconcileCanonicalDayRecovery({
        database,
        shopId,
        drainLocalOutbox: async () => {},
        readCanonicalState: async () => ({
          day,
          openWorkerCount: 1,
          localDayStatus: 'OPEN',
          snapshot: {
            version: 1,
            dayId: day.id,
            revision: '1',
            fingerprint: 'a'.repeat(64),
            orders: [],
            expenses: [],
            sessions: [],
            workers: [],
            reconciliation: null,
          },
        }),
      }),
    ).resolves.toEqual({ existingDay: true });
    expect(tx.businessDays.put).not.toHaveBeenCalled();
  });
  it('blocks same UUID but incomplete order history', async () => {
    const { database, tx } = fixture();
    await expect(
      reconcileCanonicalDayRecovery({
        database,
        shopId,
        drainLocalOutbox: async () => {},
        readCanonicalState: async () => ({
          day,
          openWorkerCount: 0,
          localDayStatus: 'OPEN',
          snapshot: {
            version: 1,
            dayId: day.id,
            revision: '1',
            fingerprint: 'a'.repeat(64),
            orders: [{ id: '940-order' } as never],
            expenses: [],
            sessions: [],
            workers: [],
            reconciliation: null,
          },
        }),
      }),
    ).rejects.toThrow(
      /history differs.*Day 33333333-3333-4333-8333-333333333333.*missing local order: 940-order.*Do not reset/,
    );
    expect(tx.businessDays.put).not.toHaveBeenCalled();
  });
  it('will not start a new day offline with no local day', async () => {
    const { database } = fixture(null);
    await expect(assertSafeOfflineDay(database, shopId)).rejects.toThrow(/offline|connect/i);
  });
  it('will not resume known conflicting queued day offline', async () => {
    const { database } = fixture(day, 2, 'Canonical Business Day 4444 remains OPEN.');
    await expect(assertSafeOfflineDay(database, shopId)).rejects.toThrow(/conflict|canonical/i);
  });
  it('blocks offline legacy identity-only cache until canonical verification', async () => {
    const { database, tx } = fixture();
    tx.businessDays.getCanonicalVerification.mockResolvedValue(null);
    await expect(assertSafeOfflineDay(database, shopId)).rejects.toThrow(/verify/);
  });
  it('allows cached same day with no conflict or queue', async () => {
    const { database } = fixture();
    await expect(assertSafeOfflineDay(database, shopId)).resolves.toBeUndefined();
  });
});

describe('canonical snapshot HTTP conflict diagnostics', () => {
  const response = (reason: unknown, error = 'canonical_snapshot_incomplete') =>
    Response.json({ error, reason, detail: 'private customer record' }, { status: 409 });

  it.each([
    ['active_orders_need_original_device', /active orders.*original device/i],
    ['unsupported_financial_history', /financial history.*review/i],
    ['missing_or_stale_canonical_records', /complete.*Business Day.*history/i],
  ] as const)('reports only an allowlisted snapshot reason: %s', async (reason, message) => {
    await expect(fetchCanonicalResponse(async () => response(reason))).rejects.toMatchObject({
      name: 'CanonicalSnapshotIncompleteError',
      reason,
      message: expect.stringMatching(message),
    });
  });

  it.each([
    () => response('secret customer phone 01234'),
    () => response('active_orders_need_original_device', 'unrelated_error'),
    () => new Response('private customer record', { status: 409 }),
  ])('does not expose malformed, unknown, or unrelated response details', async (makeResponse) => {
    await expect(fetchCanonicalResponse(async () => makeResponse())).rejects.toThrow(
      'Canonical Business Day verification failed (HTTP 409). Preserve local events.',
    );
  });

  it('still fences a verified local day on an authoritative explained 409', async () => {
    const { database, tx } = fixture();
    await expect(
      reconcileCanonicalDayRecovery({
        database,
        shopId,
        drainLocalOutbox: async () => {},
        readCanonicalState: async () => {
          await fetchCanonicalResponse(async () => response('active_orders_need_original_device'));
          throw new Error('unreachable');
        },
      }),
    ).rejects.toMatchObject({ name: 'CanonicalSnapshotIncompleteError' });
    expect(tx.businessDays.putCanonicalVerification).toHaveBeenCalledWith(day.id, 'CONFLICT');
    expect(tx.businessDays.put).not.toHaveBeenCalled();
  });

  it('keeps actual upstream transport outages separately classified', async () => {
    await expect(
      fetchCanonicalResponse(async () => new Response(null, { status: 503 })),
    ).rejects.toBeInstanceOf(CanonicalTransportUnavailableError);
  });
});
