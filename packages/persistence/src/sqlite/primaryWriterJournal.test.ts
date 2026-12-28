import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  createManualExpense,
  createOpenBusinessDay,
  instant,
  moneyMinor,
  parseEntityId,
  toOperationsSyncEnvelopeV1,
  type JsonValue,
  stockQuantityMicros,
  type InventoryItemId,
  type InventoryMovementId,
  type WorkerSessionId,
  markOrderDone,
  type OrderSnapshot,
  type OrderId,
  type OrderItemId,
  type OrderTypeId,
  type ProductId,
  type PaymentId,
  type PaymentMethodId,
  type BusinessDayId,
  type DeviceId,
  type ExpenseId,
  type OutboxEvent,
  type OutboxEventId,
  type ShopId,
  type WorkerId,
} from '@tux/domain';
import { SqliteOperationsDatabase } from './SafeSqliteOperationsDatabase';
import { primaryJournalGenesis, advancePrimaryJournalDigest } from './primaryWriterJournal';

const shopId = parseEntityId<ShopId>('11111111-1111-4111-8111-111111111111');
const businessDayId = parseEntityId<BusinessDayId>('22222222-2222-4222-8222-222222222222');
const writerDeviceId = parseEntityId<DeviceId>('33333333-3333-4333-8333-333333333333');
const workerId = parseEntityId<WorkerId>('44444444-4444-4444-8444-444444444444');
const secondWorkerId = parseEntityId<WorkerId>('44444444-4444-4444-8444-444444444445');
const at = instant('2026-12-28T13:00:00.000Z');
const authority = {
  shopId,
  businessDayId,
  writerDeviceId,
  writerEpoch: 17,
  activationId: '55555555-5555-4555-8555-555555555555',
};
function expenseFixture() {
  const expense = createManualExpense(
    {
      id: parseEntityId<ExpenseId>(randomUUID()),
      shopId,
      businessDayId,
      createdByWorkerId: workerId,
      createdAt: at,
    },
    { description: 'Oil', amountMinor: moneyMinor(2500), paidFrom: 'CASH', note: null },
  );
  const event: OutboxEvent = {
    id: parseEntityId<OutboxEventId>(randomUUID()),
    shopId,
    businessDayId,
    aggregateType: 'EXPENSE',
    aggregateId: expense.id,
    aggregateRevision: 0,
    eventType: 'EXPENSE_CREATED',
    idempotencyKey: expense.id + ':expense:0',
    payloadVersion: 1,
    payload: { eventType: 'EXPENSE_CREATED', version: 1, expense } as unknown as JsonValue,
    createdAt: at,
    attemptCount: 0,
    nextAttemptAt: null,
    lastError: null,
    deliveredAt: null,
  };
  const command = {
    ...authority,
    commandId: randomUUID(),
    kind: 'RECORD_EXPENSE' as const,
    source: 'LOCAL' as const,
    requesterDeviceId: writerDeviceId,
    workerId,
    input: { description: expense.description, amountMinor: expense.amountMinor },
    serverInputDigest: null,
    expectedOrderRevision: null,
    expectedConfigurationVersion: null,
  };
  return { expense, event, command };
}
type Fixture = ReturnType<typeof expenseFixture>;
async function seed(db: SqliteOperationsDatabase) {
  await db.initialize();
  await db.transaction(async (tx) => {
    await tx.shops.put({ id: shopId, name: 'Isolated shop', active: true });
    await tx.devices.put({ id: writerDeviceId, shopId, label: 'Windows', active: true });
    await tx.workers.put({
      id: workerId,
      shopId,
      displayName: 'Worker',
      pinHash: 'test-only',
      active: true,
    });
    await tx.workers.put({
      id: secondWorkerId,
      shopId,
      displayName: 'Second worker',
      pinHash: 'test-only-2',
      active: true,
    });
    await tx.businessDays.put(
      createOpenBusinessDay({
        id: businessDayId,
        shopId,
        startedAt: at,
        startedByWorkerId: workerId,
      }),
    );
  });
}
async function withDb(
  work: (db: SqliteOperationsDatabase, file: string) => Promise<void>,
  activate = true,
) {
  const dir = await mkdtemp(join(tmpdir(), 'tux-writer-journal-')),
    file = join(dir, 'pos.sqlite');
  const db = new SqliteOperationsDatabase(file);
  try {
    await seed(db);
    if (activate) await db.persistVerifiedWriterEpoch(authority);
    await work(db, file);
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
}
function commit(db: SqliteOperationsDatabase, f: Fixture) {
  return db.executePrimaryCommand(f.command, async (tx) => {
    await tx.expenses.put(f.expense);
    await tx.outbox.append(f.event);
    return { expenseId: f.expense.id };
  });
}
function stable(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  const o = value as Record<string, unknown>;
  return (
    '{' +
    Object.keys(o)
      .sort()
      .map((key) => JSON.stringify(key) + ':' + stable(o[key]))
      .join(',') +
    '}'
  );
}
const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
function expectedDigest(event: OutboxEvent, sequence: number) {
  return sha256(
    stable({
      ...toOperationsSyncEnvelopeV1(event),
      writerProtocolVersion: 1,
      writerEpoch: authority.writerEpoch,
      writerSequence: sequence,
      writerDeviceId,
    }),
  );
}
function expectedChain(events: readonly OutboxEvent[]) {
  let digest = sha256(
    'TUX_OPS_JOURNAL_V1:' + shopId + ':' + businessDayId + ':' + authority.writerEpoch,
  );
  events.forEach((event, index) => {
    const sequence = index + 1;
    digest = sha256(
      Buffer.concat([
        Buffer.from(digest, 'hex'),
        Buffer.from(sequence + ':' + event.id + ':' + expectedDigest(event, sequence), 'utf8'),
      ]),
    );
  });
  return digest;
}
describe('dormant primary writer SQLite foundation', () => {
  it('leaves legacy commits untouched and refuses retroactive empty journal activation', async () => {
    await withDb(async (db) => {
      const f = expenseFixture();
      await db.transaction(async (tx) => {
        await tx.expenses.put(f.expense);
        await tx.outbox.append(f.event);
      });
      expect(await db.transaction((tx) => tx.outbox.listPending(at, 10, shopId))).toEqual([
        f.event,
      ]);
      await expect(db.persistVerifiedWriterEpoch(authority)).rejects.toThrow(/history/i);
    }, false);
  });
  it('commits expense + outbox + exact receipt once and replays after restart without rerunning callback', async () => {
    await withDb(async (db, file) => {
      const f = expenseFixture(),
        first = await commit(db, f);
      expect(first.status).toBe('COMMITTED_LOCALLY');
      expect(first.receipts).toEqual([
        { eventId: f.event.id, writerSequence: 1, payloadDigest: expectedDigest(f.event, 1) },
      ]);
      const opened = new SqliteOperationsDatabase(file);
      await opened.initialize();
      try {
        expect(
          await opened.executePrimaryCommand(f.command, async () => {
            throw new Error('must not rerun');
          }),
        ).toEqual({ ...first, status: 'REPLAYED_LOCALLY' });
        await expect(
          opened.executePrimaryCommand(
            { ...f.command, input: { amountMinor: 4000 } },
            async () => null,
          ),
        ).rejects.toThrow(/command.*conflict/i);
        expect(
          await opened.transaction((tx) => tx.expenses.listByBusinessDay(businessDayId)),
        ).toHaveLength(1);
        expect(await opened.transaction((tx) => tx.outbox.getDeliveryStatus(shopId))).toMatchObject(
          { pendingCount: 1 },
        );
        await expect(opened.readPendingLocalTypedWork(authority, ['PLACE_ORDER'])).rejects.toThrow(
          /Unsupported local predecessor/,
        );
        expect(await opened.readPendingLocalTypedWork(authority, ['RECORD_EXPENSE'])).toEqual({
          ...first.receipts[0],
          command: f.command,
        });
        expect(sha256(stable(await opened.readPrimaryJournalEnvelope(f.event.id)))).toBe(
          expectedDigest(f.event, 1),
        );
      } finally {
        await opened.close();
      }
    });
  });
  it('rolls back domain and outbox work with no receipt or sequence gap after callback throws', async () => {
    await withDb(async (db) => {
      const f = expenseFixture();
      await expect(
        db.executePrimaryCommand(f.command, async (tx) => {
          await tx.expenses.put(f.expense);
          await tx.outbox.append(f.event);
          throw new Error('simulated crash');
        }),
      ).rejects.toThrow('simulated crash');
      expect(
        await db.transaction((tx) => tx.expenses.listByBusinessDay(businessDayId)),
      ).toHaveLength(0);
      expect(await db.transaction((tx) => tx.outbox.getDeliveryStatus(shopId))).toMatchObject({
        pendingCount: 0,
      });
      expect(await commit(db, f)).toMatchObject({
        status: 'COMMITTED_LOCALLY',
        receipts: [{ writerSequence: 1, eventId: f.event.id }],
      });
    });
  });
  it('blocks unjournaled managed-day mutation and refuses false successful outcome without an event', async () => {
    await withDb(async (db) => {
      const f = expenseFixture();
      await expect(db.transaction((tx) => tx.expenses.put(f.expense))).rejects.toThrow(
        /writer.*command/i,
      );
      await expect(db.transaction((tx) => tx.outbox.append(f.event))).rejects.toThrow(
        /writer.*command/i,
      );
      await expect(
        db.executePrimaryCommand(f.command, async (tx) => {
          await tx.expenses.put(f.expense);
          return { claimed: 'saved' };
        }),
      ).rejects.toThrow(/receipt|journal/i);
      expect(
        await db.transaction((tx) => tx.expenses.listByBusinessDay(businessDayId)),
      ).toHaveLength(0);
    });
  });
  it('fences durably, rejects stale epoch or seal identity, and proves only drained exact journal', async () => {
    await withDb(async (db, file) => {
      const f1 = expenseFixture(),
        f2 = expenseFixture();
      await Promise.all([commit(db, f1), commit(db, f2)]);
      const sealId = randomUUID(),
        localFenceId = randomUUID();
      await db.preparePrimaryClose(authority, sealId);
      await expect(commit(db, expenseFixture())).rejects.toThrow(/preparing|fenced/i);
      const seal = await db.fencePrimaryWriter(authority, sealId, localFenceId);
      expect(seal).toMatchObject({
        writerEpoch: 17,
        sealId,
        localFenceId,
        highwater: 2,
        journalDigest: expectedChain([f1.event, f2.event]),
      });
      await expect(db.readFencedJournalProof(authority, sealId, localFenceId)).rejects.toThrow(
        /pending|deliver/i,
      );
      const reopened = new SqliteOperationsDatabase(file);
      await reopened.initialize();
      try {
        await expect(
          reopened.persistVerifiedWriterEpoch({ ...authority, writerEpoch: 18 }),
        ).rejects.toThrow(/epoch/i);
        await expect(
          reopened.fencePrimaryWriter(authority, randomUUID(), localFenceId),
        ).rejects.toThrow(/seal/i);
        await expect(
          reopened.executePrimaryCommand(
            { ...expenseFixture().command, writerEpoch: 16 },
            async () => null,
          ),
        ).rejects.toThrow(/epoch/i);
        await expect(
          reopened.executePrimaryCommand(expenseFixture().command, async () => null),
        ).rejects.toThrow(/fenced/i);
        expect(await reopened.fencePrimaryWriter(authority, sealId, localFenceId)).toEqual(seal);
        expect(
          await reopened.executePrimaryCommand(f1.command, async () => {
            throw new Error('must replay');
          }),
        ).toMatchObject({ status: 'REPLAYED_LOCALLY' });
        await reopened.transaction(async (tx) => {
          await tx.outbox.markDelivered(f1.event.id, at);
          await tx.outbox.markDelivered(f2.event.id, at);
        });
        expect(await reopened.readFencedJournalProof(authority, sealId, localFenceId)).toEqual(
          seal,
        );
        const raw = new DatabaseSync(file);
        try {
          raw
            .prepare(
              "UPDATE outbox_events SET payload_json=json_set(payload_json,'$.payload.expense.amountMinor',7500) WHERE id=?",
            )
            .run(f1.event.id);
        } finally {
          raw.close();
        }
        await expect(
          reopened.readFencedJournalProof(authority, sealId, localFenceId),
        ).rejects.toThrow(/digest|envelope|journal/i);
      } finally {
        await reopened.close();
      }
    });
  });
  it('retains the exact committed outcome when the actual helper process dies before and after commit', async () => {
    await withDb(async (db, file) => {
      const f = expenseFixture(),
        entry = fileURLToPath(new URL('./SafeSqliteOperationsDatabase.ts', import.meta.url));
      const child = `
        const {registerHooks}=require('node:module');
        registerHooks({resolve(s,c,n){try{return n(s,c);}catch(e){if(e.code==='ERR_MODULE_NOT_FOUND'&&s.startsWith('.')&&!s.endsWith('.ts'))return n(s.endsWith('.js')?s.slice(0,-3)+'.ts':s+'.ts',c);throw e;}}});
        const [file,entry,after,fixtureJson]=process.argv.slice(1),f=JSON.parse(fixtureJson);
        (async()=>{const {SqliteOperationsDatabase}=await import(require('node:url').pathToFileURL(entry).href);const db=new SqliteOperationsDatabase(file);await db.initialize();
        const result=await db.executePrimaryCommand(f.command,async tx=>{await tx.expenses.put(f.expense);await tx.outbox.append(f.event);if(after==='false'){require('node:fs').writeSync(1,'killed-before-commit');process.kill(process.pid,'SIGKILL')}return {expenseId:f.expense.id}});
        require('node:fs').writeSync(1,result.status+' killed-after-commit');process.kill(process.pid,'SIGKILL')})().catch(e=>{console.error(e);process.exit(1)});
      `;
      const run = (after: boolean) =>
        spawnSync(
          process.execPath,
          [
            '--conditions=tux-vitest-source',
            '--experimental-strip-types',
            '-e',
            child,
            file,
            entry,
            String(after),
            JSON.stringify(f),
          ],
          { encoding: 'utf8', timeout: 15000 },
        );
      const before = run(false);
      expect(before.stdout, before.stderr).toContain('killed-before-commit');
      expect(
        before.signal === 'SIGKILL' || (process.platform === 'win32' && before.status !== 0),
      ).toBe(true);
      expect(
        await db.transaction((tx) => tx.expenses.listByBusinessDay(businessDayId)),
      ).toHaveLength(0);
      const after = run(true);
      expect(after.stdout, after.stderr).toContain('COMMITTED_LOCALLY killed-after-commit');
      expect(
        after.signal === 'SIGKILL' || (process.platform === 'win32' && after.status !== 0),
      ).toBe(true);
      expect(
        await db.executePrimaryCommand(f.command, async () => {
          throw new Error('must replay after kill');
        }),
      ).toMatchObject({
        status: 'REPLAYED_LOCALLY',
        receipts: [{ writerSequence: 1, eventId: f.event.id }],
      });
      expect(
        await db.transaction((tx) => tx.expenses.listByBusinessDay(businessDayId)),
      ).toHaveLength(1);
    });
  }, 30000);
});

it('rejects command input mutation inside the domain handler before committing its receipt', async () => {
  await withDb(async (db) => {
    const f = expenseFixture();
    await expect(
      db.executePrimaryCommand(f.command, async (tx) => {
        await tx.expenses.put(f.expense);
        await tx.outbox.append(f.event);
        f.command.input.amountMinor = 5000 as typeof f.command.input.amountMinor;
        return { expenseId: f.expense.id };
      }),
    ).rejects.toThrow(/command.*identity|command.*conflict/i);
    expect(await db.transaction((tx) => tx.expenses.listByBusinessDay(businessDayId))).toHaveLength(
      0,
    );
  });
});

it('does not replay a receipt when its underlying outbox record is missing', async () => {
  await withDb(async (db, file) => {
    const f = expenseFixture();
    await commit(db, f);
    const raw = new DatabaseSync(file);
    try {
      raw.exec('PRAGMA foreign_keys=OFF');
      raw.prepare('DELETE FROM outbox_events WHERE id=?').run(f.event.id);
    } finally {
      raw.close();
    }
    await expect(db.executePrimaryCommand(f.command, async () => null)).rejects.toThrow(
      /journal.*missing|missing.*journal/i,
    );
  });
});

it('journals authenticated secondary order with the real actor and permits its settlement, but not a new sale, during close preparation', async () => {
  await withDb(async (db) => {
    const requesterDeviceId = parseEntityId<DeviceId>(randomUUID());
    const order: OrderSnapshot = {
      id: parseEntityId<OrderId>(randomUUID()),
      shopId,
      businessDayId,
      displayOrderNo: 1,
      posOrderNumber: 1,
      displayOrderLabel: 'POS-1',
      idempotencyKey: randomUUID(),
      status: 'ACTIVE',
      source: 'POS',
      operatorWorkerId: secondWorkerId,
      operatorName: 'Second worker',
      createdAt: at,
      lifecycle: { revision: 0, doneAt: null, cancellation: null, returned: null },
      fulfillment: {
        behavior: 'TAKE_AWAY',
        orderTypeId: parseEntityId<OrderTypeId>(randomUUID()),
        orderTypeLabel: 'Take Away',
        delivery: null,
      },
      items: [
        {
          id: parseEntityId<OrderItemId>(randomUUID()),
          productId: parseEntityId<ProductId>(randomUUID()),
          productName: 'Burger',
          unitPriceMinor: moneyMinor(10000),
          quantity: 1,
          modifiers: [],
          comboBeverages: [],
          itemNote: null,
        },
      ],
      orderNote: 'بيتي',
      itemsSubtotalMinor: moneyMinor(10000),
      discountMinor: moneyMinor(0),
      deliveryFeeMinor: moneyMinor(0),
      totalMinor: moneyMinor(10000),
      payments: [
        {
          id: parseEntityId<PaymentId>(randomUUID()),
          method: {
            id: parseEntityId<PaymentMethodId>(randomUUID()),
            label: 'Cash',
            logicType: 'CASH',
          },
          allocatedMinor: moneyMinor(10000),
          receivedMinor: moneyMinor(10000),
          changeMinor: moneyMinor(0),
        },
      ],
    };
    const placement: OutboxEvent = {
      ...expenseFixture().event,
      aggregateType: 'ORDER',
      aggregateId: order.id,
      aggregateRevision: 0,
      eventType: 'ORDER_PLACED',
      payload: {
        eventType: 'ORDER_PLACED',
        version: 1,
        order,
        customerContactUpsert: null,
        inventoryMovements: [],
        configurationVersion: 7,
      } as unknown as JsonValue,
    };
    const command = {
      ...authority,
      commandId: randomUUID(),
      kind: 'PLACE_ORDER' as const,
      source: 'SECONDARY' as const,
      requesterDeviceId,
      workerId: secondWorkerId,
      input: { product: order.items[0]?.productId ?? '' },
      serverInputDigest: 'a'.repeat(64),
      expectedOrderRevision: null,
      expectedConfigurationVersion: 7,
    };
    const place = async (
      tx: Parameters<Parameters<SqliteOperationsDatabase['executePrimaryCommand']>[1]>[0],
    ) => {
      const day = await tx.businessDays.getById(businessDayId);
      if (day?.status !== 'OPEN') throw new Error('test day missing');
      await tx.businessDays.put({ ...day, lastAllocatedDisplayOrderNo: 1 });
      await tx.orders.insert(order);
      await tx.outbox.append(placement);
      return { orderId: order.id };
    };
    await expect(db.executePrimaryCommand({ ...command, workerId }, place)).rejects.toThrow(
      /actor/i,
    );
    expect(await db.transaction((tx) => tx.orders.listByBusinessDay(businessDayId))).toHaveLength(
      0,
    );
    expect(await db.transaction((tx) => tx.businessDays.getById(businessDayId))).toMatchObject({
      lastAllocatedDisplayOrderNo: 0,
    });
    const result = await db.executePrimaryCommand(command, place);
    const envelope = {
      ...toOperationsSyncEnvelopeV1(placement),
      writerProtocolVersion: 1,
      writerEpoch: 17,
      writerSequence: 1,
      writerDeviceId,
      secondaryCommandId: command.commandId,
    };
    expect(await db.readPrimaryJournalEnvelope(placement.id)).toEqual(envelope);
    expect(result.receipts).toEqual([
      { eventId: placement.id, writerSequence: 1, payloadDigest: sha256(stable(envelope)) },
    ]);
    const seal = randomUUID(),
      fence = randomUUID();
    await db.preparePrimaryClose(authority, seal);
    await expect(
      db.executePrimaryCommand({ ...command, commandId: randomUUID() }, place),
    ).rejects.toThrow(/preparing|fenced/i);
    await expect(db.fencePrimaryWriter(authority, seal, fence)).rejects.toThrow(/active orders/i);
    const done = markOrderDone(order, at);
    const transition: OutboxEvent = {
      ...expenseFixture().event,
      aggregateType: 'ORDER',
      aggregateId: order.id,
      aggregateRevision: 1,
      eventType: 'ORDER_MARKED_DONE',
      payload: {
        eventType: 'ORDER_MARKED_DONE',
        version: 1,
        order: done,
        transition: {
          eventType: 'ORDER_MARKED_DONE',
          revision: 1,
          fromStatus: 'ACTIVE',
          toStatus: 'DONE',
          at,
          workerId: secondWorkerId,
          workerName: 'Second worker',
          reason: null,
          foodPrepared: null,
          stockRestored: null,
        },
        inventoryMovements: [],
        deliveryFailedExpense: null,
      } as unknown as JsonValue,
    };
    const settlement = {
      ...command,
      commandId: randomUUID(),
      kind: 'MARK_DONE' as const,
      input: { orderId: order.id },
      expectedOrderRevision: 0,
      expectedConfigurationVersion: null,
      serverInputDigest: 'b'.repeat(64),
    };
    const closed = await db.executePrimaryCommand(settlement, async (tx) => {
      await tx.orders.updateOperationalState(done);
      await tx.outbox.append(transition);
      return { status: 'DONE' };
    });
    expect(closed.receipts[0]).toMatchObject({ writerSequence: 2, eventId: transition.id });
    const actualFence = await db.fencePrimaryWriter(authority, seal, fence);
    const chain0 = sha256('TUX_OPS_JOURNAL_V1:' + shopId + ':' + businessDayId + ':17');
    const chain1 = sha256(
      Buffer.concat([
        Buffer.from(chain0, 'hex'),
        Buffer.from('1:' + placement.id + ':' + result.receipts[0]!.payloadDigest, 'utf8'),
      ]),
    );
    const chain2 = sha256(
      Buffer.concat([
        Buffer.from(chain1, 'hex'),
        Buffer.from('2:' + transition.id + ':' + closed.receipts[0]!.payloadDigest, 'utf8'),
      ]),
    );
    expect(actualFence).toMatchObject({ highwater: 2, journalDigest: chain2 });
  });
});

it('never offers an unextended managed-day event to the legacy v1 outbox reader', async () => {
  await withDb(async (db) => {
    const f = expenseFixture();
    await commit(db, f);
    await expect(db.transaction((tx) => tx.outbox.listPending(at, 10, shopId))).rejects.toThrow(
      /versioned transport|legacy outbox/i,
    );
    await expect(
      db.transaction((tx) => tx.outbox.getPendingByIdempotencyKey(shopId, f.event.idempotencyKey)),
    ).rejects.toThrow(/versioned transport|legacy outbox/i);
    expect(await db.transaction((tx) => tx.outbox.getDeliveryStatus(shopId))).toMatchObject({
      pendingCount: 1,
    });
    expect(await db.readPrimaryJournalEnvelope(f.event.id)).toMatchObject({
      writerProtocolVersion: 1,
      writerEpoch: 17,
      writerSequence: 1,
    });
  });
});

it('matches the independent actual PostgreSQL journal digest vector', () => {
  const genesis = primaryJournalGenesis({
    ...authority,
    shopId: parseEntityId<ShopId>('bc697c6b-b3c5-4d15-ba0f-7367d76d89a4'),
    businessDayId: parseEntityId<BusinessDayId>('f513d12f-df88-44d9-9b78-66faf30c3bea'),
    writerEpoch: 2,
  });
  expect(genesis).toBe('790ded7eb38caf307012e8189ccf772adbeabf7e9481c6eea27d71749f7f6e71');
  const first = advancePrimaryJournalDigest(
    genesis,
    1,
    'ccd9039a-79cc-4057-a718-56372adc4d92',
    'a'.repeat(64),
  );
  expect(
    advancePrimaryJournalDigest(first, 2, 'c5478612-fd2a-4dea-90ba-7d0b599c077b', 'b'.repeat(64)),
  ).toBe('2d977402785ebc5403658167be7ef566e62eb8ad8ba02b4ef582122a590b73b7');
});

it('strict remote-close fence rejects uninitialized/multi-scope/parked drafts and unsynced journal; survives restart and blocks later writes', async () => {
  await withDb(async (db, file) => {
    const { SqliteOrderDraftStore } = await import('./SqliteOrderDraftStore');
    const draftStore = new SqliteOrderDraftStore(file);
    const sealId = randomUUID(),
      fenceId = randomUUID(),
      expense = expenseFixture();
    const draft = {
      shopId,
      businessDayId,
      draftScopeId: 'secondary-local-tab',
      revision: 0,
      updatedAt: at,
      checkoutIntentKey: randomUUID(),
      orderTypeId: null,
      lines: [],
      orderNote: 'unfinished',
      discountMinor: moneyMinor(0),
      payment: { mode: 'NONE' as const },
      delivery: {
        displayPhone: '',
        normalizedPhone: '',
        customerName: '',
        address: '',
        zoneId: null,
        zoneLabel: '',
        configuredFeeMinor: moneyMinor(0),
        finalFeeMinor: moneyMinor(0),
      },
    };
    try {
      await expect(db.verifyPersistedPrimaryWriter(authority)).resolves.toBe('OPEN');
      await expect(
        db.verifyPersistedPrimaryWriter({ ...authority, activationId: randomUUID() }),
      ).rejects.toThrow(/activation conflict/i);
      await commit(db, expense);
      await db.preparePrimaryClose(authority, sealId);
      await expect(db.verifyPersistedPrimaryWriter(authority)).resolves.toBe('CLOSE_PREPARING');
      await expect(db.fencePrimaryWriterForRemoteClose(authority, sealId, fenceId)).rejects.toThrow(
        /draft.*schema/i,
      );
      await draftStore.initialize();
      await draftStore.put(draft);
      await expect(db.fencePrimaryWriterForRemoteClose(authority, sealId, fenceId)).rejects.toThrow(
        /unfinished.*draft/i,
      );
      const empty = { ...draft, revision: 0, checkoutIntentKey: randomUUID(), orderNote: null };
      await draftStore.parkAndReplace({
        activeKey: { shopId, businessDayId, draftScopeId: draft.draftScopeId },
        expectedActiveRevision: 0,
        parked: {
          id: randomUUID(),
          shopId,
          businessDayId,
          draftScopeId: draft.draftScopeId,
          draft: (await draftStore.get({
            shopId,
            businessDayId,
            draftScopeId: draft.draftScopeId,
          }))!,
          parkedAt: at,
          parkedByWorkerId: workerId,
          state: 'PARKED',
          resolvedAt: null,
          resolvedByWorkerId: null,
        },
        replacement: empty,
      });
      await expect(db.fencePrimaryWriterForRemoteClose(authority, sealId, fenceId)).rejects.toThrow(
        /parked/i,
      );
      const parked = (await draftStore.listParked(shopId, businessDayId))[0]!;
      await draftStore.discardParked({
        shopId,
        businessDayId,
        parkedId: parked.id,
        resolvedAt: at,
        resolvedByWorkerId: workerId,
      });
      await expect(db.fencePrimaryWriterForRemoteClose(authority, sealId, fenceId)).rejects.toThrow(
        /pending|quarantined/i,
      );
      await db.transaction((tx) => tx.outbox.markDelivered(expense.event.id, at));
      const proof = await db.fencePrimaryWriterForRemoteClose(authority, sealId, fenceId);
      expect(proof).toMatchObject({
        sealId,
        localFenceId: fenceId,
        highwater: 1,
        draftsResolved: true,
      });
      await expect(draftStore.put({ ...empty, revision: 1, orderNote: 'late' })).rejects.toThrow(
        /fenced/i,
      );
      const restarted = new SqliteOperationsDatabase(file);
      await restarted.initialize();
      try {
        await expect(restarted.verifyPersistedPrimaryWriter(authority)).resolves.toBe('FENCED');
        expect(
          await restarted.fencePrimaryWriterForRemoteClose(authority, sealId, fenceId),
        ).toEqual(proof);
        await expect(
          restarted.fencePrimaryWriterForRemoteClose(authority, sealId, randomUUID()),
        ).rejects.toThrow(/seal|fence/i);
      } finally {
        await restarted.close();
      }
    } finally {
      await draftStore.close();
    }
  });
});

it('durable negative POS receipt blocks close and execution until exact ACK, survives restart, and never advances journal', async () => {
  await withDb(async (db, file) => {
    const { SqliteOrderDraftStore } = await import('./SqliteOrderDraftStore');
    const drafts = new SqliteOrderDraftStore(file);
    await drafts.initialize();
    const command = {
      ...authority,
      commandId: randomUUID(),
      kind: 'PLACE_ORDER' as const,
      source: 'SECONDARY' as const,
      requesterDeviceId: parseEntityId<DeviceId>(randomUUID()),
      workerId,
      input: { draft: {} },
      serverInputDigest: 'a'.repeat(64),
      expectedOrderRevision: null,
      expectedConfigurationVersion: 1,
    };
    const rejectionId = randomUUID(),
      seal = randomUUID(),
      fence = randomUUID();
    const proof = await db.recordPrimaryPosRejection(command, rejectionId, 'STOCK_UNAVAILABLE');
    expect(await db.recordPrimaryPosRejection(command, rejectionId, 'STOCK_UNAVAILABLE')).toEqual(
      proof,
    );
    await expect(
      db.recordPrimaryPosRejection(command, randomUUID(), 'STOCK_UNAVAILABLE'),
    ).rejects.toThrow(/identity conflict/i);
    let ran = false;
    await expect(
      db.executePrimaryCommand(command, async () => {
        ran = true;
        return null;
      }),
    ).rejects.toThrow(/negative|reject/i);
    expect(ran).toBe(false);
    await db.preparePrimaryClose(authority, seal);
    await expect(db.fencePrimaryWriterForRemoteClose(authority, seal, fence)).rejects.toThrow(
      /pending durable rejection/i,
    );
    await db.close();
    const reopened = new SqliteOperationsDatabase(file);
    try {
      await reopened.initialize();
      expect(await reopened.readPendingPrimaryRejection(authority)).toEqual(proof);
      await expect(
        reopened.acknowledgePrimaryRejection(authority, { ...proof, rejectionId: randomUUID() }),
      ).rejects.toThrow(/mismatch/i);
      await reopened.acknowledgePrimaryRejection(authority, proof);
      await reopened.acknowledgePrimaryRejection(authority, proof);
      expect(await reopened.readPendingPrimaryRejection(authority)).toBeNull();
      const closed = await reopened.fencePrimaryWriterForRemoteClose(authority, seal, fence);
      expect(closed.highwater).toBe(0);
    } finally {
      await reopened.close();
      await drafts.close();
    }
  });
});

it('atomic prepared opening persists original request, survives crash/rollback and never activates economic writes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tux-open-preparation-')),
    file = join(dir, 'pos.sqlite');
  const db = new SqliteOperationsDatabase(file);
  const intent = {
    shopId,
    deviceId: writerDeviceId,
    workerId,
    activationId: authority.activationId,
    hydrationId: randomUUID(),
  };
  const server = {
    ...authority,
    state: 'SERVER_PREPARED' as const,
    workerId,
    configurationVersion: 1,
    startedAt: at,
    serverNow: at,
    requiresPreviousDayClose: false,
  };
  try {
    await db.initialize();
    await db.transaction(async (tx) => {
      await tx.shops.put({ id: shopId, name: 'TUX isolated', active: true });
      await tx.devices.put({
        id: writerDeviceId,
        shopId,
        label: 'Verified primary fixture',
        active: true,
      });
      await tx.workers.put({
        id: workerId,
        shopId,
        displayName: 'Worker',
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
    expect(await db.prepareLocalPrimaryOpen(intent)).toEqual(intent);
    expect(
      await db.prepareLocalPrimaryOpen({
        ...intent,
        activationId: randomUUID(),
        hydrationId: randomUUID(),
      }),
    ).toEqual(intent);
    await expect(
      db.prepareLocalPrimaryOpen({ ...intent, workerId: secondWorkerId }),
    ).rejects.toThrow(/original authenticated worker/);
    const raw = new DatabaseSync(file);
    raw.exec(
      "CREATE TRIGGER fixture_fail_hydration BEFORE INSERT ON operations_writer_open_hydrations BEGIN SELECT RAISE(ABORT,'simulated crash before hydration commit'); END;",
    );
    await expect(db.hydratePreparedPrimaryOpen(server)).rejects.toThrow(/simulated crash/);
    expect(await db.transaction((tx) => tx.businessDays.getOpenForShop(shopId))).toBeNull();
    expect(raw.prepare('SELECT count(*) AS n FROM operations_writer_state').get()?.n).toBe(0);
    raw.exec('DROP TRIGGER fixture_fail_hydration');
    raw.close();
    const proof = await db.hydratePreparedPrimaryOpen(server);
    expect(proof).toMatchObject({
      state: 'LOCAL_PREPARED',
      activationId: intent.activationId,
      hydrationId: intent.hydrationId,
      genesisDigest: primaryJournalGenesis(server),
    });
    await db.close();
    const recovered = new SqliteOperationsDatabase(file);
    try {
      await recovered.initialize();
      expect(await recovered.prepareLocalPrimaryOpen(intent)).toEqual(intent);
      expect(await recovered.hydratePreparedPrimaryOpen(server)).toEqual(proof);
      await expect(
        recovered.hydratePreparedPrimaryOpen({
          ...server,
          startedAt: instant('2026-12-28T13:00:01Z'),
          serverNow: instant('2026-12-28T13:00:02Z'),
        }),
      ).rejects.toThrow(/identity conflict/);
      await expect(commit(recovered, expenseFixture())).rejects.toThrow(/not active/);
      await expect(recovered.readPreparedLocalStockBaseline(intent)).rejects.toThrow(
        /inventory sync required/i,
      );
      const itemId = parseEntityId<InventoryItemId>('77777777-7777-4777-8777-777777777777'),
        movementId = parseEntityId<InventoryMovementId>('88888888-8888-4888-8888-888888888888');
      const movement = {
        id: movementId,
        shopId,
        businessDayId: null,
        itemId,
        movementType: 'ADMIN_ADJUSTMENT' as const,
        quantityDeltaMicros: stockQuantityMicros(1000000),
        reservedDeltaMicros: stockQuantityMicros(0),
        idempotencyKey: 'stock-baseline-fixture',
        workerId,
        orderId: null,
        createdAt: instant('2026-12-27T13:00:00Z'),
        compensatesMovementId: null,
      };
      await recovered.transaction(async (tx) => {
        await tx.inventory.putItem({
          id: itemId,
          shopId,
          name: 'Beef',
          unitLabel: 'g',
          trackingMode: 'RECIPE_TRACKED',
          active: true,
        });
        await tx.inventory.upsertCanonicalMovement(movement);
        await tx.inventory.putWeightedUnitCostRevision(shopId, itemId, 0, null);
        await tx.inventory.setInventorySyncCursor(shopId, '1', at);
      });
      const baseline = await recovered.readPreparedLocalStockBaseline(intent);
      expect(baseline).toMatchObject({
        watermark: '1',
        movementCount: 1,
        itemCount: 1,
        digest: '8a3e3e93d3d30beb01878c8f7568ad8a33f1368900981f9219c1b4134103892e',
      });
      await recovered.transaction((tx) => tx.inventory.upsertCanonicalMovement(movement));
      expect(await recovered.readPreparedLocalStockBaseline(intent)).toEqual(baseline);
      await recovered.transaction(async (tx) => {
        await tx.inventory.upsertCanonicalMovement({
          ...movement,
          id: parseEntityId<InventoryMovementId>(randomUUID()),
          quantityDeltaMicros: stockQuantityMicros(-500000),
          idempotencyKey: 'stock-baseline-change',
        });
        await tx.inventory.setInventorySyncCursor(shopId, '2', at);
      });
      const changed = await recovered.readPreparedLocalStockBaseline(intent);
      expect(changed).toMatchObject({ watermark: '2', movementCount: 2, itemCount: 1 });
      expect(changed.digest).not.toBe(baseline.digest);
      expect(changed.proofId).not.toBe(baseline.proofId);
      expect(
        (await recovered.transaction((tx) => tx.inventory.getBalance(itemId))).onHandMicros,
      ).toBe(500000);
      const attendanceRequest = await recovered.prepareInitialAttendanceRequest(intent, changed);
      expect(attendanceRequest.stockProofId).toBe(changed.proofId);
      expect(await recovered.prepareInitialAttendanceRequest(intent, baseline)).toEqual(
        attendanceRequest,
      );
      const canonical = {
        ...attendanceRequest,
        state: 'ATTENDANCE_PREPARED' as const,
        reservationOnly:false,
        shopId,
        businessDayId,
        workerId,
        workerSessionId: parseEntityId<WorkerSessionId>(randomUUID()),
        startedAt: at,
        requiresPreviousDayClose: false,
      };
      const fail = new DatabaseSync(file);
      fail.exec(
        "CREATE TRIGGER fixture_fail_attendance BEFORE INSERT ON operations_writer_initial_attendance BEGIN SELECT RAISE(ABORT,'simulated attendance rollback'); END;",
      );
      await expect(recovered.hydratePreparedInitialAttendance(intent, canonical)).rejects.toThrow(
        /simulated attendance rollback/,
      );
      expect(
        await recovered.transaction((tx) => tx.workerSessions.listByBusinessDay(businessDayId)),
      ).toHaveLength(0);
      expect(
        fail.prepare('SELECT count(*) AS n FROM operations_writer_initial_attendance_scope').get()
          ?.n,
      ).toBe(0);
      fail.exec('DROP TRIGGER fixture_fail_attendance');
      fail.close();
      const attendance = await recovered.hydratePreparedInitialAttendance(intent, canonical);
      expect(await recovered.hydratePreparedInitialAttendance(intent, canonical)).toEqual(
        attendance,
      );
      expect(
        (await recovered.transaction((tx) => tx.workerSessions.listByBusinessDay(businessDayId)))[0]
          ?.id,
      ).toBe(canonical.workerSessionId);
      await expect(
        recovered.markInitialAttendanceRequestStale(intent, attendanceRequest),
      ).rejects.toThrow(/stale attendance response/);
      const anchor = {
        businessDayId,
        startedAt: at,
        serverNow: at,
        bootIdentity: 'trusted-windows-boot-A',
        sentMonotonicMs: 1000,
        receivedMonotonicMs: 2000,
      };
      await recovered.persistPrimaryClockAnchor(intent, anchor);
      await recovered.persistPrimaryClockAnchor(intent, anchor);
      expect(await recovered.readPrimaryClockAnchor(intent, anchor.bootIdentity)).toEqual(anchor);
      expect(await recovered.readPrimaryClockAnchor(intent, 'trusted-windows-boot-B')).toBeNull();
      await expect(
        recovered.persistPrimaryClockAnchor(intent, { ...anchor, receivedMonotonicMs: 1500 }),
      ).rejects.toThrow(/Stale monotonic anchor/);
      await expect(
        recovered.persistPrimaryClockAnchor(intent, { ...anchor, sentMonotonicMs: 1500 }),
      ).rejects.toThrow(/Clock anchor identity conflict/);
      await expect(commit(recovered, expenseFixture())).rejects.toThrow(/not active/);
      // Actual per-day close import, lost response/reboot, and next opening.
      // Each iteration keeps original immutable attendance, stock and journal.
      const { SqliteOrderDraftStore } = await import('./SqliteOrderDraftStore');
      const historyDrafts = new SqliteOrderDraftStore(file);
      await historyDrafts.initialize();
      await historyDrafts.close();
      let currentScope = server,
        currentIntent = intent;
      for (let dayIndex = 0; dayIndex < 3; dayIndex++) {
        const sealId = randomUUID(),
          localFenceId = randomUUID();
        await recovered.preparePrimaryClose(currentScope, sealId);
        const sealed = await recovered.fencePrimaryWriterForRemoteClose(
          currentScope,
          sealId,
          localFenceId,
        );
        const endedAt = instant(new Date(Date.parse(currentScope.startedAt) + 60 * 60 * 1000));
        const dailySessions = await recovered.transaction((tx) =>
          tx.workerSessions.listByBusinessDay(currentScope.businessDayId),
        );
        const outcome = {
          ...currentScope,
          state: 'CLOSED' as const,
          sealId,
          localFenceId,
          highwater: sealed.highwater,
          journalDigest: sealed.journalDigest,
          endedAt,
          endedByWorkerId: workerId,
          lastAllocatedDisplayOrderNo: 0,
          reconciliation: {
            id: parseEntityId<import('@tux/domain').ReconciliationId>(randomUUID()),
            shopId,
            businessDayId: currentScope.businessDayId,
            createdByWorkerId: workerId,
            createdAt: endedAt,
            lines: [
              {
                paymentMethod: {
                  id: parseEntityId<PaymentMethodId>('77777777-7777-4777-8777-777777777777'),
                  label: 'Cash',
                  logicType: 'CASH' as const,
                },
                expectedMinor: moneyMinor(dayIndex===2?-2500:0),
                actualMinor: moneyMinor(0),
                differenceMinor: moneyMinor(dayIndex===2?2500:0),
                varianceReason: dayIndex===2?'Fixture reported cash difference':null,
              },
            ],
          },
          sessions: dailySessions.map((session) => ({
            ...session,
            endedAt: session.endedAt ?? endedAt,
          })),
        };
        await expect(
          recovered.importCanonicalManagedClose(currentScope, {
            ...outcome,
            journalDigest: 'b'.repeat(64),
          }),
        ).rejects.toThrow(/sealed journal/);
        expect(
          await recovered.transaction((tx) => tx.businessDays.getOpenForShop(shopId)),
        ).not.toBeNull();
        const fault = new DatabaseSync(file);
        fault.exec(
          "CREATE TRIGGER fixture_fail_close_ack BEFORE INSERT ON operations_writer_canonical_close_acks BEGIN SELECT RAISE(ABORT,'simulated close ACK crash'); END;",
        );
        await expect(recovered.importCanonicalManagedClose(currentScope, outcome)).rejects.toThrow(
          /simulated close ACK crash/,
        );
        expect(
          await recovered.transaction((tx) => tx.businessDays.getOpenForShop(shopId)),
        ).not.toBeNull();
        fault.exec('DROP TRIGGER fixture_fail_close_ack');
        fault.close();
        expect(await recovered.importCanonicalManagedClose(currentScope, outcome)).toEqual(outcome);
        const restarted = new SqliteOperationsDatabase(file);
        await restarted.initialize();
        try {
          expect(await restarted.importCanonicalManagedClose(currentScope, outcome)).toEqual(
            outcome,
          );
          expect(
            await restarted.transaction((tx) => tx.businessDays.getOpenForShop(shopId)),
          ).toBeNull();
          await expect(restarted.prepareLocalPrimaryOpen(currentIntent)).rejects.toThrow(
            /identity cannot be reused/,
          );
        } finally {
          await restarted.close();
        }
        if (dayIndex === 2) break;
        currentIntent = { ...currentIntent, activationId: randomUUID(), hydrationId: randomUUID() };
        const startedAt = instant(
          new Date(Date.parse(currentScope.startedAt) + 24 * 60 * 60 * 1000),
        );
        currentScope = {
          ...currentScope,
          businessDayId: parseEntityId<BusinessDayId>(randomUUID()),
          writerEpoch: currentScope.writerEpoch + 1,
          activationId: currentIntent.activationId,
          startedAt,
          serverNow: startedAt,
        };
        expect(await recovered.prepareLocalPrimaryOpen(currentIntent)).toEqual(currentIntent);
        await recovered.hydratePreparedPrimaryOpen(currentScope);
        const stockProof = await recovered.readPreparedLocalStockBaseline(currentIntent);
        const req = await recovered.prepareInitialAttendanceRequest(currentIntent, stockProof);
        const reservation=await recovered.hydratePreparedInitialAttendance(currentIntent, {
          ...req,
          state: 'ATTENDANCE_PREPARED',
          reservationOnly:true,
          shopId,
          businessDayId: currentScope.businessDayId,
          workerId,
          workerSessionId: parseEntityId<WorkerSessionId>(randomUUID()),
          startedAt,
          requiresPreviousDayClose: false,
        });
        expect(
          await recovered.transaction((tx) =>
            tx.workerSessions.listByBusinessDay(currentScope.businessDayId),
          ),
        ).toHaveLength(0);
        if(dayIndex===1){
          const activationIntent={shopId:currentScope.shopId,businessDayId:currentScope.businessDayId,writerDeviceId:currentScope.writerDeviceId,writerEpoch:currentScope.writerEpoch,activationId:currentScope.activationId,attemptId:randomUUID(),workerId,workerSessionId:reservation.workerSessionId,hydrationId:currentIntent.hydrationId,genesisDigest:primaryJournalGenesis(currentScope),stockProofId:stockProof.proofId,configurationVersion:req.configurationVersion,attendanceDigest:reservation.digest};
          expect(await recovered.prepareLocalPrimaryActivationIntent(currentScope,activationIntent)).toEqual(activationIntent);
          const preflight={...activationIntent,state:'PREFLIGHT_VERIFIED_NOT_ACTIVE' as const,proofDigest:'f'.repeat(64)};
          await recovered.persistPreparedActivationProof(currentScope,preflight);
          expect(await recovered.persistPreparedActivationProof(currentScope,preflight)).toEqual(preflight);
          await expect(recovered.persistPreparedActivationProof(currentScope,{...preflight,proofDigest:'a'.repeat(64)})).rejects.toThrow(/identity conflict/);
          const activation={...currentScope,state:'SERVER_ACTIVATED' as const,attemptId:preflight.attemptId,proofDigest:preflight.proofDigest,workerId,workerSessionId:reservation.workerSessionId,startedAt:instant(new Date(Date.parse(startedAt)+30000)),configurationVersion:req.configurationVersion,stockProofId:stockProof.proofId};
          const fault=new DatabaseSync(file);fault.exec("CREATE TRIGGER fixture_fail_activation BEFORE INSERT ON operations_writer_activation_acks BEGIN SELECT RAISE(ABORT,'simulated activation ACK crash'); END;");
          await expect(recovered.importCanonicalPrimaryActivation(currentScope,activation)).rejects.toThrow(/simulated activation ACK crash/);
          expect(await recovered.transaction(tx=>tx.workerSessions.listByBusinessDay(currentScope.businessDayId))).toHaveLength(0);fault.exec('DROP TRIGGER fixture_fail_activation');fault.close();
          const restarted=new SqliteOperationsDatabase(file);await restarted.initialize();try{expect(await restarted.importCanonicalPrimaryActivation(currentScope,activation)).toEqual(activation);expect(await restarted.importCanonicalPrimaryActivation(currentScope,activation)).toEqual(activation);expect(await restarted.transaction(tx=>tx.workerSessions.listByBusinessDay(currentScope.businessDayId))).toMatchObject([{id:reservation.workerSessionId,startedAt:activation.startedAt,endedAt:null}]);}finally{await restarted.close()}
          const f=expenseFixture(),expense={...f.expense,businessDayId:currentScope.businessDayId,createdAt:activation.startedAt},event={...f.event,businessDayId:currentScope.businessDayId,createdAt:activation.startedAt,payload:{eventType:'EXPENSE_CREATED',version:1,expense} as unknown as JsonValue};
          await recovered.executePrimaryCommand({...f.command,...currentScope},async tx=>{await tx.expenses.put(expense);await tx.outbox.append(event);return {expenseId:expense.id}});
          await recovered.transaction(tx=>tx.outbox.markDelivered(event.id,activation.startedAt));
        }
      }
      const history = new DatabaseSync(file);
      for (const table of [
        'operations_writer_open_intents',
        'operations_writer_open_hydrations',
        'operations_writer_initial_attendance',
        'operations_writer_canonical_close_acks',
        'operations_writer_state',
        'reconciliations',
      ])
        expect(history.prepare('SELECT count(*) AS n FROM ' + table).get()?.n).toBe(3);
      expect(history.prepare('SELECT count(*) AS n FROM worker_sessions').get()?.n).toBe(2);
      expect(history.prepare('SELECT count(*) AS n FROM operations_writer_activation_acks').get()?.n).toBe(1);
      history.close();
    } finally {
      await recovered.close();
    }
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('keeps prior-day economic receipt and denies UUID reuse after canonical close and new epoch', async () => {
  await withDb(async (db, file) => {
    const f = expenseFixture(),
      receipt = await commit(db, f);
    await db.transaction((tx) => tx.outbox.markDelivered(f.event.id, at));
    const { SqliteOrderDraftStore } = await import('./SqliteOrderDraftStore');
    const drafts = new SqliteOrderDraftStore(file);
    await drafts.initialize();
    await drafts.close();
    const sealId = randomUUID(),
      localFenceId = randomUUID();
    await db.preparePrimaryClose(authority, sealId);
    const proof = await db.fencePrimaryWriterForRemoteClose(authority, sealId, localFenceId);
    const end = instant('2026-12-28T15:00:00Z');
    await db.importCanonicalManagedClose(authority, {
      ...authority,
      state: 'CLOSED',
      sealId,
      localFenceId,
      highwater: proof.highwater,
      journalDigest: proof.journalDigest,
      endedAt: end,
      endedByWorkerId: workerId,
      lastAllocatedDisplayOrderNo: 0,
      reconciliation: {
        id: parseEntityId<import('@tux/domain').ReconciliationId>(randomUUID()),
        shopId,
        businessDayId,
        createdByWorkerId: workerId,
        createdAt: end,
        lines: [
          {
            paymentMethod: {
              id: parseEntityId<PaymentMethodId>(randomUUID()),
              label: 'Cash',
              logicType: 'CASH',
            },
            expectedMinor: moneyMinor(-2500),
            actualMinor: moneyMinor(0),
            differenceMinor: moneyMinor(2500),
            varianceReason: 'Fixture',
          },
        ],
      },
      sessions: [],
    });
    const next = {
      ...authority,
      businessDayId: parseEntityId<BusinessDayId>(randomUUID()),
      writerEpoch: authority.writerEpoch + 1,
      activationId: randomUUID(),
    };
    await db.transaction((tx) =>
      tx.businessDays.put(
        createOpenBusinessDay({
          id: next.businessDayId,
          shopId,
          startedAt: instant('2026-12-29T13:00:00Z'),
          startedByWorkerId: workerId,
        }),
      ),
    );
    await db.persistVerifiedWriterEpoch(next);
    await expect(
      db.executePrimaryCommand({ ...f.command, ...next }, async () => null),
    ).rejects.toThrow(/prior day command identity/);
    expect(await db.readPrimaryJournalEnvelope(f.event.id)).toMatchObject({
      eventId: f.event.id,
      businessDayId,
      writerSequence: receipt.receipts[0]!.writerSequence,
    });
    expect(await db.transaction((tx) => tx.expenses.listByBusinessDay(businessDayId))).toHaveLength(
      1,
    );
    expect(
      await db.transaction((tx) => tx.expenses.listByBusinessDay(next.businessDayId)),
    ).toHaveLength(0);
  });
});
