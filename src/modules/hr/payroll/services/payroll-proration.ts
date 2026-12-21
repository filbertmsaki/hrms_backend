import { ConflictException } from '@nestjs/common';
import { addDaysToDateOnly, buildDateOnlyRange } from '../../shared/hr.utils';
import type { EmployeeCompensationVersion } from '../../employee-movements/entities/employee-compensation-version.entity';
import {
  PayrollFrequencyEnum,
  PayrollProrationMethodEnum as Method,
} from '../payroll.enums';
import { PayrollMoney } from './payroll-money.util';
import type { PayrollEarningsRounding } from './payroll-period-settings';
import {
  nonWorkingReason,
  type NonWorkingDayLookup,
} from './payroll-period-generator';

export type PayrollProration = {
  method: Method;
  periodStart: string;
  periodEnd: string;
  hireDate: string | null;
  payableFrom: string;
  payableTo: string;
  monthlyBasicSalary: string;
  periodDays: number;
  eligibleDays: number;
  divisor: number;
  percentage: string;
  frequency?: PayrollFrequencyEnum;
  historicalBasis?: {
    workingDates?: string[];
    salary: Array<{ from: string; to: string; monthly: string }>;
    rounding?: PayrollEarningsRounding;
  };
};

/** Round cumulative earnings at each date boundary, retaining contractual cents at month-end. */
export function monthlySalaryShare(
  monthly: string,
  from: string,
  to: string,
  rounding?: PayrollEarningsRounding,
): string {
  let cursor = from;
  let cents = 0n;
  const full = PayrollMoney.toCents(monthly);
  while (cursor <= to) {
    const [year, month, startDay] = cursor.split('-').map(Number);
    const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const last = `${cursor.slice(0, 7)}-${days}`;
    const end = to < last ? to : last;
    const endDay = Number(end.slice(8, 10));
    const accrued = (day: number) => {
      if (day === days) return full;
      const rounded = PayrollMoney.toCents(
        PayrollMoney.multiplyRatio(monthly, day, days, rounding),
      );
      return full < 0n
        ? rounded < full
          ? full
          : rounded
        : rounded > full
          ? full
          : rounded;
    };
    cents += accrued(endDay) - accrued(startDay - 1);
    cursor = addDaysToDateOnly(end, 1);
  }
  return PayrollMoney.fromCents(cents);
}

export function periodPayableDates(
  period: { startDate: string; endDate: string },
  hireDate: string | null,
  enrollmentFrom: string,
  enrollmentTo: string | null,
  exitDate: string | null,
) {
  return {
    from: [
      period.startDate,
      hireDate ?? period.startDate,
      enrollmentFrom,
    ].sort()[2],
    to: [
      period.endDate,
      enrollmentTo ?? period.endDate,
      exitDate ?? period.endDate,
    ].sort()[0],
  };
}

