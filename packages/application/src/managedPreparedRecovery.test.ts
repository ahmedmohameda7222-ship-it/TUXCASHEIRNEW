import { expect, it } from 'vitest';
import { buildPreparedEmptyReconciliation } from './managedPreparedRecovery';
const shopId = '11111111-1111-4111-8111-111111111111',
  businessDayId = '22222222-2222-4222-8222-222222222222',
  activationId = '33333333-3333-4333-8333-333333333333',
  hydrationId = '44444444-4444-4444-8444-444444444444',
  sealId = '55555555-5555-4555-8555-555555555555',
  localFenceId = '66666666-6666-4666-8666-666666666666',
  paymentMethodId = '77777777-7777-4777-8777-777777777777',
  commandId = '88888888-8888-4888-8888-888888888888',
  genesisDigest = 'a'.repeat(64),
  fingerprint = 'b'.repeat(64);
const preview = {
  state: 'PREPARED_EMPTY_RECONCILIATION_REQUIRED',
  shopId,
  businessDayId,
  activationId,
  hydrationId,
  writerEpoch: 8,
  genesisDigest,
  requiredHighwater: 0,
  fingerprint,
  methods: [{ paymentMethodId, label: 'Cash', logicType: 'CASH', expectedMinor: 0 }],
};
const proof = {
  shopId,
  businessDayId,
  activationId,
  hydrationId,
  writerEpoch: 8,
  sealId,
  localFenceId,
  highwater: 0,
  journalDigest: genesisDigest,
  previewFingerprint: fingerprint,
  draftsResolved: true as const,
};
it('requires exact server preview + native fence + explicitly entered physical payment counts, never defaults to zero', () => {
  expect(() => buildPreparedEmptyReconciliation(preview, proof, commandId, [])).toThrow();
  expect(() =>
    buildPreparedEmptyReconciliation(preview, proof, commandId, [
      { paymentMethodId, actualMinor: 100 },
    ]),
  ).toThrow();
  expect(() =>
    buildPreparedEmptyReconciliation(preview, { ...proof, highwater: 1 }, commandId, [
      { paymentMethodId, actualMinor: 0 },
    ]),
  ).toThrow();
  expect(() =>
    buildPreparedEmptyReconciliation({ ...preview, activationId: commandId }, proof, commandId, [
      { paymentMethodId, actualMinor: 0 },
    ]),
  ).toThrow();
  expect(
    buildPreparedEmptyReconciliation(preview, proof, commandId, [
      { paymentMethodId, actualMinor: 100, varianceReason: 'Physical cash counted' },
    ]),
  ).toMatchObject({
    state: 'EXPLICIT_EMPTY_RECONCILIATION',
    shopId,
    businessDayId,
    activationId,
    sealId,
    localFenceId,
    highwater: 0,
    journalDigest: genesisDigest,
    fingerprint,
    commandId,
    counts: [{ paymentMethodId, actualMinor: 100, varianceReason: 'Physical cash counted' }],
  });
});
