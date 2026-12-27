import { withOutboxReadIndex, type StoredOutboxEvent } from './appendIndexedDbOutbox';
import { applyIndexedDbMigrations, INDEXED_DB_VERSION } from './indexedDbMigrations';

function requestResult<Result>(request: IDBRequest<Result>): Promise<Result> {
  return new Promise((resolve, reject) => {
    request.addEventListener('success', () => resolve(request.result), { once: true });
    request.addEventListener(
      'error',
      () => reject(request.error ?? new Error('IndexedDB index backfill failed.')),
      { once: true },
    );
  });
}

// Backfill and completion marker commit together. Multiple tabs opening at once
// serialize on this readwrite transaction; a failed/aborted backfill is retried.
async function ensureOutboxReadIndex(database: IDBDatabase): Promise<void> {
  const transaction = database.transaction(
    ['outboxEvents', 'outboxReadIndexMetadata'],
    'readwrite',
  );
  const completion = new Promise<void>((resolve, reject) => {
    transaction.addEventListener('complete', () => resolve(), { once: true });
    transaction.addEventListener(
      'abort',
      () => reject(transaction.error ?? new Error('IndexedDB index backfill aborted.')),
      { once: true },
    );
  });
  const metadata = transaction.objectStore('outboxReadIndexMetadata');
  const outbox = transaction.objectStore('outboxEvents');
  try {
    if ((await requestResult(metadata.get('v15'))) === undefined) {
      // Only fetch outstanding payloads; completed history remains untouched.
      const [all, delivered] = await Promise.all([
        requestResult(outbox.getAllKeys()),
        requestResult(outbox.index('deliveredAt').getAllKeys()),
      ]);
      const deliveredIds = new Set(delivered);
      for (const id of all) {
        if (deliveredIds.has(id)) continue;
        const event = (await requestResult(outbox.get(id))) as StoredOutboxEvent | undefined;
        if (event?.deliveredAt === null)
          await requestResult(outbox.put(withOutboxReadIndex(event)));
      }
      await requestResult(metadata.put({ id: 'v15' }));
    }
    await completion;
  } catch (error) {
    try {
      transaction.abort();
    } catch {
      /* transaction may already have aborted */
    }
    await completion.catch(() => undefined);
    throw error;
  }
}

export function openOperationsIndexedDb(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, INDEXED_DB_VERSION);
    request.addEventListener('upgradeneeded', (event) => {
      const transaction = request.transaction;
      if (transaction === null) {
        reject(new Error('IndexedDB upgrade transaction is unavailable.'));
        return;
      }
      applyIndexedDbMigrations(
        request.result,
        transaction,
        event.oldVersion,
        event.newVersion ?? INDEXED_DB_VERSION,
      );
    });
    request.addEventListener(
      'success',
      () => {
        const database = request.result;
        void ensureOutboxReadIndex(database).then(
          () => resolve(database),
          (error) => {
            database.close();
            reject(error);
          },
        );
      },
      { once: true },
    );
    request.addEventListener(
      'error',
      () => reject(request.error ?? new Error('Could not open IndexedDB.')),
      { once: true },
    );
  });
}
