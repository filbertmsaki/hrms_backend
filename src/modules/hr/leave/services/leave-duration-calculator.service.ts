import { createHash } from 'crypto';
import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { AttendanceHolidayTypeEnum } from '../../attendance/holidays/enums/attendance-holiday-type.enum';
import { AttendanceHoliday } from '../../attendance/holidays/entities/holiday.entity';
import { AttendanceScheduleResolverService } from '../../attendance/processing/attendance-schedule-resolver.service';
import { Employee } from '../../employees/entities/employee.entity';
import { LeavePolicy } from '../entities/leave-policy.entity';
import { LeaveDayCountingMethod } from '../enums/leave-day-counting-method.enum';
import { LeaveDayTreatmentEnum } from '../enums/leave-day-treatment.enum';
import { LeaveDurationTypeEnum } from '../enums/leave-duration-type.enum';

export interface LeaveDurationCalculation {
  totalDays: number;
  requestedMinutes: number | null;
  snapshot: {
    duration_type: LeaveDurationTypeEnum;
    start_date: string;
    end_date: string;
    start_time: string | null;
    end_time: string | null;
    included_dates: string[];
    excluded_dates: Array<{
      date: string;
      reason: string;
    }>;
    working_day_minutes: number;
    policy_id: number | null;
    day_counting_method: LeaveDayCountingMethod | null;
    balance_year_by_date?: Record<string, string>;
    calculated_at: string;
  };
  hash: string;
}

@Injectable()
export class LeaveDurationCalculatorService {
  constructor(
    @InjectRepository(AttendanceHoliday)
    private readonly holidayRepository: Repository<AttendanceHoliday>,
    private readonly scheduleResolver: AttendanceScheduleResolverService,
    private readonly configService: ConfigService,
  ) {}

  async nextScheduledDay(
    companyId: number,
    employeeId: number,
    endDate: string,
    manager = this.holidayRepository.manager,
  ) {
    const end = Date.parse(`${endDate}T00:00:00Z`);
    const dates = Array.from({ length: 28 }, (_, index) =>
      new Date(end + (index + 1) * 86_400_000).toISOString().slice(0, 10),
    );
    const [schedule, blocked] = await Promise.all([
      this.scheduleResolver.resolveForDateRange(companyId, employeeId, dates),
      manager.query<{ date: string }[]>(
        `
        SELECT day::date::text date FROM unnest($3::date[]) day
        WHERE EXISTS (
          SELECT 1 FROM leave_requests r WHERE r.company_id = $1 AND r.employee_id = $2
            AND r.status = 'approved' AND r.duration_type = 'FULL_DAY'
            AND day BETWEEN r.start_date AND r.end_date
        ) OR EXISTS (
          SELECT 1 FROM attendance_business_trips duty WHERE duty.company_id = $1
            AND duty.employee_id = $2 AND lower(duty.status) = 'approved'
            AND day BETWEEN duty.start_date AND duty.end_date AND duty.activity_type <> 'FIELD_VISIT'
            AND COALESCE(duty.metadata->>'training_partial', 'false') <> 'true'
        )
      `,
        [companyId, employeeId, dates],
      ),
    ]);
    const absent = new Set(blocked.map((row) => row.date));
    return (
      schedule.find(
        (day) =>
          !day.isOffDay &&
          !day.isHoliday &&
          day.scheduleStartAt &&
          day.scheduleEndAt &&
          !absent.has(day.scheduleDate),
      )?.scheduleDate ?? null
    );
  }

  private dateRange(startDate: string, endDate: string): string[] {
    const start = new Date(`${startDate}T00:00:00.000Z`);
    const end = new Date(`${endDate}T00:00:00.000Z`);

    if (end.getTime() < start.getTime()) {
      throw new BadRequestException('end_date cannot be before start_date');
    }

    const dates: string[] = [];
    for (let time = start.getTime(); time <= end.getTime(); time += 86400000) {
      dates.push(new Date(time).toISOString().slice(0, 10));
    }

    return dates;
  }

  private timeToMinutes(value: string): number {
    const [hour, minute] = value.split(':').map(Number);
    return hour * 60 + minute;
  }

  private hashSnapshot(value: Record<string, unknown>): string {
    return createHash('sha256').update(JSON.stringify(value)).digest('hex');
  }

  private isRecurringHolidayMatch(
    holiday: AttendanceHoliday,
    date: string,
  ): boolean {
    if (!holiday.isRecurring) {
      return holiday.date === date;
    }

    const [, holidayMonth, holidayDay] = holiday.date.split('-');
    const [, month, day] = date.split('-');
    return holidayMonth === month && holidayDay === day;
  }

  private isWeekend(date: string): boolean {
    const day = new Date(`${date}T00:00:00.000Z`).getUTCDay();
    return day === 0 || day === 6;
  }

