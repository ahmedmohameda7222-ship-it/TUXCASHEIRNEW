import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  instant,
  parseEntityId,
  type OrderId,
  type OutboxEvent,
  type OutboxEventId,
  type ShopId,
} from '@tux/domain';
import {
  SqliteOperationsDatabase,
  SqliteWhatsAppStore,
  applySqliteMigrations,
  SQLITE_MIGRATIONS,
} from '@tux/persistence/sqlite';
import { expect, it } from 'vitest';
import { OutboxSyncService } from './outboxSync';

const shopId = parseEntityId<ShopId>('91000000-0000-4000-8000-000000000001');
const orderId = parseEntityId<OrderId>('91000000-0000-4000-8000-000000000002');
const now = instant('2026-10-10T09:00:00.000Z');
function event(revision: number): OutboxEvent {
  return {
    id: parseEntityId<OutboxEventId>('92000000-0000-4000-8000-00000000000' + (revision + 1)),
    shopId,
    businessDayId: null,
    aggregateType: 'ORDER',
    aggregateId: orderId,
    aggregateRevision: revision,
    eventType: revision === 0 ? 'ORDER_PLACED' : 'ORDER_MARKED_DONE',
    idempotencyKey: orderId + ':' + revision,
    payloadVersion: 1,
    payload: {},
    createdAt: instant('2026-10-10T08:00:0' + revision + '.000Z'),
    attemptCount: 0,
    nextAttemptAt: null,
    lastError: null,
    deliveredAt: null,
  };
}
async function fixture(work: (db: SqliteOperationsDatabase, file: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), 'tux-adversarial-'));
  const file = join(dir, 'ops.sqlite');
  const db = new SqliteOperationsDatabase(file);
  try {
    await db.initialize();
    await db.transaction((tx) => tx.shops.put({ id: shopId, name: 'Isolated test', active: true }));
    await work(db, file);
  } finally {
    await db.close();
    await rm(dir, { recursive: true, force: true });
  }
}
it('recovers previously confirmed placement without changing immutable timestamp or envelope', async () => {
  await fixture(async (db, file) => {
    const origin = event(0),
      dependent = event(1);
    await db.transaction(async (tx) => {
      await tx.outbox.append(origin);
      await tx.outbox.markDelivered(origin.id, now);
      await tx.outbox.append(dependent);
    });
    expect(await db.transaction((tx) => tx.outbox.recoverMissingOrderPlacement(orderId))).toBe(
      'RECOVERED',
    );
    expect(await db.transaction((tx) => tx.outbox.listPending(now, 50, shopId))).toEqual([
      origin,
      dependent,
    ]);
    const raw = new DatabaseSync(file, { readOnly: true });
    try {
      expect(
        raw
          .prepare('SELECT created_at, recovery_before_rowid FROM outbox_events WHERE id=?')
          .get(origin.id),
      ).toEqual({ created_at: origin.createdAt, recovery_before_rowid: null });
    } finally {
      raw.close();
    }
  });
});
it('re-schedules a prerequisite behind a dependent without mutating its clock or revision', async () => {
  await fixture(async (db, file) => {
    const origin = event(0),
      dependent = event(1);
    await db.transaction(async (tx) => {
      await tx.outbox.append(dependent);
      await tx.outbox.append(origin);
      await tx.outbox.markDelivered(origin.id, now);
    });
    expect(await db.transaction((tx) => tx.outbox.recoverMissingOrderPlacement(orderId))).toBe(
      'RECOVERED',
    );
    expect(await db.transaction((tx) => tx.outbox.listPending(now, 50, shopId))).toEqual([
      origin,
      dependent,
    ]);
    const raw = new DatabaseSync(file, { readOnly: true });
    try {
      expect(
        raw
          .prepare('SELECT created_at, recovery_before_rowid FROM outbox_events WHERE id=?')
          .get(origin.id),
      ).toEqual({ created_at: origin.createdAt, recovery_before_rowid: 1 });
    } finally {
      raw.close();
    }
  });
});
it('queues concurrent local and sync SQLite transactions and isolates rollback', async () => {
  await fixture(async (db) => {
    const origin = event(0),
      dependent = event(1);
    let release!: () => void;
    let entered!: () => void;
    const wait = new Promise<void>((r) => {
      release = r;
    });
    const started = new Promise<void>((r) => {
      entered = r;
    });
    const first = db.transaction(async (tx) => {
      await tx.outbox.append(origin);
      entered();
      await wait;
      throw new Error('injected failure before local commit');
    });
    // Observe both outcomes immediately, avoiding unhandled promise rejection.
    const firstOutcome = first.catch((e) => e as Error);
    await started;
    const next = db.transaction((tx) => tx.outbox.append(dependent));
    const nextOutcome = next.then(
      () => null,
      (e) => e as Error,
    );
    release();
    expect((await firstOutcome).message).toContain('injected failure');
    expect(await nextOutcome).toBeNull();
    expect(await db.transaction((tx) => tx.outbox.listPending(now, 50, shopId))).toEqual([
      dependent,
    ]);
  });
});
it('retries the identical idempotency key after simulated remote commit and lost response across process reopen', async () => {
  await fixture(async (db, file) => {
    const origin = event(0),
      dependent = event(1);
    await db.transaction(async (tx) => {
      await tx.outbox.append(origin);
      await tx.outbox.append(dependent);
    });
    const remote = new Set<string>();
    const calls: string[] = [];
    let clock = now;
    let loseResponse = true;
    const transport = {
      async deliver(candidate: OutboxEvent) {
        calls.push(candidate.idempotencyKey);
        remote.add(candidate.idempotencyKey);
        if (loseResponse) {
          loseResponse = false;
          throw new Error('simulated lost response after remote commit');
        }
      },
    };
    expect(
      await new OutboxSyncService(db, transport, { now: () => clock }).syncOnce(),
    ).toMatchObject({ attempted: 1, delivered: 0, failed: 1 });
    const reopened = new SqliteOperationsDatabase(file);
    try {
      await reopened.initialize();
      expect(
        await new OutboxSyncService(reopened, transport, { now: () => clock }).syncOnce(),
      ).toMatchObject({ attempted: 0 });
      clock = instant('2026-10-10T09:00:02.000Z');
      expect(
        await new OutboxSyncService(reopened, transport, { now: () => clock }).syncOnce(),
      ).toMatchObject({ attempted: 2, delivered: 2, pendingCount: 0 });
      expect(calls).toEqual([
        origin.idempotencyKey,
        origin.idempotencyKey,
        dependent.idempotencyKey,
      ]);
      expect(remote.size).toBe(2);
    } finally {
      await reopened.close();
    }
  });
});

