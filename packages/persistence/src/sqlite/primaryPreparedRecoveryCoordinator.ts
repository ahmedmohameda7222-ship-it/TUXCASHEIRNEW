import { randomUUID } from 'node:crypto';
import type { WorkerId } from '@tux/domain';
import type { LocalOpeningIntent } from './primaryOpenPreparation';
import type { VerifiedWriterEpoch } from './primaryWriterJournal';
import type { CanonicalManagedClose } from './primaryManagedClose';
import {
  validatePreparedRecoveryPreview,
  type DurablePreparedRecovery,
  type PreparedRecoveryCount,
  type PreparedRecoveryIntent,
} from './primaryPreparedRecoveryIntent';
/** Main process only. The gateway authenticates the bound primary through BFF. */
export interface PreparedRecoveryGateway {
  readPreparedRecovery(scope: VerifiedWriterEpoch): Promise<unknown>;
  verifyPreparedRecoveryActor(
    scope: VerifiedWriterEpoch,
    workerId: WorkerId,
    pin: string,
  ): Promise<boolean>;
  readFinalClose(scope: VerifiedWriterEpoch): Promise<CanonicalManagedClose | null>;
  finalizePreparedRecovery(
    scope: VerifiedWriterEpoch,
    request: PreparedRecoveryIntent,
    pin: string,
  ): Promise<CanonicalManagedClose>;
}
export interface PreparedRecoveryDatabase {
  readPreparedRecoveryIntent(scope: VerifiedWriterEpoch): Promise<DurablePreparedRecovery | null>;
  preparePreparedRecoveryIntent(
    scope: VerifiedWriterEpoch,
    opening: LocalOpeningIntent,
    actor: WorkerId,
    ids: { commandId: string; sealId: string; localFenceId: string },
    preview: unknown,
    counts: readonly PreparedRecoveryCount[],
  ): Promise<DurablePreparedRecovery>;
  acknowledgePreparedRecoveryIntent(
    scope: VerifiedWriterEpoch,
    outcome: CanonicalManagedClose,
  ): Promise<CanonicalManagedClose>;
}
interface RecoveryInput {
  database: PreparedRecoveryDatabase;
  gateway: PreparedRecoveryGateway;
  scope: VerifiedWriterEpoch;
  workerId: WorkerId;
  pin: string;
}
/** Explicit authenticated action with the fingerprint shown to worker; no automatic count or fallback. */
export async function beginExplicitPreparedRecovery(
  input: RecoveryInput & {
    opening: LocalOpeningIntent;
    previewFingerprint: string;
    counts: readonly PreparedRecoveryCount[];
  },
): Promise<CanonicalManagedClose> {
  if (await input.database.readPreparedRecoveryIntent(input.scope))
    throw Error('Existing prepared recovery must be resumed without changing counts.');
  const preview = validatePreparedRecoveryPreview(
    input.scope,
    await input.gateway.readPreparedRecovery(input.scope),
  );
  if (preview.fingerprint !== input.previewFingerprint)
    throw Error('Prepared recovery preview changed. Review physical counts again.');
  if (
    (await input.gateway.verifyPreparedRecoveryActor(input.scope, input.workerId, input.pin)) !==
    true
  )
    throw Error('Prepared recovery worker authentication failed.');
  await input.database.preparePreparedRecoveryIntent(
    input.scope,
    input.opening,
    input.workerId,
    { commandId: randomUUID(), sealId: randomUUID(), localFenceId: randomUUID() },
    preview,
    input.counts,
  );
  return resumePreparedRecovery(input);
}
/** Explicit retry after crash/lost ACK. Missing readback never proves no side effect;
 * never replace identity. PIN stays in process memory. */
export async function resumePreparedRecovery(input: RecoveryInput): Promise<CanonicalManagedClose> {
  const record = await input.database.readPreparedRecoveryIntent(input.scope);
  if (!record) throw Error('No durable prepared recovery intent. Review day before continuing.');
  if (record.request.expectedWorkerId !== input.workerId)
    throw Error('Original prepared recovery worker must authenticate.');
  if (record.state === 'ACKED') return record.outcome;
  const outcome = await input.gateway.readFinalClose(input.scope);
  if (outcome !== null)
    return input.database.acknowledgePreparedRecoveryIntent(input.scope, outcome);
  const result = await input.gateway.finalizePreparedRecovery(
    input.scope,
    record.request,
    input.pin,
  );
  return input.database.acknowledgePreparedRecoveryIntent(input.scope, result);
}
