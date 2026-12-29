import type { PublicCatalogShopV2 } from '@tux/catalog-contracts';

const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// Native SQL TIME may include seconds (and fractional seconds). Preserve ordering
// with that precision; only the customer-facing label drops seconds.
function seconds(value: string): number {
  const [hours, minutes, remainder = '0'] = value.split(':').map(String);
  return Number(hours) * 3600 + Number(minutes) * 60 + Number(remainder);
}

function formatTime(value: string): string {
  const hour = Math.floor(seconds(value) / 3600) % 24;
  const minute = Math.floor(seconds(value) / 60) % 60;
  return `${hour % 12 || 12}:${String(minute).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
}

function formatWindow(opens: string, closes: string): string {
  const nextDay = seconds(closes) <= seconds(opens) || seconds(closes) === 86400;
  return `${formatTime(opens)} – ${formatTime(closes)}${nextDay ? ' (next day)' : ''}`;
}

function localDate(now: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  return ['year', 'month', 'day']
    .map((type) => parts.find((part) => part.type === type)?.value)
    .join('-');
}

export function openingHours(shop: PublicCatalogShopV2 | null, now = new Date()) {
  const weekly = (shop?.weeklyHours ?? []).filter((row) => row.serviceKind === 'OPEN');
  const special = (shop?.specialHours ?? []).filter((row) => row.serviceKind === 'OPEN');
  const today = localDate(now, shop?.timezone ?? 'Africa/Cairo');
  const yesterday = new Date(`${today}T00:00:00Z`);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  const yesterdayDate = yesterday.toISOString().slice(0, 10);
  const exceptions = special
    .filter(
      (row) =>
        row.serviceDate >= today ||
        (row.serviceDate === yesterdayDate &&
          !row.closed &&
          row.opensLocal &&
          row.closesLocal &&
          seconds(row.closesLocal) <= seconds(row.opensLocal)),
    )
    .sort((a, b) => a.serviceDate.localeCompare(b.serviceDate))
    .map((row) => ({
      date: new Intl.DateTimeFormat('en-GB', {
        timeZone: 'UTC',
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      }).format(new Date(`${row.serviceDate}T00:00:00Z`)),
      label:
        row.closed || !row.opensLocal || !row.closesLocal
          ? 'Closed'
          : formatWindow(row.opensLocal, row.closesLocal),
    }));

  return {
    days:
      weekly.length || special.length
        ? days.map((day, dayOfWeek) => {
            const windows = weekly
              .filter((row) => row.active && row.dayOfWeek === dayOfWeek)
              .sort((a, b) => seconds(a.opensLocal) - seconds(b.opensLocal));
            return {
              day,
              label: windows.length
                ? windows.map((row) => formatWindow(row.opensLocal, row.closesLocal)).join('; ')
                : 'Closed',
            };
          })
        : null,
    exceptions,
  };
}
