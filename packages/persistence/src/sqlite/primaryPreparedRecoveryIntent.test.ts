import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  instant,
  moneyMinor,
  parseEntityId,
  type ShopId,
  type DeviceId,
  type WorkerId,
  type BusinessDayId,
  type PaymentMethodId,
  type ReconciliationId,
  type BusinessDay,
  type Reconciliation,
  type WorkerSession,
} from '@tux/domain';
import { SqliteOperationsDatabase } from './SafeSqliteOperationsDatabase';
import { SqliteOrderDraftStore } from './SqliteOrderDraftStore';
import { primaryJournalGenesis } from './primaryWriterJournal';
import type { CanonicalManagedClose } from './primaryManagedClose';
import {
  PRIMARY_PREPARED_RECOVERY_INTENT_SCHEMA,
  preparePreparedRecoveryIntent,
  readPreparedRecoveryIntent,
  acknowledgePreparedRecoveryIntent,
  type PreparedRecoveryPreview,
  type PreparedRecoveryIntent,
} from './primaryPreparedRecoveryIntent';
import type { OperationsTransaction } from '../contracts';
import {
  beginExplicitPreparedRecovery,
  resumePreparedRecovery,
  type PreparedRecoveryDatabase,
} from './primaryPreparedRecoveryCoordinator';

/** Native fixture adapter until shared DB method/migration registration is integrated.
 * Actual base schema and canonical-close importer run unchanged. */
