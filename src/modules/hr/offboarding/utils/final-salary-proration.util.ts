const DAY_MS = 24 * 60 * 60 * 1000;

function dayNumber(date: string): number {
  return Math.floor(Date.parse(`${date.slice(0, 10)}T00:00:00.000Z`) / DAY_MS);
}

function daysInclusive(from: string, to: string): number {
  return dayNumber(to) - dayNumber(from) + 1;
}

export interface FinalSalaryProration {
  period_start: string;
  period_end: string;
  /** Calendar days paid: from the latest of period start, hire date and compensation start, to the last working date. */
  numerator: number;
  /** Calendar days in the month of the last working date. */
  denominator: number;
}

/**
 * Calendar-day proration of the monthly salary for the month the employee
 * leaves in. Dates are ISO `YYYY-MM-DD` strings.
 */
export function prorateFinalSalaryByCalendarDays(args: {
  lastWorkingDate: string;
  hireDate?: string | null;
  compensationEffectiveFrom?: string | null;
}): FinalSalaryProration {
  const lastDate = args.lastWorkingDate.slice(0, 10);
  const year = Number(lastDate.slice(0, 4));
  const month = Number(lastDate.slice(5, 7));
  const monthDays = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const periodStart = `${lastDate.slice(0, 7)}-01`;
  const periodEnd = `${lastDate.slice(0, 7)}-${String(monthDays).padStart(2, '0')}`;

  const start = [periodStart, args.hireDate, args.compensationEffectiveFrom]
    .filter((value): value is string => !!value)
    .map((value) => value.slice(0, 10))
    .sort()
    .pop()!;
  const numerator =
    lastDate < start ? 0 : Math.min(monthDays, daysInclusive(start, lastDate));

  return {
    period_start: periodStart,
    period_end: periodEnd,
    numerator,
    denominator: monthDays,
  };
}
