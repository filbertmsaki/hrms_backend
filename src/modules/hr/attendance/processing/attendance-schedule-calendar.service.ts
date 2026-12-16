import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { addDaysToDateOnly } from '../../shared/hr.utils';
import { AttendanceScheduleResolverService } from './attendance-schedule-resolver.service';
import type { EmployeeDailySchedule } from './entities/employee-daily-schedule.type';
import type { ResolvedAttendanceSchedule } from './entities/resolved-attendance-schedule.type';

type CalendarDay = {
  employee_id: number;
  date: string;
  status: 'WORK' | 'OFF' | 'HOLIDAY' | 'NONE';
  source: string;
  shift_id: number | null;
  schedule_name: string | null;
  starts_at: string | null;
  ends_at: string | null;
  holiday_name: string | null;
  note: string | null;
  availability: Array<'ON_CALL' | 'STANDBY'>;
};
type DayFacts = Omit<
  CalendarDay,
  'schedule_name' | 'starts_at' | 'ends_at' | 'employee_id' | 'date'
> & {
  timetable_id: number | null;
  timezone: string;
  start: Date | null;
  end: Date | null;
};

const EMPLOYEES_RESOLVED_TOGETHER = 4;

@Injectable()
export class AttendanceScheduleCalendarService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly schedules: AttendanceScheduleResolverService,
  ) {}

  /**
   * What each person is expected to work, as payroll and attendance see it:
   * rosters, day changes, extra shifts and every kind of assignment together.
   */
  async list(
    companyId: number,
    employeeIds: number[],
    from: string,
    through: string,
  ): Promise<CalendarDay[]> {
    if (!employeeIds.length) return [];
    const employees = await this.dataSource.query<{ id: number }[]>(
      'SELECT id FROM employees WHERE company_id=$1 AND id=ANY($2)',
      [companyId, employeeIds],
    );
    const dates: string[] = [];
    for (let day = from; day <= through; day = addDaysToDateOnly(day, 1))
      dates.push(day);

    // Days already planned are read back; only the rest are worked out here.
    const plans = await this.dataSource.query<
      { employee_id: number; date: string; snapshot: EmployeeDailySchedule }[]
    >(
      `SELECT employee_id,attendance_date::text AS date,schedule_snapshot AS snapshot
       FROM workforce_daily_plans WHERE company_id=$1 AND employee_id=ANY($2)
         AND attendance_date BETWEEN $3 AND $4 AND NOT stale`,
      [companyId, employeeIds, from, through],
    );
    const facts = new Map<string, DayFacts>(
      plans
        .filter(({ snapshot }) => snapshot.source)
        .map((plan) => [
          `${plan.employee_id}:${plan.date}`,
          this.fromPlan(plan.snapshot),
        ]),
    );
    for (
      let offset = 0;
      offset < employees.length;
      offset += EMPLOYEES_RESOLVED_TOGETHER
    ) {
      await Promise.all(
        employees
          .slice(offset, offset + EMPLOYEES_RESOLVED_TOGETHER)
          .map(async ({ id }) => {
            const missing = dates.filter((date) => !facts.has(`${id}:${date}`));
            const resolved = await this.schedules.resolveForDateRange(
              companyId,
              id,
              missing,
            );
            for (const day of resolved)
              facts.set(`${id}:${day.scheduleDate}`, this.fromResolved(day));
          }),
      );
    }

    const names = await this.names(companyId, [...facts.values()]);
    return employees.flatMap(({ id }) =>
      dates.flatMap((date) => {
        const day = facts.get(`${id}:${date}`);
        if (!day) return [];
        const { timetable_id, timezone, start, end, ...shown } = day;
        return [
          {
            ...shown,
            employee_id: id,
            date,
            schedule_name:
              names.get(`shift:${shown.shift_id}`) ??
              names.get(`timetable:${timetable_id}`) ??
              null,
            starts_at: this.clock(start, timezone),
            ends_at: this.clock(end, timezone),
          },
        ];
      }),
    );
  }

  private fromPlan(plan: EmployeeDailySchedule): DayFacts {
    const day = (value: string | null) => (value ? new Date(value) : null);
    return {
      status: {
        WORKING_DAY: 'WORK',
        OFF_DAY: 'OFF',
        HOLIDAY: 'HOLIDAY',
        NO_SCHEDULE: 'NONE',
      }[plan.classification] as CalendarDay['status'],
      source: plan.source,
      shift_id: plan.shiftId,
      timetable_id: plan.workScheduleId,
      timezone: plan.timezone,
      start: day(plan.scheduled.startsAt),
      end: day(plan.scheduled.endsAt),
      holiday_name: plan.holidayName,
      note: plan.remarks,
      availability: (plan.availability ?? []).map(({ kind }) => kind),
    };
  }

  private fromResolved(day: ResolvedAttendanceSchedule): DayFacts {
    return {
      status: day.isHoliday
        ? 'HOLIDAY'
        : day.isOffDay
          ? 'OFF'
          : day.scheduleStartAt
            ? 'WORK'
            : 'NONE',
      source: day.source,
      shift_id: day.shiftId,
      timetable_id: day.timetableId,
      timezone: day.timezone,
      start: day.scheduleStartAt,
      end: day.scheduleEndAt,
      holiday_name: day.holidayName ?? null,
      note: day.remarks ?? null,
      availability: (day.availability ?? []).map(({ kind }) => kind),
    };
  }

  private async names(companyId: number, days: DayFacts[]) {
    const ids = (key: 'shift_id' | 'timetable_id') => [
      ...new Set(days.map((day) => day[key]).filter((id) => id !== null)),
    ];
    const rows = await this.dataSource.query<{ key: string; name: string }[]>(
      `SELECT 'shift:'||id AS key,name FROM shifts WHERE company_id=$1 AND id=ANY($2)
       UNION ALL SELECT 'timetable:'||id,name FROM timetables WHERE company_id=$1 AND id=ANY($3)`,
      [companyId, ids('shift_id'), ids('timetable_id')],
    );
    return new Map(rows.map(({ key, name }) => [key, name]));
  }

  private clock(value: Date | null, timezone: string) {
    if (!value) return null;
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(value);
  }
}