function openNativeRecovery(
  file: string,
  install = false,
): PreparedRecoveryDatabase & { close: () => Promise<void> } {
  const raw = new DatabaseSync(file);
  raw.exec('PRAGMA foreign_keys=ON');
  if (install && !raw.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='operations_writer_prepared_recovery_intents'").get()) raw.exec(PRIMARY_PREPARED_RECOVERY_INTENT_SCHEMA);
  let closed = false;
  const atomic = async <T>(run: () => T | Promise<T>): Promise<T> => {
    raw.exec('BEGIN IMMEDIATE');
    try {
      const result = await run();
      raw.exec('COMMIT');
      return result;
    } catch (e) {
      if (raw.isTransaction) raw.exec('ROLLBACK');
      throw e;
    }
  };
  const tx = {
    businessDays: {
      async getById(id: BusinessDayId) {
        const row = raw.prepare('SELECT payload_json FROM business_days WHERE id=?').get(id);
        return row ? (JSON.parse(String(row.payload_json)) as BusinessDay) : null;
      },
    },
    workerSessions: {
      async listByBusinessDay(id: BusinessDayId) {
        return raw
          .prepare('SELECT payload_json FROM worker_sessions WHERE business_day_id=?')
          .all(id)
          .map((r) => JSON.parse(String(r.payload_json)) as WorkerSession);
      },
    },
    reconciliations: {
      async put(r: Reconciliation) {
        raw
          .prepare(
            'INSERT INTO reconciliations(id,shop_id,business_day_id,created_by_worker_id,created_at,payload_json) VALUES(?,?,?,?,?,?)',
          )
          .run(
            r.id,
            r.shopId,
            r.businessDayId,
            r.createdByWorkerId,
            r.createdAt,
            JSON.stringify(r),
          );
      },
    },
  } as unknown as OperationsTransaction;
  return {
    readPreparedRecoveryIntent: (scope) => atomic(() => readPreparedRecoveryIntent(raw, scope)),
    preparePreparedRecoveryIntent: (scope, opening, actor, ids, preview, counts) =>
      atomic(() => preparePreparedRecoveryIntent(raw, scope, opening, actor, ids, preview, counts)),
    acknowledgePreparedRecoveryIntent: (scope, outcome) =>
      atomic(() => acknowledgePreparedRecoveryIntent(raw, tx, scope, outcome)),
    close: async () => {
      if (!closed) {
        raw.close();
        closed = true;
      }
    },
  };
}
async function fixture(work: (data: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
  const data = await setup();
  try {
    await work(data);
  } finally {
    await data.db.close();
    await data.drafts.close();
    await rm(data.dir, { recursive: true, force: true });
  }
}
async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'tux-v35-prepared-')),
    file = join(dir, 'pos.sqlite');
  const seed = new SqliteOperationsDatabase(file),
    drafts = new SqliteOrderDraftStore(file);
  const shopId = parseEntityId<ShopId>(randomUUID()),
    writerDeviceId = parseEntityId<DeviceId>(randomUUID()),
    workerId = parseEntityId<WorkerId>(randomUUID()),
    businessDayId = parseEntityId<BusinessDayId>(randomUUID());
  const scope = {
    shopId,
    writerDeviceId,
    businessDayId,
    writerEpoch: 8,
    activationId: randomUUID(),
  };
  const opening = {
    shopId,
    deviceId: writerDeviceId,
    workerId,
    activationId: scope.activationId,
    hydrationId: randomUUID(),
  };
  const at = instant('2026-12-27T13:00:00Z');
  await seed.initialize();
  await drafts.initialize();
  await seed.transaction(async (tx) => {
    await tx.shops.put({ id: shopId, name: 'Fixture', active: true });
    await tx.devices.put({ id: writerDeviceId, shopId, label: 'Fixture', active: true });
    await tx.workers.put({
      id: workerId,
      shopId,
      displayName: 'Fixture',
      pinHash: 'fixture',
      active: true,
    });
    await tx.configuration.put({
      shopId,
      version: 1,
      updatedAt: at,
      categories: [],
      products: [],
      modifiers: [],
      productModifierLinks: [],
      comboBeverageOptions: [],
      recipeLines: [],
      orderTypes: [],
      paymentMethods: [],
      deliveryZones: [],
    });
  });
  await seed.prepareLocalPrimaryOpen(opening);
  await seed.hydratePreparedPrimaryOpen({
    ...scope,
    state: 'SERVER_PREPARED',
    workerId,
    configurationVersion: 1,
    startedAt: at,
    serverNow: instant('2026-12-28T04:01:00Z'),
    requiresPreviousDayClose: true,
  });
  await seed.close();
  const db = openNativeRecovery(file, true);
  const cash = parseEntityId<PaymentMethodId>(randomUUID()),
    digital = parseEntityId<PaymentMethodId>(randomUUID());
  const preview: PreparedRecoveryPreview = {
    state: 'PREPARED_EMPTY_RECONCILIATION_REQUIRED',
    shopId,
    businessDayId,
    writerEpoch: 8,
    activationId: scope.activationId,
    hydrationId: opening.hydrationId,
    genesisDigest: primaryJournalGenesis(scope),
    requiredHighwater: 0,
    fingerprint: 'b'.repeat(64),
    methods: [
      { paymentMethodId: cash, label: 'Cash', logicType: 'CASH', expectedMinor: 0 },
      { paymentMethodId: digital, label: 'InstaPay', logicType: 'DIGITAL', expectedMinor: 0 },
    ],
  };
  const counts = [
    { paymentMethodId: cash, actualMinor: 250, varianceReason: ' counted cash ' },
    { paymentMethodId: digital, actualMinor: 0 },
  ];
  const outcome = (intent: PreparedRecoveryIntent): CanonicalManagedClose => ({
    state: 'CLOSED',
    ...scope,
    sealId: intent.sealId,
    localFenceId: intent.localFenceId,
    highwater: 0,
    journalDigest: intent.journalDigest,
    endedAt: instant('2026-12-28T04:02:00Z'),
    endedByWorkerId: workerId,
    lastAllocatedDisplayOrderNo: 0,
    reconciliation: {
      id: parseEntityId<ReconciliationId>(randomUUID()),
      shopId,
      businessDayId,
      createdByWorkerId: workerId,
      createdAt: instant('2026-12-28T04:02:00Z'),
      lines: [
        {
          paymentMethod: { id: cash, label: 'Cash', logicType: 'CASH' },
          expectedMinor: moneyMinor(0),
          actualMinor: moneyMinor(250),
          differenceMinor: moneyMinor(250),
          varianceReason: 'counted cash',
        },
        {
          paymentMethod: { id: digital, label: 'InstaPay', logicType: 'DIGITAL' },
          expectedMinor: moneyMinor(0),
          actualMinor: moneyMinor(0),
          differenceMinor: moneyMinor(0),
          varianceReason: null,
        },
      ],
    },
    sessions: [],
  });
  const state = () => {
    const connection = new DatabaseSync(file);
    try {
      return {
        day: connection.prepare('select status from business_days where id=?').get(businessDayId)
          ?.status,
        writer: connection
          .prepare('select state from operations_writer_state where business_day_id=?')
          .get(businessDayId)?.state,
        proofs: connection
          .prepare('select count(*) n from operations_writer_remote_close_proofs')
          .get()?.n,
        receipts: connection.prepare('select count(*) n from reconciliations').get()?.n,
        rows: connection.prepare('select * from operations_writer_prepared_recovery_intents').all(),
      };
    } finally {
      connection.close();
    }
  };
  return { db, drafts, dir, file, scope, opening, workerId, preview, counts, outcome, state };
}
const input = (d: Awaited<ReturnType<typeof setup>>) => ({
  database: d.db,
  scope: d.scope,
  opening: d.opening,
  workerId: d.workerId,
  pin: '1357',
  previewFingerprint: d.preview.fingerprint,
  counts: d.counts,
});
it('lost response: exact local fence and physical counts committed before finalize; reboot and canonical readback import once', () =>
  fixture(async (d) => {
    let server: CanonicalManagedClose | null = null;
    let calls = 0;
    const gateway = {
      readPreparedRecovery: async () => d.preview,
      verifyPreparedRecoveryActor: async () => true,
      readFinalClose: async () => server,
      finalizePreparedRecovery: async (
        _scope: unknown,
        request: PreparedRecoveryIntent,
        pin: string,
      ) => {
        calls++;
        expect(pin).toBe('1357');
        expect(d.state().writer).toBe('FENCED');
        expect(d.state().rows).toHaveLength(1);
        expect(d.state().day).toBe('OPEN');
        server = d.outcome(request);
        throw Error('response lost');
      },
    };
    await expect(beginExplicitPreparedRecovery({ ...input(d), gateway })).rejects.toThrow(
      'response lost',
    );
    const before = await d.db.readPreparedRecoveryIntent(d.scope);
    expect(before?.state).toBe('PENDING');
    await d.db.close();
    const reopened = openNativeRecovery(d.file);
    try {
      expect(await reopened.readPreparedRecoveryIntent(d.scope)).toEqual(before);
      const args = { ...input(d), database: reopened, gateway };
      expect(await resumePreparedRecovery(args)).toEqual(server);
      expect(calls).toBe(1);
      expect(d.state().day).toBe('CLOSED');
      expect(d.state().receipts).toBe(1);
      expect((await reopened.readPreparedRecoveryIntent(d.scope))?.state).toBe('ACKED');
      expect(await resumePreparedRecovery(args)).toEqual(server);
      expect(calls).toBe(1);
    } finally {
      await reopened.close();
    }
  }));
