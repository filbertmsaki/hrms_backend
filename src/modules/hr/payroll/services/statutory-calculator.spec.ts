import {
  StatutoryApplicabilityEnum,
  StatutoryCalculationBaseEnum,
  StatutoryCalculationMethodEnum,
  StatutorySchemeTypeEnum,
} from '../payroll.enums';
import { EmployeeStatutoryMembership } from '../entities/employee-payroll-enrollment.entities';
import { employeeStatutoryReadiness } from './employee-statutory-readiness';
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

it('records an employer exemption without calculating the contribution', () => {
  const exempt = scheme({
    schemeCode: 'SDL_ZNZ',
    schemeType: StatutorySchemeTypeEnum.EMPLOYER_LEVY,
    applicability: StatutoryApplicabilityEnum.EMPLOYER,
    employerRate: '0',
    generatesLiability: false,
    eligibilityRules: { employer_exemption_reference: 'VERIFIED-EXEMPTION' },
  });
  const result = calculateStatutoryObligations(
    [exempt],
    {
      gross: '100000',
      basic: '100000',
      payeEarnings: '100000',
      pensionable: '100000',
      sdlBase: '100000',
      wcfBase: '100000',
    },
    { memberships: [], loanBeneficiary: false },
  );
  expect(result.lines).toEqual([]);
  expect(result.skipped).toEqual([
    {
      scheme_code: 'SDL_ZNZ',
      reason: 'Employer exemption: VERIFIED-EXEMPTION',
    },
  ]);
});

it('keeps a historical health membership when an employer-wide exemption applies', () => {
  const membership = Object.assign(new EmployeeStatutoryMembership(), {
    schemeCode: 'ZHSF',
  });
  const health = scheme({
    schemeCode: 'ZHSF',
    schemeType: StatutorySchemeTypeEnum.HEALTH_INSURANCE,
    eligibilityRules: { employer_exemption_reference: 'VERIFIED-EXEMPTION' },
  });
  const context = { memberships: ['ZHSF'], loanBeneficiary: false };
  expect(
    employeeStatutoryReadiness([health], [membership], context).healthReady,
  ).toBe(true);
  expect(
    employeeStatutoryReadiness(
      [{ ...health, eligibilityRules: null }],
      [membership],
      context,
    ).healthReady,
  ).toBe(false);
});

it('caps the HESLB deduction against the verified balance, including clearance', () => {
  const earnings = {
    gross: '150000',
    basic: '100000',
    payeEarnings: '150000',
    pensionable: '100000',
    sdlBase: '150000',
    wcfBase: '150000',
  };
  for (const remaining of ['2000.00', '0.00']) {
    const result = calculateStatutoryObligations([TZ_SCHEMES[2]], earnings, {
      memberships: ['HESLB'],
      loanBeneficiary: true,
      studentLoanLimits: { HESLB: { id: 10, remaining } },
    });
    expect(result.total_employee_deductions).toBe(remaining);
    expect(result.lines[0]).toMatchObject({
      scheme_code: 'HESLB',
      loan_statement_id: 10,
      employee_amount: remaining,
      employer_amount: '0.00',
    });
  }
});

it('calculates health insurance on the configured contractual salary base', () => {
  const zhsf = scheme({
    schemeCode: 'ZHSF',
    schemeType: StatutorySchemeTypeEnum.HEALTH_INSURANCE,
    calculationBase: StatutoryCalculationBaseEnum.CONSOLIDATED_SALARY,
    employeeRate: '3.5',
    employerRate: '3.5',
  });
  const result = calculateStatutoryObligations(
    [zhsf],
    {
      gross: '150000',
      basic: '100000',
      payeEarnings: '150000',
      pensionable: '100000',
      sdlBase: '150000',
      wcfBase: '150000',
      consolidatedSalary: '120000',
    },
    { memberships: ['ZHSF'], loanBeneficiary: false },
  );
  expect(result.lines[0]).toMatchObject({
    base_amount: '120000',
    employee_amount: '4200.00',
    employer_amount: '4200.00',
  });
});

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

it('applies independently authorized pre-tax amounts only to the PAYE base', () => {
  const earnings = {
    gross: '520000',
    basic: '520000',
    payeEarnings: '520000',
    pensionable: '520000',
    sdlBase: '520000',
    wcfBase: '520000',
  };
  const paye = TZ_SCHEMES.find((scheme) => scheme.schemeCode === 'PAYE')!;
  const wcf = TZ_SCHEMES.find((scheme) => scheme.schemeCode === 'WCF')!;
  const context = { memberships: [], loanBeneficiary: false };
  const normal = calculateStatutoryObligations([paye, wcf], earnings, context);
  const adjusted = calculateStatutoryObligations([paye, wcf], earnings, {
    ...context,
    authorizedPreTaxDeductions: '10000.00',
  });
  expect(normal.taxable_income).toBe('520000.00');
  expect(adjusted.taxable_income).toBe('510000.00');
  expect(adjusted.total_employee_deductions).toBe('19200.00');
  expect(adjusted.total_employer_contributions).toBe(
    normal.total_employer_contributions,
  );
});

