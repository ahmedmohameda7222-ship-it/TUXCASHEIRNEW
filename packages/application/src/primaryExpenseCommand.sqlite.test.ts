import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { SqliteOperationsDatabase } from '@tux/persistence/sqlite';
import {
  calculateExpenseTotals,
  createOpenBusinessDay,
  instant,
  parseEntityId,
  type ShopId,
  type BusinessDayId,
  type DeviceId,
  type WorkerId,
  type WorkerSessionId,
  type OutboxEventId,
  type ExpenseId,
  type JsonValue,
} from '@tux/domain';
import {
  executeVerifiedPrimaryExpense,
  type VerifiedPrimaryExpenseCommand,
} from './primaryExpenseCommand';

const at = instant('2026-12-28T15:00:00.000Z');
async function fixture(
  work: (x: {
    db: SqliteOperationsDatabase;
    file: string;
    scope: Pick<
      VerifiedPrimaryExpenseCommand,
      'shopId' | 'businessDayId' | 'writerDeviceId' | 'writerEpoch' | 'activationId'
    >;
    workerId: WorkerId;
    sessionId: WorkerSessionId;
    make: (
      kind: VerifiedPrimaryExpenseCommand['kind'],
      input: JsonValue,
      revision: number | null,
    ) => VerifiedPrimaryExpenseCommand;
  }) => Promise<void>,
) {
  const dir = await mkdtemp(join(tmpdir(), 'tux-primary-expense-')),
    file = join(dir, 'pos.sqlite');
  const db = new SqliteOperationsDatabase(file);
  const scope = {
    shopId: parseEntityId<ShopId>(randomUUID()),
    businessDayId: parseEntityId<BusinessDayId>(randomUUID()),
    writerDeviceId: parseEntityId<DeviceId>(randomUUID()),
    writerEpoch: 8,
    activationId: randomUUID(),
  };
  const workerId = parseEntityId<WorkerId>(randomUUID()),
    sessionId = parseEntityId<WorkerSessionId>(randomUUID());
  const make = (
    kind: VerifiedPrimaryExpenseCommand['kind'],
    input: JsonValue,
    revision: number | null,
  ): VerifiedPrimaryExpenseCommand => ({
    ...scope,
    kind,
    input,
    commandId: randomUUID(),
    workerId,
    source: 'LOCAL',
    requesterDeviceId: scope.writerDeviceId,
    serverInputDigest: null,
    expectedOrderRevision: revision,
    expectedConfigurationVersion: null,
  });
  try {
    await db.initialize();
    await db.transaction(async (tx) => {
      await tx.shops.put({ id: scope.shopId, name: 'TUX isolated', active: true });
      await tx.devices.put({
        id: scope.writerDeviceId,
        shopId: scope.shopId,
        label: 'Windows',
        active: true,
      });
      await tx.workers.put({
        id: workerId,
        shopId: scope.shopId,
        displayName: 'Cashier',
        pinHash: 'fixture',
        active: true,
      });
      await tx.businessDays.put(
        createOpenBusinessDay({
          id: scope.businessDayId,
          shopId: scope.shopId,
          startedAt: at,
          startedByWorkerId: workerId,
        }),
      );
    });
    await db.persistVerifiedWriterEpoch(scope);
    const session = {
      id: sessionId,
      shopId: scope.shopId,
      businessDayId: scope.businessDayId,
      workerId,
      startedAt: at,
      endedAt: null,
    };
    const signIn = await db.executePrimaryCommand(
      {
        ...scope,
        commandId: randomUUID(),
        kind: 'SIGN_IN',
        source: 'LOCAL',
        requesterDeviceId: scope.writerDeviceId,
        workerId,
        input: { workerId },
        serverInputDigest: null,
        expectedOrderRevision: null,
        expectedConfigurationVersion: null,
      },
      async (tx) => {
        await tx.workerSessions.put(session);
        await tx.outbox.append({
          id: parseEntityId<OutboxEventId>(randomUUID()),
          shopId: scope.shopId,
          businessDayId: scope.businessDayId,
          aggregateType: 'WORKER_SESSION',
          aggregateId: sessionId,
          aggregateRevision: 0,
          eventType: 'WORKER_SIGNED_IN',
          idempotencyKey: 'fixture-sign-in:' + sessionId,
          payloadVersion: 1,
          payload: { eventType: 'WORKER_SIGNED_IN', version: 1, session, previousSession: null },
          createdAt: at,
          attemptCount: 0,
          nextAttemptAt: null,
          lastError: null,
          deliveredAt: null,
        });
        return { sessionId };
      },
    );
    await db.transaction((tx) =>
      tx.outbox.markDelivered(parseEntityId<OutboxEventId>(signIn.receipts[0]!.eventId), at),
    );
    await work({ db, file, scope, workerId, sessionId, make });
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
}
const runtime = { verifiedNow: () => at, createUuid: randomUUID };
const cash = {
  description: '  Gas  ',
  amountMinor: 2500,
  paidFrom: 'CASH',
  note: '  Delivery receipt  ',
} as const;

describe('primary journal expense commands', () => {
  it('creates/edits/deletes exact manual expense, preserves actor and CASH/OTHER totals and immutable receipt after restart/late ACK', async () =>
    fixture(async ({ db, file, scope, workerId, make }) => {
      const create = make('RECORD_EXPENSE', cash, null),
        id = parseEntityId<ExpenseId>(create.commandId);
      const first = await executeVerifiedPrimaryExpense(db, create, runtime);
      expect(first).toMatchObject({
        status: 'COMMITTED_LOCALLY',
        outcome: { expenseId: id, revision: 0, deleted: false },
      });
      expect(first.receipts).toHaveLength(1);
      const row = await db.transaction((tx) => tx.expenses.getById(id));
      expect(row).toMatchObject({
        description: 'Gas',
        note: 'Delivery receipt',
        createdByWorkerId: workerId,
        paidFrom: 'CASH',
        amountMinor: 2500,
      });
      expect(
        await db.transaction(async (tx) =>
          calculateExpenseTotals(await tx.expenses.listByBusinessDay(scope.businessDayId)),
        ),
      ).toEqual({ totalExpensesMinor: 2500, cashExpensesMinor: 2500 });
      const second = await executeVerifiedPrimaryExpense(db, create, runtime);
      expect(second.status).toBe('REPLAYED_LOCALLY');
      expect(second.receipts).toEqual(first.receipts);
      await expect(
        executeVerifiedPrimaryExpense(
          db,
          { ...create, input: { ...cash, amountMinor: 2600 } },
          runtime,
        ),
      ).rejects.toThrow(/identity/i);
      const edit = make(
        'EDIT_EXPENSE',
        {
          expenseId: id,
          expectedExpenseRevision: 0,
          description: 'Gas',
          amountMinor: 3500,
          paidFrom: 'OTHER',
          note: null,
        },
        0,
      );
      const edited = await executeVerifiedPrimaryExpense(db, edit, runtime);
      expect(edited.outcome).toEqual({ expenseId: id, revision: 1, deleted: false });
      expect(
        await db.transaction(async (tx) =>
          calculateExpenseTotals(await tx.expenses.listByBusinessDay(scope.businessDayId)),
        ),
      ).toEqual({ totalExpensesMinor: 3500, cashExpensesMinor: 0 });
      await expect(
        executeVerifiedPrimaryExpense(db, { ...edit, commandId: randomUUID() }, runtime),
      ).rejects.toThrow(/revision/i);
      const deleted = await executeVerifiedPrimaryExpense(
        db,
        make('DELETE_EXPENSE', { expenseId: id, expectedExpenseRevision: 1 }, 1),
        runtime,
      );
      expect(deleted.outcome).toEqual({ expenseId: id, revision: 2, deleted: true });
      expect(
        await db.transaction(async (tx) =>
          calculateExpenseTotals(await tx.expenses.listByBusinessDay(scope.businessDayId)),
        ),
      ).toEqual({ totalExpensesMinor: 0, cashExpensesMinor: 0 });
      await expect(
        executeVerifiedPrimaryExpense(
          db,
          make('EDIT_EXPENSE', { ...cash, expenseId: id, expectedExpenseRevision: 2 }, 2),
          runtime,
        ),
      ).rejects.toThrow(/deleted/i);
      const reopened = new SqliteOperationsDatabase(file);
      try {
        await reopened.initialize();
        const old = await executeVerifiedPrimaryExpense(reopened, create, {
          verifiedNow: () => {
            throw Error('replay should not need clock');
          },
          createUuid: randomUUID,
        });
        expect(old.status).toBe('REPLAYED_LOCALLY');
        expect(old.receipts).toEqual(first.receipts);
        for (const r of [...first.receipts, ...edited.receipts, ...deleted.receipts]) {
          const envelope = await reopened.readPrimaryJournalEnvelope(r.eventId);
          expect(envelope).toMatchObject({
            writerSequence: r.writerSequence,
            aggregateId: id,
            writerEpoch: scope.writerEpoch,
            writerDeviceId: scope.writerDeviceId,
          });
          await reopened.transaction((tx) =>
            tx.outbox.markDelivered(parseEntityId<OutboxEventId>(r.eventId), at),
          );
        }
        expect((await reopened.transaction((tx) => tx.expenses.getById(id)))?.kind).toBe('MANUAL');
      } finally {
        await reopened.close();
      }
      const raw = new DatabaseSync(file);
      try {
        expect(
          raw.prepare('select count(*) as n from operations_writer_journal').get(),
        ).toMatchObject({ n: 4 });
        expect(raw.prepare('select count(*) as n from expenses').get()).toMatchObject({ n: 1 });
        expect(
          raw
            .prepare("select count(*) as n from audit_events where aggregate_type='EXPENSE'")
            .get(),
        ).toMatchObject({ n: 3 });
      } finally {
        raw.close();
      }
    }));
  it('rejects closed/cutoff day, forged actor or source, invalid amount and changed command; rolls back failed event write atomically', async () =>
    fixture(async ({ db, file, scope, make }) => {
      const cmd = make('RECORD_EXPENSE', cash, null);
      await expect(
        executeVerifiedPrimaryExpense(db, { ...cmd, source: 'SECONDARY' }, runtime),
      ).rejects.toThrow(/invalid|local/i);
      await expect(
        executeVerifiedPrimaryExpense(
          db,
          { ...cmd, workerId: parseEntityId<WorkerId>(randomUUID()) },
          runtime,
        ),
      ).rejects.toThrow(/actor|attendance|worker is not active/i);
      for (const input of [
        { ...cash, amountMinor: 0 },
        { ...cash, amountMinor: 1.5 },
        { ...cash, paidFrom: 'INSTAPAY' },
        { ...cash, workerId: randomUUID() },
      ])
        await expect(
          executeVerifiedPrimaryExpense(db, { ...cmd, input }, runtime),
        ).rejects.toThrow();
      await expect(
        executeVerifiedPrimaryExpense(db, cmd, {
          ...runtime,
          verifiedNow: () => instant('2026-12-29T04:00:00.000Z'),
        }),
      ).rejects.toThrow(/recovery|close|End Day/i);
      await expect(
        executeVerifiedPrimaryExpense(db, cmd, { ...runtime, createUuid: () => 'not-a-uuid' }),
      ).rejects.toThrow();
      expect(
        await db.transaction((tx) => tx.expenses.listByBusinessDay(scope.businessDayId)),
      ).toEqual([]);
      const raw = new DatabaseSync(file);
      try {
        expect(
          raw.prepare('select count(*) as n from operations_writer_journal').get(),
        ).toMatchObject({ n: 1 });
        expect(
          raw
            .prepare("select count(*) as n from audit_events where aggregate_type='EXPENSE'")
            .get(),
        ).toMatchObject({ n: 0 });
        expect(
          raw.prepare('select count(*) as n from operations_writer_command_scope').get(),
        ).toMatchObject({ n: 0 });
      } finally {
        raw.close();
      }
      expect((await executeVerifiedPrimaryExpense(db, cmd, runtime)).status).toBe(
        'COMMITTED_LOCALLY',
      );
    }));
});
