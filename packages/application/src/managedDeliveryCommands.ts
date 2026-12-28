import { parseEntityId, type OrderId, type JsonValue } from '@tux/domain';
import type { VerifiedPrimaryPosPlacement } from './orders';
import type { VerifiedPrimaryDoneCommand } from './ordersBoard';

export type ManagedDeliveryKind =
  'DISPATCH_DELIVERY' | 'MARK_DONE' | 'CANCEL_ORDER' | 'RETURN_DELIVERY';
export interface ManagedDeliveryCommand extends Omit<
  VerifiedPrimaryDoneCommand,
  'kind' | 'source' | 'serverInputDigest'
> {
  readonly kind: ManagedDeliveryKind;
  readonly source: 'LOCAL' | 'SECONDARY';
  readonly serverInputDigest: string | null;
}
export interface ManagedOnlineAcceptanceCommand extends Omit<VerifiedPrimaryPosPlacement, 'kind'> {
  readonly kind: 'ACCEPT_ONLINE_ORDER';
}
type DeliveryInput = { orderId: OrderId };
type ReasonInput = DeliveryInput & { reasonCodeId: string; note: string | null };
type CancellationInput = ReasonInput & { foodPrepared: boolean };

function exact(input: unknown, fields: string[]): Record<string, unknown> {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).length !== fields.length ||
    !fields.every((key) => Object.hasOwn(input, key))
  )
    throw Error('Invalid verified delivery command payload.');
  return input as Record<string, unknown>;
}
function id(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value)
  )
    throw Error('Invalid verified delivery command identity.');
  return value;
}
export function parseManagedDeliveryInput(
  kind: 'DISPATCH_DELIVERY' | 'MARK_DONE',
  input: unknown,
): DeliveryInput;
export function parseManagedDeliveryInput(kind: 'CANCEL_ORDER', input: unknown): CancellationInput;
export function parseManagedDeliveryInput(kind: 'RETURN_DELIVERY', input: unknown): ReasonInput;
export function parseManagedDeliveryInput(
  kind: ManagedDeliveryKind,
  input: unknown,
): DeliveryInput | CancellationInput | ReasonInput;
export function parseManagedDeliveryInput(
  kind: ManagedDeliveryKind,
  input: unknown,
): DeliveryInput | CancellationInput | ReasonInput {
  if (kind === 'DISPATCH_DELIVERY' || kind === 'MARK_DONE')
    return { orderId: parseEntityId<OrderId>(id(exact(input, ['orderId']).orderId)) };
  if (kind !== 'CANCEL_ORDER' && kind !== 'RETURN_DELIVERY')
    throw Error('Unsupported managed delivery command.');
  const fields =
    kind === 'CANCEL_ORDER'
      ? ['orderId', 'reasonCodeId', 'foodPrepared', 'note']
      : ['orderId', 'reasonCodeId', 'note'];
  const r = exact(input, fields);
  if (
    r.note !== null &&
    (typeof r.note !== 'string' ||
      r.note.length > 240 ||
      Array.from(r.note).some(
        (c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 || c === '<' || c === '>',
      ) ||
      r.note.trim() !== r.note)
  )
    throw Error('Invalid delivery note.');
  const result = {
    orderId: parseEntityId<OrderId>(id(r.orderId)),
    reasonCodeId: id(r.reasonCodeId),
    note: r.note as string | null,
  };
  if (kind === 'CANCEL_ORDER') {
    if (typeof r.foodPrepared !== 'boolean')
      throw Error('Invalid delivery cancellation preparation status.');
    return { ...result, foodPrepared: r.foodPrepared };
  }
  return result;
}
export function parseManagedOnlineAcceptanceInput(input: unknown): {
  requestId: string;
  processingOrderId: OrderId;
} {
  const r = exact(input, ['requestId', 'processingOrderId']);
  return {
    requestId: id(r.requestId),
    processingOrderId: parseEntityId<OrderId>(id(r.processingOrderId)),
  };
}
export function assertManagedWriterIdentity(command: {
  source: 'LOCAL' | 'SECONDARY';
  requesterDeviceId: string;
  writerDeviceId: string;
  serverInputDigest: string | null;
  input: JsonValue;
  expectedConfigurationVersion: number;
}) {
  if (
    !Number.isSafeInteger(command.expectedConfigurationVersion) ||
    command.expectedConfigurationVersion < 1 ||
    (command.source === 'LOCAL'
      ? command.requesterDeviceId !== command.writerDeviceId || command.serverInputDigest !== null
      : command.source !== 'SECONDARY' ||
        !command.serverInputDigest ||
        !/^[a-f0-9]{64}$/.test(command.serverInputDigest))
  )
    throw Error('Invalid verified delivery writer identity or configuration.');
}
