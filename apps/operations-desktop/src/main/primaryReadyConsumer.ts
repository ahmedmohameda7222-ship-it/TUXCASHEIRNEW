// Dormant transport/consumer for the first supported typed command only.
// Never expose or start this consumer before complete epoch activation,
// versioned predecessor transport, canonical projection and closure gates.
import type {
  VerifiedPrimaryReadyCommand,
  VerifiedPrimaryDoneCommand,
  VerifiedPrimaryPosPlacement,
  PrimaryReadyCommandOutcome,
} from '@tux/application';
import {
  parseEntityId,
  parseOrderDraft,
  instant,
  businessDayRequiresRecovery,
  type JsonValue,
  type ShopId,
  type BusinessDayId,
  type DeviceId,
  type WorkerId,
  type WorkerSessionId,
  type OrderId,
} from '@tux/domain';
import { createHash, randomUUID } from 'node:crypto';
import { VerifiedPrimaryPosRejectedError } from '@tux/application';
import type {
  PrimaryNegativeReceipt,
  PrimaryPosRejectionReason,
  PendingLocalPosWork,
  PendingLocalTypedWork,
  LocalOpeningIntent,
  ServerPreparedOpening,
  LocalHydrationProof,
  LocalStockBaselineProof,
  InitialAttendanceRequest,
  PreparedInitialAttendance,
  InitialAttendanceProof,
  CanonicalManagedClose,
  PreparedActivationProof,
  CanonicalPrimaryActivation,
  LocalActivationIntent,
} from '@tux/persistence/sqlite';
import type { SupabaseDeviceSessionRecord } from '@tux/sync';
import { closeStatus, closeDigest, closeInteger, type CloseStatus } from '@tux/sync';

interface WriterScope {
  readonly shopId: ShopId;
  readonly businessDayId: BusinessDayId;
  readonly writerDeviceId: DeviceId;
  readonly writerEpoch: number;
  readonly activationId: string;
}
interface SessionManager {
  requiredSession(): Promise<SupabaseDeviceSessionRecord>;
  authorizationHeadersFor(session: SupabaseDeviceSessionRecord): Readonly<Record<string, string>>;
}
const SHA = /^[0-9a-f]{64}$/;
function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid primary Ready response.');
  return value as Record<string, unknown>;
}
function uuid(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Invalid primary Ready identity.');
  return parseEntityId(value);
}
type SettlementCommand = VerifiedPrimaryReadyCommand | VerifiedPrimaryDoneCommand;
type ManagedCommand = SettlementCommand | VerifiedPrimaryPosPlacement;
function commandFromClaim(
  scope: WriterScope,
  value: unknown,
  allowDone = false,
): SettlementCommand | null {
  if (value === null) return null;
  const claim = record(value),
    input = record(claim['input']),
    revision = claim['expectedOrderRevision'],
    digest = claim['inputDigest'],
    kind = claim['kind'],
    config = claim['expectedConfigurationVersion'];
  if (
    claim['state'] !== 'CLAIMED' ||
    (kind !== 'READY_FOR_PICKUP' && !(allowDone && kind === 'MARK_DONE')) ||
    claim['receiptIds'] !== null ||
    claim['reason'] !== null ||
    (kind === 'READY_FOR_PICKUP'
      ? config !== null
      : typeof config !== 'number' || !Number.isSafeInteger(config) || config < 1) ||
    typeof revision !== 'number' ||
    !Number.isSafeInteger(revision) ||
    revision < 0 ||
    typeof digest !== 'string' ||
    !SHA.test(digest) ||
    Object.keys(input).length !== 1 ||
    !Object.hasOwn(input, 'orderId')
  )
    throw new Error('Unsupported or invalid primary Ready claim. Preserve pending work.');
  return {
    ...scope,
    ...(kind === 'MARK_DONE'
      ? { kind: 'MARK_DONE' as const, expectedConfigurationVersion: config as number }
      : { kind: 'READY_FOR_PICKUP' as const, expectedConfigurationVersion: null }),
    source: 'SECONDARY',
    commandId: uuid(claim['commandId']),
    workerId: parseEntityId<WorkerId>(uuid(claim['workerId'])),
    requesterDeviceId: parseEntityId<DeviceId>(uuid(claim['requesterDeviceId'])),
    input: { orderId: parseEntityId<OrderId>(uuid(input['orderId'])) },
    expectedOrderRevision: revision,
    serverInputDigest: digest,
  };
}

