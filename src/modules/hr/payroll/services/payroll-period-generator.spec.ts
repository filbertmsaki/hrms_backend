import {
  generateMonthlyPeriods,
  monthlyCalendarProblems,
} from './payroll-period-generator';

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
