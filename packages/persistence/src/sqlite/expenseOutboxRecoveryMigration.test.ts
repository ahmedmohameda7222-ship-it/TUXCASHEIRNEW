import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { SQLITE_MIGRATIONS } from './migrations';
const localFailure = 'Local outbox event does not satisfy the supported Operations sync contract.';
describe('SQLite expense revision compatibility migration', () => {
  it('repairs proven missing revisions and releases only local-contract quarantine, not backend failures or corrupt identity', () => {
    const db = new DatabaseSync(':memory:');
    try {
      const migration = SQLITE_MIGRATIONS.find(
        (m) => m.name === 'recover_expense_outbox_revision',
      )!;
      for (const earlier of SQLITE_MIGRATIONS.filter((m) => m.version < migration.version))
        db.exec(earlier.sql);
      db.exec("INSERT INTO shops(id,name,active,payload_json) VALUES('shop','Fixture',1,'{}')");
      db.exec(
        "INSERT INTO workers(id,shop_id,display_name,pin_hash,active,payload_json) VALUES('worker','shop','Fixture','hash',1,'{}')",
      );
      db.exec(
        "INSERT INTO business_days(id,shop_id,status,started_at,started_by_worker_id,last_allocated_display_order_no,payload_json) VALUES('day','shop','OPEN','2026-12-26T10:00:00Z','worker',0,'{}')",
      );
      const add = (
        id: string,
        eventType: string,
        rev: number,
        reason: string,
        expenseId = id,
        aggregateRevision: number | null = null,
      ) => {
        const event = {
          eventType,
          aggregateType: 'EXPENSE',
          aggregateId: id,
          aggregateRevision,
          lastError: reason,
          nextAttemptAt: '2026-12-27T00:00:00Z',
          payload: {
            eventType,
            expense: {
              id: expenseId,
              shopId: 'shop',
              businessDayId: 'day',
              lifecycle: { revision: rev },
            },
          },
        };
        db.prepare(
          `INSERT INTO outbox_events(id,shop_id,business_day_id,aggregate_type,aggregate_id,event_type,idempotency_key,payload_version,payload_json,created_at,attempt_count,next_attempt_at,last_error,delivered_at,quarantined_at,permanent_failure_reason,aggregate_revision) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        ).run(
          id,
          'shop',
          'day',
          'EXPENSE',
          id,
          eventType,
          id,
          1,
          JSON.stringify(event),
          '2026-12-26T10:00:00Z',
          2,
          '2026-12-27T00:00:00Z',
          reason,
          null,
          '2026-12-26T11:00:00Z',
          reason,
          aggregateRevision,
        );
      };
      add('recover', 'EXPENSE_CREATED', 0, localFailure);
      add('backend', 'EXPENSE_EDITED', 2, 'Remote rejection');
      add('corrupt', 'EXPENSE_CREATED', 0, localFailure, 'wrong-id');
      add('already', 'EXPENSE_EDITED', 1, localFailure, 'already', 1);
      db.exec(migration.sql);
      const row = (id: string) => db.prepare('SELECT * FROM outbox_events WHERE id=?').get(id)!;
      expect(row('recover')).toMatchObject({
        aggregate_revision: 0,
        quarantined_at: null,
        permanent_failure_reason: null,
        last_error: null,
        next_attempt_at: null,
        attempt_count: 2,
      });
      expect(JSON.parse(String(row('recover').payload_json))).toMatchObject({
        aggregateRevision: 0,
        lastError: null,
        nextAttemptAt: null,
      });
      expect(row('backend')).toMatchObject({
        aggregate_revision: 2,
        permanent_failure_reason: 'Remote rejection',
      });
      expect(row('corrupt')).toMatchObject({
        aggregate_revision: null,
        permanent_failure_reason: localFailure,
      });
      expect(row('already')).toMatchObject({
        aggregate_revision: 1,
        permanent_failure_reason: localFailure,
      });
    } finally {
      db.close();
    }
  });
});
