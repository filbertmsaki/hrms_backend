import {
  addDaysToDateOnly,
  formatDateInTimeZone,
} from '../../hr/shared/hr.utils';

export const DEFAULT_NOTIFICATION_TIMEZONE = 'Africa/Dar_es_Salaam';
const MINUTES_PER_DAY = 1440;

export function validNotificationTimezone(value: string | null): string {
  if (!value) return DEFAULT_NOTIFICATION_TIMEZONE;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return value;
  } catch {
    return DEFAULT_NOTIFICATION_TIMEZONE;
  }
}

export function localMinute(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date);
}

export function notificationLocalInstant(
  date: string,
  time: string,
  timeZone: string,
): Date {
  const target = Date.parse(date + 'T' + time + ':00Z');
  let candidate = target;
  for (let attempt = 0; attempt < 3; attempt++) {
    const at = new Date(candidate);
    const actual = Date.parse(
      formatDateInTimeZone(at, timeZone) +
        'T' +
        localMinute(at, timeZone) +
        ':00Z',
    );
    if (actual === target) break;
    candidate += target - actual;
  }
  return new Date(candidate);
}

export function notificationOccurrenceTime(
  due: string,
  timeZone: string,
  offset: number,
  config: {
    deliveryTime?: string;
    calendar?: 'CALENDAR' | 'WORKING';
    workingDays?: number[];
  },
  isHoliday: (date: string) => boolean,
): Date {
  const isDateOnly = due.length === 10;
  const base = isDateOnly
    ? notificationLocalInstant(due, config.deliveryTime ?? '08:00', timeZone)
    : new Date(due);
  if (config.calendar !== 'WORKING')
    return new Date(base.getTime() + offset * 60_000);

  const direction = offset < 0 ? -1 : 1;
  const workingDays = new Set(config.workingDays ?? [1, 2, 3, 4, 5]);
  let date = formatDateInTimeZone(base, timeZone);
  const isWorkingDay = (day: string) =>
    workingDays.has(new Date(day + 'T00:00:00Z').getUTCDay()) &&
    !isHoliday(day);
  for (
    let remaining = Math.trunc(Math.abs(offset) / MINUTES_PER_DAY);
    remaining > 0;
  ) {
    date = addDaysToDateOnly(date, direction);
    if (isWorkingDay(date)) remaining--;
  }
  while (!isWorkingDay(date)) date = addDaysToDateOnly(date, direction);
  const at = notificationLocalInstant(
    date,
    localMinute(base, timeZone),
    timeZone,
  );
  const remainder = (offset % MINUTES_PER_DAY) * 60_000;
  const adjusted = new Date(at.getTime() + remainder);
  const adjustedDay = formatDateInTimeZone(adjusted, timeZone);
  if (isWorkingDay(adjustedDay)) return adjusted;
  let nextDay = adjustedDay;
  do {
    nextDay = addDaysToDateOnly(nextDay, direction);
  } while (!isWorkingDay(nextDay));
  return notificationLocalInstant(
    nextDay,
    localMinute(adjusted, timeZone),
    timeZone,
  );
}

export function birthdayInYear(
  monthDay: string,
  year: number,
  leapDay: 'FEB_28' | 'MAR_01' | 'LEAP_YEARS_ONLY' = 'LEAP_YEARS_ONLY',
): string | null {
  if (
    monthDay !== '02-29' ||
    new Date(Date.UTC(year, 1, 29)).getUTCMonth() === 1
  ) {
    return year + '-' + monthDay;
  }
  if (leapDay === 'LEAP_YEARS_ONLY') return null;
  return year + (leapDay === 'FEB_28' ? '-02-28' : '-03-01');
}

export function isDuringQuietTime(
  at: Date,
  timeZone: string,
  from?: string | null,
  to?: string | null,
): boolean {
  if (!from || !to || from === to) return false;
  const time = localMinute(at, timeZone);
  return from < to ? from <= time && time < to : time >= from || time < to;
}
