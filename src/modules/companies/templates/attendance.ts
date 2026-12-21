import { EntityManager } from 'typeorm';
import { AttendancePolicy } from '../../hr/attendance/policies/entities/attendance-policy.entity';
import { AttendanceHolidayPolicyModeEnum } from '../../hr/attendance/policies/enums/attendance-holiday-policy-mode.enum';
import { AttendanceRoundingModeEnum } from '../../hr/attendance/policies/enums/attendance-rounding-mode.enum';
import { ShiftBreak } from '../../hr/attendance/shift/shift-breaks/entities/shift-break.entity';
import { ShiftBreakTypeEnum } from '../../hr/attendance/shift/shift-breaks/enums/shift-break-type.enum';
import { Shift } from '../../hr/attendance/shift/shifts/entities/shift.entity';
import { ShiftStatusEnum } from '../../hr/attendance/shift/shifts/enums/shift-status.enum';
import { ShiftTypeEnum } from '../../hr/attendance/shift/shifts/enums/shift-type.enum';
import { TimetableDay } from '../../hr/attendance/timetable/timetable-days/entities/timetable-day.entity';
import { Timetable } from '../../hr/attendance/timetable/timetables/entities/timetable.entity';
import { TimetableStatusEnum } from '../../hr/attendance/timetable/timetables/enums/timetable-status.enum';
import { TimetableTypeEnum } from '../../hr/attendance/timetable/timetables/enums/timetable-type.enum';
import { TemplateCompany, TemplateOptions } from './template-types';

/* Shifts and breaks. */
type BreakSeed = {
  name: string;
  breakType: ShiftBreakTypeEnum;
  startTime: string;
  endTime: string;
  durationMinutes: number;
  isPaid: boolean;
};

type ShiftSeed = {
  code: string;
  name: string;
  description: string;
  shiftType: ShiftTypeEnum;
  startTime: string;
  endTime: string;
  expectedWorkMinutes: number;
  minimumWorkMinutes: number;
  halfDayMinutes: number;
  graceInMinutes: number;
  graceOutMinutes: number;
  lateAfterMinutes: number;
  halfDayAfterMinutes: number;
  absentAfterMinutes: number;
  earlyLeaveAfterMinutes: number;
  isNightShift: boolean;
  crossesMidnight: boolean;
  allowOvertime: boolean;
  maxOvertimeMinutes: number;
  overtimeStartAfterMinutes: number;
  breaks: BreakSeed[];
};