export class PrimaryReadyHttpGateway {
  readonly #endpoint: string;
  readonly #sessionManager: SessionManager;
  readonly #fetcher: typeof fetch;
  constructor(input: {
    readonly projectUrl: string;
    readonly managedGatewayOrigin?: string;
    readonly sessionManager: SessionManager;
    readonly fetcher?: typeof fetch;
  }) {
    const url = new URL(input.projectUrl);
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '')
      throw new Error('Primary Ready gateway requires a secure project origin.');
    if (input.managedGatewayOrigin !== undefined) {
      const gateway = new URL(input.managedGatewayOrigin);
      if (gateway.protocol !== 'https:' || gateway.username || gateway.password)
        throw Error('Managed primary gateway requires HTTPS.');
      this.#endpoint = gateway.origin + '/api/operations-multidevice-primary';
    } else this.#endpoint = url.origin + '/functions/v1/operations-multidevice';
    this.#sessionManager = input.sessionManager;
    this.#fetcher = input.fetcher ?? globalThis.fetch.bind(globalThis);
  }
  async #request(scope: WriterScope, body: Readonly<Record<string, unknown>>): Promise<unknown> {
    const session = await this.#sessionManager.requiredSession();
    if (
      session.shopId !== scope.shopId ||
      session.deviceId !== scope.writerDeviceId ||
      !Number.isSafeInteger(scope.writerEpoch) ||
      scope.writerEpoch < 1
    )
      throw new Error('Primary Ready device/session scope mismatch.');
    // Never send worker identity, access token or arbitrary RPC names in the body.
    const response = await this.#fetcher(this.#endpoint, {
      method: 'POST',
      headers: {
        ...this.#sessionManager.authorizationHeadersFor(session),
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({ ...body, dayId: scope.businessDayId, epoch: scope.writerEpoch }),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok)
      throw new Error(
        `Primary Ready gateway failed HTTP ${response.status}. Preserve local events.`,
      );
    return response.json();
  }
  async #openingRequest(
    intent: Pick<LocalOpeningIntent,'shopId'|'deviceId'>,
    body: Record<string, unknown>,
  ): Promise<unknown> {
    const session = await this.#sessionManager.requiredSession();
    if (session.shopId !== intent.shopId || session.deviceId !== intent.deviceId)
      throw Error('Primary opening session mismatch.');
    const response = await this.#fetcher(this.#endpoint, {
      method: 'POST',
      headers: {
        ...this.#sessionManager.authorizationHeadersFor(session),
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify(body),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok)
      throw Error('Prepared opening could not be verified; preserve saved opening intent.');
    return response.json();
  }
  async preparePrimaryOpen(
    intent: LocalOpeningIntent,
    pin: string,
  ): Promise<
    | ServerPreparedOpening
    | {
        state: 'RECOVERY_REQUIRED';
        businessDayId: BusinessDayId;
        requiresPreviousDayClose: boolean;
      }
  > {
    if (!/^\d{4,12}$/.test(pin)) throw Error('Enter a valid worker PIN.');
    const value = record(
      await this.#openingRequest(intent, {
        action: 'PREPARE_PRIMARY_OPEN',
        pin,
        activationId: intent.activationId,
      }),
    );
    const day = parseEntityId<BusinessDayId>(uuid(value['businessDayId'])),
      overdue = value['requiresPreviousDayClose'];
    if (typeof overdue !== 'boolean') throw Error('Prepared opening cutoff missing.');
    if (value['state'] === 'RECOVERY_REQUIRED')
      return { state: 'RECOVERY_REQUIRED', businessDayId: day, requiresPreviousDayClose: overdue };
    const epoch = value['writerEpoch'],
      config = value['configurationVersion'];
    if (
      value['state'] !== 'SERVER_PREPARED' ||
      value['shopId'] !== intent.shopId ||
      value['writerDeviceId'] !== intent.deviceId ||
      value['activationId'] !== intent.activationId ||
      value['workerId'] !== intent.workerId ||
      typeof epoch !== 'number' ||
      !Number.isSafeInteger(epoch) ||
      epoch < 1 ||
      typeof config !== 'number' ||
      !Number.isSafeInteger(config) ||
      config < 1 ||
      typeof value['startedAt'] !== 'string' ||
      typeof value['serverNow'] !== 'string'
    )
      throw Error('Prepared opening scope mismatch.');
    return {
      state: 'SERVER_PREPARED',
      shopId: intent.shopId,
      businessDayId: day,
      writerDeviceId: intent.deviceId,
      writerEpoch: epoch,
      activationId: intent.activationId,
      workerId: intent.workerId,
      configurationVersion: config,
      startedAt: instant(value['startedAt']),
      serverNow: instant(value['serverNow']),
      requiresPreviousDayClose: overdue,
    };
  }
  async acknowledgePrimaryHydration(intent: LocalOpeningIntent, proof: LocalHydrationProof) {
    if (
      proof.activationId !== intent.activationId ||
      proof.hydrationId !== intent.hydrationId ||
      !SHA.test(proof.genesisDigest)
    )
      throw Error('Hydration proof scope mismatch.');
    const result = record(
      await this.#openingRequest(intent, {
        action: 'ACK_PRIMARY_HYDRATION',
        activationId: proof.activationId,
        hydrationId: proof.hydrationId,
        genesisDigest: proof.genesisDigest,
      }),
    );
    if (
      result['state'] !== 'LOCAL_HYDRATION_RECORDED' ||
      result['businessDayId'] !== proof.businessDayId ||
      result['activationId'] !== proof.activationId ||
      result['hydrationId'] !== proof.hydrationId ||
      result['genesisDigest'] !== proof.genesisDigest
    )
      throw Error('Hydration ACK mismatch. Preserve local opening evidence.');
  }
  async acknowledgePrimaryStockBaseline(
    intent: LocalOpeningIntent,
    proof: LocalStockBaselineProof,
  ): Promise<'BASELINE_RECORDED' | 'SYNC_REQUIRED'> {
    if (proof.activationId !== intent.activationId || !SHA.test(proof.digest))
      throw Error('Stock proof scope mismatch.');
    uuid(proof.proofId);
    const result = record(
      await this.#openingRequest(intent, { action: 'ACK_PRIMARY_STOCK_BASELINE', ...proof }),
    );
    if (result['state'] === 'SYNC_REQUIRED') return 'SYNC_REQUIRED';
    if (
      result['state'] !== 'BASELINE_RECORDED' ||
      result['proofId'] !== proof.proofId ||
      result['activationId'] !== proof.activationId ||
      result['watermark'] !== proof.watermark ||
      result['digest'] !== proof.digest
    )
      throw Error('Stock baseline acknowledgment mismatch. Preserve local evidence.');
    return 'BASELINE_RECORDED';
  }
  async prepareInitialAttendance(
    intent: LocalOpeningIntent,
    request: InitialAttendanceRequest,
    pin: string,
  ): Promise<
    | PreparedInitialAttendance
    | ({ state: 'SYNC_REQUIRED' } & InitialAttendanceRequest)
    | { state: 'RECOVERY_REQUIRED'; businessDayId: BusinessDayId; requiresPreviousDayClose: true }
  > {
    if (request.activationId !== intent.activationId || !/^\d{4,12}$/.test(pin))
      throw Error('Initial attendance scope invalid.');
    const value = record(
      await this.#openingRequest(intent, { action: 'PREPARE_INITIAL_ATTENDANCE', pin, ...request }),
    );
    if (value['state'] === 'SYNC_REQUIRED') {
      if (
        value['activationId'] !== request.activationId ||
        value['stockProofId'] !== request.stockProofId ||
        value['configurationVersion'] !== request.configurationVersion
      )
        throw Error('Attendance stale response mismatch.');
      return { state: 'SYNC_REQUIRED', ...request };
    }
    const day = parseEntityId<BusinessDayId>(uuid(value['businessDayId']));
    if (value['state'] === 'RECOVERY_REQUIRED' && value['requiresPreviousDayClose'] === true)
      return { state: 'RECOVERY_REQUIRED', businessDayId: day, requiresPreviousDayClose: true };
    if (
      value['state'] !== 'ATTENDANCE_PREPARED' ||
      value['shopId'] !== intent.shopId ||
      value['activationId'] !== request.activationId ||
      value['workerId'] !== intent.workerId ||
      value['stockProofId'] !== request.stockProofId ||
      value['configurationVersion'] !== request.configurationVersion ||
      typeof value['startedAt'] !== 'string' ||
      typeof value['reservationOnly'] !== 'boolean' ||
      typeof value['requiresPreviousDayClose'] !== 'boolean'
    )
      throw Error('Canonical attendance scope mismatch.');
    return {
      state: 'ATTENDANCE_PREPARED',
      ...request,
      shopId: intent.shopId,
      businessDayId: day,
      workerId: intent.workerId,
      workerSessionId: parseEntityId<WorkerSessionId>(uuid(value['workerSessionId'])),
      startedAt: instant(value['startedAt']),
      reservationOnly:value['reservationOnly'],
      requiresPreviousDayClose: value['requiresPreviousDayClose'],
    };
  }
  async acknowledgeInitialAttendance(intent: LocalOpeningIntent, proof: InitialAttendanceProof) {
    if (proof.activationId !== intent.activationId || !SHA.test(proof.digest))
      throw Error('Initial attendance proof invalid.');
    const response = record(
      await this.#openingRequest(intent, { action: 'ACK_INITIAL_ATTENDANCE', ...proof }),
    );
    if (
      response['state'] !== 'ATTENDANCE_RECORDED' ||
      response['activationId'] !== proof.activationId ||
      response['workerSessionId'] !== proof.workerSessionId ||
      response['digest'] !== proof.digest
    )
      throw Error('Attendance acknowledgment mismatch. Preserve local evidence.');
  }
  async readPrimaryClock(intent: LocalOpeningIntent, businessDayId: BusinessDayId) {
    const response = record(
      await this.#openingRequest(intent, {
        action: 'READ_PRIMARY_CLOCK',
        activationId: intent.activationId,
        businessDayId,
      }),
    );
    if (
      response['shopId'] !== intent.shopId ||
      response['businessDayId'] !== businessDayId ||
      response['activationId'] !== intent.activationId ||
      typeof response['startedAt'] !== 'string' ||
      typeof response['serverNow'] !== 'string' ||
      typeof response['requiresPreviousDayClose'] !== 'boolean'
    )
      throw Error('Canonical clock identity mismatch.');
    const startedAt = instant(response['startedAt']),
      serverNow = instant(response['serverNow']);
    if (businessDayRequiresRecovery(startedAt, serverNow) !== response['requiresPreviousDayClose'])
      throw Error('Canonical cutoff disagrees. Refresh connection.');
    return { businessDayId, startedAt, serverNow };
  }
  async discoverPrimary(): Promise<WriterScope | null> {
    const session = await this.#sessionManager.requiredSession();
    const response = await this.#fetcher(this.#endpoint, {
      method: 'POST',
      headers: {
        ...this.#sessionManager.authorizationHeadersFor(session),
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({ action: 'DISCOVER_PRIMARY_DAY' }),
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    if (response.status === 404) return null;
    if (!response.ok) throw Error('Managed primary discovery unavailable.');
    const data = record(await response.json()),
      epoch = data['epoch'];
    if (
      data['writerRole'] !== 'PRIMARY' ||
      data['shopId'] !== session.shopId ||
      data['deviceId'] !== session.deviceId ||
      typeof epoch !== 'number' ||
      !Number.isSafeInteger(epoch) ||
      epoch < 1
    )
      throw Error('Managed primary discovery scope mismatch.');
    return {
      shopId: session.shopId,
      writerDeviceId: parseEntityId<DeviceId>(session.deviceId),
      businessDayId: parseEntityId<BusinessDayId>(uuid(data['businessDayId'])),
      writerEpoch: epoch,
      activationId: uuid(data['activationId']),
    };
  }
  async verifyManagedPrimaryPin(pin:string):Promise<WorkerId>{
    if(!/^\d{4,12}$/.test(pin))throw Error('Enter worker PIN.');
    const session=await this.#sessionManager.requiredSession(),result=record(await this.#openingRequest({shopId:session.shopId,deviceId:parseEntityId<DeviceId>(uuid(session.deviceId))},{action:'VERIFY_MANAGED_PRIMARY_PIN',pin}));
    return parseEntityId<WorkerId>(uuid(result['workerId']));
  }
  async preflightPrimaryActivation(intent:LocalActivationIntent,pin:string):Promise<PreparedActivationProof|{state:'SYNC_REQUIRED'|'RECOVERY_REQUIRED';businessDayId:BusinessDayId;attemptId:string}>{
    if(!/^\d{4,12}$/.test(pin))throw Error('Enter worker PIN.');
    const c=record(await this.#openingRequest({shopId:intent.shopId,deviceId:intent.writerDeviceId},{action:'PREFLIGHT_ACTIVATION',activationId:intent.activationId,expectedWorkerId:intent.workerId,attemptId:intent.attemptId,hydrationId:intent.hydrationId,genesisDigest:intent.genesisDigest,stockProofId:intent.stockProofId,configurationVersion:intent.configurationVersion,workerSessionId:intent.workerSessionId,attendanceDigest:intent.attendanceDigest,pin}));
    if(c['businessDayId']!==intent.businessDayId||c['attemptId']!==intent.attemptId)throw Error('Activation response scope mismatch.');
    if(c['state']==='SYNC_REQUIRED'||c['state']==='RECOVERY_REQUIRED')return {state:c['state'],businessDayId:intent.businessDayId,attemptId:intent.attemptId};
    if(c['state']!=='PREFLIGHT_VERIFIED_NOT_ACTIVE'||c['shopId']!==intent.shopId||c['writerDeviceId']!==intent.writerDeviceId||c['writerEpoch']!==intent.writerEpoch||c['activationId']!==intent.activationId||c['workerId']!==intent.workerId||c['workerSessionId']!==intent.workerSessionId||c['hydrationId']!==intent.hydrationId||c['genesisDigest']!==intent.genesisDigest||c['stockProofId']!==intent.stockProofId||c['configurationVersion']!==intent.configurationVersion||c['attendanceDigest']!==intent.attendanceDigest)throw Error('Exact primary activation proof mismatch.');
    return {...intent,state:'PREFLIGHT_VERIFIED_NOT_ACTIVE',proofDigest:closeDigest(c['proofDigest'])};
  }
  async commitPrimaryActivation(proof:PreparedActivationProof,pin:string):Promise<CanonicalPrimaryActivation|{state:'SYNC_REQUIRED'|'RECOVERY_REQUIRED';businessDayId:BusinessDayId;attemptId:string}>{
    if(!/^\d{4,12}$/.test(pin))throw Error('Enter worker PIN.');
    const c=record(await this.#openingRequest({shopId:proof.shopId,deviceId:proof.writerDeviceId},{action:'COMMIT_ACTIVATION',activationId:proof.activationId,expectedWorkerId:proof.workerId,attemptId:proof.attemptId,proofDigest:proof.proofDigest,pin}));
    if(c['businessDayId']!==proof.businessDayId||c['attemptId']!==proof.attemptId)throw Error('Canonical activation scope mismatch.');
    if(c['state']==='SYNC_REQUIRED'||c['state']==='RECOVERY_REQUIRED')return {state:c['state'],businessDayId:proof.businessDayId,attemptId:proof.attemptId};
    if(c['state']!=='SERVER_ACTIVATED'||c['shopId']!==proof.shopId||c['writerDeviceId']!==proof.writerDeviceId||c['writerEpoch']!==proof.writerEpoch||c['activationId']!==proof.activationId||c['workerId']!==proof.workerId||c['workerSessionId']!==proof.workerSessionId||c['proofDigest']!==proof.proofDigest||c['configurationVersion']!==proof.configurationVersion||c['stockProofId']!==proof.stockProofId||typeof c['startedAt']!=='string')throw Error('Canonical activation outcome mismatch.');
    return {state:'SERVER_ACTIVATED',shopId:proof.shopId,businessDayId:proof.businessDayId,writerDeviceId:proof.writerDeviceId,writerEpoch:proof.writerEpoch,activationId:proof.activationId,attemptId:proof.attemptId,proofDigest:proof.proofDigest,workerId:proof.workerId,workerSessionId:proof.workerSessionId,configurationVersion:proof.configurationVersion,stockProofId:proof.stockProofId,startedAt:instant(c['startedAt'])};
  }
  async verifyPreparedRecoveryActor(scope:WriterScope,expectedWorkerId:string,pin:string):Promise<boolean>{
    uuid(expectedWorkerId);if(!/^\d{4,12}$/.test(pin))return false;
    const result=record(await this.#request(scope,{action:'VERIFY_PREPARED_RECOVERY_ACTOR',activationId:scope.activationId,expectedWorkerId,pin}));return result['verified']===true;
  }
  async readPreparedRecovery(scope: WriterScope) {
    const result = record(
      await this.#request(scope, {
        action: 'READ_PREPARED_RECOVERY',
        activationId: scope.activationId,
      }),
    );
    if (
      result['businessDayId'] !== scope.businessDayId ||
      result['activationId'] !== scope.activationId ||
      ('writerEpoch' in result && result['writerEpoch'] !== scope.writerEpoch)
    )
      throw Error('Prepared recovery scope mismatch.');
    return result;
  }
  async finalizePreparedRecovery(
    scope: WriterScope,
    input: {
      expectedWorkerId: string;
      commandId: string;
      fingerprint: string;
      sealId: string;
      localFenceId: string;
      highwater: 0;
      journalDigest: string;
      draftsResolved: true;
      counts: readonly unknown[];
    },
    pin: string,
  ): Promise<CanonicalManagedClose> {
    if (!/^\d{4,12}$/.test(pin)) throw Error('Enter worker PIN.');
    const c = record(
      await this.#request(scope, {
        action: 'FINALIZE_PREPARED_RECOVERY',
        activationId: scope.activationId,
        ...input,
        pin,
      }),
    );
    if (
      c['state'] !== 'CLOSED' ||
      c['shopId'] !== scope.shopId ||
      c['businessDayId'] !== scope.businessDayId ||
      c['writerDeviceId'] !== scope.writerDeviceId ||
      c['writerEpoch'] !== scope.writerEpoch ||
      c['activationId'] !== scope.activationId ||
      c['endedByWorkerId'] !== input.expectedWorkerId ||
      c['sealId'] !== input.sealId ||
      c['localFenceId'] !== input.localFenceId ||
      c['highwater'] !== 0 ||
      c['journalDigest'] !== input.journalDigest
    )
      throw Error('Prepared final close outcome scope mismatch. Preserve local evidence.');
    return c as unknown as CanonicalManagedClose;
  }
  async readFinalClose(scope: WriterScope): Promise<CanonicalManagedClose | null> {
    const raw = await this.#request(scope, { action: 'READ_FINAL_CLOSE' });
    if (raw === null) return null;
    const c = record(raw);
    if (
      c['state'] !== 'CLOSED' ||
      c['shopId'] !== scope.shopId ||
      c['businessDayId'] !== scope.businessDayId ||
      c['writerDeviceId'] !== scope.writerDeviceId ||
      c['writerEpoch'] !== scope.writerEpoch ||
      c['activationId'] !== scope.activationId
    )
      throw Error('Canonical final close scope mismatch. Preserve local evidence.');
    uuid(c['sealId']);
    uuid(c['localFenceId']);
    closeDigest(c['journalDigest']);
    closeInteger(c['highwater'], 0, 1000000);
    closeInteger(c['lastAllocatedDisplayOrderNo'], 0, Number.MAX_SAFE_INTEGER);
    // SQLite independently validates every reconciliation/session and exact seal.
    return c as unknown as CanonicalManagedClose;
  }
  async primaryCloseStatus(scope: WriterScope): Promise<CloseStatus | null> {
    const value = await this.#request(scope, { action: 'PRIMARY_CLOSE_STATUS' });
    if (value === null) return null;
    const parsed = closeStatus(value, scope.businessDayId);
    if (parsed.epoch !== scope.writerEpoch) throw new Error('Close writer epoch mismatch.');
    return parsed;
  }
  async requestFinalCloseFreeze(scope: WriterScope, sealId: string) {
    uuid(sealId);
    const value = await this.#request(scope, { action: 'PRIMARY_CLOSE_FREEZE', sealId });
    if (value !== 'FINAL_SEAL_REQUESTED' && value !== 'JOURNAL_VERIFIED')
      throw new Error('Final close freeze not confirmed.');
    return value;
  }
  async verifyCloseProof(scope: WriterScope, proof: CloseProof) {
    if (proof.writerEpoch !== scope.writerEpoch || proof.draftsResolved !== true)
      throw new Error('Strict close proof scope mismatch.');
    uuid(proof.sealId);
    uuid(proof.localFenceId);
    closeDigest(proof.journalDigest);
    closeInteger(proof.highwater, 0, 1000000);
    const value = await this.#request(scope, {
      action: 'PRIMARY_CLOSE_VERIFY',
      sealId: proof.sealId,
      localFenceId: proof.localFenceId,
      highwater: proof.highwater,
      journalDigest: proof.journalDigest,
      draftsResolved: true,
    });
    if (value !== 'JOURNAL_VERIFIED') throw new Error('Journal proof not confirmed.');
    return value;
  }
  async claim(scope: WriterScope): Promise<VerifiedPrimaryReadyCommand | null> {
    const claim = commandFromClaim(scope, await this.#request(scope, { action: 'CLAIM_READY' }));
    if (claim?.kind === 'MARK_DONE') throw new Error('Unsupported Ready claim.');
    return claim;
  }
  async claimSettlement(scope: WriterScope): Promise<SettlementCommand | null> {
    return commandFromClaim(
      scope,
      await this.#request(scope, { action: 'CLAIM_SETTLEMENT' }),
      true,
    );
  }
  async claimManaged(scope: WriterScope): Promise<ManagedCommand | null> {
    const value = await this.#request(scope, { action: 'CLAIM_MANAGED' });
    if (value === null) return null;
    const c = record(value);
    if (c['kind'] !== 'PLACE_ORDER') return commandFromClaim(scope, value, true);
    const input = record(c['input']),
      config = c['expectedConfigurationVersion'],
      digest = c['inputDigest'];
    if (
      c['state'] !== 'CLAIMED' ||
      c['expectedOrderRevision'] !== null ||
      c['receiptIds'] !== null ||
      c['reason'] !== null ||
      Object.keys(input).length !== 1 ||
      !Object.hasOwn(input, 'draft') ||
      typeof config !== 'number' ||
      !Number.isSafeInteger(config) ||
      config < 1 ||
      typeof digest !== 'string' ||
      !SHA.test(digest)
    )
      throw Error('Invalid managed POS claim.');
    const draft = parseOrderDraft(input['draft']);
    if (draft.shopId !== scope.shopId || draft.businessDayId !== scope.businessDayId)
      throw Error('Managed POS claim draft scope mismatch.');
    return {
      ...scope,
      kind: 'PLACE_ORDER',
      source: 'SECONDARY',
      commandId: uuid(c['commandId']),
      workerId: parseEntityId<WorkerId>(uuid(c['workerId'])),
      requesterDeviceId: parseEntityId<DeviceId>(uuid(c['requesterDeviceId'])),
      input: JSON.parse(JSON.stringify({ draft })) as JsonValue,
      expectedOrderRevision: null,
      expectedConfigurationVersion: config,
      serverInputDigest: digest,
    };
  }
  async materializeLocalTyped(scope: WriterScope, proof: PendingLocalTypedWork, envelope: unknown) {
    const c = proof.command;
    if (
      c.shopId !== scope.shopId ||
      c.businessDayId !== scope.businessDayId ||
      c.writerDeviceId !== scope.writerDeviceId ||
      c.writerEpoch !== scope.writerEpoch ||
      c.activationId !== scope.activationId ||
      c.source !== 'LOCAL'
    )
      throw Error('Local typed command scope mismatch.');
    const row = record(envelope),
      payload = record(row['payload']);
    if (
      c.kind === 'PLACE_ORDER' ||
      (c.kind === 'MARK_DONE' && record(payload['order'])['source'] === 'POS')
    ) {
      if (c.expectedConfigurationVersion === null) throw Error('Local POS configuration missing.');
      return this.materializeLocalPos(
        scope,
        {
          ...proof,
          commandId: c.commandId,
          kind: c.kind,
          configurationVersion: c.expectedConfigurationVersion,
          expectedOrderRevision: c.expectedOrderRevision,
          input: c.input,
        },
        envelope,
      );
    }
    if (['RECORD_EXPENSE', 'EDIT_EXPENSE', 'DELETE_EXPENSE'].includes(c.kind))
      return this.#request(scope, {
        action: 'MATERIALIZE_LOCAL_EXPENSE',
        commandId: c.commandId,
        kind: c.kind,
        intent: c.input,
        envelope,
      });
    if (
      [
        'ACCEPT_ONLINE_ORDER',
        'DISPATCH_DELIVERY',
        'MARK_DONE',
        'CANCEL_ORDER',
        'RETURN_DELIVERY',
      ].includes(c.kind)
    )
      return this.#request(scope, {
        action: 'MATERIALIZE_LOCAL_DELIVERY',
        commandId: c.commandId,
        kind: c.kind,
        intent: c.input,
        configurationVersion: c.expectedConfigurationVersion,
        expectedRevision: c.expectedOrderRevision,
        envelope,
      });
    throw Error('Unsupported local typed command. Preserve local evidence.');
  }
  async materializeLocalPos(scope: WriterScope, proof: PendingLocalPosWork, envelope: unknown) {
    uuid(proof.commandId);
    const input = record(proof.input);
    if (proof.kind === 'MARK_DONE') {
      if (
        Object.keys(input).length !== 1 ||
        !Object.hasOwn(input, 'orderId') ||
        typeof proof.expectedOrderRevision !== 'number'
      )
        throw Error('Local Done intent missing.');
      return this.#request(scope, {
        action: 'MATERIALIZE_LOCAL_DONE',
        commandId: proof.commandId,
        orderId: uuid(input['orderId']),
        configurationVersion: proof.configurationVersion,
        expectedOrderRevision: proof.expectedOrderRevision,
        envelope,
      });
    }
    if (Object.keys(input).length !== 1 || !Object.hasOwn(input, 'draft'))
      throw Error('Original local draft missing.');
    return this.#request(scope, {
      action: 'MATERIALIZE_LOCAL_POS',
      commandId: proof.commandId,
      draft: parseOrderDraft(input['draft']),
      envelope,
    });
  }
  async rejectManagedPos(scope: WriterScope, proof: PrimaryNegativeReceipt): Promise<unknown> {
    uuid(proof.commandId);
    uuid(proof.rejectionId);
    if (!SHA.test(proof.serverInputDigest)) throw Error('Invalid durable negative receipt.');
    return this.#request(scope, { action: 'REJECT_POS', ...proof });
  }
  async materializeManaged(scope: WriterScope, envelope: unknown, kind: ManagedCommand['kind']) {
    return this.#request(scope, {
      action:
        kind === 'PLACE_ORDER'
          ? 'MATERIALIZE_POS'
          : kind === 'MARK_DONE'
            ? 'MATERIALIZE_DONE'
            : 'MATERIALIZE_READY',
      envelope,
    });
  }
  async materializeSettlement(
    scope: WriterScope,
    envelope: unknown,
    kind: SettlementCommand['kind'],
  ): Promise<unknown> {
    return this.#request(scope, {
      action: kind === 'MARK_DONE' ? 'MATERIALIZE_DONE' : 'MATERIALIZE_READY',
      envelope,
    });
  }
  async materialize(scope: WriterScope, envelope: unknown): Promise<unknown> {
    return this.#request(scope, { action: 'MATERIALIZE_READY', envelope });
  }
}

