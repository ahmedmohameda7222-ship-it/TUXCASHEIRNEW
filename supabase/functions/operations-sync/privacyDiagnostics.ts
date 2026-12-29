const SAFE_DATABASE_CODES = [
  '08000',
  '08003',
  '08006',
  '22000',
  '22023',
  '22P02',
  '23502',
  '23503',
  '23505',
  '23514',
  '40001',
  '40P01',
  '42501',
  '42883',
  '53300',
  '55000',
  '57014',
  '57P01',
  'P0001',
  'PGRST116',
  'PGRST202',
  'PGRST301',
] as const;

const SAFE_DOMAIN_CODES = [
  'TUX_INVENTORY_PLACEMENT_REQUIREMENTS_MISMATCH',
  'TUX_INVENTORY_TERMINAL_SETTLEMENT_MISMATCH',
  'TUX_INVENTORY_RESERVATION_NOT_SETTLED',
  'TUX_INVENTORY_UNDO_REVERSAL_MISMATCH',
  'TUX_INVENTORY_BULK_UNDO_MISMATCH',
  'TUX_INVENTORY_CANCEL_RESTOCK_MISMATCH',
  'TUX_ORDER_TRANSITION_PRECONDITION_MISMATCH',
  'TUX_CANONICAL_SNAPSHOT_INCOMPLETE',
  'TUX_DEVICE_NOT_AUTHORIZED',
  'TUX_PROTOCOL_CONFLICT',
] as const;

export type SyncDiagnosticStage =
  | 'canonical business day read failed'
  | 'conflict evidence submission failed'
  | 'envelope validation failed'
  | 'genuine conflict registration unavailable'
  | 'closed-day convergence receipt failed'
  | 'rejected materialization plan'
  | 'RPC failed'
  | 'worker session lease attach failed';

/** Never serialize an exception: PostgREST details/hints/messages may contain customer records. */
export function safeSyncDiagnostic(error: unknown): {
  code: string;
  reasonCode?: string;
} {
  const record =
    error !== null && typeof error === 'object'
      ? (error as { code?: unknown; message?: unknown })
      : {};
  const code = SAFE_DATABASE_CODES.find((candidate) => record.code === candidate) ?? 'UNCLASSIFIED';
  const message = typeof record.message === 'string' ? record.message : '';
  const domain = SAFE_DOMAIN_CODES.find((candidate) => message.includes(candidate));
  // These families are useful for triage, but never emit a dynamic suffix.
  const reasonCode =
    domain ??
    (message.includes('TUX_SYNC_')
      ? 'TUX_SYNC_REJECTED'
      : message.includes('TUX_CONFIGURATION_')
        ? 'TUX_CONFIGURATION_REJECTED'
        : undefined);
  return reasonCode ? { code, reasonCode } : { code };
}

export function logSyncFailure(stage: SyncDiagnosticStage, error: unknown): void {
  console.error(`operations-sync ${stage}`, safeSyncDiagnostic(error));
}
