import { AsyncLocalStorage } from 'node:async_hooks';
import { realpathSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';

type FileKey = string | DatabaseSync;
type ActiveWrite = { active: boolean };
// All in-process writers to the same file must share a queue. A synchronous
// SQLite busy wait on one connection blocks the JS thread needed to commit the
// transaction on another connection. SQLite still provides cross-process locks.
const tails = new Map<FileKey, Promise<void>>();
const activeWrites = new AsyncLocalStorage<ReadonlyMap<FileKey, ActiveWrite>>();

function databaseKey(database: DatabaseSync): FileKey {
  const location = database.location();
  if (location === null) return database;
  const path = realpathSync.native(location);
  return process.platform === 'win32' ? path.toLowerCase() : path;
}

export async function withSqliteFileWrite<Result>(
  database: DatabaseSync,
  work: () => Result | Promise<Result>,
): Promise<Result> {
  const key = databaseKey(database);
  const parent = activeWrites.getStore();
  if (parent && [...parent.values()].some((write) => write.active)) {
    throw new Error('A SQLite write callback must not re-enter another SQLite write.');
  }
  const previous = tails.get(key) ?? Promise.resolve();
  let release!: () => void;
  const tail = new Promise<void>((resolve) => {
    release = resolve;
  });
  tails.set(key, tail);
  await previous;
  const active = { active: true };
  const context = new Map(parent);
  context.set(key, active);
  try {
    return await activeWrites.run(context, work);
  } finally {
    active.active = false;
    release();
    if (tails.get(key) === tail) tails.delete(key);
  }
}
