// Real existing SQLite + OrdersBoard + managed HTTPS gateway composition.
// Deliberately not started by legacy desktop boot. Atomic open, complete
// local command coverage and V1 financial fences must precede activation.
import type { OperationsOrdersBoardService, OperationsOrdersService } from '@tux/application';
import { instant, parseEntityId, type OutboxEventId } from '@tux/domain';
import type { SqliteOperationsDatabase } from '@tux/persistence/sqlite';
import {
  PrimaryReadyHttpGateway,
  PrimarySettlementConsumer,
  PrimaryManagedWorkConsumer,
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

/** Recover a durable local fenced day even if no canonical OPEN day exists
 * anymore. Do not infer completion from an absent discovery result. */
export async function recoverPendingManagedClose(input: {
  database: Pick<
    SqliteOperationsDatabase,
    'readPendingCanonicalCloseScope' | 'importCanonicalManagedClose'
  >;
  gateway: Pick<PrimaryReadyHttpGateway, 'readFinalClose'>;
}) {
  const scope = await input.database.readPendingCanonicalCloseScope();
  if (!scope) return 'IDLE' as const;
  const outcome = await input.gateway.readFinalClose(scope);
  if (!outcome) return 'WAITING_FOR_CANONICAL_CLOSE' as const;
  await input.database.importCanonicalManagedClose(scope, outcome);
  return 'CLOSED' as const;
}
// Managed POS/Ready/Done composition, also deliberately not a startup caller.
// The legacy offline primary POS transport and financial commands are not
// yet versioned. No staging authority is created by this factory.
export async function createVerifiedManagedPosRuntime(input: {
  database: LocalDb &
    Pick<
      SqliteOperationsDatabase,
      | 'readPendingSecondaryManagedWork'
      | 'readPendingPrimaryRejection'
      | 'readPendingLocalPosWork'
      | 'readPendingLocalTypedWork'
      | 'recordPrimaryPosRejection'
      | 'acknowledgePrimaryRejection'
      | 'readPendingCanonicalCloseScope'
      | 'importCanonicalManagedClose'
    >;
  board: Board;
  orders: Pick<OperationsOrdersService, 'executeVerifiedPrimaryPosPlacement'>;
  gateway: Gateway &
    Pick<
      PrimaryReadyHttpGateway,
      | 'claimManaged'
      | 'materializeManaged'
      | 'rejectManagedPos'
      | 'materializeLocalPos'
      | 'materializeLocalTyped'
      | 'readFinalClose'
    >;
}) {
  const recovery = await recoverPendingManagedClose(input);
  const scope = await input.gateway.discoverPrimary();
  if (scope === null) {
    if (recovery === 'WAITING_FOR_CANONICAL_CLOSE')
      throw Error('Previous Business Day is awaiting canonical close. Preserve local events.');
    return null;
  }
  await input.database.verifyPersistedPrimaryWriter(scope);
  const work = new PrimaryManagedWorkConsumer({
    scope,
    gateway: input.gateway,
    execute: (c) =>
      c.kind === 'PLACE_ORDER'
        ? input.orders.executeVerifiedPrimaryPosPlacement(c)
        : c.kind === 'MARK_DONE'
          ? input.board.executeVerifiedPrimaryDone(c)
          : input.board.executeVerifiedPrimaryReady(c),
    readEnvelope: (id) => input.database.readPrimaryJournalEnvelope(id),
    readPending: () => input.database.readPendingSecondaryManagedWork(scope),
    localTyped: {
      readPending: () =>
        input.database.readPendingLocalTypedWork(scope, [
          'PLACE_ORDER',
          'MARK_DONE',
          'RECORD_EXPENSE',
          'EDIT_EXPENSE',
          'DELETE_EXPENSE',
          'ACCEPT_ONLINE_ORDER',
          'DISPATCH_DELIVERY',
          'CANCEL_ORDER',
          'RETURN_DELIVERY',
        ]),
      send: (proof, envelope) => input.gateway.materializeLocalTyped(scope, proof, envelope),
    },
    rejection: {
      readPending: () => input.database.readPendingPrimaryRejection(scope),
      record: (cmd, id, reason) => input.database.recordPrimaryPosRejection(cmd, id, reason),
      send: (proof) => input.gateway.rejectManagedPos(scope, proof),
      acknowledge: (proof) => input.database.acknowledgePrimaryRejection(scope, proof),
    },
    markDelivered: (id) =>
      input.database.transaction((tx) =>
        tx.outbox.markDelivered(parseEntityId<OutboxEventId>(id), instant(new Date())),
      ),
  });
  const close = new PrimaryRemoteCloseConsumer(scope, input.gateway, input.database);
  let isClosed = false;
  let inFlight: Promise<{
    settlement: 'IDLE' | 'ACKNOWLEDGED' | 'REJECTED';
    close: 'IDLE' | 'WAITING_FOR_WORK' | 'JOURNAL_VERIFIED' | 'CLOSED';
  }> | null = null;
  return {
    scope,
    tick() {
      if (inFlight) return inFlight;
      inFlight = (async () => {
        if (isClosed) return { settlement: 'IDLE' as const, close: 'CLOSED' as const };
        const closeRecovery = await recoverPendingManagedClose(input);
        if (closeRecovery === 'CLOSED') {
          isClosed = true;
          return { settlement: 'IDLE' as const, close: 'CLOSED' as const };
        }
        if (closeRecovery === 'WAITING_FOR_CANONICAL_CLOSE')
          return { settlement: 'IDLE' as const, close: await close.tick() };
        await input.database.verifyPersistedPrimaryWriter(scope);
        const applied = await work.runOnce();
        const remote = await input.gateway.primaryCloseStatus(scope);
        // A preexisting admitted command must be drained before local preparation.
        // Existing independent local sales are NOT supported in this stage runtime.
        if (remote?.pendingCommandCount)
          return { settlement: applied, close: 'WAITING_FOR_WORK' as const };
        return { settlement: applied, close: await close.tick() };
      })().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
  };
}
