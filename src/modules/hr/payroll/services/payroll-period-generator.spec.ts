import {
  generateFixedDayPeriods,
  generateMonthlyPeriods,
  monthlyCalendarProblems,
  monthRuleProblems,
  scheduleMonthDates,
} from './payroll-period-generator';

describe('fixed-day planning calendars', () => {
  it('generates weekly and fortnightly cycles across a month boundary', () => {
    const input = {
      startDate: '2028-01-28',
      endDate: '2028-02-10',
      cutoffDay: 6,
      paymentDay: 7,
      nonWorkingDayRule: 'NO_ADJUSTMENT' as const,
    };
    expect(generateFixedDayPeriods({ ...input, days: 7 })).toMatchObject([
      {
        code: '2028-01-28',
        startDate: '2028-01-28',
        endDate: '2028-02-03',
        cutoffDate: '2028-02-02',
        paymentDate: '2028-02-03',
      },
      { code: '2028-02-04', startDate: '2028-02-04', endDate: '2028-02-10' },
    ]);
    expect(
      generateFixedDayPeriods({
        ...input,
        days: 14,
        cutoffDay: 11,
        paymentDay: 14,
      }),
    ).toMatchObject([
      { code: '2028-01-28', endDate: '2028-02-10', paymentDate: '2028-02-10' },
    ]);
    expect(() =>
      generateFixedDayPeriods({ ...input, days: 7, endDate: '2028-02-11' }),
    ).toThrow('complete 7-day pay periods');
  });
});

describe('generateMonthlyPeriods', () => {
  it('generates twelve monthly periods for a calendar year', () => {
    const periods = generateMonthlyPeriods({
      startDate: '2027-01-01',
      endDate: '2027-12-31',
      paymentDay: 25,
      cutoffDay: 20,
    });
    expect(periods).toHaveLength(12);
    expect(periods[0]).toEqual({
      sequence: 1,
      code: '2027-01',
      name: 'January 2027',
      startDate: '2027-01-01',
      endDate: '2027-01-31',
      cutoffDate: '2027-01-20',
      paymentDate: '2027-01-25',
      dateAdjustments: [],
    });
    expect(periods[1].endDate).toBe('2027-02-28');
    expect(periods[3]).toMatchObject({
      name: 'April 2027',
      endDate: '2027-04-30',
    });
    expect(periods[11]).toMatchObject({
      sequence: 12,
      code: '2027-12',
      endDate: '2027-12-31',
    });
  });

  it('handles leap years and clamps days past the month end', () => {
    const periods = generateMonthlyPeriods({
      startDate: '2028-02-01',
      endDate: '2028-02-29',
      paymentDay: 31,
      cutoffDay: 30,
    });
    expect(periods).toEqual([
      expect.objectContaining({
        endDate: '2028-02-29',
        paymentDate: '2028-02-29',
        cutoffDate: '2028-02-29',
      }),
    ]);
  });

  it('spans a financial year across calendar years', () => {
    const periods = generateMonthlyPeriods({
      startDate: '2026-07-01',
      endDate: '2027-06-30',
      paymentDay: 25,
      cutoffDay: 20,
    });
    expect(periods.map((item) => item.code)).toEqual([
      '2026-07',
      '2026-08',
      '2026-09',
      '2026-10',
      '2026-11',
      '2026-12',
      '2027-01',
      '2027-02',
      '2027-03',
      '2027-04',
      '2027-05',
      '2027-06',
    ]);
  });

  it('rejects calendars that do not cover whole months', () => {
    expect(monthlyCalendarProblems('2027-01-02', '2027-12-31')).toContain(
      'A monthly calendar must start on the 1st of a month.',
    );
    expect(monthlyCalendarProblems('2027-01-01', '2027-12-30')).toContain(
      'A monthly calendar must end on the last day of a month.',
    );
    expect(monthlyCalendarProblems('2027-02-30', '2027-12-31')).toEqual([
      'Invalid date 2027-02-30.',
    ]);
    expect(() =>
      generateMonthlyPeriods({
        startDate: '2027-01-01',
        endDate: '2029-12-31',
        paymentDay: 25,
        cutoffDay: 20,
      }),
    ).toThrow('at most 24');
  });
});

