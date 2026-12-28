import { access, mkdir, open, rename, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';

async function exists(file: string): Promise<boolean> {
  try {
    await access(file);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}
/** Runs before any normal services or renderer start, under the single-instance lock.
 * Unknown or unreadable local state must defer updates, never discard work. */
export async function canUpdateBeforeStartup(file: string): Promise<boolean> {
  let db: DatabaseSync | undefined;
  try {
    if (!(await exists(file))) {
      // A missing main file with sidecars is recovery evidence, not a fresh install.
      for (const suffix of ['-journal', '-wal', '-shm'])
        if (await exists(file + suffix)) return false;
      return true;
    }
    db = new DatabaseSync(file, { readOnly: true, timeout: 1000 });
    const tables = new Set(
      (
        db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]
      ).map((r) => r.name),
    );
    for (const required of [
      'business_days',
      'worker_sessions',
      'outbox_events',
      'order_drafts',
      'parked_order_drafts',
    ])
      if (!tables.has(required)) return false;
    const checks: Record<string, string> = {
      business_days: "status='OPEN'",
      worker_sessions: 'ended_at IS NULL',
      outbox_events: 'delivered_at IS NULL',
      order_drafts: '1=1',
      parked_order_drafts: "state='PARKED'",
      worker_ui_preferences: "sync_state='DIRTY'",
      worker_menu_layouts: "sync_state='DIRTY'",
      whatsapp_drafts: 'length(trim(text))>0',
    };
    for (const [table, predicate] of Object.entries(checks))
      if (
        tables.has(table) &&
        db.prepare(`SELECT 1 FROM ${table} WHERE ${predicate} LIMIT 1`).get()
      )
        return false;
    return true;
  } catch {
    return false;
  } finally {
    db?.close();
  }
}
export async function backupBeforeUpdate(file: string, directory: string): Promise<void> {
  if (!(await exists(file))) return;
  await mkdir(directory, { recursive: true });
  const target = join(directory, `${basename(file)}-${Date.now()}-${randomUUID()}.backup`);
  if (dirname(target) !== directory) throw new Error('Invalid backup destination.');
  const temporary = target + '.part';
  const db = new DatabaseSync(file, { readOnly: true, timeout: 1000 });
  try {
    await backup(db, temporary);
    // Never advertise a partially written backup as a recovery candidate.
    const copy = new DatabaseSync(temporary, { timeout: 1000 });
    try {
      // Make the backup self-contained even when the source uses WAL mode.
      copy.exec('PRAGMA journal_mode=DELETE;');
      const check = copy.prepare('PRAGMA quick_check').all();
      if (check.length !== 1 || check[0]?.['quick_check'] !== 'ok')
        throw new Error('SQLite backup integrity check failed.');
    } finally {
      copy.close();
    }
    const handle = await open(temporary, 'r+');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, target);
  } finally {
    db.close();
    await rm(temporary, { force: true });
    await rm(temporary + '-wal', { force: true });
    await rm(temporary + '-shm', { force: true });
    await rm(temporary + '-journal', { force: true });
  }
}