it('does not freeze or reject a separate SQLite store while sync owns the same file', async () => {
  await fixture(async (db, file) => {
    const cache = new SqliteWhatsAppStore(file);
    await cache.initialize();
    try {
      let release!: () => void;
      let entered!: () => void;
      const wait = new Promise<void>((r) => {
        release = r;
      });
      const started = new Promise<void>((r) => {
        entered = r;
      });
      const transaction = db.transaction(async (tx) => {
        await tx.outbox.append(event(0));
        entered();
        await wait;
      });
      await started;
      const draft = {
        shopId,
        conversationId: 'qa-conversation',
        text: 'Unsynced draft',
        updatedAt: now,
      };
      const save = cache.saveDraft(draft).then(
        () => null,
        (e) => e as Error,
      );
      release();
      await transaction;
      expect(await save).toBeNull();
      expect(await cache.getDraft(shopId, draft.conversationId)).toEqual(draft);
    } finally {
      await cache.close();
    }
  });
}, 15_000);

it('bounds recovery after a wall-clock rollback without bypassing a preceding retry', async () => {
  await fixture(async (db) => {
    const origin = event(0),
      dependent = event(1);
    await db.transaction(async (tx) => {
      await tx.outbox.append(origin);
      await tx.outbox.append(dependent);
    });
    let clock = instant('2026-10-11T09:00:00.000Z');
    let failures = true;
    const calls: string[] = [];
    const service = new OutboxSyncService(
      db,
      {
        async deliver(candidate) {
          calls.push(candidate.id);
          if (failures) throw new Error('network offline');
        },
      },
      { now: () => clock },
    );
    expect(await service.syncOnce()).toMatchObject({ attempted: 1, failed: 1 });
    clock = instant('2026-10-10T09:00:00.000Z');
    expect(await service.syncOnce()).toMatchObject({ attempted: 1, failed: 1 });
    failures = false;
    clock = instant('2026-10-10T09:00:01.000Z');
    expect(await service.syncOnce()).toMatchObject({ attempted: 0 });
    clock = instant('2026-10-10T09:00:04.000Z');
    expect(await service.syncOnce()).toMatchObject({ attempted: 2, delivered: 2 });
    expect(calls).toEqual([origin.id, origin.id, origin.id, dependent.id]);
  });
});

