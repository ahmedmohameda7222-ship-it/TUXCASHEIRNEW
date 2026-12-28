import { DatabaseSync } from 'node:sqlite';
import type { WorkerId, WorkerSessionId } from '@tux/domain';
import { readVerifiedWriterState, type VerifiedWriterEpoch } from './primaryWriterJournal';
import { readPreparedLocalStockBaseline } from './primaryStockBaseline';
import type { LocalOpeningIntent } from './primaryOpenPreparation';
import { withSqliteFileWrite } from './sqliteWriteQueue';
import { PRIMARY_PURCHASE_INTENT_SCHEMA } from './primaryPurchaseIntentSchema';

/** A purchase is a server-owned operation, not a local inventory event. The
 * original entered draft is durable offline; submission and completion require
 * actual canonical authority. Construct only on the designated native writer. */
export interface PrimaryPurchaseDraft extends VerifiedWriterEpoch {
  readonly workerId: WorkerId;
  readonly workerSessionId: WorkerSessionId;
  readonly input: {
    readonly commandId: string;
    readonly supplierId: string | null;
    readonly note: string | null;
    readonly paidFrom: 'CASH' | 'OTHER';
    readonly lines: readonly {
      readonly inventoryItemId: string;
      readonly purchaseUnitLabel: string;
      readonly quantityMicros: number;
      readonly unitCostMinor: number;
    }[];
  };
  readonly expectedUnitFactors: readonly {
    readonly inventoryItemId: string;
    readonly factorMicros: number;
  }[];
}
export interface PrimaryPurchaseReceipt {
  readonly status: 'SERVER_COMMITTED_NEEDS_SYNC';
  readonly shopId: string;
  readonly businessDayId: string;
  readonly writerEpoch: number;
  readonly commandId: string;
  readonly purchaseId: string;
  readonly workerId: string;
  readonly journalHighwater: number;
  readonly journalDigest: string;
  readonly totalMinor: number;
  readonly paidFrom: 'CASH' | 'OTHER';
  readonly movementIds: readonly string[];
  readonly purchasePayments: { readonly totalMinor: number; readonly cashMinor: number };
}
export interface PrimaryPurchaseRejection {
  readonly status: 'SERVER_REJECTED';
  readonly ok: false;
  readonly code: string;
  readonly shopId: string;
  readonly businessDayId: string;
  readonly writerEpoch: number;
  readonly commandId: string;
  readonly workerId: string;
  readonly journalHighwater: number;
  readonly journalDigest: string;
}
export interface PrimaryPurchaseSyncProof {
  readonly stock: {
    readonly state: 'MATCHABLE';
    readonly watermark: string;
    readonly movementCount: number;
    readonly itemCount: number;
    readonly digest: string;
  };
  readonly purchasePayments: { readonly totalMinor: number; readonly cashMinor: number };
}
export type PrimaryPurchaseIntentState =
  | 'DRAFT'
  | 'SUBMISSION_PENDING'
  | 'SERVER_CONFIRMED'
  | 'SYNC_PENDING'
  | 'SYNC_CONFIRMED'
  | 'SERVER_REJECTED'
  | 'DISCARDED';
