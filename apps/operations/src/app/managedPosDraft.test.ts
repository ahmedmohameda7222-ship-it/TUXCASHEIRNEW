import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { parseEntityId, instant, moneyMinor, type ShopId, type BusinessDayId } from '@tux/domain';
import {
  clearManagedDraftAfterAuthorization,
  managedDraftKey,
  readManagedDraft,
  saveManagedDraft,
  type ManagedDraftRecord,
  type ManagedDraftScope,
  type DraftStorage,
} from './managedPosDraft';
it('preserves exact submitted draft across reload and worker scope; malformed or changed evidence cannot be silently cleared', () => {
  const scope: ManagedDraftScope = {
    shopId: parseEntityId<ShopId>(randomUUID()),
    dayId: parseEntityId<BusinessDayId>(randomUUID()),
    deviceId: randomUUID(),
    workerSessionId: randomUUID(),
  };
  const map = new Map<string, string>();
  const storage: DraftStorage = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
  const rec: ManagedDraftRecord = {
    configurationVersion: 1,
    commandId: randomUUID(),
    phase: 'SUBMITTED',
    rejectionReason: null,
    draft: {
      shopId: scope.shopId,
      businessDayId: scope.dayId,
      draftScopeId: scope.workerSessionId,
      revision: 0,
      updatedAt: instant('2026-12-28T15:00:00Z'),
      checkoutIntentKey: randomUUID(),
      orderTypeId: null,
      lines: [],
      orderNote: null,
      discountMinor: moneyMinor(0),
      payment: { mode: 'NONE' },
      delivery: {
        displayPhone: '',
        normalizedPhone: '',
        customerName: '',
        address: '',
        zoneId: null,
        zoneLabel: '',
        configuredFeeMinor: moneyMinor(0),
        finalFeeMinor: moneyMinor(0),
      },
    },
  };
  const saved = saveManagedDraft(storage, scope, rec);
  expect(readManagedDraft(storage, scope)).toEqual(saved);
  expect(readManagedDraft(storage, { ...scope, workerSessionId: randomUUID() })).toBeNull();
  expect(() =>
    clearManagedDraftAfterAuthorization(storage, scope, { ...saved, commandId: randomUUID() }),
  ).toThrow(/preserved/);
  expect(readManagedDraft(storage, scope)).toEqual(saved);
  clearManagedDraftAfterAuthorization(storage, scope, saved);
  expect(readManagedDraft(storage, scope)).toBeNull();
  map.set(managedDraftKey(scope), '{bad}');
  expect(() => readManagedDraft(storage, scope)).toThrow();
  expect(map.get(managedDraftKey(scope))).toBe('{bad}');
});
