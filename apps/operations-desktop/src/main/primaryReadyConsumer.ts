// Dormant transport/consumer for the first supported typed command only.
// Never expose or start this consumer before complete epoch activation,
// versioned predecessor transport, canonical projection and closure gates.
import type {
  VerifiedPrimaryReadyCommand,
  VerifiedPrimaryDoneCommand,
  PrimaryReadyCommandOutcome,
} from '@tux/application';
import {
  parseEntityId,
  type ShopId,
  type BusinessDayId,
  type DeviceId,
  type WorkerId,
  type OrderId,
} from '@tux/domain';
import type { SupabaseDeviceSessionRecord } from '@tux/sync';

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
  readonly #origin: string;
  readonly #sessionManager: SessionManager;
  readonly #fetcher: typeof fetch;
  constructor(input: {
    readonly projectUrl: string;
    readonly sessionManager: SessionManager;
    readonly fetcher?: typeof fetch;
  }) {
    const url = new URL(input.projectUrl);
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '')
      throw new Error('Primary Ready gateway requires a secure project origin.');
    this.#origin = url.origin;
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
    const response = await this.#fetcher(`${this.#origin}/functions/v1/operations-multidevice`, {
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
