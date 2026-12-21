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

/**
 * What to do when a generated payment or cut-off date falls on a weekend or
 * public holiday. NO_ADJUSTMENT keeps the nominal day.
 */
export const PAYROLL_NON_WORKING_DAY_RULES = [
  'PREVIOUS_WORKING_DAY',
  'NEXT_WORKING_DAY',
  'NO_ADJUSTMENT',
] as const;
export type PayrollNonWorkingDayRule =
  (typeof PAYROLL_NON_WORKING_DAY_RULES)[number];

/** A recurring rule for one month of the year, e.g. December pays early. */
export type PayrollMonthRule = {
  month: number;
  payment_day: number;
  cutoff_day: number;
  note?: string | null;
};

/** Why a period's date differs from the calendar's payment or cut-off day. */
export type PayrollDateAdjustment = {
  field: 'PAYMENT' | 'CUTOFF';
  reason: 'MONTH_RULE' | 'NON_WORKING_DAY' | 'BEFORE_PAYMENT' | 'MANUAL';
  from: string;
  to: string;
  detail: string;
};

/** Returns why a date is not a working day (e.g. "Saturday"), or null. */
export type NonWorkingDayLookup = (date: string) => string | null;

export type PayrollDateRules = {
  nonWorkingDayRule?: PayrollNonWorkingDayRule;
  monthRules?: PayrollMonthRule[] | null;
  /** Holidays by ISO date; weekends are always non-working. */
  isNonWorkingDay?: NonWorkingDayLookup;
};