it('does not reattempt a terminal canonical conflict even if clock jumps backwards and forwards', async () => {
  await fixture(async (db) => {
    const origin = event(0);
    await db.transaction(async (tx) => {
      await tx.outbox.append(origin);
      await tx.outbox.recordFailure(
        origin.id,
        1,
        instant('2026-10-11T09:00:02.000Z'),
        'Canonical Business Day 123 remains OPEN. Review needed.',
      );
    });
    let clock = now;
    let calls = 0;
    const service = new OutboxSyncService(
      db,
      {
        async deliver() {
          calls++;
        },
      },
      { now: () => clock },
    );
    expect(await service.syncOnce()).toMatchObject({ attempted: 0, failed: 1 });
    clock = instant('2026-10-12T09:00:00.000Z');
    expect(await service.syncOnce()).toMatchObject({ attempted: 0, failed: 1 });
    expect(calls).toBe(0);
  });
});

it('serializes a second connection through a filesystem alias and rejects nested writes without poisoning the queue', async () => {
  await fixture(async (db, file) => {
    const alias = join(dirname(file), 'alias.sqlite');
    // Windows symlink creation may require privileges; lexical alias still exercises normalized paths.
    if (process.platform !== 'win32') await symlink(file, alias);
    const second = new SqliteOperationsDatabase(
      process.platform === 'win32' ? dirname(file) + '/./ops.sqlite' : alias,
    );
    await second.initialize();
    try {
      await expect(
        db.transaction(async (tx) => {
          await tx.outbox.append(event(0));
          await second.transaction((other) => other.outbox.append(event(1)));
        }),
      ).rejects.toThrow('must not re-enter another SQLite write');
      expect(await second.transaction((tx) => tx.outbox.listPending(now, 50, shopId))).toEqual([]);
      const pair = await Promise.all([
        db.transaction((tx) => tx.outbox.append(event(0))),
        second.transaction((tx) => tx.outbox.append(event(1))),
      ]);
      expect(pair).toEqual([undefined, undefined]);
      expect(await second.transaction((tx) => tx.outbox.listPending(now, 50, shopId))).toEqual([
        event(0),
        event(1),
      ]);
    } finally {
      await second.close();
    }
  });
});
it('gracefully closes after queued work and rejects new operations during close', async () => {
  await fixture(async (db, file) => {
    let release!: () => void;
    let entered!: () => void;
    const wait = new Promise<void>((r) => {
      release = r;
    });
    const started = new Promise<void>((r) => {
      entered = r;
    });
    const committed = db.transaction(async (tx) => {
      await tx.outbox.append(event(0));
      entered();
      await wait;
    });
    await started;
    const queued = db.transaction((tx) => tx.outbox.append(event(1)));
    const closing = db.close();
    await expect(db.transaction((tx) => tx.outbox.listPending(now, 50, shopId))).rejects.toThrow(
      'initialized',
    );
    release();
    await Promise.all([committed, queued, closing]);
    const reopened = new SqliteOperationsDatabase(file);
    try {
      await reopened.initialize();
      expect(await reopened.transaction((tx) => tx.outbox.listPending(now, 50, shopId))).toEqual([
        event(0),
        event(1),
      ]);
    } finally {
      await reopened.close();
    }
  });
});

it('repairs only proven legacy order-recovery metadata corruption during migration without changing envelopes', async () => {
  await fixture(async (db, file) => {
    const origin = event(0),
      dependent = event(1);
    await db.transaction(async (tx) => {
      await tx.outbox.append(dependent);
      await tx.outbox.append(origin);
    });
    const raw = new DatabaseSync(file);
    try {
      // Reconstruct the exact pre-fix bad statement's effect; no real records.
      raw.prepare('UPDATE outbox_events SET created_at=? WHERE id=?').run(1, origin.id);
      raw.exec('DELETE FROM local_schema_migrations WHERE version=21');
      const originalPayload = raw
        .prepare('SELECT payload_json FROM outbox_events WHERE id=?')
        .get(origin.id)?.payload_json;
      applySqliteMigrations(raw);
      expect(
        raw
          .prepare(
            'SELECT created_at,recovery_before_rowid,payload_json FROM outbox_events WHERE id=?',
          )
          .get(origin.id),
      ).toEqual({
        created_at: origin.createdAt,
        recovery_before_rowid: 1,
        payload_json: originalPayload,
      });
      // Re-running migrations leaves ordinary immutable facts unchanged.
      applySqliteMigrations(raw);
      expect(
        raw.prepare('SELECT created_at FROM outbox_events WHERE id=?').get(dependent.id),
      ).toEqual({ created_at: dependent.createdAt });
    } finally {
      raw.close();
    }
    expect(await db.transaction((tx) => tx.outbox.listPending(now, 50, shopId))).toEqual([
      origin,
      dependent,
    ]);
  });
});

