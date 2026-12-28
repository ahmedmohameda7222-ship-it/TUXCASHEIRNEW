import type { DatabaseSync } from 'node:sqlite';
import { instant, type Instant } from '@tux/domain';
import type { LocalOpeningIntent } from './primaryOpenPreparation';
export interface DurablePrimaryClockAnchor {
  readonly businessDayId: string;
  readonly startedAt: Instant;
  readonly serverNow: Instant;
  readonly bootIdentity: string;
  readonly sentMonotonicMs: number;
  readonly receivedMonotonicMs: number;
}
function verify(db: DatabaseSync, intent: LocalOpeningIntent) {
  if (!db.isTransaction) throw Error('Clock anchor requires atomic transaction.');
  const h = db
    .prepare(
      'SELECT * FROM operations_writer_open_hydrations WHERE shop_id=? AND activation_id=? AND hydration_id=? AND worker_id=?',
    )
    .get(intent.shopId, intent.activationId, intent.hydrationId, intent.workerId);
  if (!h) throw Error('Clock anchor opening identity unavailable.');
  return h;
}
export function persistPrimaryClockAnchor(
  db: DatabaseSync,
  intent: LocalOpeningIntent,
  a: DurablePrimaryClockAnchor,
) {
  const h = verify(db, intent);
  if (
    a.businessDayId !== h.business_day_id ||
    instant(a.startedAt) !== h.started_at ||
    instant(a.serverNow) < instant(a.startedAt) ||
    typeof a.bootIdentity !== 'string' ||
    a.bootIdentity.length < 16 ||
    a.bootIdentity.length > 256 ||
    !Number.isSafeInteger(a.sentMonotonicMs) ||
    a.sentMonotonicMs < 0 ||
    !Number.isSafeInteger(a.receivedMonotonicMs) ||
    a.receivedMonotonicMs < a.sentMonotonicMs ||
    a.receivedMonotonicMs - a.sentMonotonicMs > 60000
  )
    throw Error('Clock anchor scope or monotonic interval mismatch.');
  const prior = db
    .prepare(
      'SELECT * FROM operations_writer_clock_anchors WHERE shop_id=? AND business_day_id=? AND epoch=? AND boot_identity=? ORDER BY received_monotonic_ms DESC,server_now DESC LIMIT 1',
    )
    .get(intent.shopId, h.business_day_id!, h.epoch!, a.bootIdentity);
  if (prior && Number(prior.received_monotonic_ms) > a.receivedMonotonicMs)
    throw Error('Stale monotonic anchor.');
  if (prior && Number(prior.received_monotonic_ms) === a.receivedMonotonicMs) {
    if (prior.server_now !== a.serverNow || prior.sent_monotonic_ms !== a.sentMonotonicMs)
      throw Error('Clock anchor identity conflict.');
    return;
  }
  db.prepare(
    'INSERT INTO operations_writer_clock_anchors(shop_id,business_day_id,epoch,activation_id,boot_identity,server_now,started_at,sent_monotonic_ms,received_monotonic_ms) VALUES(?,?,?,?,?,?,?,?,?)',
  ).run(
    intent.shopId,
    a.businessDayId,
    h.epoch!,
    intent.activationId,
    a.bootIdentity,
    a.serverNow,
    a.startedAt,
    a.sentMonotonicMs,
    a.receivedMonotonicMs,
  );
}
export function readPrimaryClockAnchor(
  db: DatabaseSync,
  intent: LocalOpeningIntent,
  bootIdentity: string,
): DurablePrimaryClockAnchor | null {
  const h = verify(db, intent);
  const row = db
    .prepare(
      'SELECT * FROM operations_writer_clock_anchors WHERE shop_id=? AND business_day_id=? AND epoch=? AND boot_identity=? ORDER BY received_monotonic_ms DESC,server_now DESC LIMIT 1',
    )
    .get(intent.shopId, h.business_day_id!, h.epoch!, bootIdentity);
  if (!row) return null;
  return {
    businessDayId: String(row.business_day_id),
    startedAt: instant(String(row.started_at)),
    serverNow: instant(String(row.server_now)),
    bootIdentity: String(row.boot_identity),
    sentMonotonicMs: Number(row.sent_monotonic_ms),
    receivedMonotonicMs: Number(row.received_monotonic_ms),
  };
}
