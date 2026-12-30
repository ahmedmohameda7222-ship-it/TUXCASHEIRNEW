import { polygonContainsPoint } from './posDeliveryLocation';
import { describe, expect, it } from 'vitest';
import {
  deliveryZoneContains,
  isDeliveryRoutingOpen,
  resolveDeliveryRouting,
  type DeliveryRoutingZone,
} from './deliveryRouting';

const points = [
  { latitude: 30, longitude: 31 },
  { latitude: 30, longitude: 31.02 },
  { latitude: 30.02, longitude: 31.02 },
  { latitude: 30.02, longitude: 31 },
];
const zone: DeliveryRoutingZone = {
  id: 'a',
  name: 'A',
  feeMinor: 2500,
  minimumOrderMinor: 0,
  priority: 2,
  active: true,
  boundary: { kind: 'POLYGON', points },
  fallbackShopId: null,
  fallbackEnabled: false,
  sortOrder: 1,
};
const hours = [{ dayOfWeek: 3, opensLocal: '15:00:00', closesLocal: '23:00:00', active: true }];
const date = '2026-12-30';
describe('shared delivery jurisdiction and published schedule', () => {
  it.each([
    ...points,
    { latitude: 30.02, longitude: 31.01 },
    { latitude: 30.01, longitude: 31.02 },
    { latitude: 30.01, longitude: 31.01 },
  ])('includes boundary and interior %o for both clients', (point) => {
    expect(deliveryZoneContains(zone, point)).toBe(true);
    expect(polygonContainsPoint(points, point)).toBe(true);
  });
  it('rejects points just outside and chooses priority consistently', () => {
    const point = { latitude: 30.0201, longitude: 31.01 };
    expect(deliveryZoneContains(zone, point)).toBe(false);
    expect(polygonContainsPoint(points, point)).toBe(false);
    expect(
      resolveDeliveryRouting(
        {
          requestedShopAvailable: true,
          requestedShopHours: hours,
          zones: [{ ...zone, id: 'b', priority: 1 }, zone],
          fallbackShops: {},
        },
        {
          requestedShopId: 'shop',
          latitude: 30.02,
          longitude: 31.01,
          subtotalMinor: 10000,
          at: date + 'T13:00:00Z',
        },
      ),
    ).toMatchObject({ ok: true, zoneId: 'a' });
  });
  it.each([
    ['12:59:59.999', false],
    ['13:00:00.000', true],
    ['20:59:59.999', true],
    ['21:00:00.000', false],
  ])('normalizes database second precision at %s', (instant, expected) => {
    expect(isDeliveryRoutingOpen(hours, date + 'T' + instant + 'Z')).toBe(expected);
  });
  it('uses special date closure and special opening instead of weekly schedule', () => {
    expect(
      isDeliveryRoutingOpen(hours, date + 'T13:00:00Z', [
        { serviceDate: date, closed: true, opensLocal: null, closesLocal: null },
      ]),
    ).toBe(false);
    expect(
      isDeliveryRoutingOpen(hours, date + 'T10:00:00Z', [
        { serviceDate: date, closed: false, opensLocal: '12:00:00', closesLocal: '13:00:00' },
      ]),
    ).toBe(true);
  });
  it('handles previous date special overnight; a current-date special closure wins', () => {
    const special = {
      serviceDate: date,
      closed: false,
      opensLocal: '23:00:00',
      closesLocal: '03:00:00',
    };
    expect(isDeliveryRoutingOpen([], '2026-12-31T00:59:59Z', [special])).toBe(true);
    expect(isDeliveryRoutingOpen([], '2026-12-31T01:00:00Z', [special])).toBe(false);
    expect(
      isDeliveryRoutingOpen([], '2026-12-31T00:00:00Z', [
        special,
        { serviceDate: '2026-12-31', closed: true, opensLocal: null, closesLocal: null },
      ]),
    ).toBe(false);
  });
  it('considers explicit inactive rows closed and equal endpoints closed', () => {
    expect(isDeliveryRoutingOpen([{ ...hours[0]!, active: false }], date + 'T13:01:00Z')).toBe(
      false,
    );
    expect(
      isDeliveryRoutingOpen([{ ...hours[0]!, closesLocal: '15:00:00' }], date + 'T17:00:00Z'),
    ).toBe(false);
  });
});
