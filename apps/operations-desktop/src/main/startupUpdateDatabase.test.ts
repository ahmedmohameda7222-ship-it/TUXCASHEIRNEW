import { mkdtemp, rm, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { SqliteOperationsDatabase } from '@tux/persistence/sqlite';
import {
  backupBeforeUpdate,
  canUpdateBeforeStartup,
  startupUpdateReadiness,
} from './startupUpdateDatabase';
const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});
async function dbFixture() {
  const dir = await mkdtemp(join(tmpdir(), 'tux-update-db-'));
  dirs.push(dir);
  const file = join(dir, 'ops.sqlite');
  const db = new DatabaseSync(file);
  db.exec(
    `CREATE TABLE business_days(status TEXT); CREATE TABLE worker_sessions(ended_at TEXT); CREATE TABLE outbox_events(delivered_at TEXT); CREATE TABLE order_drafts(payload_json TEXT); CREATE TABLE parked_order_drafts(state TEXT); CREATE TABLE worker_ui_preferences(sync_state TEXT); CREATE TABLE worker_menu_layouts(sync_state TEXT); CREATE TABLE whatsapp_drafts(text TEXT);`,
  );
  db.close();
  return { dir, file };
}
describe('update defers on real SQLite work state', () => {
  it('permits fresh installation and quiet, known schema; backs up with SQLite API', async () => {
    const { dir, file } = await dbFixture();
    expect(await canUpdateBeforeStartup(join(dir, 'new.sqlite'))).toBe(true);
    expect(await canUpdateBeforeStartup(file)).toBe(true);
    expect(await startupUpdateReadiness(file)).toEqual({ ready: true });
    const target = join(dir, 'backups');
    await backupBeforeUpdate(file, target);
    const [name] = await readdir(target);
    const db = new DatabaseSync(join(target, name!), { readOnly: true });
    expect(db.prepare('SELECT COUNT(*) AS n FROM business_days').get()?.['n']).toBe(0);
    db.close();
  });
  it('permits a closed, synced day with valid empty online acceptance/collection drafts but preserves customer work', async () => {
    const { file } = await dbFixture();
    const db = new DatabaseSync(file);
    const empty = {
      shopId: '11111111-1111-4111-8111-111111111111',
      businessDayId: '22222222-2222-4222-8222-222222222222',
      draftScopeId: 'online-order:one',
      revision: 1,
      updatedAt: '2026-12-27T00:00:00.000Z',
      checkoutIntentKey: '33333333-3333-4333-8333-333333333333',
      orderTypeId: null,
      lines: [],
      orderNote: null,
      discountMinor: 0,
      delivery: {
        displayPhone: '',
        normalizedPhone: '',
        customerName: '',
        address: '',
        zoneId: null,
        zoneLabel: '',
        configuredFeeMinor: 0,
        finalFeeMinor: 0,
      },
      payment: { mode: 'NONE' },
    };
    db.exec(
      "INSERT INTO business_days VALUES('CLOSED'); INSERT INTO worker_sessions VALUES('2026-12-27'); INSERT INTO outbox_events VALUES('2026-12-27');",
    );
    const insert = db.prepare('INSERT INTO order_drafts VALUES(?)');
    insert.run(JSON.stringify(empty));
    insert.run(JSON.stringify({ ...empty, draftScopeId: 'online-collection:one' }));
    expect(await startupUpdateReadiness(file)).toEqual({ ready: true });
    insert.run(
      JSON.stringify({ ...empty, draftScopeId: 'orders-main', orderNote: 'Do not lose this' }),
    );
    expect(await startupUpdateReadiness(file)).toEqual({
      ready: false,
      reason: 'DEFERRED_ORDER_DRAFT',
    });
    expect(db.prepare('SELECT count(*) AS n FROM order_drafts').get()?.['n']).toBe(3);
    db.close();
  });
  it('backs up committed WAL state without deleting or modifying the source', async () => {
    const { dir, file } = await dbFixture();
    const source = new DatabaseSync(file);
    try {
      source.exec(
        "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; INSERT INTO business_days VALUES('CLOSED'); INSERT INTO outbox_events VALUES('2026-12-27');",
      );
      const destination = join(dir, 'backups');
      await backupBeforeUpdate(file, destination);
      const names = await readdir(destination);
      expect(names).toHaveLength(1);
      expect(names[0]).toMatch(/\.backup$/);
      const copy = new DatabaseSync(join(destination, names[0]!), { readOnly: true });
      try {
        expect(copy.prepare('SELECT * FROM business_days').all()).toEqual([{ status: 'CLOSED' }]);
        expect(copy.prepare('SELECT * FROM outbox_events').all()).toEqual([
          { delivered_at: '2026-12-27' },
        ]);
      } finally {
        copy.close();
      }
      expect(source.prepare('SELECT * FROM business_days').all()).toEqual([{ status: 'CLOSED' }]);
    } finally {
      source.close();
    }
  });
  it.each([
    ["INSERT INTO business_days VALUES('OPEN')", 'DEFERRED_OPEN_DAY'],
    ['INSERT INTO worker_sessions VALUES(NULL)', 'DEFERRED_WORKER_SESSION'],
    ['INSERT INTO outbox_events VALUES(NULL)', 'DEFERRED_PENDING_SYNC'],
    ["INSERT INTO order_drafts VALUES('invalid')", 'DEFERRED_UNKNOWN'],
    ["INSERT INTO parked_order_drafts VALUES('PARKED')", 'DEFERRED_PARKED_DRAFT'],
    ["INSERT INTO worker_ui_preferences VALUES('DIRTY')", 'DEFERRED_LOCAL_SETTINGS'],
    ["INSERT INTO worker_menu_layouts VALUES('DIRTY')", 'DEFERRED_LOCAL_SETTINGS'],
    ["INSERT INTO whatsapp_drafts VALUES('message')", 'DEFERRED_WHATSAPP_DRAFT'],
    ['DROP TABLE outbox_events', 'DEFERRED_UNKNOWN'],
  ])('defers for %s', async (sql, reason) => {
    const { file } = await dbFixture();
    const db = new DatabaseSync(file);
    db.exec(sql);
    db.close();
    expect(await canUpdateBeforeStartup(file)).toBe(false);
    expect(await startupUpdateReadiness(file)).toEqual({ ready: false, reason });
  });
});

it('defers on corrupt database bytes or orphaned journal/WAL evidence rather than treating it as fresh', async () => {
  const { dir } = await dbFixture();
  const corrupt = join(dir, 'corrupt.sqlite');
  await writeFile(corrupt, 'not a valid SQLite database');
  expect(await canUpdateBeforeStartup(corrupt)).toBe(false);
  for (const suffix of ['-journal', '-wal', '-shm']) {
    const missing = join(dir, 'missing' + suffix + '.sqlite');
    await writeFile(missing + suffix, 'possible local recovery evidence');
    expect(await canUpdateBeforeStartup(missing)).toBe(false);
    expect(() => new SqliteOperationsDatabase(missing)).toThrow('recovery files exist');
    expect(await readdir(dir)).not.toContain('missing' + suffix + '.sqlite');
  }
});