export interface PrimaryPurchaseIntent {
  readonly draft: PrimaryPurchaseDraft;
  readonly state: PrimaryPurchaseIntentState;
  readonly journalHighwater: number | null;
  readonly journalDigest: string | null;
  readonly receipt: PrimaryPurchaseReceipt | null;
  readonly rejection: PrimaryPurchaseRejection | null;
  readonly syncProof: PrimaryPurchaseSyncProof | null;
}
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const sha = /^[a-f0-9]{64}$/;
function asObject(v: unknown, keys: readonly string[]): Record<string, unknown> {
  if (
    !v ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    Object.keys(v).length !== keys.length ||
    keys.some((k) => !Object.hasOwn(v, k))
  )
    throw Error('Invalid managed purchase fields.');
  return v as Record<string, unknown>;
}
function validId(x: unknown): x is string {
  return typeof x === 'string' && uuid.test(x);
}
function int(x: unknown, min: number): x is number {
  return typeof x === 'number' && Number.isSafeInteger(x) && x >= min;
}
function stable(v: unknown): string {
  if (
    v === null ||
    typeof v === 'string' ||
    typeof v === 'boolean' ||
    (typeof v === 'number' && Number.isFinite(v))
  )
    return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  if (!v || typeof v !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(v)))
    throw Error('Managed purchase requires exact JSON.');
  const o = v as Record<string, unknown>;
  return (
    '{' +
    Object.keys(o)
      .sort()
      .map((k) => JSON.stringify(k) + ':' + stable(o[k]))
      .join(',') +
    '}'
  );
}
function checkScope(scope: VerifiedWriterEpoch) {
  for (const id of [scope.shopId, scope.businessDayId, scope.writerDeviceId, scope.activationId])
    if (!validId(id)) throw Error('Invalid purchase writer scope.');
  if (!int(scope.writerEpoch, 1)) throw Error('Invalid purchase writer epoch.');
}
function purchaseTotal(d: PrimaryPurchaseDraft): number {
  checkScope(d);
  if (!validId(d.workerId) || !validId(d.workerSessionId))
    throw Error('Invalid purchase worker session.');
  const input = asObject(d.input, ['commandId', 'supplierId', 'note', 'paidFrom', 'lines']);
  if (
    !validId(input.commandId) ||
    (input.supplierId !== null && !validId(input.supplierId)) ||
    (input.note !== null && (typeof input.note !== 'string' || input.note.length > 500)) ||
    (input.paidFrom !== 'CASH' && input.paidFrom !== 'OTHER') ||
    !Array.isArray(input.lines) ||
    input.lines.length < 1 ||
    input.lines.length > 50 ||
    !Array.isArray(d.expectedUnitFactors) ||
    d.expectedUnitFactors.length !== input.lines.length
  )
    throw Error('Invalid managed purchase draft.');
  const ids = new Set<string>();
  let total = 0n;
  for (const raw of input.lines) {
    const l = asObject(raw, [
      'inventoryItemId',
      'purchaseUnitLabel',
      'quantityMicros',
      'unitCostMinor',
    ]);
    if (
      !validId(l.inventoryItemId) ||
      ids.has(l.inventoryItemId) ||
      typeof l.purchaseUnitLabel !== 'string' ||
      !l.purchaseUnitLabel.trim() ||
      l.purchaseUnitLabel.length > 80 ||
      !int(l.quantityMicros, 1) ||
      !int(l.unitCostMinor, 0)
    )
      throw Error('Invalid or duplicate purchase line.');
    ids.add(l.inventoryItemId);
    total += (BigInt(l.quantityMicros) * BigInt(l.unitCostMinor) + 500000n) / 1000000n;
  }
  for (const raw of d.expectedUnitFactors) {
    const l = asObject(raw, ['inventoryItemId', 'factorMicros']);
    if (!validId(l.inventoryItemId) || !ids.delete(l.inventoryItemId) || !int(l.factorMicros, 1))
      throw Error('Purchase unit snapshot missing or invalid.');
  }
  if (
    ids.size !== 0 ||
    total < 1n ||
    total > BigInt(Number.MAX_SAFE_INTEGER) ||
    Buffer.byteLength(stable(d.input), 'utf8') > 32768
  )
    throw Error('Purchase total or unit snapshot invalid.');
  return Number(total);
}
function parseReceipt(value: unknown, record: PrimaryPurchaseIntent): PrimaryPurchaseReceipt {
  const o = asObject(value, [
    'status',
    'shopId',
    'businessDayId',
    'writerEpoch',
    'commandId',
    'purchaseId',
    'workerId',
    'journalHighwater',
    'journalDigest',
    'totalMinor',
    'paidFrom',
    'movementIds',
    'purchasePayments',
  ]);
  const d = record.draft;
  const totals = asObject(o.purchasePayments, ['totalMinor', 'cashMinor']);
  if (
    o.status !== 'SERVER_COMMITTED_NEEDS_SYNC' ||
    o.shopId !== d.shopId ||
    o.businessDayId !== d.businessDayId ||
    o.writerEpoch !== d.writerEpoch ||
    o.commandId !== d.input.commandId ||
    o.workerId !== d.workerId ||
    o.journalHighwater !== record.journalHighwater ||
    o.journalDigest !== record.journalDigest ||
    o.totalMinor !== purchaseTotal(d) ||
    o.paidFrom !== d.input.paidFrom ||
    !validId(o.purchaseId) ||
    !Array.isArray(o.movementIds) ||
    o.movementIds.length !== d.input.lines.length ||
    !o.movementIds.every(validId) ||
    new Set(o.movementIds).size !== o.movementIds.length ||
    !int(totals.totalMinor, Number.MIN_SAFE_INTEGER) ||
    !int(totals.cashMinor, Number.MIN_SAFE_INTEGER)
  )
    throw Error('Managed purchase receipt does not match the original submission.');
  return structuredClone(o) as unknown as PrimaryPurchaseReceipt;
}

