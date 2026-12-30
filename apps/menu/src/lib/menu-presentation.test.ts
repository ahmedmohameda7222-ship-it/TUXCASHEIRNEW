import { describe, expect, it } from 'vitest';
import {
  CHECKING_MENU_AVAILABILITY,
  fulfillmentStatus,
  orderingStatus,
  storeContact,
} from './menu-presentation';
import type { PublishedCheckoutPolicy } from './published-checkout-policy';
import type { PublicCatalogShopV2 } from '@tux/catalog-contracts';

const shop = {
  displayName: 'Published shop',
  address: '15 New Road, Cairo',
  phone: '+201012345678',
  latitude: 29.97,
  longitude: 31.32,
} satisfies PublicCatalogShopV2;

describe('published shop contact', () => {
  it('never invents absent customer contact or directions', () => {
    expect(storeContact(null)).toMatchObject({
      phone: null,
      address: null,
      directions: null,
      whatsapp: null,
    });
    expect(
      storeContact({ ...shop, phone: null, address: null, latitude: null, longitude: null }),
    ).toMatchObject({ phone: null, address: null, directions: null, whatsapp: null });
  });
  it('uses the owner-published identity and contact with coordinate directions', () => {
    expect(storeContact(shop)).toMatchObject({
      name: 'Published shop',
      phone: '+201012345678',
      displayPhone: '+20 101 234 5678',
      address: '15 New Road, Cairo',
      directions: 'https://www.google.com/maps/search/?api=1&query=29.97,31.32',
      whatsapp: '201012345678',
    });
  });
  it('does not make a short landline or unrecognized phone into a WhatsApp contact', () => {
    expect(storeContact({ ...shop, phone: '0221234567' }).whatsapp).toBeNull();
    expect(storeContact({ ...shop, phone: 'n/a' }).phone).toBeNull();
  });
  it('links the published address when coordinates are not published', () => {
    expect(storeContact({ ...shop, latitude: null, longitude: null }).directions).toBe(
      'https://www.google.com/maps/search/?api=1&query=15%20New%20Road%2C%20Cairo',
    );
  });
});

const unavailable = {
  available: false,
  temporaryClosed: false,
  onlineOrdersPaused: false,
  minimumOrderMinor: 0,
  serviceChargeBps: 0,
  taxBps: 0,
  requireCustomerPhone: false,
  orderTypes: [],
  paymentMethods: ['Cash'],
} satisfies PublishedCheckoutPolicy;
const cairoMorning = new Date('2026-12-30T11:13:00Z'); // Wed 1:13 PM Cairo
const schedule = {
  ...shop,
  timezone: 'Africa/Cairo',
  weeklyHours: Array.from({ length: 7 }, (_, dayOfWeek) => ({
    serviceKind: 'OPEN' as const,
    dayOfWeek,
    opensLocal: '15:00:00',
    closesLocal: '03:00:00',
    active: dayOfWeek !== 6,
  })),
  specialHours: [],
} satisfies PublicCatalogShopV2;

describe('truthful ordering availability copy', () => {
  it('explains the actual Cairo reopening time without changing authority', () => {
    expect(orderingStatus(unavailable, schedule, false, null, cairoMorning)).toBe(
      "We're currently closed. We open at 3:00 PM.",
    );
    expect(
      orderingStatus(
        { ...unavailable, available: true, orderTypes: ['Pick up'] },
        schedule,
        false,
        null,
        cairoMorning,
      ),
    ).toBe('Accepting pickup orders');
    const afterOpening = new Date('2026-12-30T13:00:01Z');
    expect(orderingStatus(unavailable, schedule, false, null, afterOpening)).toBe(
      'Online ordering is currently unavailable.',
    );
  });
  it('distinguishes paused, temporary closure, checking, error and legacy policy', () => {
    expect(
      orderingStatus(
        { ...unavailable, onlineOrdersPaused: true },
        schedule,
        false,
        null,
        cairoMorning,
      ),
    ).toBe('Online orders are currently paused.');
    expect(
      orderingStatus(
        { ...unavailable, temporaryClosed: true },
        schedule,
        false,
        null,
        cairoMorning,
      ),
    ).toBe("We're temporarily closed.");
    expect(orderingStatus(null, null, true)).toBe(CHECKING_MENU_AVAILABILITY);
    expect(orderingStatus(null, schedule, false, CHECKING_MENU_AVAILABILITY)).toBe(
      CHECKING_MENU_AVAILABILITY,
    );
    expect(orderingStatus(null, schedule, false, 'Network unavailable')).toBe(
      "We couldn't confirm online ordering. Please try again.",
    );
    expect(orderingStatus(unavailable, shop, false, null, cairoMorning)).toBe(
      'Online ordering is currently unavailable.',
    );
  });
});

describe('published fulfillment availability', () => {
  it('does not advertise pickup when no fulfillment types are enabled', () => {
    expect(fulfillmentStatus({ ...unavailable, available: true, orderTypes: [] })).toBe(
      'Pickup and delivery are currently unavailable.',
    );
  });
});