  private shouldExcludeWeeklyOff(
    treatment: LeaveDayTreatmentEnum,
    scheduleOffDay: boolean,
    date: string,
  ): boolean {
    switch (treatment) {
      case LeaveDayTreatmentEnum.INCLUDE:
        return false;
      case LeaveDayTreatmentEnum.EXCLUDE:
        return scheduleOffDay || this.isWeekend(date);
      case LeaveDayTreatmentEnum.EMPLOYEE_SCHEDULE:
      default:
        return scheduleOffDay;
    }
  }

  private shouldExcludeHoliday(
    treatment: LeaveDayTreatmentEnum,
    scheduleOffDay: boolean,
    isHoliday: boolean,
  ): boolean {
    if (!isHoliday) {
      return false;
    }

    switch (treatment) {
      case LeaveDayTreatmentEnum.INCLUDE:
        return false;
      case LeaveDayTreatmentEnum.EMPLOYEE_SCHEDULE:
        return scheduleOffDay;
      case LeaveDayTreatmentEnum.EXCLUDE:
      default:
        return true;
    }
  }

  private async classifyDates(
    companyId: number,
    employee: Employee,
    policy: LeavePolicy | null,
    dates: string[],
  ) {
    // Company-wide holidays plus the employee's own branch holidays only;
    // another branch's local holiday must not shorten this employee's leave.
    const method = policy?.day_counting_method;
    if (method === LeaveDayCountingMethod.CALENDAR_DAYS) {
      return {
        includedDates: [...dates],
        excludedDates: [] as Array<{ date: string; reason: string }>,
      };
    }
    const workingDays = method === LeaveDayCountingMethod.WORKING_DAYS;
    const branchId = employee.primary_branch_id ?? null;
    const holidays = await this.holidayRepository.find({
      where: [
        { companyId, branchId: IsNull() },
        ...(branchId ? [{ companyId, branchId }] : []),
      ],
    });
    const nonWorkingHolidays = workingDays
      ? holidays.filter(
          (holiday) =>
            holiday.type === AttendanceHolidayTypeEnum.PUBLIC ||
            !holiday.countsAsWorkingDay,
        )
      : holidays;

    const includedDates: string[] = [];
    const excludedDates: Array<{ date: string; reason: string }> = [];

    // One shared context and range queries for all days (was ~10 queries
    // per day, e.g. ~210 for the PDF's 21-day resumption-date lookup).
    const schedules = await this.scheduleResolver.resolveForDateRange(
      companyId,
      employee.id,
      dates,
    );
    for (const [index, date] of dates.entries()) {
      const schedule = schedules[index];
      const isHoliday =
        (!workingDays && schedule.isHoliday) ||
        nonWorkingHolidays.some((holiday) =>
          this.isRecurringHolidayMatch(holiday, date),
        );

      if (
        this.shouldExcludeHoliday(
          workingDays
            ? LeaveDayTreatmentEnum.EXCLUDE
            : (policy?.holiday_treatment ?? LeaveDayTreatmentEnum.EXCLUDE),
          schedule.isOffDay,
          isHoliday,
        )
      ) {
        excludedDates.push({ date, reason: 'holiday' });
        continue;
      }

      if (
        this.shouldExcludeWeeklyOff(
          workingDays
            ? LeaveDayTreatmentEnum.EXCLUDE
            : (policy?.weekly_off_treatment ??
                LeaveDayTreatmentEnum.EMPLOYEE_SCHEDULE),
          schedule.isOffDay,
          date,
        )
      ) {
        excludedDates.push({ date, reason: 'weekly_off' });
        continue;
      }

      includedDates.push(date);
    }

    return { includedDates, excludedDates };
  }

  private classifyPartialDate(input: {
    companyId: number;
    employee: Employee;
    policy: LeavePolicy | null;
    startDate: string;
  }) {
    return input.policy?.day_counting_method ===
      LeaveDayCountingMethod.WORKING_DAYS
      ? this.classifyDates(input.companyId, input.employee, input.policy, [
          input.startDate,
        ])
      : { includedDates: [input.startDate], excludedDates: [] };
  }

