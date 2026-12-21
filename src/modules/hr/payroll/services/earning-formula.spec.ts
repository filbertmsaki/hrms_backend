import Decimal from 'decimal.js';
import { earningFormulaOrder, parseEarningFormula } from './earning-formula';
import { employeePayslipLines } from './published-payslip.service';
import { quantifyMonthlyBenefit } from '../benefit-valuation';
import { nightOvertimeMinutes } from '../night-overtime';
import { SalaryComponent } from '../entities/salary-component.entity';
import {
  SalaryComponentCalculationEnum as Method,
  SalaryComponentCategoryEnum,
  StatutoryApplicabilityEnum,
  StatutoryCalculationBaseEnum,
  StatutoryCalculationMethodEnum,
  StatutorySchemeTypeEnum,
  StructureLineApplicabilityEnum,
} from '../payroll.enums';
import { buildSalaryBreakdown } from './salary-breakdown';
import { calculatePayrollProration } from './payroll-proration';
import { PayrollProrationMethodEnum } from '../payroll.enums';
import type { EmployeeCompensationVersion } from '../../employee-movements/entities/employee-compensation-version.entity';
import { quantifyStaffFinanceBenefit } from './staff-finance-benefit';
import type { StatutorySchemeInput } from './statutory-calculator';

describe('Earning rules', () => {
  it('deducts the employee payment from employer-cost and market-value benefits and floors the result at zero', () => {
    expect(
      quantifyMonthlyBenefit(
        'EMPLOYER_COST',
        { monthly_employer_cost: '875.50', employee_payment: '100.25' },
        '0',
      ),
    ).toBe('775.25');
    expect(
      quantifyMonthlyBenefit(
        'MARKET_VALUE',
        { monthly_market_value: '50', employee_payment: '70' },
        '0',
      ),
    ).toBe('0.00');
    expect(() =>
      quantifyMonthlyBenefit(
        'MARKET_VALUE',
        { monthly_employer_cost: '875.50', employee_payment: '0' },
        '0',
      ),
    ).toThrow();
  });
  it('applies the eligible PAYE version to bonuses, arrears and final settlement earnings without changing pensionable pay', () => {
    const earning = (code: string, includeInPaye = true) =>
      Object.assign(new SalaryComponent(), {
        code,
        name: code,
        category: SalaryComponentCategoryEnum.EARNING,
        includeInGross: true,
        includeInPaye,
        includeInPension: true,
        displayOrder: 1,
      });
    const paye: StatutorySchemeInput = {
      schemeCode: 'PAYE',
      schemeName: 'Income tax',
      schemeType: StatutorySchemeTypeEnum.INCOME_TAX,
      employeeComponentCode: 'PAYE',
      employerComponentCode: null,
      versionId: 1,
      versionNumber: 1,
      calculationMethod: StatutoryCalculationMethodEnum.PROGRESSIVE,
      calculationBase: StatutoryCalculationBaseEnum.TAXABLE_INCOME,
      employeeRate: null,
      employerRate: null,
      baseCeiling: null,
      applicability: StatutoryApplicabilityEnum.ALL_EMPLOYEES,
      eligibilityRules: { tax_residency_codes: ['RESIDENT'] },
      deductBeforePaye: false,
      generatesLiability: true,
      bands: [
        { lowerBound: '0', upperBound: null, fixedAmount: '0', rate: '10' },
      ],
      payeEarningTreatments: [
        {
          source: 'BONUS',
          componentCode: 'PERFORMANCE_BONUS',
          taxablePercent: '50',
          authorityReference: 'Example approval',
        },
        {
          source: 'ARREARS',
          componentCode: null,
          taxablePercent: '100',
          authorityReference: 'Example approval',
        },
        {
          source: 'FINAL_SETTLEMENT',
          componentCode: null,
          taxablePercent: '0',
          authorityReference: 'Example approval',
        },
        {
          source: 'FINAL_SETTLEMENT',
          componentCode: 'SEVERANCE',
          taxablePercent: '25',
          authorityReference: 'Example approval',
        },
      ],
    };
    const otherPaye: StatutorySchemeInput = {
      ...paye,
      schemeCode: 'OTHER_PAYE',
      versionId: 2,
      eligibilityRules: { tax_residency_codes: ['NON_RESIDENT'] },
      payeEarningTreatments: [],
    };
    const pension: StatutorySchemeInput = {
      ...paye,
      schemeCode: 'PENSION',
      schemeType: StatutorySchemeTypeEnum.PENSION,
      employeeComponentCode: 'PENSION',
      calculationMethod: StatutoryCalculationMethodEnum.PERCENTAGE,
      calculationBase: StatutoryCalculationBaseEnum.PENSIONABLE,
      eligibilityRules: null,
      bands: [],
      employeeRate: '10',
      payeEarningTreatments: [],
    };
    const input: Parameters<typeof buildSalaryBreakdown>[0] = {
      lines: [
        {
          component: earning('BASIC'),
          calculationMethod: Method.EMPLOYEE_SPECIFIC,
          amount: null,
          percentage: null,
          calculationBase: null,
          displayOrder: 1,
          applicability: StructureLineApplicabilityEnum.ALWAYS,
        },
      ],
      baseSalary: '1000',
      overrides: null,
      statutorySchemes: [paye, otherPaye, pension],
      statutoryContext: {
        memberships: [],
        loanBeneficiary: false,
        taxResidencyCode: 'RESIDENT',
        employmentTaxCategory: 'PRIMARY_EMPLOYMENT',
      },
      periodComponents: [
        { component: earning('PERFORMANCE_BONUS'), amount: '200' },
        {
          component: earning('BACK_PAY', false),
          amount: '300',
          payeSource: 'ARREARS',
        },
        {
          component: earning('SEVERANCE'),
          amount: '400',
          payeSource: 'FINAL_SETTLEMENT',
        },
        {
          component: earning('GRATUITY'),
          amount: '200',
          payeSource: 'FINAL_SETTLEMENT',
        },
      ],
    };
    expect(buildSalaryBreakdown(input)).toMatchObject({
      gross_pay: '2100.00',
      taxable_income: '1500.00',
      statutory_problems: [],
      statutory_lines: expect.arrayContaining([
        expect.objectContaining({
          scheme_code: 'PAYE',
          version_id: 1,
          employee_amount: '150.00',
        }),
        expect.objectContaining({
          scheme_code: 'PENSION',
          base_amount: '2100.00',
          employee_amount: '210.00',
        }),
      ]),
    });
    expect(
      buildSalaryBreakdown({
        ...input,
        statutoryContext: {
          ...input.statutoryContext,
          taxResidencyCode: 'NON_RESIDENT',
        },
      }),
    ).toMatchObject({
      gross_pay: '2100.00',
      taxable_income: '1800.00',
      statutory_problems: [],
    });
  });

  it('accrues each approved formula across its share of the period', () => {
    const period = calculatePayrollProration(
      { startDate: '2026-06-01', endDate: '2026-06-30' },
      { from: '2026-06-01', to: '2026-06-30' },
      null,
      [
        {
          effectiveFrom: '2026-06-01',
          effectiveTo: null,
          baseSalary: '1000000',
        } as EmployeeCompensationVersion,
      ],
      PayrollProrationMethodEnum.CALENDAR_DAYS,
    );
    const basic = {
      calculationMethod: Method.EMPLOYEE_SPECIFIC,
      component: Object.assign(new SalaryComponent(), {
        code: 'BASIC',
        name: 'Basic salary',
        category: SalaryComponentCategoryEnum.EARNING,
        includeInGross: true,
      }),
      amount: null,
      percentage: null,
      calculationBase: null,
      displayOrder: 1,
      applicability: StructureLineApplicabilityEnum.ALWAYS,
    };
    const formula = (id: number, rate: string, from: string, to: string) => ({
      ...basic,
      calculationMethod: Method.FORMULA,
      earningRuleWindow: true as const,
      payableDates: { from, to, days: 15, totalDays: 30 },
      component: Object.assign(new SalaryComponent(), {
        code: 'INCENTIVE',
        name: 'Incentive',
        category: SalaryComponentCategoryEnum.EARNING,
        includeInGross: true,
        earningRuleId: id,
        calculationConfig: { formula: `[BASIC] * ${rate}` },
      }),
    });
    const result = buildSalaryBreakdown({
      lines: [
        basic,
        formula(1, '0.05', '2026-06-01', '2026-06-15'),
        formula(2, '0.1', '2026-06-16', '2026-06-30'),
      ],
      baseSalary: period.basicSalary,
      periodCalculation: period,
      overrides: null,
      statutorySchemes: [],
      statutoryContext: { memberships: [], loanBeneficiary: false },
    });
    expect(result.gross_pay).toBe('1075000.00');
    expect(
      result.earnings.filter(
        ({ component_code }) => component_code === 'INCENTIVE',
      ),
    ).toEqual([
      expect.objectContaining({ earning_rule_id: 1, amount: '25000.00' }),
      expect.objectContaining({ earning_rule_id: 2, amount: '50000.00' }),
    ]);
  });

  it('values a linked Staff Finance loan from daily principal and interest actually paid', () => {
    const draw = {
      account: 7,
      term: 18,
      date: '2026-02-01',
      principal: '365000',
      interestPaid: '0',
    };
    const repayment = {
      ...draw,
      date: '2026-03-01',
      principal: '-182500',
      interestPaid: '5',
    };
    expect(
      quantifyStaffFinanceBenefit(
        [draw, repayment],
        '2026-03-01',
        '2026-03-02',
        '100000',
        new Decimal(10),
      ),
    ).toBe('95.00');
    expect(
      quantifyStaffFinanceBenefit(
        [{ ...draw, term: 6, principal: '250000' }],
        '2026-03-01',
        '2026-03-02',
        '100000',
        new Decimal(10),
      ),
    ).toBe('0.00');
    expect(
      quantifyStaffFinanceBenefit(
        [draw, repayment].map((entry) => ({ ...entry, term: 6 })),
        '2026-03-01',
        '2026-03-02',
        '100000',
        new Decimal(10),
      ),
    ).toBe('95.00');
  });

  it('uses a verified annual income basis in an approved housing assignment', () => {
    expect(
      quantifyMonthlyBenefit(
        'HOUSING',
        {
          market_rent: '420000',
          verified_annual_income_excluding_housing: '28200000',
          deductible_cost: '390000',
          employee_rent: '65000',
        },
        '0',
      ),
    ).toBe('325000.00');
  });
  it('uses evidence to resolve overlapping night and overtime minutes', () => {
    expect(nightOvertimeMinutes(480, 480, 60)).toBe(60);
    expect(nightOvertimeMinutes(480, 120, 60)).toBeNull();
    expect(nightOvertimeMinutes(480, 120, 60, 45)).toBe(45);
    expect(nightOvertimeMinutes(480, 440, 60, 15)).toBeNull();
    expect(nightOvertimeMinutes(480, 120, 60, 61)).toBeNull();
  });

  it('values vehicle capacity bands and verified age at the statutory annual amount', () => {
    expect(
      quantifyMonthlyBenefit(
        'VEHICLE',
        { engine_cc: '1000', older_vehicle_band: '0' },
        '0',
      ),
    ).toBe('20833.33');
    expect(
      quantifyMonthlyBenefit(
        'VEHICLE',
        { engine_cc: '1001', older_vehicle_band: '1' },
        '0',
      ),
    ).toBe('20833.33');
    expect(
      quantifyMonthlyBenefit(
        'VEHICLE',
        { engine_cc: '3000', older_vehicle_band: '0' },
        '0',
      ),
    ).toBe('83333.33');
    expect(
      quantifyMonthlyBenefit(
        'VEHICLE',
        { engine_cc: '3001', older_vehicle_band: '1' },
        '0',
      ),
    ).toBe('62500.00');
    expect(() =>
      quantifyMonthlyBenefit(
        'VEHICLE',
        { engine_cc: '3001.1', older_vehicle_band: '1' },
        '0',
      ),
    ).toThrow();
  });
  it('evaluates bracketed codes with decimal arithmetic and valuation caps', () => {
    const formula = parseEarningFormula(
      'MIN([HOUSE-RENT], MAX([BASIC] * 0.15, 300)) - 10',
    );
    expect([...formula.dependencies]).toEqual(['HOUSE-RENT', 'BASIC']);
    expect(
      formula
        .calculate((code) => new Decimal(code === 'BASIC' ? 2600 : 380))
        .toFixed(2),
    ).toBe('370.00');
  });

  it('follows formula dependencies and rejects cycles or missing earnings', () => {
    expect([
      ...earningFormulaOrder(
        new Map([
          ['INCENTIVE', '[ADJUSTED-BASE] / 10'],
          ['ADJUSTED-BASE', '[BASIC] + 20'],
        ]),
        new Set(['INCENTIVE', 'ADJUSTED-BASE', 'BASIC']),
      ).keys(),
    ]).toEqual(['ADJUSTED-BASE', 'INCENTIVE']);
    expect(() => earningFormulaOrder(new Map([['BONUS', '[BONUS]']]))).toThrow(
      'Circular',
    );
    expect(() =>
      earningFormulaOrder(
        new Map([['BONUS', '[UNKNOWN]']]),
        new Set(['BONUS']),
      ),
    ).toThrow('unavailable');
    expect(() => parseEarningFormula('MAX([BASIC], 20')).toThrow(
      'earning formula',
    );
  });

  it('summarizes hidden earnings without exposing codes or changing totals', () => {
    const individual = [
      {
        category: 'BASIC',
        code: 'BASIC',
        label: 'Basic salary',
        amount: '1000.00',
      },
      { category: 'PAYE', code: 'PAYE', label: 'Income tax', amount: '200.00' },
    ] as const;
    expect(
      employeePayslipLines([
        ...individual,
        {
          category: 'ALLOWANCE',
          code: 'PRIVATE',
          label: 'Private allowance',
          amount: '22.50',
          hiddenOnPayslip: true,
        },
        {
          category: 'BONUS',
          code: 'BONUS',
          label: 'Private bonus',
          amount: '54.21',
          hiddenOnPayslip: true,
        },
      ]),
    ).toEqual([
      ...individual,
      {
        category: 'OTHER_EARNING',
        code: '__OTHER_EARNINGS',
        label: 'Other earnings',
        amount: '76.71',
      },
    ]);
  });

  it('values housing with the rental cap and the employee rent deduction', () => {
    expect(
      quantifyMonthlyBenefit(
        'HOUSING',
        {
          market_rent: '450000',
          income_excluding_housing: '3000000',
          deductible_cost: '500000',
          employee_rent: '100000',
        },
        '2000000',
      ),
    ).toBe('350000.00');
  });

  it('calculates formulas after period inputs and includes a non-cash formula in taxable earnings only', () => {
    const line = (
      code: string,
      method: Method,
      formula?: string,
      cash = true,
      category = SalaryComponentCategoryEnum.EARNING,
    ) => ({
      component: Object.assign(new SalaryComponent(), {
        code,
        name: code,
        category,
        calculationMethod: method,
        displayOrder: 10,
        showOnPayslip: true,
        includeInGross: cash,
        includeInPaye: true,
        calculationConfig: formula ? { formula } : null,
      }),
      calculationMethod: method,
      amount: null,
      percentage: null,
      calculationBase: null,
      displayOrder: 10,
      applicability: StructureLineApplicabilityEnum.ALWAYS,
    });
    const bonus = line('BONUS', Method.VARIABLE);
    const result = buildSalaryBreakdown({
      lines: [
        line('BENEFIT', Method.FORMULA, '[INCENTIVE] + 5', false),
        bonus,
        line('BASIC', Method.EMPLOYEE_SPECIFIC),
        line('INCENTIVE', Method.FORMULA, '([BASIC] + [BONUS]) * 0.1'),
        line(
          'EMPLOYER_MATCH',
          Method.FORMULA,
          '[MEMBER_DUE] * 2',
          false,
          SalaryComponentCategoryEnum.EMPLOYER_CONTRIBUTION,
        ),
        line(
          'MEMBER_DUE',
          Method.FORMULA,
          '[INCENTIVE] * 0.1',
          false,
          SalaryComponentCategoryEnum.DEDUCTION,
        ),
      ],
      baseSalary: '1000',
      overrides: null,
      statutorySchemes: [],
      statutoryContext: { memberships: [], loanBeneficiary: false },
      periodComponents: [{ component: bonus.component, amount: '100' }],
    });
    expect(result.gross_pay).toBe('1210.00');
    expect(result.taxable_income).toBe('1325.00');
    expect(result.deductions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          component_code: 'MEMBER_DUE',
          amount: '11.00',
        }),
      ]),
    );
    expect(result.employer_contributions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          component_code: 'EMPLOYER_MATCH',
          amount: '22.00',
        }),
      ]),
    );
    expect(result.earnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          component_code: 'INCENTIVE',
          amount: '110.00',
        }),
        expect.objectContaining({
          component_code: 'BENEFIT',
          amount: '115.00',
          non_cash: true,
        }),
      ]),
    );
  });

  it('uses the annual vehicle amount and the aggregate loan exemption inputs', () => {
    expect(
      quantifyMonthlyBenefit(
        'VEHICLE',
        { annual_schedule_value: '1500000' },
        '2000000',
      ),
    ).toBe('125000.00');
    const loan = {
      loan_term_months: '11',
      peak_aggregate_outstanding: '6000000',
      statutory_interest: '60000',
      interest_paid: '25000',
    };
    expect(quantifyMonthlyBenefit('CONCESSIONAL_LOAN', loan, '2000000')).toBe(
      '0.00',
    );
    expect(
      quantifyMonthlyBenefit(
        'CONCESSIONAL_LOAN',
        { ...loan, loan_term_months: '12' },
        '2000000',
      ),
    ).toBe('35000.00');
  });
});