describe('employment tax category eligibility', () => {
  const earnings = {
    gross: '2000000',
    basic: '2000000',
    payeEarnings: '2000000',
    pensionable: '2000000',
    sdlBase: '2000000',
    wcfBase: '2000000',
  };

  it('uses only the rule approved for secondary employment', () => {
    const primary = TZ_SCHEMES[0];
    const secondary = scheme({
      ...primary,
      schemeCode: 'OTHER_PAYE',
      eligibilityRules: { employment_tax_categories: ['SECONDARY_EMPLOYMENT'] },
      bands: [
        { lowerBound: '0', upperBound: null, fixedAmount: '0', rate: '25' },
      ],
    });
    const result = calculateStatutoryObligations(
      [primary, secondary],
      earnings,
      {
        memberships: [],
        loanBeneficiary: false,
        taxResidencyCode: 'RESIDENT',
        employmentTaxCategory: 'SECONDARY_EMPLOYMENT',
      },
    );
    expect(result.problems).toEqual([]);
    expect(result.lines).toEqual([
      expect.objectContaining({
        scheme_code: 'OTHER_PAYE',
        employee_amount: '500000.00',
      }),
    ]);
  });

  it('reports overlapping approved PAYE rates instead of adding both deductions', () => {
    const result = calculateStatutoryObligations(
      [TZ_SCHEMES[0], { ...TZ_SCHEMES[0], schemeCode: 'AMBIGUOUS' }],
      earnings,
      {
        memberships: [],
        loanBeneficiary: false,
        employmentTaxCategory: 'PRIMARY_EMPLOYMENT',
      },
    );
    expect(result.problems).toEqual([
      expect.stringContaining('mutually exclusive'),
    ]);
    expect(result.lines).toEqual([]);
  });

  it.each([
    ['RESIDENT', 'PRIMARY_EMPLOYMENT', 'ZNZ_RESIDENT'],
    ['NON_RESIDENT', 'PRIMARY_EMPLOYMENT', 'ZNZ_NON_RESIDENT'],
    ['RESIDENT', 'SECONDARY_EMPLOYMENT', 'ZNZ_SECONDARY'],
    ['NON_RESIDENT', 'SECONDARY_EMPLOYMENT', 'ZNZ_SECONDARY'],
  ])(
    'selects a single rule for %s and %s',
    (taxResidencyCode, employmentTaxCategory, expected) => {
      const paye = TZ_SCHEMES[0];
      const result = calculateStatutoryObligations(
        [
          scheme({
            ...paye,
            schemeCode: 'ZNZ_RESIDENT',
            eligibilityRules: { tax_residency_codes: ['RESIDENT'] },
          }),
          scheme({
            ...paye,
            schemeCode: 'ZNZ_NON_RESIDENT',
            eligibilityRules: { tax_residency_codes: ['NON_RESIDENT'] },
          }),
          scheme({
            ...paye,
            schemeCode: 'ZNZ_SECONDARY',
            eligibilityRules: {
              employment_tax_categories: ['SECONDARY_EMPLOYMENT'],
            },
          }),
        ],
        earnings,
        {
          memberships: [],
          loanBeneficiary: false,
          requirePayeCoverage: true,
          taxResidencyCode,
          employmentTaxCategory,
        },
      );
      expect(result.problems).toEqual([]);
      expect(result.lines.map(({ scheme_code }) => scheme_code)).toEqual([
        expected,
      ]);
    },
  );

  it('blocks calculation when no approved rule covers the employee or the classification is incomplete', () => {
    const context = {
      memberships: [],
      loanBeneficiary: false,
      requirePayeCoverage: true,
    };
    const missingRule = calculateStatutoryObligations(
      [TZ_SCHEMES[0]],
      earnings,
      {
        ...context,
        taxResidencyCode: 'NON_RESIDENT',
        employmentTaxCategory: 'SECONDARY_EMPLOYMENT',
      },
    );
    expect(missingRule.problems).toEqual([
      expect.stringContaining('No approved PAYE rule'),
    ]);
    expect(missingRule.lines).toEqual([]);

    const missingDetails = calculateStatutoryObligations(
      [TZ_SCHEMES[0]],
      earnings,
      {
        ...context,
        taxResidencyCode: 'RESIDENT',
        employmentTaxCategory: null,
      },
    );
    expect(missingDetails.problems).toEqual([
      expect.stringContaining(
        'Effective tax residency and employment tax category',
      ),
    ]);
    expect(missingDetails.lines).toEqual([]);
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

  it('requires the rounded accumulated amount when checking PAYE approval', () => {
    const bands = [
      { lowerBound: '0', upperBound: '100.25', fixedAmount: '0', rate: '2' },
      {
        lowerBound: '100.25',
        upperBound: null,
        fixedAmount: '2.00',
        rate: '5',
      },
    ];
    expect(
      taxBandProblems(bands, { requireMatchingFixedAmounts: true }),
    ).toEqual({
      errors: [
        'Band 2 expects accumulated tax of 2.01 from band 1. Entered amount is 2.00.',
      ],
      warnings: [],
    });
    expect(
      taxBandProblems([bands[0], { ...bands[1], fixedAmount: '2.01' }], {
        requireMatchingFixedAmounts: true,
      }),
    ).toEqual({
      errors: [],
      warnings: [],
    });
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
