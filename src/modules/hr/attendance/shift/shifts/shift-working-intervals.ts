import { BadRequestException } from '@nestjs/common';
import {
  addDaysToDateOnly,
  attendanceWallTime,
} from '../../../shared/hr.utils';

export type ShiftWorkingInterval = { startMinute: number; endMinute: number };

export type AttendanceInterval = { startAt: Date; endAt: Date };

export function shiftClockTime(minute: number): string {
  const localMinute = minute % 1440;
  return `${String(Math.floor(localMinute / 60)).padStart(2, '0')}:${String(localMinute % 60).padStart(2, '0')}:00`;
}

export function resolveShiftWorkingIntervals(
  intervals: ShiftWorkingInterval[],
  date: string,
  timezone: string,
): AttendanceInterval[] {
  const instant = (minute: number) =>
    attendanceWallTime(
      addDaysToDateOnly(date, Math.floor(minute / 1440)),
      shiftClockTime(minute),
      timezone,
    );
  return intervals.map(({ startMinute, endMinute }) => ({
    startAt: instant(startMinute),
    endAt: instant(endMinute),
  }));
}

export function unpaidBreakMinutesForShift(
  breaks: Record<string, unknown>[],
  intervals?: ShiftWorkingInterval[] | null,
): number {
  return breaks.reduce((total, item) => {
    if (item.is_paid === true) return total;
    const minutes = Math.max(0, Number(item.duration_minutes ?? 0));
    if (
      !intervals?.length ||
      item.is_flexible === true ||
      typeof item.start_time !== 'string' ||
      typeof item.end_time !== 'string'
    )
      return total + minutes;
    const [startHour, startMinute] = item.start_time.split(':').map(Number);
    const [endHour, endMinute] = item.end_time.split(':').map(Number);
    const start = startHour * 60 + startMinute;
    const end = endHour * 60 + endMinute;
    const breakStart = start < intervals[0].startMinute ? start + 1440 : start;
    const breakEnd =
      breakStart + (end <= start ? end + 1440 - start : end - start);
    return (
      total +
      intervals.reduce(
        (covered, interval) =>
          covered +
          Math.max(
            0,
            Math.min(breakEnd, interval.endMinute) -
              Math.max(breakStart, interval.startMinute),
          ),
        0,
      )
    );
  }, 0);
}

export function normalizeShiftWorkingIntervals(
  intervals: ShiftWorkingInterval[] | null,
): ShiftWorkingInterval[] | null {
  if (!intervals) return null;
  const sorted = [...intervals].sort((a, b) => a.startMinute - b.startMinute);
  const first = sorted[0];
  if (
    !first ||
    sorted.length > 12 ||
    first.startMinute >= 1440 ||
    sorted.some(
      (item, index) =>
        !Number.isInteger(item.startMinute) ||
        !Number.isInteger(item.endMinute) ||
        item.startMinute < 0 ||
        item.endMinute <= item.startMinute ||
        item.endMinute > first.startMinute + 1440 ||
        (index > 0 && item.startMinute < sorted[index - 1].endMinute),
    )
  ) {
    throw new BadRequestException(
      'Working intervals must be ordered within 24 hours and cannot overlap.',
    );
  }
  return sorted;
}
