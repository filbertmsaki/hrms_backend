import type { EntityManager } from 'typeorm';
import type { EmployeeCompensationVersion } from '../../employee-movements/entities/employee-compensation-version.entity';
import type { PayrollPeriod } from '../entities/payroll-calendar.entities';
import {
  PayrollFrequencyEnum as Frequency,
  PayrollProrationMethodEnum as Proration,
  StatutoryApplicabilityEnum as Applicability,
  StatutoryCalculationBaseEnum as Base,
  StatutoryCalculationMethodEnum as Calculation,
  StatutorySchemeTypeEnum as SchemeType,
} from '../payroll.enums';
import { PayrollMoney as Money } from './payroll-money.util';
import { loadStatutoryPayCycle } from './payroll-statutory-pay-cycle';
import {
  calculatePayrollProration,
  monthlySalaryShare,
} from './payroll-proration';
import {
  calculateStatutoryObligations,
  type StatutoryLine,
  type StatutoryPayCycleRule,
  type StatutorySchemeInput,
  type SubmonthlyFrequency,
} from './statutory-calculator';

const monthToDate = [Frequency.WEEKLY, Frequency.FORTNIGHTLY].map(
  (frequency): StatutoryPayCycleRule => ({
    frequency: frequency as SubmonthlyFrequency,
    method: 'MONTH_TO_DATE',
    baseCeiling: null,
    bands: [],
  }),
);

const examplePension: StatutorySchemeInput = {
  schemeCode: 'SAMPLE_PENSION',
  schemeName: 'Sample pension',
  schemeType: SchemeType.PENSION,
  employeeComponentCode: null,
  employerComponentCode: null,
  versionId: 1,
  versionNumber: 1,
  calculationMethod: Calculation.PERCENTAGE,
  calculationBase: Base.PENSIONABLE,
  employeeRate: '5',
  employerRate: '8',
  baseCeiling: '300000',
  applicability: Applicability.ALL_EMPLOYEES,
  eligibilityRules: null,
  deductBeforePaye: true,
  generatesLiability: true,
  bands: [],
  payCycleRules: monthToDate,
};

const examplePaye: StatutorySchemeInput = {
  ...examplePension,
  schemeCode: 'SAMPLE_PAYE',
  schemeName: 'Sample PAYE',
  schemeType: SchemeType.INCOME_TAX,
  versionId: 2,
  calculationMethod: Calculation.PROGRESSIVE,
  calculationBase: Base.TAXABLE_INCOME,
  employeeRate: null,
  employerRate: null,
  baseCeiling: null,
  deductBeforePaye: false,
  bands: [
    { lowerBound: '0', upperBound: '200000', fixedAmount: '0', rate: '0' },
    { lowerBound: '200000', upperBound: null, fixedAmount: '0', rate: '10' },
  ],
};

function samplePay(
  frequency: SubmonthlyFrequency,
  from: string,
  to: string,
  contributionMonth: string,
  earlier: StatutoryLine[] = [],
  schemes = [examplePension, examplePaye],
) {
  const salary = {
    effectiveFrom: '2027-01-01',
    effectiveTo: null,
    baseSalary: '620000',
  } as EmployeeCompensationVersion;
  const { basicSalary } = calculatePayrollProration(
    { startDate: from, endDate: to },
    { from, to },
    null,
    [salary],
    Proration.CALENDAR_DAYS,
    undefined,
    undefined,
    frequency,
  );
  const statutory = calculateStatutoryObligations(
    schemes,
    {
      gross: basicSalary,
      basic: basicSalary,
      pensionable: basicSalary,
      payeEarnings: basicSalary,
      sdlBase: basicSalary,
      wcfBase: basicSalary,
    },
    {
      memberships: [],
      loanBeneficiary: false,
      payCycle: {
        frequency,
        contributionMonth,
        prior: earlier.filter(
          (line) => line.pay_cycle?.contribution_month === contributionMonth,
        ),
      },
    },
  );
  const pension = statutory.lines.find(
    (line) => line.scheme_type === SchemeType.PENSION,
  );
  const paye = statutory.lines.find(
    (line) => line.scheme_type === SchemeType.INCOME_TAX,
  );
  return {
    statutory,
    amounts: [
      basicSalary,
      pension?.employee_amount,
      pension?.employer_amount,
      paye?.employee_amount,
      Money.add(basicSalary, `-${statutory.total_employee_deductions}`),
    ],
  };
}

