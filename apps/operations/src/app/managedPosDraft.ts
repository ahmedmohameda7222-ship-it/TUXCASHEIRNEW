import {
  parseEntityId,
  parseOrderDraft,
  type OrderDraft,
  type ShopId,
  type BusinessDayId,
} from '@tux/domain';
export interface ManagedDraftScope {
  readonly shopId: ShopId;
  readonly dayId: BusinessDayId;
  readonly deviceId: string;
  readonly workerSessionId: string;
}
export interface ManagedDraftRecord {
  readonly draft: OrderDraft;
  readonly configurationVersion: number;
  readonly commandId: string | null;
  readonly phase: 'EDITING' | 'SUBMITTED' | 'REJECTED';
  readonly rejectionReason: string | null;
}
export type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export function managedDraftKey(scope: ManagedDraftScope) {
  return `tux.managed-pos.v1:${scope.shopId}:${scope.dayId}:${scope.deviceId}:${scope.workerSessionId}`;
}
export function readManagedDraft(
  storage: DraftStorage,
  scope: ManagedDraftScope,
): ManagedDraftRecord | null {
  const raw = storage.getItem(managedDraftKey(scope));
  if (raw === null) return null;
  const source = JSON.parse(raw) as Record<string, unknown>,
    draft = parseOrderDraft(source['draft']);
  const config = source['configurationVersion'],
    id = source['commandId'],
    phase = source['phase'],
    reason = source['rejectionReason'];
  if (
    draft.shopId !== scope.shopId ||
    draft.businessDayId !== scope.dayId ||
    draft.draftScopeId !== scope.workerSessionId ||
    typeof config !== 'number' ||
    !Number.isSafeInteger(config) ||
    config < 1 ||
    !['EDITING', 'SUBMITTED', 'REJECTED'].includes(String(phase)) ||
    (phase === 'EDITING' ? id !== null : typeof id !== 'string') ||
    (reason !== null && typeof reason !== 'string')
  )
    throw Error('Saved cart needs review; it has been preserved.');
  if (typeof id === 'string') parseEntityId(id);
  return {
    draft,
    configurationVersion: config,
    commandId: id as string | null,
    phase: phase as ManagedDraftRecord['phase'],
    rejectionReason: reason as string | null,
  };
}
export function saveManagedDraft(
  storage: DraftStorage,
  scope: ManagedDraftScope,
  record: ManagedDraftRecord,
) {
  // Read back exact persisted identity before any network mutator is permitted.
  const normalized = {
    draft: parseOrderDraft(record.draft),
    configurationVersion: record.configurationVersion,
    commandId: record.commandId,
    phase: record.phase,
    rejectionReason: record.rejectionReason,
  };
  storage.setItem(managedDraftKey(scope), JSON.stringify(normalized));
  const stored = readManagedDraft(storage, scope);
  if (!stored || JSON.stringify(stored) !== JSON.stringify(normalized))
    throw Error('Cart could not be saved. No new request was sent.');
  return stored;
}
export function clearManagedDraftAfterAuthorization(
  storage: DraftStorage,
  scope: ManagedDraftScope,
  record: ManagedDraftRecord,
) {
  const current = readManagedDraft(storage, scope);
  if (
    !current ||
    current.draft.checkoutIntentKey !== record.draft.checkoutIntentKey ||
    current.commandId !== record.commandId
  )
    throw Error('Saved cart changed; it has been preserved.');
  storage.removeItem(managedDraftKey(scope));
  if (storage.getItem(managedDraftKey(scope)) !== null) throw Error('Cart could not be cleared.');
}
