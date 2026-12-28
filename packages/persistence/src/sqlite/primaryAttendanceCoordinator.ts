import { randomUUID } from 'node:crypto';
import type { VerifiedWriterEpoch } from './primaryWriterJournal';
import type {
  AttendanceTransitionChoice,
  AttendanceTransitionRequest,
  AttendanceTransitionOutcome,
  DurableAttendanceTransition,
} from './primaryAttendanceTransition';
/** Main-only caller must hold authenticated current presence and exact target
 * identity. Presence secrets are stored in the OS secure session store, never
 * here; these inputs contain proof digests rather than raw secret bytes. */
export interface AttendanceActorCredentials {
  readonly currentPin: string | null;
  readonly targetPin: string | null;
}
export interface AttendanceTransitionDatabase {
  readAttendanceTransition(
    scope: VerifiedWriterEpoch,
    commandId?: string,
  ): Promise<DurableAttendanceTransition | null>;
  prepareAttendanceTransition(
    scope: VerifiedWriterEpoch,
    choice: AttendanceTransitionChoice,
    ids: { commandId: string; localFenceId: string },
  ): Promise<DurableAttendanceTransition>;
  acknowledgeAttendanceTransition(
    scope: VerifiedWriterEpoch,
    outcome: AttendanceTransitionOutcome,
  ): Promise<AttendanceTransitionOutcome>;
}
export interface AttendanceTransitionGateway {
  verifyActors(
    scope: VerifiedWriterEpoch,
    choice: AttendanceTransitionChoice,
    credentials: AttendanceActorCredentials,
  ): Promise<boolean>;
  readOutcome(
    scope: VerifiedWriterEpoch,
    commandId: string,
  ): Promise<AttendanceTransitionOutcome | null>;
  finalize(
    scope: VerifiedWriterEpoch,
    request: AttendanceTransitionRequest,
    credentials: AttendanceActorCredentials,
  ): Promise<AttendanceTransitionOutcome>;
}
interface Input {
  database: AttendanceTransitionDatabase;
  gateway: AttendanceTransitionGateway;
  scope: VerifiedWriterEpoch;
  credentials: AttendanceActorCredentials;
}
/** An explicit online action, not worker login or background recovery. Typed
 * auth before durable barrier, immutable request before mutating RPC. */
export async function beginPrimaryAttendanceTransition(
  input: Input & { choice: AttendanceTransitionChoice },
): Promise<AttendanceTransitionOutcome> {
  if (await input.database.readAttendanceTransition(input.scope))
    throw Error('Resume original pending attendance transition.');
  if ((await input.gateway.verifyActors(input.scope, input.choice, input.credentials)) !== true)
    throw Error('Attendance actor PIN verification failed.');
  await input.database.prepareAttendanceTransition(input.scope, input.choice, {
    commandId: randomUUID(),
    localFenceId: randomUUID(),
  });
  return resumePrimaryAttendanceTransition(input);
}
/** Crash/lost response: canonical readback wins; otherwise retry exactly the
 * original command with fresh PIN, never guess shift or create new identity. */
export async function resumePrimaryAttendanceTransition(
  input: Input,
): Promise<AttendanceTransitionOutcome> {
  const pending = await input.database.readAttendanceTransition(input.scope);
  if (!pending || pending.state !== 'PENDING') throw Error('No pending attendance transition.');
  const prior = await input.gateway.readOutcome(input.scope, pending.request.commandId);
  if (prior !== null) return input.database.acknowledgeAttendanceTransition(input.scope, prior);
  const outcome = await input.gateway.finalize(input.scope, pending.request, input.credentials);
  return input.database.acknowledgeAttendanceTransition(input.scope, outcome);
}