describe('weekly and fortnightly live payroll', () => {
  it('honours a reviewed jurisdiction transfer without carrying separate-rate PAYE into ordinary bands', () => {
    const eligibility = {
      gross: '150000',
      basic: '150000',
      pensionable: '150000',
      payeEarnings: '150000',
      sdlBase: '150000',
      wcfBase: '150000',
    };
    const prior = samplePay(
      Frequency.WEEKLY,
      '2027-01-04',
      '2027-01-10',
      '2027-01',
    ).statutory.lines.find(
      ({ scheme_type }) => scheme_type === SchemeType.INCOME_TAX,
    )!;
    const calculate = (method: 'KEEP_SEPARATE' | 'CARRY_FORWARD') =>
      calculateStatutoryObligations([examplePaye], eligibility, {
        memberships: [],
        loanBeneficiary: false,
        payeReliefs: [
          {
            id: 3,
            relief_code: 'TEST',
            amount: '20000',
            maximum_per_payment: '10000',
          },
        ],
        payCycle: {
          frequency: Frequency.WEEKLY,
          contributionMonth: '2027-01',
          payeTransfer: { id: 4, method },
          prior: [
            {
              ...prior,
              scheme_code: 'PREVIOUS_PAYE',
              employee_amount: '2500',
              paye_special: { taxable_base: '10000', withholding: '2500' },
            },
          ],
        },
      });
    expect(calculate('KEEP_SEPARATE').lines[0].employee_amount).toBe('0.00');
    expect(calculate('CARRY_FORWARD').lines[0]).toMatchObject({
      employee_amount: '7300.00',
      paye_reliefs: [
        { relief_code: 'TEST', amount: '10000.00', approved_limit: '10000.00' },
      ],
      pay_cycle: { transfer_review_id: 4, eligible_base: '140000.00' },
    });
    expect(calculate('CARRY_FORWARD').problems).toEqual([]);
  });
  it.each([Frequency.WEEKLY, Frequency.FORTNIGHTLY])(
    'balances %s whole-shilling rounding to the salary contract',
    (frequency) => {
      const ranges =
        frequency === Frequency.WEEKLY
          ? [
              ['01', '07'],
              ['08', '14'],
              ['15', '21'],
              ['22', '28'],
              ['29', '31'],
            ]
          : [
              ['01', '14'],
              ['15', '28'],
              ['29', '31'],
            ];
      const amounts = ranges.map(([start, end]) => {
        const from = `2027-01-${start}`;
        const to = `2027-01-${end}`;
        const salary = {
          effectiveFrom: '2027-01-01',
          effectiveTo: null,
          baseSalary: '620001.03',
        } as EmployeeCompensationVersion;
        return calculatePayrollProration(
          { startDate: from, endDate: to },
          { from, to },
          null,
          [salary],
          Proration.CALENDAR_DAYS,
          undefined,
          undefined,
          frequency,
          { precision: 0, mode: 'HALF_UP' },
        ).basicSalary;
      });
      expect(
        amounts.slice(0, -1).every((amount) => amount.endsWith('.00')),
      ).toBe(true);
      expect(Money.add(...amounts)).toBe('620001.03');
    },
  );

  it('applies the rounding mode to exact cumulative shares before converting to cents', () => {
    expect(
      monthlySalaryShare('15.00', '2027-04-01', '2027-04-01', {
        precision: 0,
        mode: 'HALF_UP',
      }),
    ).toBe('1.00');
    expect(
      monthlySalaryShare('15.00', '2027-04-01', '2027-04-01', {
        precision: 0,
        mode: 'HALF_EVEN',
      }),
    ).toBe('0.00');
    const first = monthlySalaryShare('15.00', '2027-04-01', '2027-04-29', {
      precision: 0,
      mode: 'DOWN',
    });
    const last = monthlySalaryShare('15.00', '2027-04-30', '2027-04-30', {
      precision: 0,
      mode: 'DOWN',
    });
    expect([first, last]).toEqual(['14.00', '1.00']);
  });
  it('pays Asha weekly and only withholds the new month-to-date liability', () => {
    const first = samplePay(
      Frequency.WEEKLY,
      '2027-01-04',
      '2027-01-10',
      '2027-01',
    );
    const second = samplePay(
      Frequency.WEEKLY,
      '2027-01-11',
      '2027-01-17',
      '2027-01',
      first.statutory.lines,
    );
    const third = samplePay(
      Frequency.WEEKLY,
      '2027-01-18',
      '2027-01-24',
      '2027-01',
      [...first.statutory.lines, ...second.statutory.lines],
    );
    expect(first.amounts).toEqual([
      '140000.00',
      '7000.00',
      '11200.00',
      '0.00',
      '133000.00',
    ]);
    expect(second.amounts).toEqual([
      '140000.00',
      '7000.00',
      '11200.00',
      '6600.00',
      '126400.00',
    ]);
    expect(third.amounts).toEqual([
      '140000.00',
      '1000.00',
      '1600.00',
      '13900.00',
      '125100.00',
    ]);
    expect(third.statutory.problems).toEqual([]);
  });

  it('pays Bakari fortnightly across two wage months and resets withholding in February', () => {
    const january = samplePay(
      Frequency.FORTNIGHTLY,
      '2027-01-11',
      '2027-01-24',
      '2027-01',
    );
    const february = samplePay(
      Frequency.FORTNIGHTLY,
      '2027-01-25',
      '2027-02-07',
      '2027-02',
      january.statutory.lines,
    );
    const next = samplePay(
      Frequency.FORTNIGHTLY,
      '2027-02-08',
      '2027-02-21',
      '2027-02',
      february.statutory.lines,
    );
    expect(january.amounts).toEqual([
      '280000.00',
      '14000.00',
      '22400.00',
      '6600.00',
      '259400.00',
    ]);
    expect(february.amounts).toEqual([
      '295000.00',
      '14750.00',
      '23600.00',
      '8025.00',
      '272225.00',
    ]);
    expect(next.amounts).toEqual([
      '310000.00',
      '250.00',
      '400.00',
      '30975.00',
      '278775.00',
    ]);
  });

  it('applies approved per-run bands and ceilings separately on each cycle', () => {
    const schemes = [
      {
        ...examplePension,
        payCycleRules: [
          {
            frequency: Frequency.WEEKLY,
            method: 'PER_PAY_RUN',
            baseCeiling: '120000',
            bands: [],
          },
        ],
      },
      {
        ...examplePaye,
        payCycleRules: [
          {
            frequency: Frequency.WEEKLY,
            method: 'PER_PAY_RUN',
            baseCeiling: null,
            bands: [
              {
                lowerBound: '0',
                upperBound: null,
                fixedAmount: '0',
                rate: '3',
              },
            ],
          },
        ],
      },
    ] satisfies StatutorySchemeInput[];
    const first = samplePay(
      Frequency.WEEKLY,
      '2027-01-04',
      '2027-01-10',
      '2027-01',
      [],
      schemes,
    );
    const second = samplePay(
      Frequency.WEEKLY,
      '2027-01-11',
      '2027-01-17',
      '2027-01',
      first.statutory.lines,
      schemes,
    );
    expect(second.amounts).toEqual([
      '140000.00',
      '6000.00',
      '9600.00',
      '4020.00',
      '129980.00',
    ]);
  });

  it('blocks missing rules and a mid-month change of month-to-date version', () => {
    const first = samplePay(
      Frequency.WEEKLY,
      '2027-01-04',
      '2027-01-10',
      '2027-01',
    );
    const invalid = samplePay(
      Frequency.WEEKLY,
      '2027-01-11',
      '2027-01-17',
      '2027-01',
      first.statutory.lines,
      [
        { ...examplePension, versionId: 4 },
        { ...examplePaye, payCycleRules: [] },
      ],
    );
    expect(invalid.statutory.problems).toEqual([
      expect.stringContaining('changed pay-cycle treatment'),
      expect.stringContaining('needs an approved weekly calculation rule'),
    ]);
  });

  it('preserves contractual cents across adjacent cycles in a leap month', () => {
    const salary = '620000.01';
    expect(
      Money.add(
        monthlySalaryShare(salary, '2028-02-01', '2028-02-06'),
        monthlySalaryShare(salary, '2028-02-07', '2028-02-20'),
        monthlySalaryShare(salary, '2028-02-21', '2028-02-29'),
      ),
    ).toBe(salary);
  });
});

