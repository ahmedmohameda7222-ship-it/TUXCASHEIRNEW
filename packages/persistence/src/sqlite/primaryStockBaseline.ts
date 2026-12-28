import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { instant, parseEntityId } from '@tux/domain';
import type { LocalOpeningIntent } from './primaryOpenPreparation';
export interface LocalStockBaselineProof {
  readonly proofId: string;
  readonly activationId: string;
  readonly watermark: string;
  readonly movementCount: number;
  readonly itemCount: number;
  readonly digest: string;
}
function frame(value: unknown) {
  const text = value === null || value === undefined ? '' : String(value);
  return `${Buffer.byteLength(text, 'utf8')}:${text}`;
}
function exactCost(value: unknown) {
  if (value === null || value === undefined) return '';
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < 0 ||
    !Number.isSafeInteger(Math.round(value * 1e6))
  )
    throw Error('Inventory cost cannot be exactly verified.');
  return value.toFixed(6);
}
function exactInteger(value: unknown, label: string) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value))
    throw Error(`Invalid inventory ${label}.`);
  return String(value);
}
export function readPreparedLocalStockBaseline(
  db: DatabaseSync,
  intent: LocalOpeningIntent,
): LocalStockBaselineProof {
  if (!db.isTransaction) throw Error('Stock baseline must be read atomically.');
  const h = db
    .prepare(
      'SELECT * FROM operations_writer_open_hydrations WHERE shop_id=? AND activation_id=? AND hydration_id=? AND worker_id=?',
    )
    .get(intent.shopId, intent.activationId, intent.hydrationId, intent.workerId);
  if (!h) throw Error('Prepared opening hydration required.');
  if (
    !db
      .prepare(
        'SELECT 1 FROM operations_writer_open_intents WHERE shop_id=? AND device_id=? AND worker_id=? AND activation_id=? AND hydration_id=?',
      )
      .get(intent.shopId, intent.deviceId, intent.workerId, intent.activationId, intent.hydrationId)
  )
    throw Error('Opening scope mismatch.');
  if (
    db
      .prepare(
        'SELECT 1 FROM outbox_events WHERE shop_id=? AND (delivered_at IS NULL OR quarantined_at IS NOT NULL OR permanent_failure_reason IS NOT NULL OR blocked_by_event_id IS NOT NULL)',
      )
      .get(intent.shopId)
  )
    throw Error('Unsynced inventory or local work needs reconciliation.');
  const state = db
    .prepare('SELECT cursor,updated_at FROM inventory_sync_cursors WHERE shop_id=?')
    .get(intent.shopId);
  if (
    !state ||
    typeof state.cursor !== 'string' ||
    !/^\d+$/.test(state.cursor) ||
    typeof state.updated_at !== 'string' ||
    !Number.isFinite(Date.parse(state.updated_at))
  )
    throw Error('Complete inventory sync required.');
  const movements = db
    .prepare(
      "SELECT * FROM inventory_movements WHERE shop_id=? AND json_extract(payload_json,'$.localRejectedAt') IS NULL ORDER BY id",
    )
    .all(intent.shopId);
  const items = db
    .prepare(
      'SELECT i.*,c.version,c.weighted_unit_cost_minor FROM inventory_items i LEFT JOIN inventory_cost_revisions c ON c.shop_id=i.shop_id AND c.item_id=i.id WHERE i.shop_id=? ORDER BY i.id',
    )
    .all(intent.shopId);
  const hash = createHash('sha256');
  hash.update(
    `TUX_MANAGED_INVENTORY_V1:${intent.shopId}:${state.cursor}:${movements.length}:${items.length}:`,
  );
  for (const row of movements) {
    hash.update(
      [
        row.id,
        row.item_id,
        row.business_day_id,
        row.movement_type,
        exactInteger(row.quantity_delta_micros, 'quantity'),
        exactInteger(row.reserved_delta_micros, 'reservation'),
        row.worker_id,
        row.order_id,
        row.compensates_movement_id,
        row.idempotency_key,
        instant(String(row.created_at)),
        exactCost(row.unit_cost_minor),
      ]
        .map(frame)
        .join(''),
    );
  }
  for (const row of items) {
    const payload = JSON.parse(String(row.payload_json)) as Record<string, unknown>;
    if (row.version === null || row.version === undefined)
      throw Error('Canonical stock cost revision missing.');
    hash.update(
      [
        row.id,
        row.name,
        payload['unitLabel'],
        row.tracking_mode,
        exactInteger(row.active, 'active'),
        payload['lowStockThresholdMicros'] ?? '',
        exactInteger(row.version, 'cost revision'),
        exactCost(row.weighted_unit_cost_minor),
      ]
        .map(frame)
        .join(''),
    );
  }
  const digest = hash.digest('hex'),
    old = db
      .prepare(
        'SELECT proof_id FROM operations_writer_stock_baselines WHERE shop_id=? AND business_day_id=? AND epoch=? AND watermark=? AND digest=?',
      )
      .get(intent.shopId, h.business_day_id!, h.epoch!, state.cursor, digest);
  const proofId = old ? parseEntityId(String(old.proof_id)) : randomUUID();
  if (!old)
    db.prepare(
      'INSERT INTO operations_writer_stock_baselines(shop_id,business_day_id,epoch,activation_id,proof_id,watermark,movement_count,item_count,digest) VALUES(?,?,?,?,?,?,?,?,?)',
    ).run(
      intent.shopId,
      h.business_day_id!,
      h.epoch!,
      intent.activationId,
      proofId,
      state.cursor,
      movements.length,
      items.length,
      digest,
    );
  return {
    proofId,
    activationId: intent.activationId,
    watermark: state.cursor,
    movementCount: movements.length,
    itemCount: items.length,
    digest,
  };
}