// Default office schedule:
//   Mon–Fri : 08:15–17:15  (9h gross, 8h net after 1h lunch)
//   Saturday: 09:00–13:00  (4h, no break)
//   Sunday  : off
//
// Lateness rule: 30-min grace → late after 08:45 (Mon-Fri) / 09:30 (Sat)
// Early checkout: any checkout before shift end time (earlyLeaveAfterMinutes = 0)
// Overtime     : disabled on the default shifts
export const SHIFT_SEEDS: ShiftSeed[] = [
  // ─── Primary weekday shift ────────────────────────────────────────────────
  {
    code: 'SHIFT-DAY',
    name: 'Day Shift',
    description: 'Standard weekday office hours — Monday to Friday.',
    shiftType: ShiftTypeEnum.FIXED,
    startTime: '08:15:00',
    endTime: '17:15:00',
    // 9h gross − 1h lunch = 8h net = 480 min
    expectedWorkMinutes: 480,
    minimumWorkMinutes: 300,
    halfDayMinutes: 240,
    graceInMinutes: 30,
    graceOutMinutes: 0,
    // Late when check-in is > 30 min after 08:15 (i.e. after 08:45)
    lateAfterMinutes: 30,
    halfDayAfterMinutes: 240,
    absentAfterMinutes: 360,
    // 0 = flag early checkout immediately if check-out < 17:15
    earlyLeaveAfterMinutes: 0,
    isNightShift: false,
    crossesMidnight: false,
    allowOvertime: false,
    maxOvertimeMinutes: 0,
    overtimeStartAfterMinutes: 0,
    breaks: [
      {
        name: 'Lunch Break',
        breakType: ShiftBreakTypeEnum.LUNCH,
        startTime: '13:00:00',
        endTime: '14:00:00',
        durationMinutes: 60,
        isPaid: false,
      },
    ],
  },

  // ─── Saturday half-day shift ──────────────────────────────────────────────
  {
    code: 'SHIFT-SAT',
    name: 'Saturday Shift',
    description: 'Saturday morning session — 09:00 to 13:00, no break.',
    shiftType: ShiftTypeEnum.FIXED,
    startTime: '09:00:00',
    endTime: '13:00:00',
    // 4h gross, no break = 4h net = 240 min
    expectedWorkMinutes: 240,
    minimumWorkMinutes: 120,
    halfDayMinutes: 120,
    graceInMinutes: 30,
    graceOutMinutes: 0,
    // Late when check-in is > 30 min after 09:00 (i.e. after 09:30)
    lateAfterMinutes: 30,
    halfDayAfterMinutes: 120,
    absentAfterMinutes: 180,
    // 0 = flag early checkout immediately if check-out < 13:00
    earlyLeaveAfterMinutes: 0,
    isNightShift: false,
    crossesMidnight: false,
    allowOvertime: false,
    maxOvertimeMinutes: 0,
    overtimeStartAfterMinutes: 0,
    breaks: [],
  },

  // ─── Auxiliary shifts (non-default, kept for future use) ──────────────────
  {
    code: 'SHIFT-MRN',
    name: 'Morning Shift',
    description: 'Early morning shift — 07:00 to 15:00.',
    shiftType: ShiftTypeEnum.FIXED,
    startTime: '07:00:00',
    endTime: '15:00:00',
    expectedWorkMinutes: 420,
    minimumWorkMinutes: 300,
    halfDayMinutes: 210,
    graceInMinutes: 15,
    graceOutMinutes: 0,
    lateAfterMinutes: 15,
    halfDayAfterMinutes: 210,
    absentAfterMinutes: 360,
    earlyLeaveAfterMinutes: 0,
    isNightShift: false,
    crossesMidnight: false,
    allowOvertime: false,
    maxOvertimeMinutes: 0,
    overtimeStartAfterMinutes: 0,
    breaks: [
      {
        name: 'Lunch Break',
        breakType: ShiftBreakTypeEnum.LUNCH,
        startTime: '12:00:00',
        endTime: '13:00:00',
        durationMinutes: 60,
        isPaid: false,
      },
    ],
  },
  {
    code: 'SHIFT-AFT',
    name: 'Afternoon Shift',
    description: 'Afternoon shift — 15:00 to 23:00.',
    shiftType: ShiftTypeEnum.FIXED,
    startTime: '15:00:00',
    endTime: '23:00:00',
    expectedWorkMinutes: 450,
    minimumWorkMinutes: 300,
    halfDayMinutes: 225,
    graceInMinutes: 15,
    graceOutMinutes: 0,
    lateAfterMinutes: 15,
    halfDayAfterMinutes: 225,
    absentAfterMinutes: 360,
    earlyLeaveAfterMinutes: 0,
    isNightShift: false,
    crossesMidnight: false,
    allowOvertime: false,
    maxOvertimeMinutes: 0,
    overtimeStartAfterMinutes: 0,
    breaks: [
      {
        name: 'Dinner Break',
        breakType: ShiftBreakTypeEnum.DINNER,
        startTime: '19:00:00',
        endTime: '19:30:00',
        durationMinutes: 30,
        isPaid: false,
      },
    ],
  },
  {
    code: 'SHIFT-NIT',
    name: 'Night Shift',
    description: 'Night shift — 23:00 to 07:00.',
    shiftType: ShiftTypeEnum.FIXED,
    startTime: '23:00:00',
    endTime: '07:00:00',
    expectedWorkMinutes: 450,
    minimumWorkMinutes: 300,
    halfDayMinutes: 225,
    graceInMinutes: 15,
    graceOutMinutes: 0,
    lateAfterMinutes: 15,
    halfDayAfterMinutes: 225,
    absentAfterMinutes: 360,
    earlyLeaveAfterMinutes: 0,
    isNightShift: true,
    crossesMidnight: true,
    allowOvertime: false,
    maxOvertimeMinutes: 0,
    overtimeStartAfterMinutes: 0,
    breaks: [
      {
        name: 'Night Break',
        breakType: ShiftBreakTypeEnum.CUSTOM,
        startTime: '03:00:00',
        endTime: '03:30:00',
        durationMinutes: 30,
        isPaid: false,
      },
    ],
  },
];

