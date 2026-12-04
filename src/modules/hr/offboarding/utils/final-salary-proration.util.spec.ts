import { prorateFinalSalaryByCalendarDays } from './final-salary-proration.util';

describe('prorateFinalSalaryByCalendarDays', () => {
  it('pays the days worked in the exit month', () => {
    expect(
      prorateFinalSalaryByCalendarDays({
        lastWorkingDate: '2026-09-15',
        hireDate: '2020-01-01',
        compensationEffectiveFrom: '2024-01-01',
      }),
    ).toEqual({
      period_start: '2026-09-01',
      period_end: '2026-09-30',
      numerator: 15,
      denominator: 30,
    });
  });

  it('pays the full month when leaving on its last day', () => {
    expect(
      prorateFinalSalaryByCalendarDays({ lastWorkingDate: '2028-02-29' }),
    ).toMatchObject({ numerator: 29, denominator: 29 });
  });

  it('starts from a hire or compensation date inside the exit month', () => {
    expect(
      prorateFinalSalaryByCalendarDays({
        lastWorkingDate: '2026-10-20',
        hireDate: '2026-10-11',
        compensationEffectiveFrom: '2026-10-05',
      }),
    ).toMatchObject({ numerator: 10, denominator: 31 });
  });

  it('pays nothing when the start falls after the last working date', () => {
    expect(
      prorateFinalSalaryByCalendarDays({
        lastWorkingDate: '2026-10-03',
        compensationEffectiveFrom: '2026-10-10',
      }),
    ).toMatchObject({ numerator: 0, denominator: 31 });
  });
});
