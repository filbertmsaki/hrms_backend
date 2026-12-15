import { ResolvedAttendanceSchedule } from './entities/resolved-attendance-schedule.type';

export function attendancePunchWindow(
  schedule: ResolvedAttendanceSchedule,
  direction: 'IN' | 'OUT',
) {
  const window = schedule.punchWindows;
  const isArrival = direction === 'IN';
  const before = isArrival ? window?.inBefore : window?.outBefore;
  const after = isArrival ? window?.inAfter : window?.outAfter;
  const start = schedule.scheduleStartAt?.getTime();
  const end = schedule.scheduleEndAt?.getTime();
  const flexFrom = schedule.flexibleStartFrom?.getTime();
  const flexTo = schedule.flexibleStartTo?.getTime();
  const baseFrom = isArrival
    ? (flexFrom ?? start)
    : end === undefined
      ? undefined
      : end +
        (flexFrom !== undefined && start !== undefined ? flexFrom - start : 0);
  const baseTo = isArrival
    ? (flexTo ?? start)
    : end === undefined
      ? undefined
      : end +
        (flexTo !== undefined && start !== undefined ? flexTo - start : 0);
  return {
    opensAt:
      baseFrom !== undefined && before != null
        ? baseFrom - before * 60_000
        : undefined,
    closesAt:
      baseTo !== undefined && after != null
        ? baseTo + after * 60_000
        : undefined,
  };
}

export function isAttendancePunchInWindow(
  schedule: ResolvedAttendanceSchedule,
  direction: 'IN' | 'OUT',
  at: Date,
) {
  const time = at.getTime();
  if (schedule.shiftSessions?.length) {
    return schedule.shiftSessions.some((session) =>
      isAttendancePunchInWindow(
        {
          ...schedule,
          shiftSessions: undefined,
          scheduleStartAt: session.startAt,
          scheduleEndAt: session.endAt,
          workingIntervals: session.workingIntervals,
          punchWindows: session.punchWindows,
        },
        direction,
        at,
      ),
    );
  }
  if ((schedule.workingIntervals?.length ?? 0) > 1) {
    const before =
      direction === 'IN'
        ? schedule.punchWindows?.inBefore
        : schedule.punchWindows?.outBefore;
    const after =
      direction === 'IN'
        ? schedule.punchWindows?.inAfter
        : schedule.punchWindows?.outAfter;
    return schedule.workingIntervals!.some((interval) => {
      const anchor = (
        direction === 'IN' ? interval.startAt : interval.endAt
      ).getTime();
      return (
        (before == null || time >= anchor - before * 60_000) &&
        (after == null || time <= anchor + after * 60_000)
      );
    });
  }
  const { opensAt, closesAt } = attendancePunchWindow(schedule, direction);
  return (
    (opensAt === undefined || time >= opensAt) &&
    (closesAt === undefined || time <= closesAt)
  );
}

export function attendanceSessionWindow(
  schedule: ResolvedAttendanceSchedule,
  at: Date,
  dayWindow: { start: Date; end: Date },
): { start: Date; end: Date } {
  const intervals = schedule.workingIntervals;
  if (!intervals || intervals.length < 2) return dayWindow;
  const boundaries = intervals
    .slice(1)
    .map((interval, index) =>
      Math.floor(
        (interval.startAt.getTime() + intervals[index].endAt.getTime()) / 2,
      ),
    );
  const nextIndex = boundaries.findIndex(
    (boundary) => at.getTime() <= boundary,
  );
  const index = nextIndex === -1 ? intervals.length - 1 : nextIndex;
  return {
    start:
      index > 0
        ? new Date(
            Math.max(dayWindow.start.getTime(), boundaries[index - 1] + 1),
          )
        : dayWindow.start,
    end:
      nextIndex === -1
        ? dayWindow.end
        : new Date(Math.min(dayWindow.end.getTime(), boundaries[index])),
  };
}
