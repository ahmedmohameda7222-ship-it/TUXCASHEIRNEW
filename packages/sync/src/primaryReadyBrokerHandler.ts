// Dormant server transport handler, not a deployed Edge Function.
// Product must integrate trusted Auth.getUser and owner-only DB adapter
// before adding any Deno.serve or privilege grants. No live route invokes it.
import { parseEntityId, parseOrderDraft, parseOperationsSyncEnvelopeV1 } from '@tux/domain';
import {
  closeCounts,
  closeDigest,
  closeInteger,
  type CloseCount,
} from './multideviceCloseContract';
import {
  buildRemoteMaterializationPlanV1,
  type RemoteMaterializationPlanV1,
} from './remoteMaterializer';
interface Scope {
  readonly authUserId: string;
  readonly deviceId: string;
  readonly dayId: string;
  readonly epoch: number;
}
interface ReadyBroker {
  /** Must verify Bearer against Supabase Auth, never decode an unsigned JWT. */
  readonly authenticate: (token: string) => Promise<string | null>;
  /** Trusted adapter binds auth user + enrolled device to private SQL lock/epoch. */
  readonly claim: (scope: Scope) => Promise<unknown>;
  readonly claimSettlement?: (scope: Scope) => Promise<unknown>;
  readonly claimManaged?: (scope: Scope) => Promise<unknown>;
  /** owner-only atomic typed materialization RPC; never accept a client plan */
  readonly materialize: (
    input: Scope & {
      readonly envelope: Readonly<Record<string, unknown>>;
      readonly payloadDigest: string;
      readonly plan: RemoteMaterializationPlanV1;
    },
  ) => Promise<'ACKNOWLEDGED'>;
  readonly materializeDone?: ReadyBroker['materialize'];
  readonly materializePos?: ReadyBroker['materialize'];
  readonly materializeLocalPos?: (
    input: Parameters<ReadyBroker['materialize']>[0] & { commandId: string; draft: unknown },
  ) => Promise<'ACKNOWLEDGED'>;
  readonly materializeLocalDone?: (
    input: Parameters<ReadyBroker['materialize']>[0] & {
      commandId: string;
      orderId: string;
      configurationVersion: number;
      expectedOrderRevision: number;
    },
  ) => Promise<'ACKNOWLEDGED'>;
  readonly materializeLocalExpense?: (
    input: Parameters<ReadyBroker['materialize']>[0] & {
      commandId: string;
      kind: string;
      intent: Readonly<Record<string, unknown>>;
    },
  ) => Promise<'ACKNOWLEDGED'>;
  readonly materializeLocalDelivery?: (
    input: Parameters<ReadyBroker['materialize']>[0] & {
      commandId: string;
      kind: string;
      intent: Readonly<Record<string, unknown>>;
      configurationVersion: number;
      expectedRevision: number | null;
    },
  ) => Promise<'ACKNOWLEDGED'>;
  readonly rejectPos?: (
    input: Scope & {
      commandId: string;
      rejectionId: string;
      serverInputDigest: string;
      reason: string;
    },
  ) => Promise<unknown>;
  readonly close?: {
    readonly status: (scope: Scope) => Promise<unknown>;
    readonly freeze: (scope: Scope & { sealId: string }) => Promise<unknown>;
    readonly verify: (
      scope: Scope & {
        sealId: string;
        localFenceId: string;
        highwater: number;
        journalDigest: string;
        draftsResolved: true;
      },
    ) => Promise<unknown>;
  };
}
const MAX_BODY_BYTES = 256 * 1024;
function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid request object.');
  return value as Record<string, unknown>;
}
function uuid(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Invalid identity.');
  return parseEntityId(value);
}
function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return (
    Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key))
  );
}
function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const source = record(value);
  return `{${Object.keys(source)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableJson(source[key])}`)
    .join(',')}}`;
}
async function sha256Hex(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (x) => x.toString(16).padStart(2, '0')).join('');
}
async function boundedBody(request: Request): Promise<Record<string, unknown>> {
  if (Number(request.headers.get('content-length')) > MAX_BODY_BYTES || request.body === null)
    throw new Error('Invalid request body size.');
  const reader = request.body.getReader(),
    decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0,
    text = '';
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > MAX_BODY_BYTES) throw new Error('Invalid request body size.');
      text += decoder.decode(next.value, { stream: true });
    }
    text += decoder.decode();
    return record(JSON.parse(text));
  } catch (e) {
    await reader.cancel().catch(() => undefined);
    throw e;
  } finally {
    reader.releaseLock();
  }
}
function response(status: number, payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}
const ENVELOPE_KEYS = [
  'eventId',
  'shopId',
  'businessDayId',
  'aggregateType',
  'aggregateId',
  'aggregateRevision',
  'eventType',
  'idempotencyKey',
  'payloadVersion',
  'payload',
  'createdAt',
  'writerProtocolVersion',
  'writerEpoch',
  'writerSequence',
  'writerDeviceId',
  'secondaryCommandId',
] as const;

export function createPrimaryReadyBrokerHandler(
  broker: ReadyBroker,
): (request: Request) => Promise<Response> {
  return async (request) => {
    if (request.method !== 'POST') return response(405, { error: 'method_not_allowed' });
    const authorization = request.headers.get('authorization') ?? '';
    if (!authorization.toLowerCase().startsWith('bearer ') || authorization.slice(7).trim() === '')
      return response(401, { error: 'device_authentication_required' });
    let deviceId: string, authUserId: string;
    try {
      deviceId = uuid(request.headers.get('x-tux-device-id'));
    } catch {
      return response(401, { error: 'device_authentication_required' });
    }
    try {
      const verified = await broker.authenticate(authorization.slice(7).trim());
      if (verified === null) return response(401, { error: 'invalid_access_token' });
      authUserId = uuid(verified);
    } catch {
      return response(503, { error: 'authentication_unavailable' });
    }
    let source: Record<string, unknown>, scope: Scope;
    try {
      source = await boundedBody(request);
      const epoch = source['epoch'];
      if (typeof epoch !== 'number' || !Number.isSafeInteger(epoch) || epoch < 1)
        throw new Error('Invalid epoch.');
      scope = { authUserId, deviceId, dayId: uuid(source['dayId']), epoch };
    } catch {
      return response(400, { error: 'invalid_primary_request' });
    }
    if (
      source['action'] === 'CLAIM_READY' ||
      source['action'] === 'CLAIM_SETTLEMENT' ||
      source['action'] === 'CLAIM_MANAGED'
    ) {
      const claim =
        source['action'] === 'CLAIM_MANAGED'
          ? broker.materializePos
            ? broker.claimManaged
            : undefined
          : source['action'] === 'CLAIM_READY'
            ? broker.claim
            : broker.materializeDone
              ? broker.claimSettlement
              : undefined;
      if (!claim || !exactKeys(source, ['action', 'dayId', 'epoch']))
        return response(400, { error: 'invalid_primary_request' });
      try {
        return response(200, await claim(scope));
      } catch {
        return response(503, { error: 'primary_claim_unavailable' });
      }
    }
    if (source['action'] === 'REJECT_POS') {
      if (
        !broker.rejectPos ||
        !exactKeys(source, [
          'action',
          'dayId',
          'epoch',
          'commandId',
          'rejectionId',
          'serverInputDigest',
          'reason',
        ])
      )
        return response(400, { error: 'invalid_primary_request' });
      const reason = source['reason'];
      if (
        typeof reason !== 'string' ||
        ![
          'VALIDATION_FAILED',
          'STALE_CONFIGURATION',
          'STOCK_UNAVAILABLE',
          'BUSINESS_DAY_RECOVERY_REQUIRED',
          'WORKER_NOT_AUTHORIZED',
        ].includes(reason)
      )
        return response(400, { error: 'invalid_primary_request' });
      let proof;
      try {
        proof = {
          ...scope,
          commandId: uuid(source['commandId']),
          rejectionId: uuid(source['rejectionId']),
          serverInputDigest: closeDigest(source['serverInputDigest']),
          reason,
        };
      } catch {
        return response(400, { error: 'invalid_primary_request' });
      }
      try {
        return response(200, await broker.rejectPos(proof));
      } catch {
        return response(503, { error: 'primary_rejection_unavailable' });
      }
    }
    if (
      source['action'] === 'PRIMARY_CLOSE_STATUS' ||
      source['action'] === 'PRIMARY_CLOSE_FREEZE' ||
      source['action'] === 'PRIMARY_CLOSE_VERIFY'
    ) {
      if (!broker.close) return response(400, { error: 'invalid_primary_request' });
      const keys = ['action', 'dayId', 'epoch'];
      try {
        if (source['action'] === 'PRIMARY_CLOSE_STATUS' && exactKeys(source, keys))
          return response(200, await broker.close.status(scope));
        if (source['action'] === 'PRIMARY_CLOSE_FREEZE' && exactKeys(source, [...keys, 'sealId']))
          return response(
            200,
            await broker.close.freeze({ ...scope, sealId: uuid(source['sealId']) }),
          );
        if (
          source['action'] === 'PRIMARY_CLOSE_VERIFY' &&
          exactKeys(source, [
            ...keys,
            'sealId',
            'localFenceId',
            'highwater',
            'journalDigest',
            'draftsResolved',
          ]) &&
          source['draftsResolved'] === true
        )
          return response(
            200,
            await broker.close.verify({
              ...scope,
              sealId: uuid(source['sealId']),
              localFenceId: uuid(source['localFenceId']),
              highwater: closeInteger(source['highwater'], 0, 1000000),
              journalDigest: closeDigest(source['journalDigest']),
              draftsResolved: true,
            }),
          );
      } catch {
        return response(503, { error: 'primary_close_unavailable' });
      }
      return response(400, { error: 'invalid_primary_request' });
    }
    if (
      source['action'] === 'MATERIALIZE_LOCAL_EXPENSE' ||
      source['action'] === 'MATERIALIZE_LOCAL_DELIVERY'
    ) {
      const isExpense = source['action'] === 'MATERIALIZE_LOCAL_EXPENSE',
        adapter = isExpense ? broker.materializeLocalExpense : broker.materializeLocalDelivery;
      if (
        !adapter ||
        !exactKeys(source, [
          'action',
          'dayId',
          'epoch',
          'commandId',
          'kind',
          'intent',
          'envelope',
          ...(isExpense ? [] : ['configurationVersion', 'expectedRevision']),
        ])
      )
        return response(400, { error: 'invalid_primary_request' });
      let input: Parameters<NonNullable<ReadyBroker['materializeLocalExpense']>>[0],
        deliveryScope: { configurationVersion: number; expectedRevision: number | null } | null =
          null,
        eventId: string;
      try {
        const kind = source['kind'],
          intent = record(source['intent']),
          envelope = record(source['envelope']),
          sequence = envelope['writerSequence'];
        const mapping: Record<string, string> = isExpense
          ? {
              RECORD_EXPENSE: 'EXPENSE_CREATED',
              EDIT_EXPENSE: 'EXPENSE_EDITED',
              DELETE_EXPENSE: 'EXPENSE_DELETED',
            }
          : {
              ACCEPT_ONLINE_ORDER: 'ORDER_PLACED',
              DISPATCH_DELIVERY: 'ORDER_DISPATCHED',
              MARK_DONE: 'ORDER_MARKED_DONE',
              CANCEL_ORDER: 'ORDER_CANCELLED',
              RETURN_DELIVERY: 'DELIVERY_RETURNED',
            };
        if (
          typeof kind !== 'string' ||
          !Object.hasOwn(mapping, kind) ||
          !exactKeys(
            envelope,
            ENVELOPE_KEYS.filter((k) => k !== 'secondaryCommandId'),
          ) ||
          envelope['writerProtocolVersion'] !== 1 ||
          envelope['writerEpoch'] !== scope.epoch ||
          envelope['writerDeviceId'] !== scope.deviceId ||
          envelope['businessDayId'] !== scope.dayId ||
          typeof sequence !== 'number' ||
          !Number.isSafeInteger(sequence) ||
          sequence < 1 ||
          sequence > 1000000 ||
          JSON.stringify(intent).length > 32768
        )
          throw Error('Local typed journal scope mismatch.');
        const validated = parseOperationsSyncEnvelopeV1(envelope);
        if (validated.eventType !== mapping[kind] || validated.payload.eventType !== mapping[kind])
          throw Error('Local typed event mismatch.');
        if (!isExpense) {
          const configurationVersion = closeInteger(source['configurationVersion'], 1, 2147483647),
            expectedRevision =
              kind === 'ACCEPT_ONLINE_ORDER' && source['expectedRevision'] === null
                ? null
                : closeInteger(source['expectedRevision'], 0, Number.MAX_SAFE_INTEGER - 1);
          if (kind === 'ACCEPT_ONLINE_ORDER' && expectedRevision !== null)
            throw Error('New online accepted order cannot have prior local revision.');
          deliveryScope = { configurationVersion, expectedRevision };
        }
        eventId = validated.eventId;
        input = {
          ...scope,
          commandId: uuid(source['commandId']),
          kind,
          intent,
          envelope,
          payloadDigest: await sha256Hex(stableJson(envelope)),
          plan: buildRemoteMaterializationPlanV1(envelope),
        };
      } catch {
        return response(400, { error: 'invalid_primary_local_typed' });
      }
      try {
        const status = isExpense
          ? await broker.materializeLocalExpense!(input)
          : await broker.materializeLocalDelivery!({ ...input, ...deliveryScope! });
        if (status !== 'ACKNOWLEDGED') throw Error('Typed acknowledgment absent.');
        return response(200, { status, eventId, payloadDigest: input.payloadDigest });
      } catch {
        return response(503, { error: 'primary_materialization_unavailable' });
      }
    }
    if (source['action'] === 'MATERIALIZE_LOCAL_DONE') {
      if (
        !broker.materializeLocalDone ||
        !exactKeys(source, [
          'action',
          'dayId',
          'epoch',
          'commandId',
          'orderId',
          'configurationVersion',
          'expectedOrderRevision',
          'envelope',
        ])
      )
        return response(400, { error: 'invalid_primary_request' });
      let input: Parameters<NonNullable<ReadyBroker['materializeLocalDone']>>[0], eventId: string;
      try {
        const envelope = record(source['envelope']),
          sequence = envelope['writerSequence'],
          configurationVersion = closeInteger(source['configurationVersion'], 1, 2147483647),
          expectedOrderRevision = closeInteger(
            source['expectedOrderRevision'],
            0,
            Number.MAX_SAFE_INTEGER - 1,
          ),
          orderId = uuid(source['orderId']);
        if (
          !exactKeys(
            envelope,
            ENVELOPE_KEYS.filter((k) => k !== 'secondaryCommandId'),
          ) ||
          envelope['writerProtocolVersion'] !== 1 ||
          envelope['writerEpoch'] !== scope.epoch ||
          envelope['writerDeviceId'] !== scope.deviceId ||
          envelope['businessDayId'] !== scope.dayId ||
          typeof sequence !== 'number' ||
          !Number.isSafeInteger(sequence) ||
          sequence < 1 ||
          sequence > 1000000
        )
          throw Error('Local Done scope mismatch.');
        const validated = parseOperationsSyncEnvelopeV1(envelope);
        if (
          validated.eventType !== 'ORDER_MARKED_DONE' ||
          validated.payload.eventType !== 'ORDER_MARKED_DONE' ||
          validated.payload.order.source !== 'POS' ||
          validated.payload.order.id !== orderId ||
          validated.payload.transition.revision !== expectedOrderRevision + 1
        )
          throw Error('Local Done intent scope mismatch.');
        eventId = validated.eventId;
        input = {
          ...scope,
          commandId: uuid(source['commandId']),
          orderId,
          configurationVersion,
          expectedOrderRevision,
          envelope,
          payloadDigest: await sha256Hex(stableJson(envelope)),
          plan: buildRemoteMaterializationPlanV1(envelope),
        };
      } catch {
        return response(400, { error: 'invalid_primary_local_done' });
      }
      try {
        const status = await broker.materializeLocalDone(input);
        if (status !== 'ACKNOWLEDGED') throw Error('Local Done acknowledgment absent.');
        return response(200, { status, eventId, payloadDigest: input.payloadDigest });
      } catch {
        return response(503, { error: 'primary_materialization_unavailable' });
      }
    }
    if (source['action'] === 'MATERIALIZE_LOCAL_POS') {
      if (
        !broker.materializeLocalPos ||
        !exactKeys(source, ['action', 'dayId', 'epoch', 'commandId', 'draft', 'envelope'])
      )
        return response(400, { error: 'invalid_primary_request' });
      let input: Parameters<NonNullable<ReadyBroker['materializeLocalPos']>>[0], eventId: string;
      try {
        const envelope = record(source['envelope']),
          sequence = envelope['writerSequence'];
        if (
          !exactKeys(
            envelope,
            ENVELOPE_KEYS.filter((k) => k !== 'secondaryCommandId'),
          ) ||
          envelope['writerProtocolVersion'] !== 1 ||
          envelope['writerEpoch'] !== scope.epoch ||
          envelope['writerDeviceId'] !== scope.deviceId ||
          envelope['businessDayId'] !== scope.dayId ||
          typeof sequence !== 'number' ||
          !Number.isSafeInteger(sequence) ||
          sequence < 1 ||
          sequence > 1000000
        )
          throw Error('Local journal scope mismatch.');
        const validated = parseOperationsSyncEnvelopeV1(envelope),
          draft = parseOrderDraft(source['draft']);
        if (
          validated.eventType !== 'ORDER_PLACED' ||
          validated.payload.eventType !== 'ORDER_PLACED' ||
          draft.shopId !== validated.shopId ||
          draft.businessDayId !== scope.dayId ||
          draft.checkoutIntentKey !== validated.payload.order.idempotencyKey
        )
          throw Error('Local checkout intent scope mismatch.');
        eventId = validated.eventId;
        input = {
          ...scope,
          commandId: uuid(source['commandId']),
          draft,
          envelope,
          payloadDigest: await sha256Hex(stableJson(envelope)),
          plan: buildRemoteMaterializationPlanV1(envelope),
        };
      } catch {
        return response(400, { error: 'invalid_primary_local_pos' });
      }
      try {
        const status = await broker.materializeLocalPos(input);
        if (status !== 'ACKNOWLEDGED') throw Error('Local atomic acknowledgment absent.');
        return response(200, { status, eventId, payloadDigest: input.payloadDigest });
      } catch {
        return response(503, { error: 'primary_materialization_unavailable' });
      }
    }
    const materialize =
      source['action'] === 'MATERIALIZE_POS' && broker.claimManaged
        ? broker.materializePos
        : source['action'] === 'MATERIALIZE_READY'
          ? broker.materialize
          : source['action'] === 'MATERIALIZE_DONE' && broker.claimSettlement
            ? broker.materializeDone
            : undefined;
    const eventType =
      source['action'] === 'MATERIALIZE_POS'
        ? 'ORDER_PLACED'
        : source['action'] === 'MATERIALIZE_DONE'
          ? 'ORDER_MARKED_DONE'
          : 'ORDER_READY_FOR_PICKUP';
    if (!materialize || !exactKeys(source, ['action', 'dayId', 'epoch', 'envelope']))
      return response(400, { error: 'invalid_primary_request' });
    let envelope: Record<string, unknown>,
      plan: RemoteMaterializationPlanV1,
      payloadDigest: string,
      eventId: string;
    try {
      envelope = record(source['envelope']);
      const sequence = envelope['writerSequence'];
      if (
        !exactKeys(envelope, ENVELOPE_KEYS) ||
        envelope['writerProtocolVersion'] !== 1 ||
        envelope['writerEpoch'] !== scope.epoch ||
        envelope['writerDeviceId'] !== scope.deviceId ||
        envelope['businessDayId'] !== scope.dayId ||
        typeof sequence !== 'number' ||
        !Number.isSafeInteger(sequence) ||
        sequence < 1 ||
        sequence > 1000000
      )
        throw new Error('Invalid journal scope.');
      uuid(envelope['secondaryCommandId']);
      const validated = parseOperationsSyncEnvelopeV1(envelope);
      if (validated.eventType !== eventType) throw new Error('Unsupported typed command.');
      eventId = validated.eventId;
      // Validate all business fields, but hash exact received extended envelope;
      // dropping even one writer identity field would corrupt the journal proof.
      plan = buildRemoteMaterializationPlanV1(envelope);
      payloadDigest = await sha256Hex(stableJson(envelope));
    } catch {
      return response(400, { error: 'invalid_primary_ready_envelope' });
    }
    try {
      const status = await materialize({ ...scope, envelope, payloadDigest, plan });
      if (status !== 'ACKNOWLEDGED') throw new Error('Invalid atomic acknowledgment.');
      return response(200, { status, eventId, payloadDigest });
    } catch {
      return response(503, { error: 'primary_materialization_unavailable' });
    }
  };
}

type SecondaryScope = Pick<Scope, 'authUserId' | 'deviceId' | 'dayId'>;
type PresenceScope = SecondaryScope & { readonly presenceId: string; readonly proofDigest: string };
interface VerifiedReadyWorker {
  readonly workerId: string;
  readonly credentialDigest: string;
}
interface SecondaryReadyBroker {
  readonly authenticate: ReadyBroker['authenticate'];
  /** Implement with trusted active candidates scoped to the enrolled device,
   * and the existing PIN bootstrap rate limiter before PBKDF2. */
  readonly authenticatePin: (
    scope: SecondaryScope,
    pin: string,
  ) => Promise<VerifiedReadyWorker | null>;
  readonly login: (input: PresenceScope & VerifiedReadyWorker) => Promise<unknown>;
  readonly submit: (
    input: PresenceScope & {
      readonly commandId: string;
      readonly orderId: string;
      readonly revision: number;
    },
  ) => Promise<unknown>;
  readonly submitDone?: (
    input: PresenceScope & {
      readonly commandId: string;
      readonly orderId: string;
      readonly revision: number;
      readonly configurationVersion: number;
    },
  ) => Promise<unknown>;
  readonly readCollection?: (
    input: PresenceScope & { readonly orderId: string },
  ) => Promise<unknown>;
  readonly status: (input: PresenceScope & { readonly commandId: string }) => Promise<unknown>;
  readonly read: (input: PresenceScope & { readonly orderId: string }) => Promise<unknown>;
  readonly disconnect: (input: PresenceScope) => Promise<unknown>;
  readonly pos?: {
    registerDraft: (input: PresenceScope & { draftId: string }) => Promise<unknown>;
    resolveDraft: (input: PresenceScope & { draftId: string }) => Promise<unknown>;
    readConfiguration: (
      input: PresenceScope & { configurationVersion: number },
    ) => Promise<unknown>;
    submit: (
      input: PresenceScope & { commandId: string; configurationVersion: number; draft: unknown },
    ) => Promise<unknown>;
  };
  readonly readManagedPickups?: (
    input: PresenceScope & { after: string | null },
  ) => Promise<unknown>;
  readonly close?: {
    readonly prepare: (input: PresenceScope & { sealId: string }) => Promise<unknown>;
    readonly status: (input: PresenceScope & { sealId: string }) => Promise<unknown>;
    readonly preview: (input: PresenceScope & { sealId: string }) => Promise<unknown>;
    readonly finalize: (
      input: PresenceScope & {
        sealId: string;
        commandId: string;
        fingerprint: string;
        counts: readonly CloseCount[];
      },
    ) => Promise<unknown>;
  };
}
function hexBytes(hex: string): Uint8Array<ArrayBuffer> {
  if (!/^[a-f0-9]+$/i.test(hex) || hex.length % 2 !== 0) throw new Error('Invalid PIN hash.');
  const result = new Uint8Array(hex.length / 2);
  for (let i = 0; i < result.length; i++)
    result[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return result;
}
/** Only call after per-device server rate limit and private active-worker lookup. */
export async function verifyReadyWorkerPin(
  pin: string,
  candidates: readonly { readonly workerId: string; readonly pinHash: string }[],
): Promise<VerifiedReadyWorker | null> {
  if (!/^\d{4,12}$/.test(pin)) return null;
  const matches: VerifiedReadyWorker[] = [];
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, [
    'deriveBits',
  ]);
  for (const candidate of candidates) {
    const [prefix, rawIterations, saltHex, digestHex, ...extra] = candidate.pinHash.split('$');
    const iterations = Number(rawIterations);
    if (
      prefix !== 'pbkdf2-sha256' ||
      !Number.isSafeInteger(iterations) ||
      iterations < 100000 ||
      iterations > 1000000 ||
      !saltHex ||
      !digestHex ||
      extra.length
    )
      continue;
    let salt: Uint8Array<ArrayBuffer>, expected: Uint8Array<ArrayBuffer>;
    try {
      salt = hexBytes(saltHex);
      expected = hexBytes(digestHex);
    } catch {
      continue;
    }
    if (salt.length < 16 || salt.length > 64 || expected.length !== 32) continue;
    const derived = new Uint8Array(
      await crypto.subtle.deriveBits(
        { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
        key,
        256,
      ),
    );
    let difference = 0;
    for (let i = 0; i < 32; i++) difference |= (derived[i] ?? 0) ^ (expected[i] ?? 0);
    if (difference === 0)
      matches.push({
        workerId: uuid(candidate.workerId),
        credentialDigest: await sha256Hex(candidate.pinHash),
      });
  }
  // Duplicate PINs are ambiguous; never silently attribute work to the first match.
  return matches.length === 1 ? matches[0]! : null;
}

export function createSecondaryReadyBrokerHandler(
  broker: SecondaryReadyBroker,
): (request: Request) => Promise<Response> {
  return async (request) => {
    if (request.method !== 'POST') return response(405, { error: 'method_not_allowed' });
    const authorization = request.headers.get('authorization') ?? '';
    if (!authorization.toLowerCase().startsWith('bearer ') || authorization.slice(7).trim() === '')
      return response(401, { error: 'device_authentication_required' });
    let authUserId: string, deviceId: string;
    try {
      deviceId = uuid(request.headers.get('x-tux-device-id'));
    } catch {
      return response(401, { error: 'device_authentication_required' });
    }
    try {
      const verified = await broker.authenticate(authorization.slice(7).trim());
      if (verified === null) return response(401, { error: 'invalid_access_token' });
      authUserId = uuid(verified);
    } catch {
      return response(503, { error: 'authentication_unavailable' });
    }
    let source: Record<string, unknown>, scope: PresenceScope;
    try {
      source = await boundedBody(request);
      const proof = source['proof'];
      if (typeof proof !== 'string' || !/^[a-f0-9]{64}$/.test(proof))
        throw new Error('Invalid presence proof.');
      scope = {
        authUserId,
        deviceId,
        dayId: uuid(source['dayId']),
        presenceId: uuid(source['presenceId']),
        proofDigest: await sha256Hex(proof),
      };
    } catch {
      return response(400, { error: 'invalid_secondary_request' });
    }
    const keys = ['action', 'dayId', 'presenceId', 'proof'];
    try {
      if (source['action'] === 'LOGIN_READY' && exactKeys(source, [...keys, 'pin'])) {
        const pin = source['pin'];
        if (typeof pin !== 'string' || !/^\d{4,12}$/.test(pin))
          return response(400, { error: 'invalid_secondary_request' });
        const verified = await broker.authenticatePin(
          { authUserId, deviceId, dayId: scope.dayId },
          pin,
        );
        if (verified === null) return response(401, { error: 'invalid_pin' });
        const opened = record(await broker.login({ ...scope, ...verified }));
        if (opened['presenceId'] !== scope.presenceId) throw new Error('Invalid presence reply.');
        return response(200, {
          presenceId: scope.presenceId,
          workerSessionId: uuid(opened['workerSessionId']),
          expiresAt: opened['expiresAt'],
        });
      }
      if (
        source['action'] === 'SUBMIT_READY' &&
        exactKeys(source, [...keys, 'commandId', 'orderId', 'revision'])
      ) {
        const revision = source['revision'];
        if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0)
          return response(400, { error: 'invalid_secondary_request' });
        return response(
          200,
          await broker.submit({
            ...scope,
            commandId: uuid(source['commandId']),
            orderId: uuid(source['orderId']),
            revision,
          }),
        );
      }
      if (
        source['action'] === 'SUBMIT_DONE' &&
        broker.submitDone &&
        broker.readCollection &&
        exactKeys(source, [...keys, 'commandId', 'orderId', 'revision', 'configurationVersion'])
      ) {
        const revision = source['revision'],
          configurationVersion = source['configurationVersion'];
        if (
          typeof revision !== 'number' ||
          !Number.isSafeInteger(revision) ||
          revision < 0 ||
          typeof configurationVersion !== 'number' ||
          !Number.isSafeInteger(configurationVersion) ||
          configurationVersion < 1
        )
          return response(400, { error: 'invalid_secondary_request' });
        return response(
          200,
          await broker.submitDone({
            ...scope,
            commandId: uuid(source['commandId']),
            orderId: uuid(source['orderId']),
            revision,
            configurationVersion,
          }),
        );
      }
      if (
        source['action'] === 'READ_COLLECTION' &&
        broker.readCollection &&
        broker.submitDone &&
        exactKeys(source, [...keys, 'orderId'])
      )
        return response(
          200,
          await broker.readCollection({ ...scope, orderId: uuid(source['orderId']) }),
        );
      if (source['action'] === 'STATUS_READY' && exactKeys(source, [...keys, 'commandId']))
        return response(
          200,
          await broker.status({ ...scope, commandId: uuid(source['commandId']) }),
        );
      if (source['action'] === 'READ_READY' && exactKeys(source, [...keys, 'orderId']))
        return response(200, await broker.read({ ...scope, orderId: uuid(source['orderId']) }));
      if (
        broker.readManagedPickups &&
        source['action'] === 'READ_MANAGED_PICKUPS' &&
        exactKeys(source, [...keys, 'after'])
      )
        return response(
          200,
          await broker.readManagedPickups({
            ...scope,
            after: source['after'] === null ? null : uuid(source['after']),
          }),
        );
      if (broker.pos) {
        if (source['action'] === 'REGISTER_POS_DRAFT' && exactKeys(source, [...keys, 'draftId']))
          return response(
            200,
            await broker.pos.registerDraft({ ...scope, draftId: uuid(source['draftId']) }),
          );
        if (source['action'] === 'RESOLVE_POS_DRAFT' && exactKeys(source, [...keys, 'draftId']))
          return response(
            200,
            await broker.pos.resolveDraft({ ...scope, draftId: uuid(source['draftId']) }),
          );
        if (
          source['action'] === 'READ_POS_CONFIGURATION' &&
          exactKeys(source, [...keys, 'configurationVersion'])
        )
          return response(
            200,
            await broker.pos.readConfiguration({
              ...scope,
              configurationVersion: closeInteger(source['configurationVersion'], 1, 2147483647),
            }),
          );
        if (
          source['action'] === 'SUBMIT_POS' &&
          exactKeys(source, [...keys, 'commandId', 'configurationVersion', 'draft'])
        ) {
          const draft = parseOrderDraft(source['draft']);
          if (draft.businessDayId !== scope.dayId)
            return response(400, { error: 'invalid_secondary_request' });
          return response(
            200,
            await broker.pos.submit({
              ...scope,
              commandId: uuid(source['commandId']),
              configurationVersion: closeInteger(source['configurationVersion'], 1, 2147483647),
              draft,
            }),
          );
        }
      }
      if (broker.close && exactKeys(source, [...keys, 'sealId'])) {
        const input = { ...scope, sealId: uuid(source['sealId']) };
        if (source['action'] === 'CLOSE_PREPARE')
          return response(200, await broker.close.prepare(input));
        if (source['action'] === 'CLOSE_STATUS')
          return response(200, await broker.close.status(input));
        if (source['action'] === 'CLOSE_PREVIEW')
          return response(200, await broker.close.preview(input));
      }
      if (
        broker.close &&
        source['action'] === 'CLOSE_FINALIZE' &&
        exactKeys(source, [...keys, 'sealId', 'commandId', 'fingerprint', 'counts'])
      )
        return response(
          200,
          await broker.close.finalize({
            ...scope,
            sealId: uuid(source['sealId']),
            commandId: uuid(source['commandId']),
            fingerprint: closeDigest(source['fingerprint']),
            counts: closeCounts(source['counts']),
          }),
        );
      if (source['action'] === 'DISCONNECT_READY' && exactKeys(source, keys))
        return response(200, await broker.disconnect(scope));
    } catch {
      return response(503, { error: 'secondary_ready_unavailable' });
    }
    return response(400, { error: 'invalid_secondary_request' });
  };
}
