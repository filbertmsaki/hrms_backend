import { EntityManager } from 'typeorm';
import { AttendanceHolidayTypeEnum } from '../../attendance/holidays/enums/attendance-holiday-type.enum';
import { NonWorkingDayLookup } from './payroll-period-generator';

export async function loadPayrollScheduledWorkDates(
  manager: EntityManager,
  companyId: number,
  periodId: number,
  employeeIds: number[],
) {
  const dates = new Map<number, Map<string, boolean>>();
  if (!employeeIds.length) return dates;
  const rows = await manager.query<
    { employee_id: number; date: string; working: boolean }[]
  >(
    `SELECT i.employee_id, i.attendance_date::text AS date,
        (i.reference_data#>>'{payroll_metrics,scheduled_working_day}')::boolean AS working
      FROM attendance_payroll_inputs i JOIN attendance_periods attendance ON attendance.id = i.attendance_period_id
      WHERE attendance.company_id = $1 AND attendance.status = 'LOCKED' AND i.payroll_period_id = $2
        AND i.employee_id = ANY($3) AND i.reference_data#>>'{payroll_metrics,scheduled_working_day}' IS NOT NULL`,
    [companyId, periodId, employeeIds],
  );
  for (const { employee_id, date, working } of rows) {
    const employeeDates = dates.get(employee_id) ?? new Map<string, boolean>();
    employeeDates.set(date, working);
    dates.set(employee_id, employeeDates);
  }
  return dates;
}

/**
 * Company-wide holidays that move payroll dates: public, religious and company
 * holidays (not optional ones, nor holidays marked as working days). Branch
 * holidays are ignored because a calendar's dates apply to every branch.
 * Recurring holidays match their day and month in any year; provisional
 * (lunar, not yet gazetted) holidays count, so pay moves early rather than late.
 */
export async function loadPayrollHolidayLookup(
  manager: EntityManager,
  companyId: number,
): Promise<NonWorkingDayLookup> {
  const revisions = await manager.query<
    {
      holiday_id: number;
      effective_on: string;
      holiday: {
        name: string;
        date: string;
        is_recurring: boolean;
        is_provisional: boolean;
        branch_id: number | null;
        counts_as_working_day: boolean;
        type: AttendanceHolidayTypeEnum;
      } | null;
    }[]
  >(
    `SELECT holiday_id,effective_on::text,configuration AS holiday FROM workforce_holiday_versions
     WHERE company_id=$1 ORDER BY holiday_id,effective_on DESC,id DESC`,
    [companyId],
  );
  const cached = new Map<string, string | null>();
  return (date) => {
    if (cached.has(date)) return cached.get(date) ?? null;
    const selected = new Set<number>();
    let exact: string | undefined;
    let recurring: string | undefined;
    for (const { holiday_id, effective_on, holiday } of revisions) {
      if (
        selected.has(holiday_id) ||
        (effective_on !== '-infinity' && effective_on > date)
      )
        continue;
      selected.add(holiday_id);
      if (
        !holiday ||
        holiday.branch_id !== null ||
        holiday.counts_as_working_day ||
        holiday.type === AttendanceHolidayTypeEnum.OPTIONAL
      )
        continue;
      const label = holiday.is_provisional
        ? `${holiday.name} (provisional)`
        : holiday.name;
      if (holiday.date === date) exact ??= label;
      if (holiday.is_recurring && holiday.date.slice(5) === date.slice(5))
        recurring ??= label;
    }
    const match = exact ?? recurring ?? null;
    cached.set(date, match);
    return match;
  };
}
