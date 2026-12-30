export interface CairoWeeklyHours {
  readonly dayOfWeek: number;
  readonly opensLocal: string;
  readonly closesLocal: string;
  readonly active: boolean;
}

export interface CairoSpecialHours {
  readonly serviceDate: string;
  readonly closed: boolean;
  readonly opensLocal: string | null;
  readonly closesLocal: string | null;
}

const ONLINE_ORDERING_TIMEZONE = 'Africa/Cairo';
const CAIRO_WEEKDAY: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

interface CairoLocalClock {
  serviceDate: string;
  dayOfWeek: number;
  secondOfDay: number;
}

function cairoLocalClock(now: Date): CairoLocalClock {
  const parts = new Intl.DateTimeFormat('en-US-u-ca-gregory-nu-latn', {
    timeZone: ONLINE_ORDERING_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? '';
  const dayOfWeek = CAIRO_WEEKDAY[value('weekday')];
  const hour = Number(value('hour'));
  const minute = Number(value('minute'));
  const second = Number(value('second'));
  if (
    dayOfWeek === undefined ||
    !Number.isInteger(hour) ||
    !Number.isInteger(minute) ||
    !Number.isInteger(second)
  ) {
    throw new Error('failed to resolve Africa/Cairo online-order clock');
  }
  return {
    serviceDate: `${value('year')}-${value('month')}-${value('day')}`,
    dayOfWeek,
    secondOfDay: hour * 3600 + minute * 60 + second + now.getUTCMilliseconds() / 1000,
  };
}

function adjacentServiceDate(serviceDate: string, deltaDays: number): string {
  const [year, month, day] = serviceDate.split('-').map(Number);
  const value = new Date(Date.UTC(year!, month! - 1, day! + deltaDays));
  return `${value.getUTCFullYear().toString().padStart(4, '0')}-${(value.getUTCMonth() + 1)
    .toString()
    .padStart(2, '0')}-${value.getUTCDate().toString().padStart(2, '0')}`;
}

function localTimeSecond(value: string): number {
  const match = /^(\d{2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?$/.exec(value);
  if (!match) throw new Error('published online ordering hour is invalid');
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = Number(match[3] ?? '0');
  if (hour > 23 || minute > 59 || second < 0 || second >= 60) {
    throw new Error('published online ordering hour is invalid');
  }
  return hour * 3600 + minute * 60 + second;
}

function startsOnServiceDate(
  opensLocal: string,
  closesLocal: string,
  secondOfDay: number,
): boolean {
  const opens = localTimeSecond(opensLocal);
  const closes = localTimeSecond(closesLocal);
  return opens === closes
    ? false
    : opens < closes
      ? secondOfDay >= opens && secondOfDay < closes
      : secondOfDay >= opens;
}

function carriesIntoNextDate(
  opensLocal: string,
  closesLocal: string,
  secondOfDay: number,
): boolean {
  const opens = localTimeSecond(opensLocal);
  const closes = localTimeSecond(closesLocal);
  return closes < opens && secondOfDay < closes;
}

export function isCairoServiceScheduleOpen(
  configuredWeeklyHours: readonly CairoWeeklyHours[],
  specialHours: readonly CairoSpecialHours[],
  now: Date,
): boolean {
  const weeklyHours = configuredWeeklyHours.filter((hours) => hours.active);
  // Legacy no-row settings are unrestricted, but an explicitly inactive
  // schedule is closed, including its last disabled row.
  if (configuredWeeklyHours.length === 0 && specialHours.length === 0) return true;

  const clock = cairoLocalClock(now);
  const currentSpecial = specialHours.find((hours) => hours.serviceDate === clock.serviceDate);
  if (currentSpecial) {
    if (currentSpecial.closed || !currentSpecial.opensLocal || !currentSpecial.closesLocal) {
      return false;
    }
    return startsOnServiceDate(
      currentSpecial.opensLocal,
      currentSpecial.closesLocal,
      clock.secondOfDay,
    );
  }

  const previousDate = adjacentServiceDate(clock.serviceDate, -1);
  const previousSpecial = specialHours.find((hours) => hours.serviceDate === previousDate);
  if (previousSpecial) {
    if (
      !previousSpecial.closed &&
      previousSpecial.opensLocal &&
      previousSpecial.closesLocal &&
      carriesIntoNextDate(
        previousSpecial.opensLocal,
        previousSpecial.closesLocal,
        clock.secondOfDay,
      )
    ) {
      return true;
    }
  } else {
    const previousDay = (clock.dayOfWeek + 6) % 7;
    if (
      weeklyHours.some(
        (hours) =>
          hours.dayOfWeek === previousDay &&
          carriesIntoNextDate(hours.opensLocal, hours.closesLocal, clock.secondOfDay),
      )
    ) {
      return true;
    }
  }

  return weeklyHours.some(
    (hours) =>
      hours.dayOfWeek === clock.dayOfWeek &&
      startsOnServiceDate(hours.opensLocal, hours.closesLocal, clock.secondOfDay),
  );
}