export function calculatePayrollProration(
  period: { startDate: string; endDate: string },
  window: { from: string; to: string },
  hireDate: string | null,
  salary: EmployeeCompensationVersion[],
  method: Method,
  isHoliday?: NonWorkingDayLookup,
  scheduledWorkDate?: (date: string) => boolean | undefined,
  frequency = PayrollFrequencyEnum.MONTHLY,
  earningRounding?: PayrollEarningsRounding,
) {
  const submonthly = frequency !== PayrollFrequencyEnum.MONTHLY;
  if (submonthly && method !== Method.CALENDAR_DAYS)
    throw new ConflictException(
      'Weekly and fortnightly payroll require calendar-day salary proration.',
    );
  const last = salary.at(-1);
  if (!last)
    throw new ConflictException(
      'There is no approved salary in the payable period.',
    );
  const first = salary[0];
  const payableFrom =
    first.effectiveFrom > window.from ? first.effectiveFrom : window.from;
  const payableTo = window.to;
  const dates = buildDateOnlyRange(period.startDate, period.endDate);
  const days =
    method === Method.WORKING_DAYS
      ? dates.filter(
          (date) =>
            scheduledWorkDate?.(date) ?? !nonWorkingReason(date, isHoliday),
        )
      : dates;
  const count = (from: string, to: string) =>
    days.filter((date) => date >= from && date <= to).length;
  const eligibleDays = count(payableFrom, payableTo);
  const divisor = method === Method.FIXED_30_DAYS ? 30 : days.length;
  // Pay a complete month at the monthly rate. For a partial fixed-day month,
  // use the actual eligible days over 30, capped at the monthly amount.
  const fullMonth =
    !submonthly &&
    payableFrom === period.startDate &&
    payableTo === period.endDate;
  const salaryDivisor = fullMonth
    ? eligibleDays
    : Math.max(divisor, eligibleDays);
  const segments = salary.map((version) => ({
    version,
    from:
      version.effectiveFrom > payableFrom ? version.effectiveFrom : payableFrom,
    to:
      version.effectiveTo && version.effectiveTo < payableTo
        ? version.effectiveTo
        : payableTo,
  }));
  let nextDate = payableFrom;
  for (const segment of segments) {
    if (segment.from !== nextDate || segment.to < segment.from)
      throw new ConflictException(
        'Approved salary dates have a gap or overlap during the payable period.',
      );
    nextDate = addDaysToDateOnly(segment.to, 1);
  }
  if (nextDate <= payableTo)
    throw new ConflictException(
      'Approved salary does not cover the end of the payable period.',
    );

  const basicAccrual = (
    from: string,
    to: string,
    monthly: (base: string) => string,
    rounding?: PayrollEarningsRounding,
  ) =>
    PayrollMoney.add(
      ...segments.map((segment) =>
        monthlySalaryShare(
          monthly(segment.version.baseSalary),
          from > segment.from ? from : segment.from,
          to < segment.to ? to : segment.to,
          rounding,
        ),
      ),
    );
  const basicForDates = (from: string, to: string) => {
    if (submonthly)
      return basicAccrual(from, to, (base) => base, earningRounding);
    const weightedCents = segments.reduce((total, segment) => {
      const start = from > segment.from ? from : segment.from;
      const end = to < segment.to ? to : segment.to;
      return (
        total +
        PayrollMoney.toCents(segment.version.baseSalary) *
          BigInt(count(start, end))
      );
    }, 0n);
    return PayrollMoney.multiplyRatio(
      PayrollMoney.fromCents(weightedCents),
      1,
      salaryDivisor,
    );
  };
  const basicSalary = basicForDates(payableFrom, payableTo);
  const snapshot: PayrollProration = {
    method,
    ...(submonthly ? { frequency } : {}),
    periodStart: period.startDate,
    periodEnd: period.endDate,
    hireDate,
    payableFrom,
    payableTo,
    monthlyBasicSalary: PayrollMoney.add(last.baseSalary),
    periodDays: dates.length,
    eligibleDays,
    divisor,
    percentage: PayrollMoney.multiplyRatio('100', eligibleDays, salaryDivisor),
    ...(eligibleDays > 0 && {
      historicalBasis: {
        ...(method === Method.WORKING_DAYS && {
          workingDates: days.filter(
            (date) => date >= payableFrom && date <= payableTo,
          ),
        }),
        salary: segments.map(({ from, to, version }) => ({
          from,
          to,
          monthly: PayrollMoney.add(version.baseSalary),
        })),
        ...(earningRounding && { rounding: earningRounding }),
      },
    }),
  };
  return {
    snapshot,
    basicSalary,
    basicForDates,
    monthlyAmountForDates: submonthly ? monthlySalaryShare : undefined,
    percentageOfBasicForDates: submonthly
      ? (
          rate: string,
          from: string,
          to: string,
          rounding?: PayrollEarningsRounding,
        ) =>
          basicAccrual(
            from,
            to,
            (base) => PayrollMoney.multiplyPercent(base, rate),
            rounding,
          )
      : undefined,
    count,
    // A full-month assignment pays its full amount. A dated change in a
    // fixed-day month still uses 30 as the divisor for a partial assignment.
    componentDivisor: (assignedDays: number) =>
      assignedDays === eligibleDays
        ? salaryDivisor
        : Math.max(divisor, assignedDays),
    fullMonth,
  };
}

export type PayrollPeriodCalculation = ReturnType<
  typeof calculatePayrollProration
>;