describe('pay-cycle history', () => {
  const period = {
    id: 5,
    companyId: 1,
    startDate: '2027-01-18',
    endDate: '2027-01-24',
    paymentDate: '2027-01-22',
  } as PayrollPeriod;
  const earlierLines = samplePay(
    Frequency.WEEKLY,
    '2027-01-11',
    '2027-01-17',
    '2027-01',
  ).statutory.lines;
  const earlierRow = {
    id: 4,
    start_date: '2027-01-11',
    end_date: '2027-01-17',
    payment_date: '2027-01-15',
    frequency: Frequency.WEEKLY,
    statutory: earlierLines,
    independent_settlement: false,
  };
  const managerWithRows = (...rows: Partial<typeof earlierRow>[]) => ({
    query: jest
      .fn()
      .mockResolvedValue(rows.map((row) => ({ ...earlierRow, ...row }))),
  });

  it('uses the scheduled payment month and excludes the current run', async () => {
    const manager = managerWithRows({});
    await expect(
      loadStatutoryPayCycle(
        manager as unknown as EntityManager,
        period,
        41,
        Frequency.WEEKLY,
      ),
    ).resolves.toEqual({
      frequency: Frequency.WEEKLY,
      contributionMonth: '2027-01',
      prior: earlierLines,
    });
    expect(manager.query).toHaveBeenCalledWith(
      expect.stringContaining("run.status='LOCKED' AND p.id<>$2"),
      [
        1,
        5,
        41,
        '2027-01-01',
        '2027-01-18',
        '2027-01-24',
        Frequency.WEEKLY,
        null,
      ],
    );
  });

  it.each([
    [{ end_date: '2027-01-18' }, /covering these wage dates/],
    [{ frequency: Frequency.FORTNIGHTLY }, /different pay cycle/],
    [{ payment_date: '2027-01-29' }, /later locked pay run/],
    [{ independent_settlement: true }, /independent final settlement/],
  ])('blocks incompatible prior payroll %o', async (row, error) => {
    const manager = managerWithRows(row);
    await expect(
      loadStatutoryPayCycle(
        manager as unknown as EntityManager,
        period,
        41,
        Frequency.WEEKLY,
      ),
    ).rejects.toThrow(error);
  });

  it('uses the reviewed February allocations from a late January run', async () => {
    const reviewed = earlierLines.map((line) => ({
      date: '2027-02-02',
      line: {
        ...line,
        pay_cycle: { ...line.pay_cycle!, contribution_month: '2027-02' },
      },
    }));
    const manager = {
      query: jest.fn().mockResolvedValue([{ ...earlierRow, reviewed }]),
    };
    const february = {
      ...period,
      startDate: '2027-02-04',
      endDate: '2027-02-10',
      paymentDate: '2027-02-09',
    };
    await expect(
      loadStatutoryPayCycle(
        manager as unknown as EntityManager,
        february,
        41,
        Frequency.WEEKLY,
      ),
    ).resolves.toMatchObject({
      contributionMonth: '2027-02',
      prior: reviewed.map(({ line }) => line),
    });
    await expect(
      loadStatutoryPayCycle(
        manager as unknown as EntityManager,
        period,
        41,
        Frequency.WEEKLY,
      ),
    ).resolves.toMatchObject({ prior: [] });
  });

  it('holds the next calculation while a late payment is awaiting Finance review', async () => {
    const manager = {
      query: jest
        .fn()
        .mockResolvedValue([
          { ...earlierRow, late_payment: true, reviewed: null },
        ]),
    };
    await expect(
      loadStatutoryPayCycle(
        manager as unknown as EntityManager,
        period,
        41,
        Frequency.WEEKLY,
      ),
    ).rejects.toThrow(/Complete the payment month review/);
  });

  it('uses reconciled employer and employee amounts from an affected later run', async () => {
    const manager = {
      query: jest.fn().mockResolvedValue([
        {
          ...earlierRow,
          corrected: {
            SAMPLE_PENSION: { employee: '6500.00', employer: '10400.00' },
          },
        },
      ]),
    };
    const history = await loadStatutoryPayCycle(
      manager as unknown as EntityManager,
      period,
      41,
      Frequency.WEEKLY,
    );
    expect(history?.prior).toEqual([
      expect.objectContaining({
        scheme_code: 'SAMPLE_PENSION',
        employee_amount: '6500.00',
        employer_amount: '10400.00',
      }),
      expect.objectContaining({
        scheme_code: 'SAMPLE_PAYE',
        pay_cycle: expect.objectContaining({ eligible_base: '133500.00' }),
      }),
    ]);
  });
});
