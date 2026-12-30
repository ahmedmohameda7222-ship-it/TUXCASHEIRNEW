import { describe, expect, it } from 'vitest';
import {
  formatZoneFee,
  parseZoneFee,
  zonePayload,
  legacyDeliveryDestination,
  pinZoneDeletion,
  polygonsShareCoverage,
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

describe('polygon overlap warning', () => {
  const polygon = (points: number[][]) => ({
    kind: 'POLYGON' as const,
    points: points.map(([longitude, latitude]) => ({ longitude: longitude!, latitude: latitude! })),
  });
  const rect = (x: number, y: number, w: number, h: number) =>
    polygon([
      [x, y],
      [x + w, y],
      [x + w, y + h],
      [x, y + h],
    ]);
  it('distinguishes actual coverage intersection, containment and shared boundary from disjoint zones', () => {
    const zone = rect(30, 30, 4, 4);
    expect(polygonsShareCoverage(zone, rect(31, 31, 1, 1))).toBe(true);
    expect(polygonsShareCoverage(zone, rect(33, 29, 2, 2))).toBe(true);
    expect(polygonsShareCoverage(zone, rect(34, 30, 2, 2))).toBe(true);
    expect(polygonsShareCoverage(zone, rect(35, 30, 1, 1))).toBe(false);
    expect(
      polygonsShareCoverage(
        zone,
        polygon([
          [31, 31],
          [33, 33],
          [31, 33],
          [33, 31],
        ]),
      ),
    ).toBe(false);
    const concave = polygon([
      [30, 30],
      [34, 30],
      [34, 31],
      [31, 31],
      [31, 34],
      [30, 34],
    ]);
    expect(polygonsShareCoverage(concave, rect(32, 32, 1, 1))).toBe(false);
  });
  it('permits 100 points and rejects 101 without altering backend geometry rules', () => {
    const points = Array.from({ length: 100 }, (_, i) => ({
      latitude: 30 + 0.1 * Math.sin((i * Math.PI) / 50),
      longitude: 31 + 0.1 * Math.cos((i * Math.PI) / 50),
    }));
    expect(zonePayload(null, 'Zone', '1', true, { kind: 'POLYGON', points })).not.toBeNull();
    expect(
      zonePayload(null, 'Zone', '1', true, {
        kind: 'POLYGON',
        points: [...points, { latitude: 30, longitude: 31 }],
      }),
    ).toBeNull();
  });
});

describe('owner-defined POS custom delivery', () => {
  it('only accepts a manual zone with a positive maximum fee', () => {
    expect(zonePayload(null, 'Custom delivery', '80', true, null, true)).toMatchObject({
      customFeeAllowed: true,
      feeMinor: 8000,
      boundary: null,
    });
    expect(zonePayload(null, 'Custom delivery', '0', true, null, true)).toBeNull();
    expect(
      zonePayload(
        null,
        'Custom delivery',
        '80',
        true,
        {
          kind: 'POLYGON',
          points: [
            { latitude: 29, longitude: 31 },
            { latitude: 30, longitude: 31 },
            { latitude: 29, longitude: 32 },
          ],
        },
        true,
      ),
    ).toBeNull();
  });
});