  async calculate(input: {
    companyId: number;
    employee: Employee;
    policy: LeavePolicy | null;
    durationType: LeaveDurationTypeEnum;
    startDate: string;
    endDate: string;
    startTime?: string;
    endTime?: string;
    /** Count non-working days between leave days as leave. */
    sandwichRule?: boolean;
    balanceYearForDate?: (date: string) => string;
  }): Promise<LeaveDurationCalculation> {
    const defaultWorkingMinutes =
      this.configService.get<number>('LEAVE_DEFAULT_WORKING_DAY_MINUTES') ??
      480;
    const yearOf = input.balanceYearForDate;
    const balanceYears = (dates: string[]) =>
      yearOf
        ? Object.fromEntries(dates.map((date) => [date, yearOf(date)]))
        : undefined;

    if (input.durationType === LeaveDurationTypeEnum.HALF_DAY) {
      if (input.startDate !== input.endDate) {
        throw new BadRequestException(
          'Half-day leave must start and end on the same date.',
        );
      }

      if (!input.policy?.allow_half_day) {
        throw new BadRequestException(
          'Half-day leave is not allowed by the applicable leave policy.',
        );
      }

      const { includedDates, excludedDates } =
        await this.classifyPartialDate(input);
      const snapshot = {
        duration_type: input.durationType,
        start_date: input.startDate,
        end_date: input.endDate,
        start_time: null,
        end_time: null,
        included_dates: includedDates,
        balance_year_by_date: balanceYears(includedDates),
        excluded_dates: excludedDates,
        working_day_minutes: defaultWorkingMinutes,
        policy_id: input.policy?.id ?? null,
        day_counting_method: input.policy?.day_counting_method ?? null,
        calculated_at: new Date().toISOString(),
      };

      return {
        totalDays: includedDates.length * 0.5,
        requestedMinutes: Math.round(defaultWorkingMinutes / 2),
        snapshot,
        hash: this.hashSnapshot(snapshot),
      };
    }

    if (input.durationType === LeaveDurationTypeEnum.SHORT_LEAVE) {
      if (input.startDate !== input.endDate) {
        throw new BadRequestException(
          'Short leave must start and end on the same date.',
        );
      }

      if (!input.policy?.allow_short_leave) {
        throw new BadRequestException(
          'Short leave is not allowed by the applicable leave policy.',
        );
      }

      if (!input.startTime || !input.endTime) {
        throw new BadRequestException(
          'start_time and end_time are required for short leave.',
        );
      }

      const startMinutes = this.timeToMinutes(input.startTime);
      const endMinutes = this.timeToMinutes(input.endTime);
      const requestedMinutes = endMinutes - startMinutes;

      if (requestedMinutes <= 0) {
        throw new BadRequestException(
          'Short leave end_time must be later than start_time.',
        );
      }

      if (
        input.policy.minimum_short_leave_minutes !== null &&
        input.policy.minimum_short_leave_minutes !== undefined &&
        requestedMinutes < input.policy.minimum_short_leave_minutes
      ) {
        throw new BadRequestException(
          `Short leave must be at least ${input.policy.minimum_short_leave_minutes} minute(s).`,
        );
      }

      if (
        input.policy.maximum_short_leave_minutes !== null &&
        input.policy.maximum_short_leave_minutes !== undefined &&
        requestedMinutes > input.policy.maximum_short_leave_minutes
      ) {
        throw new BadRequestException(
          `Short leave cannot exceed ${input.policy.maximum_short_leave_minutes} minute(s).`,
        );
      }

      const { includedDates, excludedDates } =
        await this.classifyPartialDate(input);
      const snapshot = {
        duration_type: input.durationType,
        start_date: input.startDate,
        end_date: input.endDate,
        start_time: input.startTime,
        end_time: input.endTime,
        included_dates: includedDates,
        balance_year_by_date: balanceYears(includedDates),
        excluded_dates: excludedDates,
        working_day_minutes: defaultWorkingMinutes,
        policy_id: input.policy?.id ?? null,
        day_counting_method: input.policy?.day_counting_method ?? null,
        calculated_at: new Date().toISOString(),
      };

      return {
        totalDays: Number(
          (
            (includedDates.length * requestedMinutes) /
            defaultWorkingMinutes
          ).toFixed(2),
        ),
        requestedMinutes,
        snapshot,
        hash: this.hashSnapshot(snapshot),
      };
    }

    const dates = this.dateRange(input.startDate, input.endDate);
    const { includedDates, excludedDates } = await this.classifyDates(
      input.companyId,
      input.employee,
      input.policy,
      dates,
    );

    // Sandwich rule: weekends/holidays strictly between the first and last
    // leave day count as leave; those at either edge stay excluded.
    const sandwiched: string[] = [];
    if (
      input.sandwichRule &&
      !input.policy?.day_counting_method &&
      includedDates.length >= 2
    ) {
      const first = includedDates[0];
      const last = includedDates[includedDates.length - 1];
      for (let index = excludedDates.length - 1; index >= 0; index -= 1) {
        const { date } = excludedDates[index];
        if (date > first && date < last) {
          sandwiched.push(date);
          excludedDates.splice(index, 1);
        }
      }
      includedDates.push(...sandwiched);
      includedDates.sort();
    }

    const snapshot = {
      duration_type: input.durationType,
      start_date: input.startDate,
      end_date: input.endDate,
      start_time: null,
      end_time: null,
      included_dates: includedDates,
      balance_year_by_date: balanceYears(includedDates),
      excluded_dates: excludedDates,
      sandwiched_dates: sandwiched.sort(),
      working_day_minutes: defaultWorkingMinutes,
      policy_id: input.policy?.id ?? null,
      day_counting_method: input.policy?.day_counting_method ?? null,
      calculated_at: new Date().toISOString(),
    };

    return {
      totalDays: includedDates.length,
      requestedMinutes: null,
      snapshot,
      hash: this.hashSnapshot(snapshot),
    };
  }
}