/* Default weekly timetable. */
// Default timetable:
//   Mon–Fri  (1–5): 08:15–17:15, lunch 13:00–14:00, shift = SHIFT-DAY
//   Saturday   (6): 09:00–13:00, no break,           shift = SHIFT-SAT
//   Sunday     (0): off day
//
// Overtime is disabled on the default timetable (maxOvertimeMinutes = 0).
// Lateness grace period: 30 minutes (lateAfterMinutes = 30 on timetable level).

// dayOfWeek: 0=Sunday, 1=Monday … 6=Saturday
type TimetableDaySeed = {
  dayOfWeek: number;
  isWorkingDay: boolean;
  shiftCode: string | null;
  expectedCheckIn: string | null;
  expectedCheckOut: string | null;
  minimumWorkMinutes: number;
  breakRequired: boolean;
  breakMinutes: number;
  overtimeAllowed: boolean;
};

export const DEFAULT_TIMETABLE_NAME = 'Standard Office Work Schedule';

export const DEFAULT_TIMETABLE_CODE = 'STD-OFFICE';

export const TIMETABLE_DAY_SEEDS: TimetableDaySeed[] = [
  {
    dayOfWeek: 0, // Sunday — off
    isWorkingDay: false,
    shiftCode: null,
    expectedCheckIn: null,
    expectedCheckOut: null,
    minimumWorkMinutes: 0,
    breakRequired: false,
    breakMinutes: 0,
    overtimeAllowed: false,
  },
  {
    dayOfWeek: 1, // Monday
    isWorkingDay: true,
    shiftCode: 'SHIFT-DAY',
    expectedCheckIn: '08:15:00',
    expectedCheckOut: '17:15:00',
    minimumWorkMinutes: 300,
    breakRequired: true,
    breakMinutes: 60,
    overtimeAllowed: false,
  },
  {
    dayOfWeek: 2, // Tuesday
    isWorkingDay: true,
    shiftCode: 'SHIFT-DAY',
    expectedCheckIn: '08:15:00',
    expectedCheckOut: '17:15:00',
    minimumWorkMinutes: 300,
    breakRequired: true,
    breakMinutes: 60,
    overtimeAllowed: false,
  },
  {
    dayOfWeek: 3, // Wednesday
    isWorkingDay: true,
    shiftCode: 'SHIFT-DAY',
    expectedCheckIn: '08:15:00',
    expectedCheckOut: '17:15:00',
    minimumWorkMinutes: 300,
    breakRequired: true,
    breakMinutes: 60,
    overtimeAllowed: false,
  },
  {
    dayOfWeek: 4, // Thursday
    isWorkingDay: true,
    shiftCode: 'SHIFT-DAY',
    expectedCheckIn: '08:15:00',
    expectedCheckOut: '17:15:00',
    minimumWorkMinutes: 300,
    breakRequired: true,
    breakMinutes: 60,
    overtimeAllowed: false,
  },
  {
    dayOfWeek: 5, // Friday
    isWorkingDay: true,
    shiftCode: 'SHIFT-DAY',
    expectedCheckIn: '08:15:00',
    expectedCheckOut: '17:15:00',
    minimumWorkMinutes: 300,
    breakRequired: true,
    breakMinutes: 60,
    overtimeAllowed: false,
  },
  {
    dayOfWeek: 6, // Saturday — half day
    isWorkingDay: true,
    shiftCode: 'SHIFT-SAT',
    expectedCheckIn: '09:00:00',
    expectedCheckOut: '13:00:00',
    minimumWorkMinutes: 120,
    breakRequired: false,
    breakMinutes: 0,
    overtimeAllowed: false,
  },
];