interface PendingReady {
  readonly commandId: string;
  readonly eventId: string;
  readonly writerSequence: number;
  readonly payloadDigest: string;
}
interface ConsumerInput {
  readonly scope: WriterScope;
  readonly gateway: Pick<PrimaryReadyHttpGateway, 'claim' | 'materialize'>;
  readonly execute: (command: VerifiedPrimaryReadyCommand) => Promise<PrimaryReadyCommandOutcome>;
  readonly readEnvelope: (eventId: string) => Promise<unknown>;
  readonly readPending: () => Promise<PendingReady | null>;
  readonly markDelivered: (eventId: string) => Promise<void>;
}
export class PrimaryReadyConsumer {
  readonly #input: ConsumerInput;
  #running: Promise<'IDLE' | 'ACKNOWLEDGED'> | null = null;
  constructor(input: ConsumerInput) {
    this.#input = { ...input, scope: { ...input.scope } };
  }
  runOnce(): Promise<'IDLE' | 'ACKNOWLEDGED'> {
    if (this.#running) return this.#running;
    this.#running = this.#run().finally(() => {
      this.#running = null;
    });
    return this.#running;
  }
  async #run(): Promise<'IDLE' | 'ACKNOWLEDGED'> {
    const { scope, gateway, execute, readEnvelope, readPending, markDelivered } = this.#input;
    return runSettlementOnce({
      scope,
      claim: () => gateway.claim(scope),
      execute: (c: VerifiedPrimaryReadyCommand) => execute(c),
      readEnvelope,
      readPending: async () => {
        const p = await readPending();
        return p ? { ...p, kind: 'READY_FOR_PICKUP' as const } : null;
      },
      materialize: (e) => gateway.materialize(scope, e),
      markDelivered,
    });
  }
}

