import {
  StatutoryApplicabilityEnum,
  StatutoryCalculationBaseEnum,
  StatutoryCalculationMethodEnum,
  StatutorySchemeTypeEnum,
} from '../payroll.enums';
import {
  calculateStatutoryObligations,
  progressiveTax,
  StatutorySchemeInput,
  taxBandProblems,
} from './statutory-calculator';

const PAYE_BANDS = [
  { lowerBound: '0', upperBound: '270000', fixedAmount: '0', rate: '0' },
  { lowerBound: '270000', upperBound: '520000', fixedAmount: '0', rate: '8' },
  {
    lowerBound: '520000',
    upperBound: '760000',
    fixedAmount: '20000',
    rate: '20',
  },
  {
    lowerBound: '760000',
    upperBound: '1000000',
    fixedAmount: '68000',
    rate: '25',
  },
  {
    lowerBound: '1000000',
    upperBound: null,
    fixedAmount: '128000',
    rate: '30',
  },
];

const scheme = (
  overrides: Partial<StatutorySchemeInput>,
): StatutorySchemeInput => ({
  schemeCode: 'X',
  schemeName: 'X',
  schemeType: StatutorySchemeTypeEnum.PENSION,
  employeeComponentCode: null,
  employerComponentCode: null,
  versionId: 1,
  versionNumber: 1,
  calculationMethod: StatutoryCalculationMethodEnum.PERCENTAGE,
  calculationBase: StatutoryCalculationBaseEnum.GROSS,
  employeeRate: null,
  employerRate: null,
  baseCeiling: null,
  applicability: StatutoryApplicabilityEnum.ALL_EMPLOYEES,
  eligibilityRules: null,
  deductBeforePaye: false,
  generatesLiability: true,
  bands: [],
  ...overrides,
});

const TZ_SCHEMES = [
  scheme({
    schemeCode: 'PAYE',
    schemeType: StatutorySchemeTypeEnum.INCOME_TAX,
    calculationMethod: StatutoryCalculationMethodEnum.PROGRESSIVE,
    calculationBase: StatutoryCalculationBaseEnum.TAXABLE_INCOME,
    bands: PAYE_BANDS,
  }),
  scheme({
    schemeCode: 'NSSF',
    calculationBase: StatutoryCalculationBaseEnum.PENSIONABLE,
    employeeRate: '10',
    employerRate: '10',
    applicability: StatutoryApplicabilityEnum.ENROLLED_MEMBERS,
    deductBeforePaye: true,
  }),
  scheme({
    schemeCode: 'HESLB',
    schemeType: StatutorySchemeTypeEnum.STUDENT_LOAN,
    calculationBase: StatutoryCalculationBaseEnum.BASIC,
    employeeRate: '15',
    applicability: StatutoryApplicabilityEnum.LOAN_BENEFICIARIES,
  }),
  scheme({
    schemeCode: 'SDL',
    schemeType: StatutorySchemeTypeEnum.EMPLOYER_LEVY,
    calculationBase: StatutoryCalculationBaseEnum.SDL_BASE,
    employerRate: '3.5',
    applicability: StatutoryApplicabilityEnum.EMPLOYER,
    eligibilityRules: { minimum_employer_headcount: 10 },
  }),
  scheme({
    schemeCode: 'WCF',
    schemeType: StatutorySchemeTypeEnum.WORKERS_COMPENSATION,
    calculationBase: StatutoryCalculationBaseEnum.WCF_BASE,
    employerRate: '0.5',
    applicability: StatutoryApplicabilityEnum.EMPLOYER,
  }),
];

describe('progressiveTax', () => {
  it.each([
    ['0', '0.00'],
    ['270000', '0.00'],
    ['270001', '0.08'],
    ['520000', '20000.00'],
    ['760000', '68000.00'],
    ['1000000', '128000.00'],
    ['2000000', '428000.00'],
  ])('taxes %s as %s', (income, tax) => {
    expect(progressiveTax(income, PAYE_BANDS)).toBe(tax);
  });
});

describe('taxBandProblems', () => {
  it('accepts the Mainland PAYE table', () => {
    expect(taxBandProblems(PAYE_BANDS)).toEqual({ errors: [], warnings: [] });
  });

  it('rejects gaps, a closed last band and a non-zero start', () => {
    const { errors } = taxBandProblems([
      { lowerBound: '1', upperBound: '100', fixedAmount: '0', rate: '0' },
      { lowerBound: '200', upperBound: '300', fixedAmount: '0', rate: '5' },
    ]);
    expect(errors).toEqual([
      'The first tax band must start at 0.',
      'The last tax band must have no upper limit.',
      'Band 2 must start where band 1 ends (100).',
    ]);
  });

  it('warns when a fixed amount does not match the previous band', () => {
    const bands = PAYE_BANDS.map((band, index) =>
      index === 2 ? { ...band, fixedAmount: '25000' } : band,
    );
    expect(taxBandProblems(bands).warnings).toEqual([
      'Band 3: fixed amount 25000 differs from the tax due at 520000 (20000.00).',
      // Band 4 is checked against the (wrong) band 3 it follows.
      'Band 4: fixed amount 68000 differs from the tax due at 760000 (73000.00).',
    ]);
  });
});

describe('calculateStatutoryObligations', () => {
  const earnings = {
    gross: '2300000.00',
    basic: '1800000.00',
    payeEarnings: '2300000.00',
    pensionable: '2300000.00',
    sdlBase: '2300000.00',
    wcfBase: '2300000.00',
  };

  it('deducts NSSF before PAYE and adds employer levies', () => {
    const result = calculateStatutoryObligations(TZ_SCHEMES, earnings, {
      memberships: ['NSSF'],
      loanBeneficiary: true,
      employerHeadcount: 50,
    });
    const byCode = Object.fromEntries(
      result.lines.map((line) => [line.scheme_code, line]),
    );
    expect(byCode.NSSF).toMatchObject({
      employee_amount: '230000.00',
      employer_amount: '230000.00',
    });
    expect(result.taxable_income).toBe('2070000.00');
    // 128,000 + 30% × 1,070,000
    expect(byCode.PAYE.employee_amount).toBe('449000.00');
    expect(byCode.HESLB.employee_amount).toBe('270000.00');
    expect(byCode.SDL.employer_amount).toBe('80500.00');
    expect(byCode.WCF.employer_amount).toBe('11500.00');
    expect(result.total_employee_deductions).toBe('949000.00');
    expect(result.total_employer_contributions).toBe('322000.00');
    expect(result.skipped).toEqual([]);
  });

  it('skips schemes the employee or employer does not qualify for', () => {
    const result = calculateStatutoryObligations(TZ_SCHEMES, earnings, {
      memberships: [],
      loanBeneficiary: false,
      employerHeadcount: 5,
    });
    expect(result.skipped.map((item) => item.scheme_code)).toEqual([
      'NSSF',
      'HESLB',
      'SDL',
    ]);
    expect(result.taxable_income).toBe('2300000.00');
  });

  it('caps the base at the configured ceiling', () => {
    const result = calculateStatutoryObligations(
      [
        scheme({
          schemeCode: 'CAP',
          employeeRate: '10',
          baseCeiling: '1000000',
        }),
      ],
      earnings,
      { memberships: [], loanBeneficiary: false },
    );
    expect(result.lines[0]).toMatchObject({
      base_amount: '1000000.00',
      employee_amount: '100000.00',
    });
  });
});
