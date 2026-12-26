import type { Brand } from './brand.ts';
import { DomainInvariantError } from './errors.ts';

export type ShopId = Brand<string, 'ShopId'>;
export type DeviceId = Brand<string, 'DeviceId'>;
export type WorkerId = Brand<string, 'WorkerId'>;
export type WorkerSessionId = Brand<string, 'WorkerSessionId'>;
export type BusinessDayId = Brand<string, 'BusinessDayId'>;
export type OrderId = Brand<string, 'OrderId'>;
export type OrderItemId = Brand<string, 'OrderItemId'>;
export type DraftLineId = Brand<string, 'DraftLineId'>;
export type PaymentId = Brand<string, 'PaymentId'>;
export type ExpenseId = Brand<string, 'ExpenseId'>;
export type InventoryItemId = Brand<string, 'InventoryItemId'>;
export type InventoryMovementId = Brand<string, 'InventoryMovementId'>;
export type ReconciliationId = Brand<string, 'ReconciliationId'>;
export type AuditEventId = Brand<string, 'AuditEventId'>;
export type OutboxEventId = Brand<string, 'OutboxEventId'>;
export type MenuCategoryId = Brand<string, 'MenuCategoryId'>;
export type ProductId = Brand<string, 'ProductId'>;
export type ModifierId = Brand<string, 'ModifierId'>;
export type PaymentMethodId = Brand<string, 'PaymentMethodId'>;
export type OrderTypeId = Brand<string, 'OrderTypeId'>;
export type DeliveryZoneId = Brand<string, 'DeliveryZoneId'>;
export type CustomerContactId = Brand<string, 'CustomerContactId'>;

export type EntityId =
  | ShopId
  | DeviceId
  | WorkerId
  | WorkerSessionId
  | BusinessDayId
  | OrderId
  | OrderItemId
  | DraftLineId
  | PaymentId
  | ExpenseId
  | InventoryItemId
  | InventoryMovementId
  | ReconciliationId
  | AuditEventId
  | OutboxEventId
  | MenuCategoryId
  | ProductId
  | ModifierId
  | PaymentMethodId
  | OrderTypeId
  | DeliveryZoneId
  | CustomerContactId;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function parseEntityId<Id extends EntityId>(value: string): Id {
  if (!UUID_PATTERN.test(value)) {
    throw new DomainInvariantError(`Invalid UUID entity identifier: ${value}`);
  }

  return value as unknown as Id;
}

/** Historical inventory and modifier keys were imported as opaque PostgreSQL UUIDs.
 * These are existing data identities, not new authentication or command identifiers.
 */
const STORED_CATALOG_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function parseStoredCatalogId<Id extends ModifierId | InventoryItemId>(value: string): Id {
  if (!STORED_CATALOG_ID_PATTERN.test(value) || value === '00000000-0000-0000-0000-000000000000') {
    throw new DomainInvariantError(`Invalid stored catalog identifier: ${value}`);
  }
  return value as unknown as Id;
}
