import { attendanceWallTime } from '../../shared/hr.utils';
import { LeaveDurationTypeEnum } from '../enums/leave-duration-type.enum';
import { LeaveHalfDaySessionEnum } from '../enums/leave-half-day-session.enum';
import type { LeaveRequest } from '../entities/leave-request.entity';

type LeaveCoverage = Pick<
  LeaveRequest,
  'duration_type' | 'half_day_session' | 'start_time' | 'end_time'
>;

export function attendanceLeaveInterval(
  leave: LeaveCoverage,
  start: number,
  end: number,
  date: string,
  timezone: string,
): [number, number] {
  if (
    leave.duration_type === LeaveDurationTypeEnum.HALF_DAY &&
    leave.half_day_session
  ) {
    const midpoint = start + (end - start) / 2;
    return leave.half_day_session === LeaveHalfDaySessionEnum.FIRST_HALF
      ? [start, midpoint]
      : [midpoint, end];
  }
  if (
    leave.duration_type === LeaveDurationTypeEnum.SHORT_LEAVE &&
    leave.start_time &&
    leave.end_time
  ) {
    return [
      Math.max(
        start,
        attendanceWallTime(date, leave.start_time, timezone).getTime(),
      ),
      Math.min(
        end,
        attendanceWallTime(date, leave.end_time, timezone).getTime(),
      ),
    ];
  }
  return [start, end];
}