interface PendingSettlement extends PendingReady {
  readonly kind: SettlementCommand['kind'];
}
interface SettlementRun<C extends SettlementCommand> {
  readonly scope: WriterScope;
  readonly claim: () => Promise<C | null>;
  readonly execute: (command: C) => Promise<PrimaryReadyCommandOutcome>;
  readonly readEnvelope: (eventId: string) => Promise<unknown>;
  readonly readPending: () => Promise<PendingSettlement | null>;
  readonly materialize: (envelope: unknown, kind: SettlementCommand['kind']) => Promise<unknown>;
  readonly markDelivered: (eventId: string) => Promise<void>;
}
async function runSettlementOnce<C extends SettlementCommand>(
  input: SettlementRun<C>,
): Promise<'IDLE' | 'ACKNOWLEDGED'> {
  const { scope, claim, execute, readEnvelope, readPending, materialize, markDelivered } = input;
  let receipt = await readPending();
  if (receipt === null) {
    const command = await claim();
    if (command === null) return 'IDLE';
    const local = await execute(command),
      committed = local.receipts[0];
    if (local.receipts.length !== 1 || !committed)
      throw new Error('Primary settlement local receipt is incomplete.');
    receipt = { ...committed, commandId: command.commandId, kind: command.kind };
  }
  if (!['READY_FOR_PICKUP', 'MARK_DONE'].includes(receipt.kind) || !SHA.test(receipt.payloadDigest))
    throw new Error('Primary settlement local receipt is incomplete.');
  const envelope = record(await readEnvelope(receipt.eventId)),
    expected = receipt.kind === 'MARK_DONE' ? 'ORDER_MARKED_DONE' : 'ORDER_READY_FOR_PICKUP';
  if (
    envelope['eventId'] !== receipt.eventId ||
    envelope['writerSequence'] !== receipt.writerSequence ||
    envelope['shopId'] !== scope.shopId ||
    envelope['businessDayId'] !== scope.businessDayId ||
    envelope['writerEpoch'] !== scope.writerEpoch ||
    envelope['writerDeviceId'] !== scope.writerDeviceId ||
    envelope['writerProtocolVersion'] !== 1 ||
    envelope['secondaryCommandId'] !== receipt.commandId ||
    envelope['eventType'] !== expected
  )
    throw new Error('Primary settlement immutable receipt scope mismatch.');
  const ack = record(await materialize(envelope, receipt.kind));
  if (
    ack['status'] !== 'ACKNOWLEDGED' ||
    ack['eventId'] !== receipt.eventId ||
    ack['payloadDigest'] !== receipt.payloadDigest
  )
    throw new Error('Primary settlement server receipt mismatch. Preserve local events.');
  await markDelivered(receipt.eventId);
  return 'ACKNOWLEDGED';
}
interface SettlementConsumerInput {
  readonly scope: WriterScope;
  readonly gateway: Pick<PrimaryReadyHttpGateway, 'claimSettlement' | 'materializeSettlement'>;
  readonly execute: (command: SettlementCommand) => Promise<PrimaryReadyCommandOutcome>;
  readonly readEnvelope: (eventId: string) => Promise<unknown>;
  readonly readPending: () => Promise<PendingSettlement | null>;
  readonly markDelivered: (eventId: string) => Promise<void>;
}
/** Explicit opt-in typed Ready + first collection consumer. No startup caller. */
export class PrimarySettlementConsumer {
  readonly #input: SettlementConsumerInput;
  #running: Promise<'IDLE' | 'ACKNOWLEDGED'> | null = null;
  constructor(input: SettlementConsumerInput) {
    this.#input = { ...input, scope: { ...input.scope } };
  }
  runOnce(): Promise<'IDLE' | 'ACKNOWLEDGED'> {
    if (this.#running) return this.#running;
    const { scope, gateway, execute, readEnvelope, readPending, markDelivered } = this.#input;
    this.#running = runSettlementOnce({
      scope,
      claim: () => gateway.claimSettlement(scope),
      execute,
      readEnvelope,
      readPending,
      materialize: (e, k) => gateway.materializeSettlement(scope, e, k),
      markDelivered,
    }).finally(() => {
      this.#running = null;
    });
    return this.#running;
  }
}