const DEFAULT_TIMETABLE_DESCRIPTION =
  'Standard office schedule: Mon–Fri 08:15–17:15, Saturday 09:00–13:00, Sunday off.';

/* Attendance policy. */
// Standard attendance policy, aligned with the default shifts above:
//   Mon–Fri 08:15–17:15 (1h unpaid lunch), Sat 09:00–13:00, Sunday off.
//
// 1. Punctuality: 30-min grace. Check-in after 08:45 (Sat 09:30) is LATE.
//    Arriving 4h+ late counts as a HALF DAY; 6h+ late (or no check-in) is ABSENT.
// 2. Weekend: Sunday is the only rest day. Saturday is a scheduled working day.
// 3. Public holidays: paid days off (Employment and Labour Relations Act).
// 4. Overtime: not auto-paid. It must be requested and approved by the line
//    manager in advance; weekday 1.5x, weekend/holiday 2.0x; max 2h/day,
//    40h/month.
// 5. Punch methods: mobile app (geo-fenced to office, selfie on check-in) and
//    web. One registered device per employee, no device sharing. Offline
//    punches allowed and must sync within 24h.
// 6. Missing punches / regularization: up to 3 requests per month, within
//    7 days of the date, reason required. A missing check-out is ignored if
//    worked hours are otherwise valid.
// 7. Attendance is processed automatically every night at 23:59.
export const ATTENDANCE_POLICY_NAME = 'Standard Attendance Policy';

export const ATTENDANCE_POLICY_VALUES = {
  name: ATTENDANCE_POLICY_NAME,
  is_active: true,

  // Punctuality
  grace_period_minutes: 30,
  late_after_minutes: 30,
  half_day_after_minutes: 240,
  absent_after_minutes: 360,
  allow_early_checkin: true,
  allow_late_checkout: true,
  auto_absent_if_no_checkin: true,
  rounding_mode: AttendanceRoundingModeEnum.NEAREST,

  // Overtime (pre-approved only)
  overtime_auto_calculate: false,
  overtime_requires_approval: true,
  requires_manager_approval_for_overtime: true,
  overtime_start_after_minutes: 30,
  max_overtime_minutes_per_day: 120,
  max_overtime_minutes_per_month: 2400,
  overtime_rate_multiplier: '1.50',
  weekend_overtime_multiplier: '2.00',
  holiday_overtime_multiplier: '2.00',

  // Weekends & holidays
  weekend_days: 'SUN',
  auto_mark_weekend_as_off: true,
  treat_weekend_as_absent_if_scheduled: false,
  holiday_policy_mode: AttendanceHolidayPolicyModeEnum.PAID,

  // Punch methods & device controls
  authentication_modes: 'MOBILE_APP,WEB',
  require_geo_fencing: true,
  allow_location_exception_override: true,
  require_selfie_for_check_in: true,
  require_selfie_for_check_out: false,
  allow_multi_device_login: false,
  prevent_mobile_device_sharing: true,
  allow_offline_punches: true,
  offline_max_age_hours: 24,

  // Missing punches & regularization
  max_missing_punch_allowed: 3,
  ignore_missing_checkout_if_hours_valid: true,
  regularization_backdate_days: 7,
  regularization_monthly_request_limit: 3,
  regularization_reason_required: true,
  regularization_evidence_required: false,
  regularization_eligible_statuses: [
    'ABSENT',
    'LATE',
    'EARLY_DEPARTURE',
    'LATE_AND_EARLY_DEPARTURE',
    'HALF_DAY',
    'NO_SUMMARY',
  ],

  // Processing
  auto_calculate_attendance: true,
  calculation_time: '23:59:00',
  consider_shift_roster: true,
} satisfies Partial<AttendancePolicy>;

