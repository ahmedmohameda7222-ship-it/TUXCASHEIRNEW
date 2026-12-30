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

// Presentation only: never use this to authorize checkout. The server treats a
// service kind without any rows as unrestricted, an explicit inactive schedule
// as closed, and a special date as taking precedence over yesterday's overnight
// hours. Build local-day windows with those same semantics.
type DayWindow = readonly [start: number, end: number];
type ServiceKind = 'OPEN' | 'ONLINE';
const DAY_SECONDS = 86_400;
function shiftDate(date: string, offset: number): string {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + offset);
  return day.toISOString().slice(0, 10);
}
function serviceWindows(shop: PublicCatalogShopV2, kind: ServiceKind, date: string): DayWindow[] {
  const weekly = (shop.weeklyHours ?? []).filter((row) => row.serviceKind === kind);
  const special = (shop.specialHours ?? []).filter((row) => row.serviceKind === kind);
  if (!weekly.length && !special.length) return [[0, DAY_SECONDS]];
  const windowsFor = (day: string) => {
    const exception = special.find((row) => row.serviceDate === day);
    if (exception) {
      return !exception.closed && exception.opensLocal && exception.closesLocal
        ? [[seconds(exception.opensLocal), seconds(exception.closesLocal)] as const]
        : [];
    }
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    return weekly
      .filter((row) => row.active && row.dayOfWeek === weekday)
      .map((row) => [seconds(row.opensLocal), seconds(row.closesLocal)] as const);
  };
  const carry = special.some((row) => row.serviceDate === date)
    ? []
    : windowsFor(shiftDate(date, -1))
        .filter(([start, end]) => end < start)
        .map(([, end]) => [0, end] as const);
  return [
    ...carry,
    ...windowsFor(date).map(([start, end]) => [start, end < start ? DAY_SECONDS : end] as const),
  ];
}
function intersects(a: DayWindow[], b: DayWindow[]): DayWindow[] {
  return a.flatMap(([aStart, aEnd]) =>
    b.flatMap(([bStart, bEnd]) => {
      const start = Math.max(aStart, bStart),
        end = Math.min(aEnd, bEnd);
      return start < end ? [[start, end] as const] : [];
    }),
  );
}
function windowOpen(windows: DayWindow[], localSecond: number) {
  return windows.some(([start, end]) => start <= localSecond && localSecond < end);
}
function nextStart(windows: DayWindow[], localSecond: number) {
  const candidates = windows.map(([start]) => start).filter((start) => start > localSecond);
  return candidates.length ? Math.min(...candidates) : null;
}
function openingLabel(date: string, today: string, start: number) {
  // Schedules contain seconds, but customers see minutes. Round upward so the
  // label never directs them to order before the actual boundary.
  const minute = Math.ceil(start / 60);
  const labelDate = shiftDate(date, Math.floor(minute / 1440));
  const time = formatTime(`${Math.floor(minute / 60) % 24}:${minute % 60}`);
  if (labelDate === today) return `at ${time}`;
  if (labelDate === shiftDate(today, 1)) return `tomorrow at ${time}`;
  const weekday = days[new Date(`${labelDate}T00:00:00Z`).getUTCDay()];
  // A dated exception can postpone the next opening beyond a single week.
  const daysUntil =
    (Date.parse(`${labelDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000;
  return daysUntil < 7
    ? `on ${weekday} at ${time}`
    : `on ${new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(`${labelDate}T00:00:00Z`))} at ${time}`;
}

/** Explain a verified unavailable policy only when the published schedule also
 * supports that explanation. A missing, stale or conflicting schedule never
 * authorizes checkout or fabricates a reopening time. */
export function scheduledOrderingClosure(
  shop: PublicCatalogShopV2 | null,
  now = new Date(),
): string | null {
  if (!shop?.timezone || !shop.weeklyHours || !shop.specialHours) return null;
  const today = localDate(now, shop.timezone);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: shop.timezone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const readPart = (kind: string) => Number(parts.find((part) => part.type === kind)?.value);
  const localSecond =
    readPart('hour') * 3600 +
    readPart('minute') * 60 +
    readPart('second') +
    now.getMilliseconds() / 1000;
  if (!Number.isFinite(localSecond)) return null;
  const isRestaurantOpen = windowOpen(serviceWindows(shop, 'OPEN', today), localSecond);
  const isOnlineOpen = windowOpen(serviceWindows(shop, 'ONLINE', today), localSecond);
  if (isRestaurantOpen && isOnlineOpen) return null;
  const closed = isRestaurantOpen
    ? 'Online ordering is closed right now.'
    : "We're currently closed.";
  let firstRestaurant: string | null = null;
  // Bound the lookahead while including the next weekly opening after special
  // exceptions. A distant or unknown reopening is better left unspecified.
  for (let offset = 0; offset <= 28; offset++) {
    const date = shiftDate(today, offset);
    const threshold = offset === 0 ? localSecond : -1;
    const restaurant = serviceWindows(shop, 'OPEN', date);
    const online = serviceWindows(shop, 'ONLINE', date);
    const restaurantStart = nextStart(restaurant, threshold);
    if (!firstRestaurant && restaurantStart !== null)
      firstRestaurant = openingLabel(date, today, restaurantStart);
    const start = nextStart(intersects(restaurant, online), threshold);
    if (start !== null) {
      const label = openingLabel(date, today, start);
      return !isRestaurantOpen && label === firstRestaurant
        ? `${closed} We open ${label}.`
        : `${closed} Online ordering resumes ${label}.`;
    }
  }
  return closed;
}