interface CloseProof {
  readonly writerEpoch: number;
  readonly sealId: string;
  readonly localFenceId: string;
  readonly highwater: number;
  readonly journalDigest: string;
  readonly draftsResolved: true;
}
interface LocalCloseJournal {
  preparePrimaryClose(scope: WriterScope, sealId: string): Promise<void>;
  fencePrimaryWriterForRemoteClose(
    scope: WriterScope,
    sealId: string,
    localFenceId: string,
  ): Promise<CloseProof>;
}
function deterministicLocalFence(scope: WriterScope, sealId: string): string {
  // Same identity after power loss; unique to activation, day, epoch and seal.
  const bytes = createHash('sha256')
    .update(
      'tux-primary-close-fence-v1:' +
        scope.activationId +
        ':' +
        scope.businessDayId +
        ':' +
        scope.writerEpoch +
        ':' +
        sealId,
    )
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 15) | 80;
  bytes[8] = (bytes[8]! & 63) | 128;
  const hex = bytes.toString('hex');
  return (
    hex.slice(0, 8) +
    '-' +
    hex.slice(8, 12) +
    '-' +
    hex.slice(12, 16) +
    '-' +
    hex.slice(16, 20) +
    '-' +
    hex.slice(20)
  );
}
/** One deliberately opt-in primary handshake tick. It never closes or discards
 * local work. A disconnected/unsynced primary throws and retries after sync. */
