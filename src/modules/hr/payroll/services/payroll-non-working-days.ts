import { EntityManager, IsNull, Not } from 'typeorm';
import { AttendanceHoliday } from '../../attendance/holidays/entities/holiday.entity';
import { AttendanceHolidayTypeEnum } from '../../attendance/holidays/enums/attendance-holiday-type.enum';
import { NonWorkingDayLookup } from './payroll-period-generator';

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
  const holidays = await manager.getRepository(AttendanceHoliday).find({
    where: {
      companyId,
      branchId: IsNull(),
      countsAsWorkingDay: false,
      type: Not(AttendanceHolidayTypeEnum.OPTIONAL),
    },
  });
  const exact = new Map<string, string>();
  const recurring = new Map<string, string>();
  for (const holiday of holidays) {
    const label = holiday.isProvisional
      ? `${holiday.name} (provisional)`
      : holiday.name;
    if (holiday.isRecurring) recurring.set(holiday.date.slice(5), label);
    else exact.set(holiday.date, label);
  }
  return (date) => exact.get(date) ?? recurring.get(date.slice(5)) ?? null;
}
