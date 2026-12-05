const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export type GeneratedPayrollPeriod = {
  sequence: number;
  code: string;
  name: string;
  startDate: string;
  endDate: string;
  cutoffDate: string;
  paymentDate: string;
};

const pad = (value: number) => String(value).padStart(2, '0');

const isoDate = (year: number, month: number, day: number) =>
  `${year}-${pad(month)}-${pad(day)}`;

export function daysInMonth(year: number, month: number) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function parseIsoDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) throw new Error(`Invalid date ${value}.`);
  const [year, month, day] = [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
  ];
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month))
    throw new Error(`Invalid date ${value}.`);
  return { year, month, day };
}

/**
 * Checks a monthly calendar: it starts on the 1st of a month and ends on the
 * last day of a month, so every period is a full calendar month.
 */
export function monthlyCalendarProblems(startDate: string, endDate: string) {
  const problems: string[] = [];
  let start: ReturnType<typeof parseIsoDate>;
  let end: ReturnType<typeof parseIsoDate>;
  try {
    start = parseIsoDate(startDate);
    end = parseIsoDate(endDate);
  } catch (error) {
    return [(error as Error).message];
  }
  if (start.day !== 1)
    problems.push('A monthly calendar must start on the 1st of a month.');
  if (end.day !== daysInMonth(end.year, end.month))
    problems.push('A monthly calendar must end on the last day of a month.');
  if (endDate < startDate)
    problems.push('The end date must be after the start date.');
  const months = (end.year - start.year) * 12 + (end.month - start.month) + 1;
  if (months > 24)
    problems.push('A calendar can cover at most 24 monthly periods.');
  return problems;
}

/**
 * Generates one period per calendar month between startDate and endDate.
 * Payment and cut-off days beyond a month's length fall on its last day.
 */
export function generateMonthlyPeriods(args: {
  startDate: string;
  endDate: string;
  paymentDay: number;
  cutoffDay: number;
}): GeneratedPayrollPeriod[] {
  const problems = monthlyCalendarProblems(args.startDate, args.endDate);
  if (problems.length) throw new Error(problems.join(' '));
  const start = parseIsoDate(args.startDate);
  const end = parseIsoDate(args.endDate);
  const periods: GeneratedPayrollPeriod[] = [];
  let year = start.year;
  let month = start.month;
  let sequence = 1;
  while (year < end.year || (year === end.year && month <= end.month)) {
    const lastDay = daysInMonth(year, month);
    periods.push({
      sequence,
      code: `${year}-${pad(month)}`,
      name: `${MONTH_NAMES[month - 1]} ${year}`,
      startDate: isoDate(year, month, 1),
      endDate: isoDate(year, month, lastDay),
      cutoffDate: isoDate(year, month, Math.min(args.cutoffDay, lastDay)),
      paymentDate: isoDate(year, month, Math.min(args.paymentDay, lastDay)),
    });
    sequence += 1;
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return periods;
}
