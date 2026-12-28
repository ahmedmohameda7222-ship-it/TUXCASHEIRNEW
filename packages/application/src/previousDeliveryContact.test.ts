import { describe, expect, it } from 'vitest';
import type { OrderSnapshot, ShopId } from '@tux/domain';
import {
  previousDeliveryContactFromVerifiedOrders,
  readPreviousDeliveryContact,
} from './previousDeliveryContact';
const shop = '10000000-0000-4000-8000-000000000001' as ShopId;
const phone = '01012345678';
const contactId = '20000000-0000-4000-8000-000000000001';
const order = {
  id: '30000000-0000-4000-8000-000000000001',
  shopId: shop,
  source: 'POS',
  status: 'DONE',
  createdAt: '2026-12-28T15:00:00Z',
  fulfillment: {
    behavior: 'DELIVERY',
    delivery: {
      customerContactId: contactId,
      customerName: 'Mona',
      normalizedPhone: phone,
      address: 'Address',
    },
  },
} as unknown as OrderSnapshot;
const contact = {
  id: contactId,
  shopId: shop,
  normalizedPhone: phone,
  name: 'Mona',
  latestAddress: 'Address',
  latestZoneId: null,
  lastOrderAt: '2026-12-28T15:00:00Z',
};
describe('exact previous completed POS delivery contact', () => {
  it('only accepts exact matching canonical remote contact', async () => {
    expect(
      await readPreviousDeliveryContact(Response.json({ status: 'MATCH', contact }), shop, phone),
    ).toMatchObject({ name: 'Mona', latestAddress: 'Address', latestZoneId: null });
    for (const bad of [
      { ...contact, normalizedPhone: '01011111111' },
      { ...contact, shopId: 'other' },
      { ...contact, latestZoneId: 'untrusted-zone' },
    ])
      expect(
        await readPreviousDeliveryContact(
          Response.json({ status: 'MATCH', contact: bad }),
          shop,
          phone,
        ),
      ).toBeNull();
  });
  it('does not use contact from denial or no-match', async () => {
    expect(
      await readPreviousDeliveryContact(
        Response.json({ status: 'MATCH', contact }, { status: 403 }),
        shop,
        phone,
      ),
    ).toBeNull();
    expect(
      await readPreviousDeliveryContact(
        Response.json({ status: 'NO_MATCH', contact }),
        shop,
        phone,
      ),
    ).toBeNull();
  });
  it('offline verified snapshots ignore Menu and unfinished orders', () => {
    expect(
      previousDeliveryContactFromVerifiedOrders(
        [
          { ...order, source: 'ONLINE' },
          { ...order, status: 'ACTIVE' },
        ],
        shop,
        phone,
      ),
    ).toBeNull();
    expect(previousDeliveryContactFromVerifiedOrders([order], shop, phone)).toMatchObject({
      name: 'Mona',
      latestAddress: 'Address',
      latestZoneId: null,
    });
  });
  it('rejects ambiguity across completed POS records', () => {
    const second = {
      ...order,
      fulfillment: {
        ...order.fulfillment,
        delivery: {
          ...contact,
          address: 'Different',
          customerContactId: contactId,
          customerName: 'Different',
          normalizedPhone: phone,
        },
      },
    } as unknown as OrderSnapshot;
    expect(previousDeliveryContactFromVerifiedOrders([order, second], shop, phone)).toBeNull();
  });
});
