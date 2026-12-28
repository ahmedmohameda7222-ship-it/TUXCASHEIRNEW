// Build the only admissible prepared-empty close intent. It is not a close RPC;
// the future server handler must re-read the same locked preview, check the
// exact zero local journal seal and complete canonical reconciliation atomically.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[a-f0-9]{64}$/;
export interface PreparedRecoveryFence {
  readonly shopId: string;
  readonly businessDayId: string;
  readonly activationId: string;
  readonly hydrationId: string;
  readonly writerEpoch: number;
  readonly sealId: string;
  readonly localFenceId: string;
  readonly highwater: number;
  readonly journalDigest: string;
  readonly draftsResolved: true;
  readonly previewFingerprint: string;
}
export interface ExplicitRecoveryCount {
  readonly paymentMethodId: string;
  readonly actualMinor: number;
  readonly varianceReason?: string;
}
function object(v: unknown) {
  if (!v || typeof v !== 'object' || Array.isArray(v))
    throw Error('Prepared recovery data invalid.');
  return v as Record<string, unknown>;
}
export function buildPreparedEmptyReconciliation(
  raw: unknown,
  proof: PreparedRecoveryFence,
  commandId: string,
  counts: readonly ExplicitRecoveryCount[],
) {
  const p = object(raw);
  if (
    p.state !== 'PREPARED_EMPTY_RECONCILIATION_REQUIRED' ||
    p.shopId !== proof.shopId ||
    p.businessDayId !== proof.businessDayId ||
    p.activationId !== proof.activationId ||
    p.hydrationId !== proof.hydrationId ||
    p.writerEpoch !== proof.writerEpoch ||
    p.genesisDigest !== proof.journalDigest ||
    p.fingerprint !== proof.previewFingerprint ||
    p.requiredHighwater !== 0 ||
    proof.highwater !== 0 ||
    proof.draftsResolved !== true ||
    ![
      proof.shopId,
      proof.businessDayId,
      proof.activationId,
      proof.hydrationId,
      proof.sealId,
      proof.localFenceId,
      commandId,
    ].every((v) => UUID.test(v)) ||
    !Number.isSafeInteger(proof.writerEpoch) ||
    proof.writerEpoch < 1 ||
    !SHA.test(proof.journalDigest) ||
    !SHA.test(proof.previewFingerprint) ||
    !Array.isArray(p.methods) ||
    p.methods.length < 1 ||
    p.methods.length > 100
  )
    throw Error('Exact empty prepared day and sealed journal required.');
  const methods = p.methods.map(object);
  const ids = methods.map((m) => m.paymentMethodId);
  if (
    new Set(ids).size !== ids.length ||
    methods.some(
      (m) =>
        typeof m.paymentMethodId !== 'string' ||
        !UUID.test(m.paymentMethodId) ||
        typeof m.label !== 'string' ||
        m.expectedMinor !== 0 ||
        !['CASH', 'DIGITAL', 'CARD'].includes(String(m.logicType)),
    ) ||
    methods.filter((m) => m.logicType === 'CASH').length !== 1 ||
    counts.length !== methods.length ||
    new Set(counts.map((c) => c.paymentMethodId)).size !== counts.length
  )
    throw Error('Enter physical counts for every payment method.');
  const normalized = methods.map((m) => {
    const c = counts.find((x) => x.paymentMethodId === m.paymentMethodId);
    if (
      !c ||
      !Number.isSafeInteger(c.actualMinor) ||
      c.actualMinor < 0 ||
      c.actualMinor > 999999999999999 ||
      (c.varianceReason !== undefined && typeof c.varianceReason !== 'string') ||
      (c.varianceReason?.trim().length ?? 0) > 500 ||
      (c.actualMinor !== 0 && !c.varianceReason?.trim())
    )
      throw Error('Enter explicit physical counts and variance reason.');
    return {
      paymentMethodId: c.paymentMethodId,
      actualMinor: c.actualMinor,
      ...(c.varianceReason?.trim() ? { varianceReason: c.varianceReason.trim() } : {}),
    };
  });
  return {
    state: 'EXPLICIT_EMPTY_RECONCILIATION' as const,
    shopId: proof.shopId,
    businessDayId: proof.businessDayId,
    activationId: proof.activationId,
    hydrationId: proof.hydrationId,
    writerEpoch: proof.writerEpoch,
    sealId: proof.sealId,
    localFenceId: proof.localFenceId,
    highwater: 0,
    draftsResolved: true as const,
    journalDigest: proof.journalDigest,
    fingerprint: proof.previewFingerprint,
    commandId,
    counts: normalized,
  };
}
