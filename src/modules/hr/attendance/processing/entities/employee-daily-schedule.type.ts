import type { ResolvedAttendanceSchedule } from './resolved-attendance-schedule.type';

type ScheduleSpan = {
  startsAt: string | null;
  endsAt: string | null;
  workingMinutes: number;
  intervals?: Array<{ startsAt: string; endsAt: string }>;
};

type SavedInterval = { startsAt: string; endsAt: string };

function restoreInterval({ startsAt, endsAt }: SavedInterval) {
  return { startAt: new Date(startsAt), endAt: new Date(endsAt) };
}

export type EmployeeDailySchedule = {
  classification: 'WORKING_DAY' | 'OFF_DAY' | 'HOLIDAY' | 'NO_SCHEDULE';
  timezone: string;
  source: string;
  shiftId: number | null;
  workScheduleId: number | null;
  policyId: number | null;
  branchId?: number | null;
  unpaidBreakMinutes?: number;
  configurationVersions?: {
    shift: string | null;
    workSchedule: string | null;
    policy: string | null;
  };
  overrideId?: string | null;
  holidayId: number | null;
  holidayName: string | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  remarks: string | null;
  requiresCheckout: boolean;
  allowOvertime: boolean;
  nightShift?: boolean;
  worksOnRestDay?: boolean;
  shiftSessions?: Array<
    SavedInterval & {
      shiftId: number | null;
      shiftVersionId?: string;
      expectedMinutes: number;
      unpaidBreakMinutes?: number;
      night: boolean;
      intervals: SavedInterval[];
      punchWindows?: ResolvedAttendanceSchedule['punchWindows'];
    }
  >;
  availability?: Array<SavedInterval & { kind: 'ON_CALL' | 'STANDBY' }>;
  scheduled: ScheduleSpan;
  attendanceObligation: ScheduleSpan;
  plannedWork?: ScheduleSpan;
  approvedLeaveMinutes?: number;
  officialDutyMinutes?: number;
};

export function withFinalizedSchedule(
  current: ResolvedAttendanceSchedule,
  snapshot?: EmployeeDailySchedule | null,
): ResolvedAttendanceSchedule {
  if (!snapshot?.source) return current;
  return {
    ...current,
    source: snapshot.source,
    timezone: snapshot.timezone,
    policyId: snapshot.policyId ?? undefined,
    shiftId: snapshot.shiftId,
    timetableId: snapshot.workScheduleId,
    branchId:
      snapshot.branchId === undefined ? current.branchId : snapshot.branchId,
    policyVersionId: snapshot.configurationVersions?.policy ?? undefined,
    shiftVersionId: snapshot.configurationVersions?.shift ?? undefined,
    workScheduleVersionId:
      snapshot.configurationVersions?.workSchedule ?? undefined,
    overrideId: snapshot.overrideId ?? undefined,
    holidayId: snapshot.holidayId,
    isOffDay: snapshot.classification === 'OFF_DAY',
    isHoliday: snapshot.classification === 'HOLIDAY',
    scheduleStartAt: snapshot.scheduled.startsAt
      ? new Date(snapshot.scheduled.startsAt)
      : null,
    scheduleEndAt: snapshot.scheduled.endsAt
      ? new Date(snapshot.scheduled.endsAt)
      : null,
    workingIntervals: snapshot.scheduled.intervals?.map(
      ({ startsAt, endsAt }) => ({
        startAt: new Date(startsAt),
        endAt: new Date(endsAt),
      }),
    ),
    expectedWorkMinutes: snapshot.scheduled.workingMinutes,
    isNightShift: snapshot.nightShift,
    worksOnRestDay: snapshot.worksOnRestDay,
    shiftSessions: snapshot.shiftSessions?.map(
      ({ startsAt, endsAt, intervals, ...session }) => ({
        ...session,
        ...restoreInterval({ startsAt, endsAt }),
        workingIntervals: intervals.map(restoreInterval),
      }),
    ),
    availability: snapshot.availability?.map(({ startsAt, endsAt, kind }) => ({
      ...restoreInterval({ startsAt, endsAt }),
      kind,
    })),
    unpaidBreakMinutes: snapshot.unpaidBreakMinutes,
    holidayName: snapshot.holidayName,
    effectiveFrom: snapshot.effectiveFrom ?? undefined,
    effectiveTo: snapshot.effectiveTo,
    remarks: snapshot.remarks,
    requiresCheckout: snapshot.requiresCheckout,
    allowOvertime: snapshot.allowOvertime,
  };
}
