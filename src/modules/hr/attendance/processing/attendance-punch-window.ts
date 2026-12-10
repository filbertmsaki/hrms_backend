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
  const { opensAt, closesAt } = attendancePunchWindow(schedule, direction);
  return (
    (opensAt === undefined || time >= opensAt) &&
    (closesAt === undefined || time <= closesAt)
  );
}