export type GeneratedPayrollPeriod = {
  sequence: number;
  code: string;
  name: string;
  startDate: string;
  endDate: string;
  cutoffDate: string;
  paymentDate: string;
  dateAdjustments: PayrollDateAdjustment[];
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

const WEEKDAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

function addDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

/** "Sat 25 Sep 2027" */
export function describeDate(date: string) {
  const value = new Date(`${date}T00:00:00.000Z`);
  return `${WEEKDAY_NAMES[value.getUTCDay()].slice(0, 3)} ${value.getUTCDate()} ${MONTH_NAMES[value.getUTCMonth()].slice(0, 3)} ${value.getUTCFullYear()}`;
}

/** Saturday/Sunday, then the holiday lookup. */
export function nonWorkingReason(
  date: string,
  isNonWorkingDay?: NonWorkingDayLookup,
) {
  const weekday = new Date(`${date}T00:00:00.000Z`).getUTCDay();
  if (weekday === 0 || weekday === 6) return WEEKDAY_NAMES[weekday];
  return isNonWorkingDay?.(date) ?? null;
}

/** Nearest working day in the rule's direction within the permitted dates. */
function shiftToWorkingDay(
  date: string,
  rule: PayrollNonWorkingDayRule,
  earliest: string,
  isNonWorkingDay?: NonWorkingDayLookup,
  latest?: string,
) {
  if (rule === 'NO_ADJUSTMENT') return date;
  const tryDirection = (step: number) => {
    let current = date;
    for (let i = 0; i < 31; i += 1) {
      if (current < earliest || (latest && current > latest)) return null;
      if (!nonWorkingReason(current, isNonWorkingDay)) return current;
      current = addDays(current, step);
    }
    return null;
  };
  const first = tryDirection(rule === 'PREVIOUS_WORKING_DAY' ? -1 : 1);
  if (first) return first;
  // Use the other direction if the requested shift leaves the allowed dates.
  return tryDirection(rule === 'PREVIOUS_WORKING_DAY' ? 1 : -1) ?? date;
}

/**
 * Payment and cut-off dates for one month: the month rule (if any) replaces
 * the calendar days, then dates on weekends or holidays move by the rule, and
 * the cut-off is kept on or before the payment date.
 */
export function scheduleMonthDates(args: {
  year: number;
  month: number;
  paymentDay: number;
  cutoffDay: number;
  rules?: PayrollDateRules;
}) {
  const { year, month } = args;
  const lastDay = daysInMonth(year, month);
  const periodStart = isoDate(year, month, 1);
  const periodEnd = isoDate(year, month, lastDay);
  const rule = args.rules?.nonWorkingDayRule ?? 'NO_ADJUSTMENT';
  const lookup = args.rules?.isNonWorkingDay;
  const adjustments: PayrollDateAdjustment[] = [];
  const calendarPayment = isoDate(
    year,
    month,
    Math.min(args.paymentDay, lastDay),
  );
  const calendarCutoff = isoDate(
    year,
    month,
    Math.min(args.cutoffDay, lastDay),
  );

  const monthRule = args.rules?.monthRules?.find(
    (item) => item.month === month,
  );
  let payment = calendarPayment;
  let cutoff = calendarCutoff;
  if (monthRule) {
    payment = isoDate(year, month, Math.min(monthRule.payment_day, lastDay));
    cutoff = isoDate(year, month, Math.min(monthRule.cutoff_day, lastDay));
    const detail = `${MONTH_NAMES[month - 1]} rule${monthRule.note ? `: ${monthRule.note}` : ''}`;
    if (payment !== calendarPayment)
      adjustments.push({
        field: 'PAYMENT',
        reason: 'MONTH_RULE',
        from: calendarPayment,
        to: payment,
        detail,
      });
    if (cutoff !== calendarCutoff)
      adjustments.push({
        field: 'CUTOFF',
        reason: 'MONTH_RULE',
        from: calendarCutoff,
        to: cutoff,
        detail,
      });
  }

  const shift = (field: 'PAYMENT' | 'CUTOFF', date: string) => {
    const reason = nonWorkingReason(date, lookup);
    if (!reason) return date;
    const moved = shiftToWorkingDay(
      date,
      rule,
      periodStart,
      lookup,
      field === 'CUTOFF' ? periodEnd : undefined,
    );
    if (moved !== date)
      adjustments.push({
        field,
        reason: 'NON_WORKING_DAY',
        from: date,
        to: moved,
        detail: `${describeDate(date)} is ${reason === 'Saturday' || reason === 'Sunday' ? 'a weekend' : reason}`,
      });
    return moved;
  };
  payment = shift('PAYMENT', payment);
  cutoff = shift('CUTOFF', cutoff);

  if (cutoff > payment) {
    const moved = shiftToWorkingDay(
      payment,
      'PREVIOUS_WORKING_DAY',
      periodStart,
      lookup,
    );
    adjustments.push({
      field: 'CUTOFF',
      reason: 'BEFORE_PAYMENT',
      from: cutoff,
      to: moved,
      detail: 'Cut-off kept on or before the payment date',
    });
    cutoff = moved;
  }
  return {
    paymentDate: payment,
    cutoffDate: cutoff,
    dateAdjustments: adjustments,
  };
}

/**
 * Generates one period per calendar month between startDate and endDate.
 * Payment and cut-off days beyond a month's length fall on its last day;
 * month rules and the non-working-day rule then apply (see scheduleMonthDates).
 */
export function generateMonthlyPeriods(
  args: {
    startDate: string;
    endDate: string;
    paymentDay: number;
    cutoffDay: number;
  } & PayrollDateRules,
): GeneratedPayrollPeriod[] {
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
      ...scheduleMonthDates({
        year,
        month,
        paymentDay: args.paymentDay,
        cutoffDay: args.cutoffDay,
        rules: args,
      }),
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

export function schedulePayCycleDates(args: {
  startDate: string;
  endDate: string;
  paymentDay: number;
  cutoffDay: number;
  rules: PayrollDateRules;
}) {
  const rule = args.rules.nonWorkingDayRule ?? 'NO_ADJUSTMENT';
  const adjustments: PayrollDateAdjustment[] = [];
  const shift = (
    field: 'PAYMENT' | 'CUTOFF',
    nominal: string,
    latest: string,
  ) => {
    const bounded = nominal <= latest ? nominal : latest;
    const date = shiftToWorkingDay(
      bounded,
      rule,
      args.startDate,
      args.rules.isNonWorkingDay,
      latest,
    );
    if (date !== nominal) {
      const reason = nominal !== bounded ? 'BEFORE_PAYMENT' : 'NON_WORKING_DAY';
      adjustments.push({
        field,
        reason,
        from: nominal,
        to: date,
        detail:
          reason === 'BEFORE_PAYMENT'
            ? 'Cut-off kept on or before payment'
            : 'Moved to a working day',
      });
    }
    return date;
  };
  const paymentDate = shift(
    'PAYMENT',
    addDays(args.startDate, args.paymentDay - 1),
    args.endDate,
  );
  const cutoffDate = shift(
    'CUTOFF',
    addDays(args.startDate, args.cutoffDay - 1),
    paymentDate,
  );
  return { paymentDate, cutoffDate, dateAdjustments: adjustments };
}

export function generateFixedDayPeriods(
  args: {
    startDate: string;
    endDate: string;
    paymentDay: number;
    cutoffDay: number;
    days: 7 | 14;
  } & PayrollDateRules,
): GeneratedPayrollPeriod[] {
  const count =
    (Date.parse(args.endDate) - Date.parse(args.startDate) + 86_400_000) /
    (args.days * 86_400_000);
  if (
    !Number.isInteger(count) ||
    count < 1 ||
    count > (args.days === 7 ? 104 : 52)
  )
    throw new Error(
      `Choose a range of complete ${args.days}-day pay periods, up to two years.`,
    );
  if (
    args.cutoffDay < 1 ||
    args.paymentDay > args.days ||
    args.cutoffDay > args.paymentDay
  )
    throw new Error(
      `Set cutoff and payment to days 1 through ${args.days}, in that order.`,
    );
  return Array.from({ length: count }, (_, index) => {
    const startDate = addDays(args.startDate, index * args.days);
    const endDate = addDays(startDate, args.days - 1);
    return {
      sequence: index + 1,
      code: startDate,
      name: `${startDate} – ${endDate}`,
      startDate,
      endDate,
      ...schedulePayCycleDates({
        startDate,
        endDate,
        paymentDay: args.paymentDay,
        cutoffDay: args.cutoffDay,
        rules: args,
      }),
    };
  });
}

/** Problems with a calendar's month rules (unique months, cut-off ≤ payment). */
export function monthRuleProblems(
  rules: PayrollMonthRule[] | null | undefined,
) {
  const problems: string[] = [];
  const seen = new Set<number>();
  for (const rule of rules ?? []) {
    const name = MONTH_NAMES[rule.month - 1] ?? `Month ${rule.month}`;
    if (!Number.isInteger(rule.month) || rule.month < 1 || rule.month > 12)
      problems.push(`Month ${rule.month} is not a month from 1 to 12.`);
    else if (seen.has(rule.month))
      problems.push(`${name} has more than one rule.`);
    seen.add(rule.month);
    if (rule.cutoff_day > rule.payment_day)
      problems.push(
        `${name}: the cut-off day must be on or before the payment day.`,
      );
  }
  return problems;
}
