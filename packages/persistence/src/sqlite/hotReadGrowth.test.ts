import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { parseEntityId, type ShopId } from '@tux/domain';
import { SqliteOperationsDatabase } from './SqliteOperationsDatabase';

describe('historical SQLite read performance', () => {
  it('retains scoped and global delivery facts without scanning delivered history for the scoped counters', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tux-hot-read-'));
    const path = join(dir, 'operations.sqlite');
    const operations = new SqliteOperationsDatabase(path);
    try {
      await operations.initialize();
      const raw = new DatabaseSync(path);
      const a = parseEntityId<ShopId>('11111111-1111-4111-8111-111111111111');
      const b = parseEntityId<ShopId>('22222222-2222-4222-8222-222222222222');
      const shop = raw.prepare('INSERT INTO shops VALUES(?,?,1,?)');
      shop.run(a, 'A', '{}');
      shop.run(b, 'B', '{}');
      const event = raw.prepare(`INSERT INTO outbox_events(
        id,shop_id,aggregate_type,aggregate_id,event_type,idempotency_key,payload_version,
        payload_json,created_at,delivered_at,quarantined_at,next_attempt_at,last_error)
        VALUES(?,?,'ORDER',?,'ORDER_PLACED',?,1,'{}',?,?,?,?,?)`);
      raw.exec('BEGIN');
      for (let i = 0; i < 2000; i++) {
        const id = 'history-' + i;
        event.run(id, a, id, id, '2026-01-01', '2026-01-02', null, null, null);
      }
      event.run('future', a, 'future', 'future', '2026-01-03', null, null, '2026-01-05', 'Retry');
      event.run('pending', a, 'pending', 'pending', '2026-01-04', null, null, null, null);
      event.run(
        'quarantine',
        a,
        'quarantine',
        'quarantine',
        '2026-01-05',
        null,
        '2026-01-06',
        null,
        'Permanent',
      );
      event.run(
        'b-delivered',
        b,
        'b-delivered',
        'b-delivered',
        '2026-01-06',
        '2026-01-07',
        null,
        null,
        null,
      );
      event.run(
        'b-pending',
        b,
        'b-pending',
        'b-pending',
        '2026-01-07',
        null,
        null,
        '2026-01-08',
        'Later',
      );
      raw.exec('COMMIT; ANALYZE;');
      expect(raw.prepare('SELECT COUNT(*) AS n FROM outbox_events').get()?.n).toBe(2005);
      const plan = raw
        .prepare(
          `EXPLAIN QUERY PLAN SELECT COUNT(*) FROM outbox_events
        WHERE delivered_at IS NULL AND quarantined_at IS NULL AND shop_id=?`,
        )
        .all(a);
      expect(plan.map((row) => row.detail).join(' ')).toContain('idx_outbox_status_pending');
      const balancePlan = raw
        .prepare(
          `EXPLAIN QUERY PLAN SELECT SUM(quantity_delta_micros),SUM(reserved_delta_micros)
        FROM inventory_movements WHERE item_id=?`,
        )
        .all('item');
      expect(balancePlan.map((row) => row.detail).join(' ')).toContain(
        'idx_inventory_balance_cover',
      );
      raw.close();
      expect(await operations.transaction((tx) => tx.outbox.getDeliveryStatus(a))).toEqual({
        pendingCount: 2,
        quarantinedCount: 1,
        nextAttemptAt: '2026-01-05',
        lastSuccessfulDeliveryAt: '2026-01-02',
        lastError: 'Permanent Event: ORDER_PLACED quarantine; Business Day: none.',
      });
      expect(await operations.transaction((tx) => tx.outbox.getDeliveryStatus())).toEqual({
        pendingCount: 3,
        quarantinedCount: 1,
        nextAttemptAt: '2026-01-05',
        lastSuccessfulDeliveryAt: '2026-01-07',
        lastError: 'Later',
      });
    } finally {
      await operations.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
