import type { EmployeeCompensationVersion } from '../../employee-movements/entities/employee-compensation-version.entity';
import { EmploymentTypeEnum } from '../../employees/enums/employment-type.enum';
import type { SalaryComponent } from '../entities/salary-component.entity';
import type { PayrollRunResult } from '../entities/payroll-run.entity';
import {
  PayrollFrequencyEnum,
  PayrollProrationMethodEnum as Method,
  SalaryComponentBaseEnum as Base,
  SalaryComponentCalculationEnum as Calculation,
  SalaryComponentCategoryEnum as Category,
  StructureLineApplicabilityEnum,
} from '../payroll.enums';
import {
  calculatePayrollProration,
  periodPayableDates,
} from './payroll-proration';
import { correctedBasicEntitlement } from './payroll-arrears.service';
import {
  buildSalaryBreakdown,
  type StructureLineWithComponent,
} from './salary-breakdown';

const november = { startDate: '2026-11-01', endDate: '2026-11-30' };
const salary = (
  effectiveFrom: string,
  baseSalary = '1500000',
  effectiveTo: string | null = null,
) =>
  ({ effectiveFrom, effectiveTo, baseSalary }) as EmployeeCompensationVersion;

describe('payroll proration', () => {
  it('replays a partial historical salary change across the original working dates and salary versions', () => {
    const from = '2026-05-04';
    const to = '2026-05-08';
    const original = calculatePayrollProration(
      { startDate: from, endDate: to },
      { from, to },
      null,
      [salary(from, '1000', '2026-05-05'), salary('2026-05-06', '2000')],
      Method.WORKING_DAYS,
      (day) => (day === '2026-05-06' ? 'Company holiday' : null),
    );
    const run = {
      currency: 'TZS',
      basicSalary: original.basicSalary,
      proration: original.snapshot,
      compensationVersionIds: [1, 2],
    } as PayrollRunResult;
    const change = {
      currency: 'TZS',
      baseSalary: '3000',
      effectiveFrom: '2026-05-05',
      effectiveTo: '2026-05-07',
    };
    expect(original.basicSalary).toBe('1500.00');
    expect(correctedBasicEntitlement(run, change)).toEqual({
      corrected: '2250.00',
      split: true,
    });
    expect(
      correctedBasicEntitlement(
        {
          ...run,
          proration: { ...original.snapshot, historicalBasis: undefined },
        },
        change,
      ),
    ).toBeNull();
  });

  it.each([
    [
      PayrollFrequencyEnum.MONTHLY,
      '2026-06-01',
      '2026-06-30',
      '4500.00',
      '450.00',
      '150.00',
    ],
    [
      PayrollFrequencyEnum.WEEKLY,
      '2026-06-13',
      '2026-06-19',
      '1100.00',
      '110.00',
      '30.00',
    ],
  ])(
    'splits recurring structure amounts on a %s calendar',
    (frequency, from, to, basic, allowance, conditional) => {
      const period = calculatePayrollProration(
        { startDate: from, endDate: to },
        { from, to },
        null,
        [salary(from, '3000', '2026-06-15'), salary('2026-06-16', '6000')],
        Method.CALENDAR_DAYS,
        undefined,
        undefined,
        frequency,
      );
      const window = (start: string, end: string) => ({
        from: start,
        to: end,
        days: period.count(start, end),
        totalDays: period.componentDivisor(period.snapshot.eligibleDays),
      });
      const line = (
        code: string,
        calculationMethod: Calculation,
        payableDates: ReturnType<typeof window>,
        amount: string | null,
        extra: Partial<StructureLineWithComponent> = {},
      ): StructureLineWithComponent => ({
        component: {
          code,
          name: code,
          category: Category.EARNING,
          includeInGross: true,
          includeInPaye: true,
          showOnPayslip: true,
          calculationConfig:
            code === 'FORMULA' ? { formula: '[FIXED] * 2' } : null,
        } as SalaryComponent,
        calculationMethod,
        payableDates,
        amount,
        percentage: '10',
        calculationBase: Base.BASIC,
        displayOrder: 1,
        structureWindow: true,
        applicability: StructureLineApplicabilityEnum.ALWAYS,
        ...extra,
      });
      const lines = [
        window(from, '2026-06-15'),
        window('2026-06-16', to),
      ].flatMap((dates, index) => [
        line('BASIC', Calculation.EMPLOYEE_SPECIFIC, dates, null),
        line('FIXED', Calculation.FIXED_AMOUNT, dates, '300', {
          periodOverride: index ? { amount: '600' } : null,
        }),
        line('PCT', Calculation.PERCENTAGE, dates, null),
        line('FORMULA', Calculation.FORMULA, dates, null),
        line('CONDITIONAL', Calculation.FIXED_AMOUNT, dates, '300', {
          applicability: StructureLineApplicabilityEnum.IF_APPLICABLE,
          applicableEmploymentType: index
            ? EmploymentTypeEnum.CONTRACT
            : EmploymentTypeEnum.FULL_TIME,
        }),
      ]);
      const result = buildSalaryBreakdown({
        lines,
        baseSalary: period.basicSalary,
        periodCalculation: period,
        overrides: null,
        statutorySchemes: [],
        statutoryContext: {
          memberships: [],
          loanBeneficiary: false,
          employmentType: 'full_time',
        },
      });
      const total = (code: string) =>
        result.earnings
          .filter(({ component_code }) => component_code === code)
          .reduce((sum, { amount }) => sum + Number(amount), 0)
          .toFixed(2);
      expect(total('BASIC')).toBe(basic);
      expect(total('FIXED')).toBe(allowance);
      expect(total('PCT')).toBe(allowance);
      expect(total('FORMULA')).toBe((2 * Number(allowance)).toFixed(2));
      expect(total('CONDITIONAL')).toBe(conditional);
    },
  );
  it('uses transferred working dates when a roster differs from the calendar', () => {
    const period = { startDate: '2026-11-06', endDate: '2026-11-08' };
    const result = calculatePayrollProration(
      period,
      { from: period.startDate, to: period.endDate },
      null,
      [salary(period.startDate)],
      Method.WORKING_DAYS,
      undefined,
      (date) => date !== period.startDate,
    );
    expect(result.snapshot).toMatchObject({
      periodDays: 3,
      divisor: 2,
      eligibleDays: 2,
    });
  });
  it.each([
    ['2026-02', '28', 25, '1339285.71'],
    ['2028-02', '29', 26, '1344827.59'],
    ['2026-11', '30', 27, '1350000.00'],
    ['2026-12', '31', 28, '1354838.71'],
  ])(
    'counts inclusive calendar days in %s',
    (month, lastDay, eligibleDays, basicSalary) => {
      const period = {
        startDate: `${month}-01`,
        endDate: `${month}-${lastDay}`,
      };
      const hireDate = `${month}-04`;
      const window = periodPayableDates(period, hireDate, hireDate, null, null);
      const result = calculatePayrollProration(
        period,
        window,
        hireDate,
        [salary(hireDate)],
        Method.CALENDAR_DAYS,
      );
      expect(result.basicSalary).toBe(basicSalary);
      expect(result.snapshot).toMatchObject({
        periodDays: Number(lastDay),
        eligibleDays,
        monthlyBasicSalary: '1500000.00',
      });
    },
  );

  it('starts on the latest of the hire, enrollment, and salary effective dates', () => {
    const hireDate = '2026-11-04';
    const window = periodPayableDates(
      november,
      hireDate,
      '2026-11-02',
      '2026-11-28',
      null,
    );
    const result = calculatePayrollProration(
      november,
      window,
      hireDate,
      [salary('2026-11-08')],
      Method.CALENDAR_DAYS,
    );
    expect(result.snapshot).toMatchObject({
      hireDate,
      payableFrom: '2026-11-08',
      payableTo: '2026-11-28',
      eligibleDays: 21,
      percentage: '70.00',
    });
    expect(result.basicSalary).toBe('1050000.00');
  });

  it('excludes weekends and company holidays under the working-days policy', () => {
    const hireDate = '2026-11-04';
    const window = periodPayableDates(november, hireDate, hireDate, null, null);
    const result = calculatePayrollProration(
      november,
      window,
      hireDate,
      [salary(hireDate)],
      Method.WORKING_DAYS,
      (date) => (date === '2026-11-05' ? 'Company holiday' : null),
    );
    expect(result.snapshot).toMatchObject({
      periodDays: 30,
      divisor: 20,
      eligibleDays: 18,
      percentage: '90.00',
    });
    expect(result.basicSalary).toBe('1350000.00');
  });

  it('uses a fixed divisor for partial periods and pays a complete short month in full', () => {
    const february = { startDate: '2028-02-01', endDate: '2028-02-29' };
    const hireDate = '2028-02-04';
    const partial = periodPayableDates(
      february,
      hireDate,
      hireDate,
      null,
      null,
    );
    const result = calculatePayrollProration(
      february,
      partial,
      hireDate,
      [salary(hireDate)],
      Method.FIXED_30_DAYS,
    );
    expect(result.snapshot).toMatchObject({
      divisor: 30,
      eligibleDays: 26,
      percentage: '86.67',
    });
    expect(result.basicSalary).toBe('1300000.00');
    const full = periodPayableDates(
      february,
      null,
      february.startDate,
      null,
      null,
    );
    expect(
      calculatePayrollProration(
        february,
        full,
        null,
        [salary(february.startDate)],
        Method.FIXED_30_DAYS,
      ).basicSalary,
    ).toBe('1500000.00');
  });

  it('weights approved salary changes and preserves the review control for a gap', () => {
    const window = periodPayableDates(november, null, '2026-11-04', null, null);
    const versions = [
      salary('2026-11-04', '1500000', '2026-11-15'),
      salary('2026-11-16', '1800000'),
    ];
    expect(
      calculatePayrollProration(
        november,
        window,
        null,
        versions,
        Method.CALENDAR_DAYS,
      ).basicSalary,
    ).toBe('1500000.00');
    expect(() =>
      calculatePayrollProration(
        november,
        window,
        null,
        [versions[0], salary('2026-11-17')],
        Method.CALENDAR_DAYS,
      ),
    ).toThrow('gap or overlap');
  });

  it('calculates monthly components once on eligible pay and preserves configured fixed amounts', () => {
    const hireDate = '2026-11-04';
    const window = periodPayableDates(november, hireDate, hireDate, null, null);
    const period = calculatePayrollProration(
      november,
      window,
      hireDate,
      [salary(hireDate)],
      Method.CALENDAR_DAYS,
    );
    const line = (
      code: string,
      category: Category,
      method: Calculation,
      amount: string,
      prorate: boolean,
      calculationBase = Base.BASIC,
    ): StructureLineWithComponent => ({
      component: {
        code,
        name: code,
        category,
        prorate,
        calculationBase,
        displayOrder: 1,
        includeInGross: category === Category.EARNING && code !== 'BENEFIT',
        includeInPaye: category === Category.EARNING,
        showOnPayslip: true,
      } as SalaryComponent,
      calculationMethod: method,
      amount: method === Calculation.FIXED_AMOUNT ? amount : null,
      percentage: method === Calculation.PERCENTAGE ? amount : null,
      calculationBase,
      applicability: StructureLineApplicabilityEnum.ALWAYS,
      displayOrder: 1,
    });
    const result = buildSalaryBreakdown({
      baseSalary: period.basicSalary,
      periodCalculation: period,
      overrides: null,
      statutorySchemes: [],
      statutoryContext: { memberships: [], loanBeneficiary: false },
      lines: [
        line(
          'BASIC',
          Category.EARNING,
          Calculation.EMPLOYEE_SPECIFIC,
          '0',
          true,
        ),
        line(
          'TRANSPORT',
          Category.EARNING,
          Calculation.FIXED_AMOUNT,
          '100000',
          true,
        ),
        line(
          'BENEFIT',
          Category.EARNING,
          Calculation.FIXED_AMOUNT,
          '10000',
          true,
        ),
        line('HOUSING', Category.EARNING, Calculation.PERCENTAGE, '10', true),
        line(
          'FULL_ALLOWANCE',
          Category.EARNING,
          Calculation.PERCENTAGE,
          '4',
          false,
        ),
        line(
          'FIXED',
          Category.DEDUCTION,
          Calculation.FIXED_AMOUNT,
          '5000',
          false,
        ),
        line(
          'RECURRING',
          Category.DEDUCTION,
          Calculation.FIXED_AMOUNT,
          '10000',
          true,
        ),
        line(
          'GROSS_BASED',
          Category.DEDUCTION,
          Calculation.PERCENTAGE,
          '10',
          true,
          Base.GROSS,
        ),
      ],
    });
    const amounts = Object.fromEntries(
      [...result.earnings, ...result.deductions].map((row) => [
        row.component_code,
        row.amount,
      ]),
    );
    expect(amounts).toEqual({
      BASIC: '1350000.00',
      TRANSPORT: '90000.00',
      BENEFIT: '9000.00',
      HOUSING: '135000.00',
      FULL_ALLOWANCE: '60000.00',
      FIXED: '5000.00',
      RECURRING: '9000.00',
      GROSS_BASED: '163500.00',
    });
    expect(result.gross_pay).toBe('1635000.00');
    expect(result.net_pay).toBe('1457500.00');
  });
});
