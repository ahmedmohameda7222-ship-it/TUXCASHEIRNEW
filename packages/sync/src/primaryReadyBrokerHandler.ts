// Dormant server transport handler, not a deployed Edge Function.
// Product must integrate trusted Auth.getUser and owner-only DB adapter
// before adding any Deno.serve or privilege grants. No live route invokes it.
import { parseEntityId, parseOperationsSyncEnvelopeV1 } from '@tux/domain';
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
  /** owner-only atomic typed materialization RPC; never accept a client plan */
  readonly materialize: (
    input: Scope & {
      readonly envelope: Readonly<Record<string, unknown>>;
      readonly payloadDigest: string;
      readonly plan: RemoteMaterializationPlanV1;
    },
  ) => Promise<'ACKNOWLEDGED'>;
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
    if (source['action'] === 'CLAIM_READY') {
      if (!exactKeys(source, ['action', 'dayId', 'epoch']))
        return response(400, { error: 'invalid_primary_request' });
      try {
        return response(200, await broker.claim(scope));
      } catch {
        return response(503, { error: 'primary_claim_unavailable' });
      }
    }
    if (
      source['action'] !== 'MATERIALIZE_READY' ||
      !exactKeys(source, ['action', 'dayId', 'epoch', 'envelope'])
    )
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
      if (validated.eventType !== 'ORDER_READY_FOR_PICKUP')
        throw new Error('Unsupported typed command.');
      eventId = validated.eventId;
      // Validate all business fields, but hash exact received extended envelope;
      // dropping even one writer identity field would corrupt the journal proof.
      plan = buildRemoteMaterializationPlanV1(envelope);
      payloadDigest = await sha256Hex(stableJson(envelope));
    } catch {
      return response(400, { error: 'invalid_primary_ready_envelope' });
    }
    try {
      const status = await broker.materialize({ ...scope, envelope, payloadDigest, plan });
      if (status !== 'ACKNOWLEDGED') throw new Error('Invalid atomic acknowledgment.');
      return response(200, { status, eventId, payloadDigest });
    } catch {
      return response(503, { error: 'primary_materialization_unavailable' });
    }
  };
}
