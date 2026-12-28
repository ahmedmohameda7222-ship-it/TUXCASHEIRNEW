import type { VerifiedPrimaryReadyCommand } from './ordersBoard';
import { parseManagedDeliveryInput } from './managedDeliveryCommands';

/** Primary-only ordinary pickup/POS lifecycle. POS paid Done retains its
 * existing dedicated command route so persisted old receipts remain exact. */
export type ManagedLocalOrderKind = 'READY_FOR_PICKUP' | 'MARK_DONE' | 'CANCEL_ORDER' | 'UNDO_DONE';
export interface ManagedLocalOrderCommand extends Omit<
  VerifiedPrimaryReadyCommand,
  'kind' | 'source' | 'serverInputDigest' | 'expectedConfigurationVersion'
> {
  readonly kind: ManagedLocalOrderKind;
  readonly source: 'LOCAL';
  readonly serverInputDigest: null;
  readonly expectedConfigurationVersion: number | null;
}
export function parseManagedLocalOrderInput(kind: ManagedLocalOrderKind, input: unknown) {
  switch (kind) {
    case 'CANCEL_ORDER':
      return parseManagedDeliveryInput('CANCEL_ORDER', input);
    case 'READY_FOR_PICKUP':
    case 'MARK_DONE':
    case 'UNDO_DONE':
      return parseManagedDeliveryInput('MARK_DONE', input);
    default:
      throw Error('Unsupported primary local order command.');
  }
}