it('retains the exact committed prefix when an independent SQLite writer is killed before and after commit', async () => {
  await fixture(async (db, file) => {
    await db.transaction((tx) => tx.outbox.append(event(0)));
    const child = `
      const {DatabaseSync}=require('node:sqlite');
      const [file,afterCommit,order]=process.argv.slice(1);
      const db=new DatabaseSync(file,{timeout:1000});
      db.exec('PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL; BEGIN IMMEDIATE;');
      const e=JSON.parse(order);
      db.prepare('INSERT INTO outbox_events(id,shop_id,business_day_id,aggregate_type,aggregate_id,event_type,idempotency_key,payload_version,payload_json,created_at,attempt_count,aggregate_revision) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(e.id,e.shopId,e.businessDayId,e.aggregateType,e.aggregateId,e.eventType,e.idempotencyKey,e.payloadVersion,order,e.createdAt,0,e.aggregateRevision);
      if(afterCommit==='true')db.exec('COMMIT');
      require('node:fs').writeSync(1,'killing after commit='+afterCommit);
      process.kill(process.pid,'SIGKILL');
    `;
    const before = spawnSync(
      process.execPath,
      ['-e', child, file, 'false', JSON.stringify(event(1))],
      { encoding: 'utf8', timeout: 5000 },
    );
    expect(before.stdout).toContain('killing after commit=false');
    expect(
      before.signal === 'SIGKILL' || (process.platform === 'win32' && before.status !== 0),
    ).toBe(true);
    expect(await db.transaction((tx) => tx.outbox.listPending(now, 50, shopId))).toEqual([
      event(0),
    ]);
    const after = spawnSync(
      process.execPath,
      ['-e', child, file, 'true', JSON.stringify(event(1))],
      { encoding: 'utf8', timeout: 5000 },
    );
    expect(after.stdout).toContain('killing after commit=true');
    expect(after.signal === 'SIGKILL' || (process.platform === 'win32' && after.status !== 0)).toBe(
      true,
    );
    await db.close();
    const reopened = new SqliteOperationsDatabase(file);
    try {
      await reopened.initialize();
      expect(await reopened.transaction((tx) => tx.outbox.listPending(now, 50, shopId))).toEqual([
        event(0),
        event(1),
      ]);
    } finally {
      await reopened.close();
    }
  });
});

it('does not partially commit an outbox write on actual SQLite FULL and can recover once space returns', async () => {
  await fixture(async (db, file) => {
    await db.transaction((tx) => tx.outbox.append(event(0)));
    const raw = new DatabaseSync(file);
    try {
      const currentPages = raw.prepare('PRAGMA page_count').get()?.page_count;
      expect(typeof currentPages).toBe('number');
      raw.exec('PRAGMA max_page_count=' + currentPages);
      raw.exec('BEGIN IMMEDIATE');
      const e = event(1);
      const insert = raw.prepare(
        'INSERT INTO outbox_events(id,shop_id,business_day_id,aggregate_type,aggregate_id,event_type,idempotency_key,payload_version,payload_json,created_at,attempt_count,aggregate_revision) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
      );
      expect(() =>
        insert.run(
          e.id,
          e.shopId,
          e.businessDayId,
          e.aggregateType,
          e.aggregateId,
          e.eventType,
          e.idempotencyKey,
          e.payloadVersion,
          JSON.stringify({ ...e, payload: { fill: 'x'.repeat(1_000_000) } }),
          e.createdAt,
          0,
          e.aggregateRevision,
        ),
      ).toThrow(/database or disk is full/i);
      if (raw.isTransaction) raw.exec('ROLLBACK');
      expect(raw.prepare('SELECT COUNT(*) AS n FROM outbox_events').get()?.n).toBe(1);
      raw.exec('PRAGMA max_page_count=1000000');
    } finally {
      raw.close();
    }
    await db.transaction((tx) => tx.outbox.append(event(1)));
    expect(await db.transaction((tx) => tx.outbox.listPending(now, 50, shopId))).toEqual([
      event(0),
      event(1),
    ]);
  });
});

