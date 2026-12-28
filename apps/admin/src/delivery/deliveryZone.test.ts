import { describe, expect, it } from 'vitest';
import {
  formatZoneFee,
  parseZoneFee,
  zonePayload,
  legacyDeliveryDestination,
  pinZoneDeletion,
} from './deliveryZone';

describe('delivery zone settings', () => {
  it('sends only canonical editable data and preserves version', () => {
    expect(zonePayload({ id: 'zone-1', version: 7 }, '  Maadi  ', '25.50', false)).toEqual({
      zoneId: 'zone-1',
      expectedVersion: 7,
      name: 'Maadi',
      feeMinor: 2550,
      active: false,
    });
    expect(zonePayload(null, 'Zahraa', '0', true)).toEqual({
      zoneId: null,
      expectedVersion: null,
      name: 'Zahraa',
      feeMinor: 0,
      active: true,
    });
    expect(zonePayload(null, ' ', '5', true)).toBeNull();
  });
  it('converts integer minor units exactly and rejects invalid amounts', () => {
    for (const [value, minor] of [
      ['1.2', 120],
      ['0.01', 1],
      ['0', 0],
      ['30.99', 3099],
    ] as const)
      expect(parseZoneFee(value)).toBe(minor);
    for (const value of ['-2', '1.123', 'NaN', '1e3', '1,000', '9007199254740991', ''])
      expect(parseZoneFee(value)).toBeNull();
    expect(formatZoneFee(2599)).toBe('25.99');
  });
  it('pins the displayed zone version and name when requesting deletion', () => {
    const zone = { id: 'zone', version: 3, name: 'Maadi' };
    const deletion = pinZoneDeletion(zone);
    zone.version = 4;
    zone.name = 'Edited elsewhere';
    expect(deletion).toEqual({ zoneId: 'zone', expectedVersion: 3, name: 'Maadi' });
  });
  it('routes retired links to zones and order history when permitted', () => {
    expect(legacyDeliveryDestination('/delivery/riders', '', true)).toBe('/delivery');
    expect(legacyDeliveryDestination('/delivery/zones', '', false)).toBe('/delivery');
    expect(legacyDeliveryDestination('/delivery', '?orderId=order-1', true)).toBe(
      '/orders/order-1',
    );
    expect(legacyDeliveryDestination('/delivery', '?orderId=order-1', false)).toBe('/delivery');
    expect(legacyDeliveryDestination('/delivery', '', true)).toBeNull();
  });
});

describe('geographic delivery polygon', () => {
  it('accepts a triangle, rejects duplicates, crossed boundaries and wrapped coordinates', () => {
    const points = [
      { latitude: 30, longitude: 31 },
      { latitude: 30.02, longitude: 31 },
      { latitude: 30, longitude: 31.02 },
    ];
    expect(zonePayload(null, 'Zone', '1', true, { kind: 'POLYGON', points })).not.toBeNull();
    for (const invalid of [
      [points[0]!, points[0]!, points[2]!],
      [
        { latitude: 0, longitude: 0 },
        { latitude: 1, longitude: 1 },
        { latitude: 0, longitude: 1 },
        { latitude: 1, longitude: 0 },
      ],
      [
        { latitude: 30, longitude: 179 },
        { latitude: 31, longitude: -179 },
        { latitude: 30, longitude: 180 },
      ],
    ]) {
      expect(zonePayload(null, 'Zone', '1', true, { kind: 'POLYGON', points: invalid })).toBeNull();
    }
  });
});
