import { AttendanceInterval } from '../shift/shifts/shift-working-intervals';

export function coveredIntervalMinutes(
  intervals: AttendanceInterval[],
  startAt: Date,
  endAt: Date,
): number {
  const clipped = intervals
    .map((item) => ({
      from: Math.max(item.startAt.getTime(), startAt.getTime()),
      to: Math.min(item.endAt.getTime(), endAt.getTime()),
    }))
    .filter((item) => item.to > item.from)
    .sort((a, b) => a.from - b.from);

  let minutes = 0;
  let previousEnd = startAt.getTime();
  for (const { from, to } of clipped) {
    minutes += Math.max(0, to - Math.max(from, previousEnd));
    previousEnd = Math.max(previousEnd, to);
  }
  return Math.floor(minutes / 60_000);
}

export function attendanceIntervalGaps(
  workingIntervals: AttendanceInterval[],
): AttendanceInterval[] {
  return workingIntervals.slice(1).map((item, index) => ({
    startAt: workingIntervals[index].endAt,
    endAt: item.startAt,
  }));
}

export function subtractAttendanceIntervals(
  workingIntervals: AttendanceInterval[],
  excluded: AttendanceInterval[],
): AttendanceInterval[] {
  return excluded.reduce(
    (remaining, exception) =>
      remaining.flatMap((interval) => {
        if (
          exception.startAt >= interval.endAt ||
          exception.endAt <= interval.startAt
        )
          return [interval];
        const parts: AttendanceInterval[] = [];
        if (exception.startAt > interval.startAt)
          parts.push({ startAt: interval.startAt, endAt: exception.startAt });
        if (exception.endAt < interval.endAt)
          parts.push({ startAt: exception.endAt, endAt: interval.endAt });
        return parts;
      }),
    workingIntervals,
  );
}
