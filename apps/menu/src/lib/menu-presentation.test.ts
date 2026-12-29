import { describe, expect, it } from 'vitest';
import { storeContact } from './menu-presentation';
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