it('stale preview or missing count does not fence; stale finalize keeps request; wrong actor or count change cannot replace it', () =>
  fixture(async (d) => {
    const sent: PreparedRecoveryIntent[] = [];
    const gateway = {
      readPreparedRecovery: async () => d.preview,
      verifyPreparedRecoveryActor: async () => true,
      readFinalClose: async () => null,
      finalizePreparedRecovery: async (_scope: unknown, request: PreparedRecoveryIntent) => {
        sent.push(request);
        throw Error('stale configuration');
      },
    };
    const base = { ...input(d), gateway };
    await expect(
      beginExplicitPreparedRecovery({ ...base, previewFingerprint: 'a'.repeat(64) }),
    ).rejects.toThrow();
    await expect(beginExplicitPreparedRecovery({ ...base, counts: [] })).rejects.toThrow();
    expect(d.state().writer).toBe('OPEN');
    expect(d.state().rows).toHaveLength(0);
    await expect(beginExplicitPreparedRecovery(base)).rejects.toThrow('stale configuration');
    expect(d.state().writer).toBe('FENCED');
    await expect(
      beginExplicitPreparedRecovery({
        ...base,
        counts: [
          ...d.counts.slice(0, 1),
          { ...d.counts[1]!, actualMinor: 1, varianceReason: 'changed' },
        ],
      }),
    ).rejects.toThrow();
    await expect(
      resumePreparedRecovery({ ...base, workerId: parseEntityId<WorkerId>(randomUUID()) }),
    ).rejects.toThrow();
    expect(sent).toHaveLength(1);
    await expect(resumePreparedRecovery(base)).rejects.toThrow('stale configuration');
    expect(sent).toHaveLength(2);
    expect(sent[0]).toEqual(sent[1]);
    expect(d.state().day).toBe('OPEN');
    expect(d.state().receipts).toBe(0);
  }));