it('rolls back interrupted local schema migration and completes it once on clean restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tux-migration-crash-'));
  const file = join(dir, 'ops.sqlite');
  const raw = new DatabaseSync(file);
  try {
    raw.exec(
      'CREATE TABLE local_schema_migrations(version INTEGER PRIMARY KEY,name TEXT NOT NULL,applied_at TEXT NOT NULL)',
    );
    for (const migration of SQLITE_MIGRATIONS.filter((m) => m.version < 20)) {
      raw.exec(migration.sql);
      raw
        .prepare('INSERT INTO local_schema_migrations VALUES(?,?,?)')
        .run(migration.version, migration.name, now);
    }
    raw
      .prepare('INSERT INTO shops VALUES(?,?,?,?)')
      .run(shopId, 'Fixture', 1, JSON.stringify({ id: shopId, name: 'Fixture', active: true }));
    raw.close();
    const child = `const db=new (require('node:sqlite').DatabaseSync)(process.argv[1]);
      db.exec('PRAGMA synchronous=FULL; BEGIN IMMEDIATE; ALTER TABLE canonical_day_verifications ADD COLUMN purchase_total_minor INTEGER;');
      require('node:fs').writeSync(1,'first alter uncommitted');
      process.kill(process.pid,'SIGKILL');`;
    const killed = spawnSync(process.execPath, ['-e', child, file], {
      encoding: 'utf8',
      timeout: 5000,
    });
    expect(killed.stdout).toContain('first alter uncommitted');
    expect(
      killed.signal === 'SIGKILL' || (process.platform === 'win32' && killed.status !== 0),
    ).toBe(true);
    const reopened = new SqliteOperationsDatabase(file);
    try {
      await reopened.initialize();
      expect(await reopened.transaction((tx) => tx.shops.getById(shopId))).toMatchObject({
        name: 'Fixture',
      });
      const check = new DatabaseSync(file, { readOnly: true });
      try {
        expect(
          check
            .prepare('SELECT version FROM local_schema_migrations ORDER BY version')
            .all()
            .map((row) => row.version),
        ).toEqual(SQLITE_MIGRATIONS.map((m) => m.version));
        expect(
          check
            .prepare('PRAGMA table_info(canonical_day_verifications)')
            .all()
            .map((row) => row.name),
        ).toEqual([
          'business_day_id',
          'fingerprint',
          'purchase_total_minor',
          'purchase_cash_minor',
        ]);
        expect(check.prepare('PRAGMA quick_check').get()?.quick_check).toBe('ok');
      } finally {
        check.close();
      }
    } finally {
      await reopened.close();
    }
  } finally {
    try {
      raw.close();
    } catch {
      /* The first phase already closed this fixture connection. */
    }
    await rm(dir, { recursive: true, force: true });
  }
});

it('retains ambiguous numeric corruption and malformed payload bytes as sticky protected conflicts', async () => {
  await fixture(async (db, file) => {
    const origin = event(0),
      dependent = event(1);
    await db.transaction(async (tx) => {
      await tx.outbox.append(dependent);
      await tx.outbox.append(origin);
    });
    const raw = new DatabaseSync(file);
    try {
      raw
        .prepare('UPDATE outbox_events SET created_at=?,payload_json=? WHERE id=?')
        .run(1, '{malformed', origin.id);
      raw.exec('DELETE FROM local_schema_migrations WHERE version=21');
      applySqliteMigrations(raw);
      expect(
        raw
          .prepare(
            'SELECT created_at,payload_json,quarantined_at,last_error,delivered_at FROM outbox_events WHERE id=?',
          )
          .get(origin.id),
      ).toMatchObject({
        created_at: '1.0',
        payload_json: '{malformed',
        quarantined_at: expect.any(String),
        last_error: expect.stringContaining('Local outbox recovery evidence conflict.'),
        delivered_at: null,
      });
    } finally {
      raw.close();
    }
    let calls = 0;
    expect(
      await new OutboxSyncService(
        db,
        {
          async deliver() {
            calls++;
          },
        },
        { now: () => now },
      ).syncOnce(),
    ).toMatchObject({ attempted: 0, failed: 1, pendingCount: 1, quarantinedCount: 1 });
    expect(calls).toBe(0);
  });
});
