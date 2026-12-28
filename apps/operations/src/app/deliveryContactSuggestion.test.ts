import { describe, expect, it } from 'vitest';
import type { CustomerContact, OrderDraft, OperationsConfigurationSnapshot } from '@tux/domain';
import {
  applyDeliveryContactSuggestion,
  matchesDeliverySuggestion,
} from './deliveryContactSuggestion';
const draft = {
  checkoutIntentKey: 'a',
  shopId: 'shop',
  orderTypeId: 'delivery',
  delivery: { normalizedPhone: '01012345678', customerName: '', address: '', zoneId: null },
} as unknown as OrderDraft;
const contact = {
  shopId: 'shop',
  normalizedPhone: '01012345678',
  name: 'Existing customer',
  latestAddress: 'Existing address',
  latestZoneId: 'old-zone',
} as unknown as CustomerContact;
const conf = {
  orderTypes: [{ id: 'delivery', behavior: 'DELIVERY' }],
} as unknown as OperationsConfigurationSnapshot;
const suggestion = { intent: 'a', phone: contact.normalizedPhone, contact };
describe('staff-confirmed previous delivery customer', () => {
  it('fills only blank fields and never selects a historical fee zone', () => {
    const result = applyDeliveryContactSuggestion(draft, suggestion, conf);
    expect(result.delivery).toMatchObject({
      customerName: contact.name,
      address: contact.latestAddress,
      zoneId: null,
    });
  });
  it('keeps entered name, address and zone intact', () => {
    const manual = {
      ...draft,
      delivery: { ...draft.delivery, customerName: 'Manual', address: 'Manual address' },
    };
    expect(applyDeliveryContactSuggestion(manual, suggestion, conf).delivery).toEqual(
      manual.delivery,
    );
  });
  it('rejects stale phone, checkout intent, shop and non-delivery selections', () => {
    for (const changed of [
      { ...draft, checkoutIntentKey: 'b' },
      { ...draft, shopId: 'other' as OrderDraft['shopId'] },
      { ...draft, delivery: { ...draft.delivery, normalizedPhone: '01011111111' } },
    ]) {
      expect(matchesDeliverySuggestion(changed, suggestion)).toBe(false);
      expect(applyDeliveryContactSuggestion(changed, suggestion, conf)).toBe(changed);
    }
    const pickup = { ...draft, orderTypeId: 'pickup' as OrderDraft['orderTypeId'] };
    expect(applyDeliveryContactSuggestion(pickup, suggestion, conf)).toBe(pickup);
  });
});
