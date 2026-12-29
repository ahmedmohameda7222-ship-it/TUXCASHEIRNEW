import { describe, expect, it } from 'vitest';
import type { PublicCatalogShopV2 } from '@tux/catalog-contracts';
import { openingHours } from './opening-hours';

const shop = { displayName: 'Shop', address: null, phone: null, latitude: null, longitude: null };
const weekly = {
  serviceKind: 'OPEN' as const,
  dayOfWeek: 0,
  opensLocal: '19:54:50',
  closesLocal: '22:54:56',
  active: true,
};
const special = {
  serviceKind: 'OPEN' as const,
  serviceDate: '2030-01-03',
  closed: true,
  opensLocal: null,
  closesLocal: null,
};
const now = new Date('2030-01-02T10:00:00Z');

describe('public opening hours', () => {
  it('distinguishes unpublished hours from explicitly closed days', () => {
    expect(openingHours(shop, now).days).toBeNull();
    expect(
      openingHours({ ...shop, weeklyHours: [], specialHours: [] } as PublicCatalogShopV2, now).days,
    ).toBeNull();
    expect(
      openingHours(
        { ...shop, weeklyHours: [{ ...weekly, active: false }] } as PublicCatalogShopV2,
        now,
      ).days?.map((day) => day.label),
    ).toEqual(Array(7).fill('Closed'));
  });
  it('renders actual weekly hours Sunday to Saturday with seconds suppressed and overnight signposted', () => {
    const hours = openingHours(
      {
        ...shop,
        weeklyHours: [
          { ...weekly, dayOfWeek: 4, opensLocal: '15:00', closesLocal: '03:00' },
          weekly,
          { ...weekly, dayOfWeek: 1, serviceKind: 'ONLINE' },
        ],
        specialHours: [],
      } as PublicCatalogShopV2,
      now,
    );
    expect(hours.days).toEqual([
      { day: 'Sunday', label: '7:54 PM – 10:54 PM' },
      { day: 'Monday', label: 'Closed' },
      { day: 'Tuesday', label: 'Closed' },
      { day: 'Wednesday', label: 'Closed' },
      { day: 'Thursday', label: '3:00 PM – 3:00 AM (next day)' },
      { day: 'Friday', label: 'Closed' },
      { day: 'Saturday', label: 'Closed' },
    ]);
  });
  it('shows only OPEN special exceptions and date-specific overnight hours in Cairo time', () => {
    const hours = openingHours(
      {
        ...shop,
        timezone: 'Africa/Cairo',
        weeklyHours: [],
        specialHours: [
          special,
          {
            ...special,
            serviceDate: '2030-01-02',
            closed: false,
            opensLocal: '16:00',
            closesLocal: '01:30',
          },
          { ...special, serviceDate: '2030-01-04', serviceKind: 'DELIVERY' },
          { ...special, serviceDate: '2029-12-30' },
        ],
      } as PublicCatalogShopV2,
      now,
    );
    expect(hours.days?.map((day) => day.label)).toEqual(Array(7).fill('Closed'));
    expect(hours.exceptions).toEqual([
      { date: '2 January 2030', label: '4:00 PM – 1:30 AM (next day)' },
      { date: '3 January 2030', label: 'Closed' },
    ]);
  });
});