export async function provisionShifts(
  manager: EntityManager,
  company: TemplateCompany,
  options: TemplateOptions,
): Promise<void> {
  const shiftRepo = manager.getRepository(Shift);
  const breakRepo = manager.getRepository(ShiftBreak);
  const draft = options.mode === 'draft';
  const shiftSeeds = options.overrides?.attendance?.officeScheduleOnly
    ? SHIFT_SEEDS.filter(
        ({ code }) => code === 'SHIFT-DAY' || code === 'SHIFT-SAT',
      )
    : SHIFT_SEEDS;

  let createdShiftCount = 0;
  let createdBreakCount = 0;
  for (const seed of shiftSeeds) {
    let shift = await shiftRepo.findOne({
      where: { companyId: company.id, code: seed.code },
    });
    if (!shift) {
      shift = await shiftRepo.save(
        shiftRepo.create({
          companyId: company.id,
          code: seed.code,
          name: options.overrides?.attendance?.officeScheduleOnly
            ? seed.code === 'SHIFT-DAY'
              ? 'Full Day'
              : 'Saturday Half Day'
            : seed.name,
          description: seed.description,
          shiftType: seed.shiftType,
          startTime: seed.startTime,
          endTime: seed.endTime,
          expectedWorkMinutes: seed.expectedWorkMinutes,
          minimumWorkMinutes: seed.minimumWorkMinutes,
          halfDayMinutes: seed.halfDayMinutes,
          graceInMinutes: seed.graceInMinutes,
          graceOutMinutes: seed.graceOutMinutes,
          lateAfterMinutes: seed.lateAfterMinutes,
          halfDayAfterMinutes: seed.halfDayAfterMinutes,
          absentAfterMinutes: seed.absentAfterMinutes,
          earlyLeaveAfterMinutes: seed.earlyLeaveAfterMinutes,
          isNightShift: seed.isNightShift,
          crossesMidnight: seed.crossesMidnight,
          allowOvertime: seed.allowOvertime,
          maxOvertimeMinutes: seed.maxOvertimeMinutes,
          overtimeStartAfterMinutes: seed.overtimeStartAfterMinutes,
          overtimeRequiresApproval: draft,
          overtimeAutoCalculate: false,
          status: draft ? ShiftStatusEnum.INACTIVE : ShiftStatusEnum.ACTIVE,
        }),
      );
      createdShiftCount += 1;
    }
    for (const breakSeed of seed.breaks) {
      const shiftBreak = await breakRepo.findOne({
        where: { shiftId: shift.id, name: breakSeed.name },
      });
      if (shiftBreak) continue;
      await breakRepo.save(
        breakRepo.create({
          shiftId: shift.id,
          name: breakSeed.name,
          breakType: breakSeed.breakType,
          startTime: breakSeed.startTime,
          endTime: breakSeed.endTime,
          durationMinutes: breakSeed.durationMinutes,
          isPaid: breakSeed.isPaid,
        }),
      );
      createdBreakCount += 1;
    }
  }
  options.log(
    'Shifts',
    `Created ${createdShiftCount} shifts and ${createdBreakCount} breaks for company "${company.name}"`,
  );
}