describe('payroll date rules', () => {
  const holidays: Record<string, string> = {
    '2027-04-26': 'Union Day',
    '2027-12-24': 'Christmas Eve',
    '2027-12-25': 'Christmas Day',
  };
  const lookup = (date: string) => holidays[date] ?? null;
  const year2027 = (rules = {}) =>
    generateMonthlyPeriods({
      startDate: '2027-01-01',
      endDate: '2027-12-31',
      paymentDay: 25,
      cutoffDay: 20,
      nonWorkingDayRule: 'PREVIOUS_WORKING_DAY',
      isNonWorkingDay: lookup,
      ...rules,
    });

  it('moves weekend and holiday dates to the previous working day', () => {
    const periods = year2027();
    const byCode = Object.fromEntries(periods.map((p) => [p.code, p]));
    // Sun 25 Apr -> Fri 23 Apr (Mon 26 is Union Day, so not forward either)
    expect(byCode['2027-04'].paymentDate).toBe('2027-04-23');
    expect(byCode['2027-07'].paymentDate).toBe('2027-07-23');
    expect(byCode['2027-09'].paymentDate).toBe('2027-09-24');
    // Sat 25 Dec (Christmas) -> Fri 24 is Christmas Eve here -> Thu 23
    expect(byCode['2027-12'].paymentDate).toBe('2027-12-23');
    // Sat 20 Feb cut-off -> Fri 19 Feb
    expect(byCode['2027-02'].cutoffDate).toBe('2027-02-19');
    expect(byCode['2027-09'].dateAdjustments).toEqual([
      {
        field: 'PAYMENT',
        reason: 'NON_WORKING_DAY',
        from: '2027-09-25',
        to: '2027-09-24',
        detail: 'Sat 25 Sep 2027 is a weekend',
      },
    ]);
    expect(byCode['2027-01'].dateAdjustments).toEqual([]);
  });

  it('can move to the next working day instead', () => {
    const periods = year2027({ nonWorkingDayRule: 'NEXT_WORKING_DAY' });
    // Sun 25 Apr -> Mon 26 is Union Day -> Tue 27 Apr
    expect(periods[3].paymentDate).toBe('2027-04-27');
  });

  it('applies month rules before the non-working-day rule', () => {
    const periods = year2027({
      monthRules: [
        {
          month: 12,
          payment_day: 20,
          cutoff_day: 15,
          note: 'Before Christmas',
        },
      ],
    });
    const december = periods[11];
    expect(december.paymentDate).toBe('2027-12-20');
    expect(december.cutoffDate).toBe('2027-12-15');
    expect(december.dateAdjustments.map((a) => a.reason)).toEqual([
      'MONTH_RULE',
      'MONTH_RULE',
    ]);
    expect(december.dateAdjustments[0].detail).toBe(
      'December rule: Before Christmas',
    );
  });

  it('moves a month-rule date that lands on a non-working day', () => {
    const dates = scheduleMonthDates({
      year: 2027,
      month: 4,
      paymentDay: 25,
      cutoffDay: 25,
      rules: {
        nonWorkingDayRule: 'NEXT_WORKING_DAY',
        monthRules: [{ month: 4, payment_day: 24, cutoff_day: 24 }],
        isNonWorkingDay: lookup,
      },
    });
    // Sat 24 Apr -> Sun 25 -> Mon 26 (Union Day) -> Tue 27, for both dates
    expect(dates.paymentDate).toBe('2027-04-27');
    expect(dates.cutoffDate).toBe('2027-04-27');
  });

  it('does not move back before the start of the period', () => {
    // 1 May 2027 is a Saturday: previous working day is in April, so move on.
    const dates = scheduleMonthDates({
      year: 2027,
      month: 5,
      paymentDay: 1,
      cutoffDay: 1,
      rules: { nonWorkingDayRule: 'PREVIOUS_WORKING_DAY' },
    });
    expect(dates.paymentDate).toBe('2027-05-03');
    expect(dates.cutoffDate).toBe('2027-05-03');
  });

  it('keeps the cut-off inside the period even when payment moves to the next month', () => {
    const dates = scheduleMonthDates({
      year: 2027,
      month: 1,
      paymentDay: 31,
      cutoffDay: 31,
      rules: { nonWorkingDayRule: 'NEXT_WORKING_DAY' },
    });
    expect(dates).toMatchObject({
      cutoffDate: '2027-01-29',
      paymentDate: '2027-02-01',
    });
  });

  it('leaves dates alone with NO_ADJUSTMENT', () => {
    const periods = year2027({ nonWorkingDayRule: 'NO_ADJUSTMENT' });
    expect(periods[8].paymentDate).toBe('2027-09-25');
    expect(periods.every((p) => p.dateAdjustments.length === 0)).toBe(true);
  });

  it('validates month rules', () => {
    expect(
      monthRuleProblems([
        { month: 12, payment_day: 20, cutoff_day: 22 },
        { month: 12, payment_day: 20, cutoff_day: 15 },
      ]),
    ).toEqual([
      'December: the cut-off day must be on or before the payment day.',
      'December has more than one rule.',
    ]);
  });
});