export class PrimaryPurchaseIntentStore {
  readonly #db: DatabaseSync;
  #initialized = false;
  constructor(path: string) {
    this.#db = new DatabaseSync(path, { timeout: 5000 });
  }
  async initialize() {
    await withSqliteFileWrite(this.#db, () => {
      this.#db.exec('PRAGMA foreign_keys=ON;PRAGMA synchronous=FULL;PRAGMA busy_timeout=5000;');
      this.#db.exec(PRIMARY_PURCHASE_INTENT_SCHEMA);
      this.#initialized = true;
    });
  }
  async close() {
    await withSqliteFileWrite(this.#db, () => {
      this.#db.close();
      this.#initialized = false;
    });
  }
  async #tx<T>(work: () => T): Promise<T> {
    return withSqliteFileWrite(this.#db, () => {
      if (!this.#initialized) throw Error('Managed purchase store unavailable.');
      this.#db.exec('BEGIN IMMEDIATE');
      try {
        const result = work();
        this.#db.exec('COMMIT');
        return result;
      } catch (e) {
        if (this.#db.isTransaction) this.#db.exec('ROLLBACK');
        throw e;
      }
    });
  }
  #decode(row: Record<string, unknown>): PrimaryPurchaseIntent {
    return {
      draft: JSON.parse(String(row.draft_json)) as PrimaryPurchaseDraft,
      state: row.state as PrimaryPurchaseIntentState,
      journalHighwater: row.journal_highwater as number | null,
      journalDigest: row.journal_digest as string | null,
      receipt: row.receipt_json
        ? (JSON.parse(String(row.receipt_json)) as PrimaryPurchaseReceipt)
        : null,
      rejection: row.rejection_json
        ? (JSON.parse(String(row.rejection_json)) as PrimaryPurchaseRejection)
        : null,
      syncProof: row.sync_proof_json
        ? (JSON.parse(String(row.sync_proof_json)) as PrimaryPurchaseSyncProof)
        : null,
    };
  }
  #get(scope: VerifiedWriterEpoch, id: string): PrimaryPurchaseIntent | null {
    checkScope(scope);
    if (!validId(id)) throw Error('Purchase command ID invalid.');
    const row = this.#db
      .prepare('SELECT * FROM operations_writer_purchase_intents WHERE shop_id=? AND command_id=?')
      .get(scope.shopId, id);
    if (!row) return null;
    if (
      row.business_day_id !== scope.businessDayId ||
      row.epoch !== scope.writerEpoch ||
      row.activation_id !== scope.activationId ||
      row.writer_device_id !== scope.writerDeviceId
    )
      throw Error('Purchase writer identity conflict.');
    return this.#decode(row);
  }
  #require(scope: VerifiedWriterEpoch, id: string) {
    const row = this.#get(scope, id);
    if (!row) throw Error('Original purchase draft is missing.');
    return row;
  }
  #active(d: PrimaryPurchaseDraft) {
    if (readVerifiedWriterState(this.#db, d) !== 'OPEN')
      throw Error('Purchase Business Day is not open.');
    if (
      !this.#db
        .prepare(
          'SELECT 1 FROM worker_sessions s JOIN workers w ON w.id=s.worker_id AND w.shop_id=s.shop_id WHERE s.id=? AND s.shop_id=? AND s.business_day_id=? AND s.worker_id=? AND s.ended_at IS NULL AND w.active=1',
        )
        .get(d.workerSessionId, d.shopId, d.businessDayId, d.workerId)
    )
      throw Error('Current purchase worker session is unavailable.');
  }
  async saveDraft(draft: PrimaryPurchaseDraft) {
    const d = structuredClone(draft);
    purchaseTotal(d);
    return this.#tx(() => {
      const old = this.#get(d, d.input.commandId);
      const encoded = stable(d);
      if (old) {
        if (stable(old.draft) !== encoded) throw Error('Purchase command identity conflict.');
        return old;
      }
      this.#active(d);
      if (
        this.#db
          .prepare('SELECT 1 FROM operations_command_receipts WHERE shop_id=? AND command_id=?')
          .get(d.shopId, d.input.commandId)
      )
        throw Error('Purchase command identity already used.');
      this.#db
        .prepare(
          "INSERT INTO operations_writer_purchase_intents(shop_id,business_day_id,epoch,activation_id,writer_device_id,command_id,draft_json,state) VALUES(?,?,?,?,?,?,?,'DRAFT')",
        )
        .run(
          d.shopId,
          d.businessDayId,
          d.writerEpoch,
          d.activationId,
          d.writerDeviceId,
          d.input.commandId,
          encoded,
        );
      return this.#require(d, d.input.commandId);
    });
  }
  async readBlocking(scope: VerifiedWriterEpoch): Promise<PrimaryPurchaseIntent | null> {
    return this.#tx(() => {
      checkScope(scope);
      const row = this.#db
        .prepare(
          "SELECT * FROM operations_writer_purchase_intents WHERE shop_id=? AND business_day_id=? AND epoch=? AND state NOT IN ('SYNC_CONFIRMED','SERVER_REJECTED','DISCARDED')",
        )
        .get(scope.shopId, scope.businessDayId, scope.writerEpoch);
      if (!row) return null;
      return this.#get(scope, String(row.command_id));
    });
  }
  async bindForSubmission(scope: VerifiedWriterEpoch, commandId: string) {
    return this.#tx(() => {
      const row = this.#require(scope, commandId);
      if (row.state === 'DISCARDED') throw Error('Purchase draft has been discarded.');
      if (row.state !== 'DRAFT') return row;
      this.#active(row.draft);
      if (
        this.#db
          .prepare(
            'SELECT 1 FROM outbox_events WHERE shop_id=? AND (delivered_at IS NULL OR quarantined_at IS NOT NULL OR permanent_failure_reason IS NOT NULL OR blocked_by_event_id IS NOT NULL)',
          )
          .get(scope.shopId)
      )
        throw Error('Drain and sync existing local events before submitting the purchase.');
      const w = this.#db
        .prepare(
          'SELECT highwater,journal_digest FROM operations_writer_state WHERE shop_id=? AND business_day_id=? AND epoch=?',
        )
        .get(scope.shopId, scope.businessDayId, scope.writerEpoch);
      if (
        !w ||
        !int(w.highwater, 0) ||
        typeof w.journal_digest !== 'string' ||
        !sha.test(w.journal_digest)
      )
        throw Error('Purchase journal identity unavailable.');
      this.#db
        .prepare(
          "UPDATE operations_writer_purchase_intents SET state='SUBMISSION_PENDING',journal_highwater=?,journal_digest=? WHERE shop_id=? AND command_id=? AND state='DRAFT'",
        )
        .run(w.highwater, w.journal_digest, scope.shopId, commandId);
      return this.#require(scope, commandId);
    });
  }
  async discardDraft(scope: VerifiedWriterEpoch, commandId: string) {
    return this.#tx(() => {
      const row = this.#require(scope, commandId);
      if (row.state === 'DISCARDED') return;
      if (row.state !== 'DRAFT')
        throw Error(
          'Submission may have reached server. Preserve the purchase and retry the original identity.',
        );
      this.#db
        .prepare(
          "UPDATE operations_writer_purchase_intents SET state='DISCARDED' WHERE shop_id=? AND command_id=?",
        )
        .run(scope.shopId, commandId);
    });
  }
  async recordServerReceipt(scope: VerifiedWriterEpoch, commandId: string, value: unknown) {
    return this.#tx(() => {
      const row = this.#require(scope, commandId);
      const receipt = parseReceipt(value, row);
      const encoded = stable(receipt);
      if (row.receipt) {
        if (stable(row.receipt) !== encoded) throw Error('Immutable purchase receipt conflict.');
        return row;
      }
      if (row.state !== 'SUBMISSION_PENDING')
        throw Error('Purchase receipt has no bound local submission.');
      this.#db
        .prepare(
          "UPDATE operations_writer_purchase_intents SET state='SERVER_CONFIRMED',receipt_json=? WHERE shop_id=? AND command_id=?",
        )
        .run(encoded, scope.shopId, commandId);
      return this.#require(scope, commandId);
    });
  }
  /** The authenticated server must persist a negative receipt before the local
   * submission can retire. An HTTP error or a timeout is never enough. */
  async recordServerRejection(scope: VerifiedWriterEpoch, commandId: string, value: unknown) {
    return this.#tx(() => {
      const row = this.#require(scope, commandId),
        d = row.draft;
      const o = asObject(value, [
        'status',
        'ok',
        'code',
        'shopId',
        'businessDayId',
        'writerEpoch',
        'commandId',
        'workerId',
        'journalHighwater',
        'journalDigest',
      ]);
      if (
        o.status !== 'SERVER_REJECTED' ||
        o.ok !== false ||
        typeof o.code !== 'string' ||
        !/^[a-z_]{1,80}$/.test(o.code) ||
        o.shopId !== d.shopId ||
        o.businessDayId !== d.businessDayId ||
        o.writerEpoch !== d.writerEpoch ||
        o.commandId !== commandId ||
        o.workerId !== d.workerId ||
        o.journalHighwater !== row.journalHighwater ||
        o.journalDigest !== row.journalDigest
      )
        throw Error('Purchase rejection receipt does not match the original submission.');
      const encoded = stable(o);
      if (row.rejection) {
        if (stable(row.rejection) !== encoded)
          throw Error('Immutable purchase rejection conflict.');
        return row;
      }
      if (row.state !== 'SUBMISSION_PENDING')
        throw Error('Purchase rejection has no bound local submission.');
      this.#db
        .prepare(
          "UPDATE operations_writer_purchase_intents SET state='SERVER_REJECTED',rejection_json=? WHERE shop_id=? AND command_id=?",
        )
        .run(encoded, scope.shopId, commandId);
      return this.#require(scope, commandId);
    });
  }
  async prepareSyncProof(
    scope: VerifiedWriterEpoch,
    commandId: string,
    opening: LocalOpeningIntent,
    previousServerResult?: 'SYNC_REQUIRED',
  ): Promise<PrimaryPurchaseSyncProof> {
    return this.#tx(() => {
      const row = this.#require(scope, commandId);
      if (
        row.syncProof &&
        (row.state === 'SYNC_CONFIRMED' || previousServerResult !== 'SYNC_REQUIRED')
      )
        return row.syncProof;
      if (
        !['SERVER_CONFIRMED', 'SYNC_PENDING'].includes(row.state) ||
        !row.receipt ||
        opening.shopId !== scope.shopId ||
        opening.deviceId !== scope.writerDeviceId ||
        opening.activationId !== scope.activationId
      )
        throw Error('Canonical purchase stock proof unavailable.');
      for (const id of row.receipt.movementIds)
        if (
          !this.#db
            .prepare(
              "SELECT 1 FROM inventory_movements WHERE id=? AND shop_id=? AND business_day_id=? AND movement_type='PURCHASE_RECEIPT' AND worker_id=? AND quantity_delta_micros>0 AND json_extract(payload_json,'$.localRejectedAt') IS NULL",
            )
            .get(id, scope.shopId, scope.businessDayId, row.draft.workerId)
        )
          throw Error('Canonical purchase stock has not been received.');
      const baseline = readPreparedLocalStockBaseline(this.#db, opening);
      const totals = this.#db
        .prepare(
          'SELECT purchase_total_minor,purchase_cash_minor FROM canonical_day_verifications WHERE business_day_id=?',
        )
        .get(scope.businessDayId);
      if (
        !totals ||
        !int(totals.purchase_total_minor, Number.MIN_SAFE_INTEGER) ||
        !int(totals.purchase_cash_minor, Number.MIN_SAFE_INTEGER)
      )
        throw Error('Canonical purchase payment projection missing.');
      const proof: PrimaryPurchaseSyncProof = {
        stock: {
          state: 'MATCHABLE',
          watermark: baseline.watermark,
          movementCount: baseline.movementCount,
          itemCount: baseline.itemCount,
          digest: baseline.digest,
        },
        purchasePayments: {
          totalMinor: totals.purchase_total_minor,
          cashMinor: totals.purchase_cash_minor,
        },
      };
      if (row.syncProof && stable(row.syncProof) !== stable(proof)) {
        // Only a definite authenticated SYNC_REQUIRED permits a new proof. A
        // timeout must retry the exact pending proof, and history is retained.
        this.#db
          .prepare(
            'INSERT OR IGNORE INTO operations_writer_purchase_rejected_sync_proofs(shop_id,command_id,proof_json) VALUES(?,?,?)',
          )
          .run(scope.shopId, commandId, stable(row.syncProof));
      }
      this.#db
        .prepare(
          "UPDATE operations_writer_purchase_intents SET state='SYNC_PENDING',sync_proof_json=? WHERE shop_id=? AND command_id=?",
        )
        .run(stable(proof), scope.shopId, commandId);
      return proof;
    });
  }
  /** Called only after the authenticated server ACK returns SYNC_CONFIRMED.
   * A lost ACK leaves the exact original proof durable for retry. */
  async confirmSync(scope: VerifiedWriterEpoch, commandId: string, ack: string) {
    return this.#tx(() => {
      const row = this.#require(scope, commandId);
      if (
        !row.syncProof ||
        ack !== 'SYNC_CONFIRMED' ||
        !['SYNC_PENDING', 'SYNC_CONFIRMED'].includes(row.state)
      )
        throw Error('Confirmed purchase sync proof required.');
      if (row.state === 'SYNC_CONFIRMED') return row;
      this.#db
        .prepare(
          "UPDATE operations_writer_purchase_intents SET state='SYNC_CONFIRMED' WHERE shop_id=? AND command_id=?",
        )
        .run(scope.shopId, commandId);
      return this.#require(scope, commandId);
    });
  }
}