it('wrong outcome counts, actor or order sequence are rejected; only exact close is imported', () =>
  fixture(async (d) => {
    let valid: CanonicalManagedClose | undefined;
    const gateway = {
      readPreparedRecovery: async () => d.preview,
      verifyPreparedRecoveryActor: async () => true,
      readFinalClose: async () => null,
      finalizePreparedRecovery: async (_scope: unknown, r: PreparedRecoveryIntent) => {
        valid = d.outcome(r);
        return {
          ...valid,
          reconciliation: {
            ...valid.reconciliation,
            lines: valid.reconciliation.lines.map((l, i) =>
              i === 0
                ? { ...l, actualMinor: moneyMinor(251), differenceMinor: moneyMinor(251) }
                : l,
            ),
          },
        };
      },
    };
    await expect(beginExplicitPreparedRecovery({ ...input(d), gateway })).rejects.toThrow();
    expect(d.state().day).toBe('OPEN');
    expect(d.state().receipts).toBe(0);
    expect(valid).toBeDefined();
    await expect(
      d.db.acknowledgePreparedRecoveryIntent(d.scope, {
        ...valid!,
        endedByWorkerId: parseEntityId<WorkerId>(randomUUID()),
      }),
    ).rejects.toThrow();
    await expect(
      d.db.acknowledgePreparedRecoveryIntent(d.scope, {
        ...valid!,
        lastAllocatedDisplayOrderNo: 1,
      }),
    ).rejects.toThrow();
    expect(d.state().day).toBe('OPEN');
    expect(d.state().receipts).toBe(0);
    expect(await d.db.acknowledgePreparedRecoveryIntent(d.scope, valid!)).toEqual(valid);
    expect(d.state().receipts).toBe(1);
  }));
it('insertion failure rolls back fence and intent without server mutation', () =>
  fixture(async (d) => {
    const raw = new DatabaseSync(d.file);
    raw.exec(
      "CREATE TRIGGER inject_prepared_recovery_failure BEFORE INSERT ON operations_writer_prepared_recovery_intents BEGIN SELECT RAISE(ABORT,'injected failure'); END;",
    );
    raw.close();
    let calls = 0;
    const gateway = {
      readPreparedRecovery: async () => d.preview,
      verifyPreparedRecoveryActor: async () => true,
      readFinalClose: async () => null,
      finalizePreparedRecovery: async () => {
        calls++;
        throw Error('unexpected');
      },
    };
    await expect(beginExplicitPreparedRecovery({ ...input(d), gateway })).rejects.toThrow(
      'injected failure',
    );
    expect(calls).toBe(0);
    expect(d.state().writer).toBe('OPEN');
    expect(d.state().proofs).toBe(0);
    expect(d.state().rows).toHaveLength(0);
  }));