export class PrimaryRemoteCloseConsumer {
  constructor(
    readonly scope: WriterScope,
    readonly gateway: Pick<
      PrimaryReadyHttpGateway,
      'primaryCloseStatus' | 'requestFinalCloseFreeze' | 'verifyCloseProof'
    >,
    readonly local: LocalCloseJournal,
  ) {}
  async tick(): Promise<'IDLE' | 'WAITING_FOR_WORK' | 'JOURNAL_VERIFIED'> {
    const status = await this.gateway.primaryCloseStatus(this.scope);
    if (status === null) return 'IDLE';
    if (status.state === 'CLOSED')
      throw new Error('Canonical day closed: recover final snapshot, do not write locally.');
    if (status.state === 'JOURNAL_VERIFIED') return 'JOURNAL_VERIFIED';
    await this.local.preparePrimaryClose(this.scope, status.sealId);
    if (
      status.activeOrderCount ||
      status.pendingCommandCount ||
      status.registeredDraftCount ||
      status.conflictCount
    )
      return 'WAITING_FOR_WORK';
    await this.gateway.requestFinalCloseFreeze(this.scope, status.sealId);
    const id = deterministicLocalFence(this.scope, status.sealId);
    const proof = await this.local.fencePrimaryWriterForRemoteClose(this.scope, status.sealId, id);
    if (
      proof.sealId !== status.sealId ||
      proof.localFenceId !== id ||
      proof.writerEpoch !== this.scope.writerEpoch ||
      !proof.draftsResolved
    )
      throw new Error('Local close proof scope mismatch.');
    await this.gateway.verifyCloseProof(this.scope, proof);
    return 'JOURNAL_VERIFIED';
  }
}