/** Needs the shifts. */
export async function provisionTimetable(
  manager: EntityManager,
  company: TemplateCompany,
  options: TemplateOptions,
): Promise<void> {
  const shiftRepo = manager.getRepository(Shift);
  const timetableRepo = manager.getRepository(Timetable);
  const timetableDayRepo = manager.getRepository(TimetableDay);
  const draft = options.mode === 'draft';

  const shifts = await shiftRepo.find({ where: { companyId: company.id } });
  const shiftMap = new Map(shifts.map((s) => [s.code, s]));

  let timetable = await timetableRepo.findOne({
    where: { companyId: company.id, code: DEFAULT_TIMETABLE_CODE },
  });
  const timetableAlreadyExisted = !!timetable;
  if (!timetable) {
    timetable = await timetableRepo.save(
      timetableRepo.create({
        companyId: company.id,
        code: DEFAULT_TIMETABLE_CODE,
        name: DEFAULT_TIMETABLE_NAME,
        description:
          options.overrides?.attendance?.timetableDescription ??
          DEFAULT_TIMETABLE_DESCRIPTION,
        timetableType: TimetableTypeEnum.FIXED,
        timezone: 'Africa/Dar_es_Salaam',
        isDefault: !draft,
        lateAfterMinutes: 30,
        halfDayAfterMinutes: 240,
        absentAfterMinutes: 360,
        allowEarlyCheckin: true,
        allowLateCheckout: false,
        autoAbsentIfNoCheckin: true,
        maxOvertimeMinutes: 0,
        status: draft
          ? TimetableStatusEnum.INACTIVE
          : TimetableStatusEnum.ACTIVE,
      }),
    );
  }

  let createdDayCount = 0;
  for (const daySeed of TIMETABLE_DAY_SEEDS) {
    const shift = daySeed.shiftCode
      ? (shiftMap.get(daySeed.shiftCode) ?? null)
      : null;
    const day = await timetableDayRepo.findOne({
      where: { timetableId: timetable.id, dayOfWeek: daySeed.dayOfWeek },
    });
    if (day) continue;
    await timetableDayRepo.save(
      timetableDayRepo.create({
        timetableId: timetable.id,
        dayOfWeek: daySeed.dayOfWeek,
        isWorkingDay: daySeed.isWorkingDay,
        defaultShiftId: shift?.id ?? null,
        expectedCheckInTime: daySeed.expectedCheckIn,
        expectedCheckOutTime: daySeed.expectedCheckOut,
        minimumWorkMinutes: daySeed.minimumWorkMinutes,
        breakRequired: daySeed.breakRequired,
        breakMinutes: daySeed.breakMinutes,
        overtimeAllowed: daySeed.overtimeAllowed,
        allowFlexibleTime: false,
        flexibleStartFrom: null,
        flexibleStartTo: null,
      }),
    );
    createdDayCount += 1;
  }
  options.log(
    'Timetables',
    `${timetableAlreadyExisted ? `Timetable "${DEFAULT_TIMETABLE_NAME}" already existed, left unchanged` : `Created timetable "${DEFAULT_TIMETABLE_NAME}"`}; created ${createdDayCount} new day entries (${TIMETABLE_DAY_SEEDS.length - createdDayCount} already existed, left unchanged) for company "${company.name}"`,
  );
}

export async function provisionAttendancePolicy(
  manager: EntityManager,
  company: TemplateCompany,
  options: TemplateOptions,
): Promise<void> {
  const repo = manager.getRepository(AttendancePolicy);
  const name =
    options.overrides?.attendance?.policyName ?? ATTENDANCE_POLICY_NAME;
  const existing = await repo.findOne({
    where: { company_id: company.id, name },
  });
  if (existing) {
    options.log(
      'AttendancePolicy',
      `"${name}" already exists for "${company.name}", left unchanged`,
    );
    return;
  }
  // Only one active policy per company; never displace one HR already activated.
  const hasActive = await repo.exist({
    where: { company_id: company.id, is_active: true },
  });
  const active = options.mode === 'active' && !hasActive;
  const officeRules: Partial<AttendancePolicy> = options.overrides?.attendance
    ?.officeScheduleOnly
    ? {
        overtime_start_after_minutes: 0,
        max_overtime_minutes_per_day: 0,
        max_overtime_minutes_per_month: 0,
        max_missing_punch_allowed: 0,
        ignore_missing_checkout_if_hours_valid: false,
      }
    : {};
  await repo.save(
    repo.create({
      ...ATTENDANCE_POLICY_VALUES,
      ...officeRules,
      name,
      company_id: company.id,
      is_active: active,
    }),
  );
  options.log(
    'AttendancePolicy',
    `Created "${name}" for "${company.name}" (active: ${active})`,
  );
}
