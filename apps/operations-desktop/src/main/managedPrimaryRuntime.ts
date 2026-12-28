// Real existing SQLite + OrdersBoard + managed HTTPS gateway composition.
// Deliberately not started by legacy desktop boot. Atomic open, complete
// local command coverage and V1 financial fences must precede activation.
import type { OperationsOrdersBoardService } from '@tux/application';
import { instant, parseEntityId, type OutboxEventId } from '@tux/domain';
import type { SqliteOperationsDatabase } from '@tux/persistence/sqlite';
import {
  PrimaryReadyHttpGateway,
  PrimarySettlementConsumer,
  PrimaryRemoteCloseConsumer,
} from './primaryReadyConsumer';
type LocalDb = Pick<
  SqliteOperationsDatabase,
  | 'verifyPersistedPrimaryWriter'
  | 'transaction'
  | 'readPrimaryJournalEnvelope'
  | 'readPendingSecondarySettlement'
  | 'preparePrimaryClose'
  | 'fencePrimaryWriterForRemoteClose'
>;
type Board = Pick<
  OperationsOrdersBoardService,
  'executeVerifiedPrimaryReady' | 'executeVerifiedPrimaryDone'
>;
type Gateway = Pick<
  PrimaryReadyHttpGateway,
  | 'discoverPrimary'
  | 'claimSettlement'
  | 'materializeSettlement'
  | 'primaryCloseStatus'
  | 'requestFinalCloseFreeze'
  | 'verifyCloseProof'
>;
export async function createVerifiedManagedPrimaryRuntime(input: {
  database: LocalDb;
  board: Board;
  gateway: Gateway;
}) {
  const scope = await input.gateway.discoverPrimary();
  if (scope === null) return null;
  // No activation or empty-journal reconstruction here. The exact local
  // durable writer must exist; a remote claim cannot make a replacement laptop.
  await input.database.verifyPersistedPrimaryWriter(scope);
  const settlement = new PrimarySettlementConsumer({
    scope,
    gateway: input.gateway,
    execute: (c) =>
      c.kind === 'MARK_DONE'
        ? input.board.executeVerifiedPrimaryDone(c)
        : input.board.executeVerifiedPrimaryReady(c),
    readEnvelope: (id) => input.database.readPrimaryJournalEnvelope(id),
    readPending: () => input.database.readPendingSecondarySettlement(scope),
    markDelivered: (id) =>
      input.database.transaction((tx) =>
        tx.outbox.markDelivered(parseEntityId<OutboxEventId>(id), instant(new Date())),
      ),
  });
  const close = new PrimaryRemoteCloseConsumer(scope, input.gateway, input.database);
  let inFlight: Promise<{
    settlement: 'IDLE' | 'ACKNOWLEDGED';
    close: 'IDLE' | 'WAITING_FOR_WORK' | 'JOURNAL_VERIFIED';
  }> | null = null;
  return {
    scope,
    tick() {
      if (inFlight) return inFlight;
      inFlight = (async () => {
        await input.database.verifyPersistedPrimaryWriter(scope);
        // Never seal while a prior local ACK is uncertain. Drain one typed work
        // item first; queued/claimed server counts prevent premature final freeze.
        const applied = await settlement.runOnce();
        return { settlement: applied, close: await close.tick() };
      })().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
  };
}