/** Unified ordered stage consumer. Prior versions retain their narrower
 * Ready/Done behavior; no unsupported predecessor is silently skipped. */
export class PrimaryManagedWorkConsumer {
  #running: Promise<'IDLE' | 'ACKNOWLEDGED' | 'REJECTED'> | null = null;
  constructor(
    readonly input: {
      scope: WriterScope;
      gateway: Pick<PrimaryReadyHttpGateway, 'claimManaged' | 'materializeManaged'>;
      execute: (command: ManagedCommand) => Promise<PrimaryReadyCommandOutcome>;
      readEnvelope: (eventId: string) => Promise<unknown>;
      readPending: () => Promise<(PendingReady & { kind: ManagedCommand['kind'] }) | null>;
      markDelivered: (eventId: string) => Promise<void>;
      localTyped?: {
        readPending: () => Promise<PendingLocalTypedWork | null>;
        send: (proof: PendingLocalTypedWork, envelope: unknown) => Promise<unknown>;
      };
      localPos?: {
        readPending: () => Promise<PendingLocalPosWork | null>;
        send: (proof: PendingLocalPosWork, envelope: unknown) => Promise<unknown>;
      };
      rejection?: {
        readPending: () => Promise<PrimaryNegativeReceipt | null>;
        record: (
          command: VerifiedPrimaryPosPlacement,
          rejectionId: string,
          reason: PrimaryPosRejectionReason,
        ) => Promise<PrimaryNegativeReceipt>;
        send: (proof: PrimaryNegativeReceipt) => Promise<unknown>;
        acknowledge: (proof: PrimaryNegativeReceipt) => Promise<void>;
      };
    },
  ) {}
  runOnce() {
    if (this.#running) return this.#running;
    this.#running = this.run().finally(() => {
      this.#running = null;
    });
    return this.#running;
  }
  private async reject(proof: PrimaryNegativeReceipt): Promise<'REJECTED'> {
    const adapter = this.input.rejection;
    if (!adapter) throw Error('Managed rejection adapter unavailable.');
    const ack = record(await adapter.send(proof));
    if (
      ack['state'] !== 'REJECTED' ||
      ack['commandId'] !== proof.commandId ||
      ack['rejectionId'] !== proof.rejectionId ||
      ack['serverInputDigest'] !== proof.serverInputDigest ||
      ack['reason'] !== proof.reason
    )
      throw Error('Negative acknowledgment mismatch. Preserve local evidence.');
    await adapter.acknowledge(proof);
    return 'REJECTED';
  }
  private async run(): Promise<'IDLE' | 'ACKNOWLEDGED' | 'REJECTED'> {
    const { scope, gateway, execute, readPending, readEnvelope, markDelivered } = this.input;
    const negative = await this.input.rejection?.readPending();
    if (negative) return this.reject(negative);
    if (this.input.localTyped) {
      const typed = await this.input.localTyped.readPending();
      if (typed) {
        const envelope = record(await readEnvelope(typed.eventId));
        if (
          !SHA.test(typed.payloadDigest) ||
          envelope['eventId'] !== typed.eventId ||
          envelope['writerSequence'] !== typed.writerSequence ||
          envelope['shopId'] !== scope.shopId ||
          envelope['businessDayId'] !== scope.businessDayId ||
          envelope['writerEpoch'] !== scope.writerEpoch ||
          envelope['writerDeviceId'] !== scope.writerDeviceId ||
          envelope['writerProtocolVersion'] !== 1 ||
          Object.hasOwn(envelope, 'secondaryCommandId')
        )
          throw Error('Local typed immutable journal scope mismatch.');
        const ack = record(await this.input.localTyped.send(typed, envelope));
        if (
          ack['status'] !== 'ACKNOWLEDGED' ||
          ack['eventId'] !== typed.eventId ||
          ack['payloadDigest'] !== typed.payloadDigest
        )
          throw Error('Local typed acknowledgment mismatch. Preserve local evidence.');
        await markDelivered(typed.eventId);
        return 'ACKNOWLEDGED';
      }
    }
    const p = this.input.localTyped ? null : await this.input.localPos?.readPending();
    if (p) {
      const envelope = record(await readEnvelope(p.eventId));
      if (
        !SHA.test(p.payloadDigest) ||
        envelope['eventId'] !== p.eventId ||
        envelope['writerSequence'] !== p.writerSequence ||
        envelope['shopId'] !== scope.shopId ||
        envelope['businessDayId'] !== scope.businessDayId ||
        envelope['writerEpoch'] !== scope.writerEpoch ||
        envelope['writerDeviceId'] !== scope.writerDeviceId ||
        envelope['writerProtocolVersion'] !== 1 ||
        Object.hasOwn(envelope, 'secondaryCommandId') ||
        envelope['eventType'] !== (p.kind === 'MARK_DONE' ? 'ORDER_MARKED_DONE' : 'ORDER_PLACED')
      )
        throw Error('Local POS immutable journal scope mismatch.');
      const ack = record(await this.input.localPos!.send(p, envelope));
      if (
        ack['status'] !== 'ACKNOWLEDGED' ||
        ack['eventId'] !== p.eventId ||
        ack['payloadDigest'] !== p.payloadDigest
      )
        throw Error('Local POS acknowledgment mismatch. Preserve local evidence.');
      await markDelivered(p.eventId);
      return 'ACKNOWLEDGED';
    }
    let receipt = await readPending();
    if (receipt === null) {
      const cmd = await gateway.claimManaged(scope);
      if (!cmd) return 'IDLE';
      let local: PrimaryReadyCommandOutcome;
      try {
        local = await execute(cmd);
      } catch (error) {
        // Only explicit pre-write validation with a successful transaction rollback
        // is negative. Never classify network/SQLite/unknown errors by message.
        if (
          cmd.kind === 'PLACE_ORDER' &&
          this.input.rejection &&
          error instanceof VerifiedPrimaryPosRejectedError
        ) {
          const proof = await this.input.rejection.record(cmd, randomUUID(), error.reason);
          return this.reject(proof);
        }
        throw error;
      }
      const first = local.receipts[0];
      if (local.receipts.length !== 1 || !first) throw Error('Managed command receipt incomplete.');
      receipt = { ...first, commandId: cmd.commandId, kind: cmd.kind };
    }
    const envelope = record(await readEnvelope(receipt.eventId)),
      expected =
        receipt.kind === 'PLACE_ORDER'
          ? 'ORDER_PLACED'
          : receipt.kind === 'MARK_DONE'
            ? 'ORDER_MARKED_DONE'
            : 'ORDER_READY_FOR_PICKUP';
    if (
      !SHA.test(receipt.payloadDigest) ||
      envelope['eventId'] !== receipt.eventId ||
      envelope['writerSequence'] !== receipt.writerSequence ||
      envelope['shopId'] !== scope.shopId ||
      envelope['businessDayId'] !== scope.businessDayId ||
      envelope['writerEpoch'] !== scope.writerEpoch ||
      envelope['writerDeviceId'] !== scope.writerDeviceId ||
      envelope['writerProtocolVersion'] !== 1 ||
      envelope['secondaryCommandId'] !== receipt.commandId ||
      envelope['eventType'] !== expected
    )
      throw Error('Managed immutable journal scope mismatch.');
    const ack = record(await gateway.materializeManaged(scope, envelope, receipt.kind));
    if (
      ack['status'] !== 'ACKNOWLEDGED' ||
      ack['eventId'] !== receipt.eventId ||
      ack['payloadDigest'] !== receipt.payloadDigest
    )
      throw Error('Managed receipt acknowledgment mismatch. Preserve local events.');
    await markDelivered(receipt.eventId);
    return 'ACKNOWLEDGED';
  }
}
