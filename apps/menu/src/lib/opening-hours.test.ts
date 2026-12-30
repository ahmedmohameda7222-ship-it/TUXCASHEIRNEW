import { describe, expect, it } from 'vitest';
import type { PublicCatalogShopV2 } from '@tux/catalog-contracts';
import { openingHours, scheduledOrderingClosure } from './opening-hours';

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

const regular = {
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

describe('scheduled ordering closure explanation', () => {
  it('recognizes the previous overnight window and exclusive closing boundary', () => {
    expect(scheduledOrderingClosure(regular, new Date('2026-12-30T00:59:59Z'))).toBeNull();
    expect(scheduledOrderingClosure(regular, new Date('2026-12-30T01:00:00Z'))).toBe(
      "We're currently closed. We open at 3:00 PM.",
    );
    expect(scheduledOrderingClosure(regular, new Date('2026-12-30T13:00:00Z'))).toBeNull();
  });
  it('names tomorrow or the subsequent weekday when the next day is closed', () => {
    expect(scheduledOrderingClosure(regular, new Date('2026-12-31T23:00:00Z'))).toBeNull(); // Fri 1 AM
    expect(scheduledOrderingClosure(regular, new Date('2027-01-02T11:00:00Z'))).toBe(
      "We're currently closed. We open tomorrow at 3:00 PM.",
    );
    expect(scheduledOrderingClosure(regular, new Date('2027-01-02T00:00:00Z'))).toBeNull(); // Sat 2 AM, Friday overnight
    const saturdayClosed = {
      ...regular,
      specialHours: [{ ...special, serviceDate: '2027-01-02' }],
    };
    expect(scheduledOrderingClosure(saturdayClosed, new Date('2027-01-02T00:00:00Z'))).toBe(
      "We're currently closed. We open tomorrow at 3:00 PM.",
    );
    const twoClosed = {
      ...saturdayClosed,
      specialHours: [...saturdayClosed.specialHours, { ...special, serviceDate: '2027-01-03' }],
    };
    expect(scheduledOrderingClosure(twoClosed, new Date('2027-01-02T11:00:00Z'))).toBe(
      "We're currently closed. We open on Monday at 3:00 PM.",
    );
  });
  it('honors distinct ONLINE windows and special overrides without promising an early checkout', () => {
    const online = {
      ...regular,
      weeklyHours: [
        ...regular.weeklyHours,
        ...regular.weeklyHours.map((row) => ({
          ...row,
          serviceKind: 'ONLINE' as const,
          opensLocal: '17:00',
          closesLocal: '22:00',
        })),
      ],
    };
    expect(scheduledOrderingClosure(online, new Date('2026-12-30T11:00:00Z'))).toBe(
      "We're currently closed. Online ordering resumes at 5:00 PM.",
    );
    expect(scheduledOrderingClosure(online, new Date('2026-12-30T14:00:00Z'))).toBe(
      'Online ordering is closed right now. Online ordering resumes at 5:00 PM.',
    );
    expect(scheduledOrderingClosure(online, new Date('2026-12-30T15:00:00Z'))).toBeNull();
    const override = {
      ...online,
      specialHours: [
        {
          ...special,
          serviceDate: '2026-12-30',
          closed: false,
          opensLocal: '18:00',
          closesLocal: '01:00',
        },
        {
          ...special,
          serviceKind: 'ONLINE' as const,
          serviceDate: '2026-12-30',
          closed: false,
          opensLocal: '19:00',
          closesLocal: '23:00',
        },
      ],
    };
    expect(scheduledOrderingClosure(override, new Date('2026-12-30T11:00:00Z'))).toBe(
      "We're currently closed. Online ordering resumes at 7:00 PM.",
    );
  });
  it('does not fabricate future hours when unpublished or explicitly all closed', () => {
    expect(scheduledOrderingClosure(shop, now)).toBeNull();
    expect(
      scheduledOrderingClosure({ ...regular, weeklyHours: [], specialHours: [] }, now),
    ).toBeNull();
    expect(
      scheduledOrderingClosure(
        { ...regular, weeklyHours: regular.weeklyHours.map((row) => ({ ...row, active: false })) },
        now,
      ),
    ).toBe("We're currently closed.");
  });
});