it('wrong PIN is rejected before irreversible local fence', () =>
  fixture(async (d) => {
    let calls = 0;
    const gateway = {
      readPreparedRecovery: async () => d.preview,
      verifyPreparedRecoveryActor: async () => false,
      readFinalClose: async () => null,
      finalizePreparedRecovery: async () => {
        calls++;
        throw Error('unexpected');
      },
    };
    await expect(
      beginExplicitPreparedRecovery({ ...input(d), gateway, pin: '9999' }),
    ).rejects.toThrow('authentication failed');
    expect(d.state().writer).toBe('OPEN');
    expect(d.state().proofs).toBe(0);
    expect(d.state().rows).toHaveLength(0);
    expect(calls).toBe(0);
  }));
it('ACK crash rolls back local canonical import; identical committed server outcome can be recovered', () =>
  fixture(async (d) => {
    const raw = new DatabaseSync(d.file);
    raw.exec(
      "CREATE TRIGGER inject_prepared_ack_failure BEFORE UPDATE ON operations_writer_prepared_recovery_intents WHEN NEW.state='ACKED' BEGIN SELECT RAISE(ABORT,'ack crash'); END;",
    );
    raw.close();
    let server: CanonicalManagedClose | null = null;
    let calls = 0;
    const gateway = {
      readPreparedRecovery: async () => d.preview,
      verifyPreparedRecoveryActor: async () => true,
      readFinalClose: async () => server,
      finalizePreparedRecovery: async (_scope: unknown, request: PreparedRecoveryIntent) => {
        calls++;
        server = d.outcome(request);
        return server;
      },
    };
    const args = { ...input(d), gateway };
    await expect(beginExplicitPreparedRecovery(args)).rejects.toThrow('ack crash');
    expect(d.state().day).toBe('OPEN');
    expect(d.state().receipts).toBe(0);
    expect((await d.db.readPreparedRecoveryIntent(d.scope))?.state).toBe('PENDING');
    const recover = new DatabaseSync(d.file);
    recover.exec('DROP TRIGGER inject_prepared_ack_failure');
    expect(
      recover.prepare('SELECT count(*) n FROM operations_writer_canonical_close_acks').get()?.n,
    ).toBe(0);
    recover.close();
    expect(await resumePreparedRecovery(args)).toEqual(server);
    expect(calls).toBe(1);
    expect(d.state().day).toBe('CLOSED');
    expect(d.state().receipts).toBe(1);
  }));
it('non-contract credentials discarded; immutable intent cannot be rewritten or deleted', () =>
  fixture(async (d) => {
    const secret = 'fixture-secret-never-persist',
      opening = { ...d.opening, pin: secret },
      preview = { ...d.preview, accessToken: secret },
      counts = d.counts.map((c) => ({ ...c, extra: secret }));
    const gateway = {
      readPreparedRecovery: async () => preview,
      verifyPreparedRecoveryActor: async () => true,
      readFinalClose: async () => null,
      finalizePreparedRecovery: async () => {
        throw Error('offline');
      },
    };
    await expect(
      beginExplicitPreparedRecovery({ ...input(d), gateway, opening, counts, pin: secret }),
    ).rejects.toThrow('offline');
    expect(JSON.stringify(d.state().rows)).not.toContain(secret);
    const raw = new DatabaseSync(d.file);
    try {
      expect(() =>
        raw.exec("UPDATE operations_writer_prepared_recovery_intents SET command_id='different'"),
      ).toThrow();
      expect(() => raw.exec('DELETE FROM operations_writer_prepared_recovery_intents')).toThrow();
    } finally {
      raw.close();
    }
    expect((await d.db.readPreparedRecoveryIntent(d.scope))?.state).toBe('PENDING');
  }));
