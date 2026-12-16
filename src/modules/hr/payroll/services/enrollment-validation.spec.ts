import type { SalaryComponent } from '../entities/salary-component.entity';
import {
  NegativeNetSalaryPolicyEnum,
  SalaryComponentCalculationEnum,
  SalaryComponentCategoryEnum,
  StatutoryApplicabilityEnum,
  StatutoryCalculationBaseEnum,
  StatutoryCalculationMethodEnum,
  StatutorySchemeTypeEnum,
  StructureLineApplicabilityEnum,
} from '../payroll.enums';
import {
  EnrollmentSchemeInput,
  EnrollmentValidationInput,
  failedErrors,
  toValidationSummary,
  validateEnrollment,
} from './enrollment-validation';
import type { StructureLineWithComponent } from './salary-breakdown';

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
  overrides: Partial<EnrollmentSchemeInput>,
): EnrollmentSchemeInput => ({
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
  membershipNumberRequired: false,
  ...overrides,
});

const SCHEMES: EnrollmentSchemeInput[] = [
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
    eligibilityRules: { sector: 'PRIVATE' },
    deductBeforePaye: true,
    membershipNumberRequired: true,
  }),
  scheme({
    schemeCode: 'PSSSF',
    calculationBase: StatutoryCalculationBaseEnum.PENSIONABLE,
    employeeRate: '5',
    employerRate: '15',
    eligibilityRules: { sector: 'PUBLIC' },
    deductBeforePaye: true,
    membershipNumberRequired: true,
  }),
  scheme({
    schemeCode: 'HESLB',
    schemeType: StatutorySchemeTypeEnum.STUDENT_LOAN,
    calculationBase: StatutoryCalculationBaseEnum.BASIC,
    employeeRate: '15',
    applicability: StatutoryApplicabilityEnum.LOAN_BENEFICIARIES,
    membershipNumberRequired: true,
  }),
];

let order = 0;
const line = (
  component: Partial<SalaryComponent>,
  values: Partial<StructureLineWithComponent> = {},
): StructureLineWithComponent => {
  order += 1;
  return {
    calculationMethod:
      component.calculationMethod ?? SalaryComponentCalculationEnum.STATUTORY,
    calculationBase: null,
    amount: null,
    percentage: null,
    applicability: StructureLineApplicabilityEnum.ALWAYS,
    displayOrder: order,
    ...values,
    component: {
      code: 'C',
      name: 'Component',
      category: SalaryComponentCategoryEnum.DEDUCTION,
      calculationMethod: SalaryComponentCalculationEnum.STATUTORY,
      calculationBase: null,
      defaultAmount: null,
      defaultPercentage: null,
      statutorySchemeCode: null,
      includeInGross: false,
      includeInPaye: false,
      includeInPension: false,
      includeInSdl: false,
      includeInWcf: false,
      showOnPayslip: true,
      displayOrder: order,
      ...component,
    } as SalaryComponent,
  };
};

const STRUCTURE_LINES = [
  line({
    code: 'BASIC',
    name: 'Basic Salary',
    category: SalaryComponentCategoryEnum.EARNING,
    calculationMethod: SalaryComponentCalculationEnum.EMPLOYEE_SPECIFIC,
    includeInGross: true,
    includeInPaye: true,
    includeInPension: true,
    includeInSdl: true,
    includeInWcf: true,
  }),
  ...['PAYE', 'NSSF', 'PSSSF', 'HESLB'].map((code) =>
    line({ code: `${code}_EE`, name: code, statutorySchemeCode: code }),
  ),
];

const base = (): EnrollmentValidationInput => ({
  enrollmentId: 7,
  effectiveFrom: '2027-01-01',
  checkedAt: '2027-01-02T08:00:00.000Z',
  setup: { complete: true, incompleteSteps: [] },
  employee: {
    id: 11,
    employeeNumber: 'EMP-011',
    employmentStatus: 'active',
    hireDate: '2026-06-01',
    employmentType: 'full_time',
  },
  hasVerifiedTaxId: true,
  calendar: {
    id: 1,
    name: 'Monthly 2027',
    status: 'ACTIVE',
    periods: [
      { startDate: '2027-01-01', endDate: '2027-01-31' },
      { startDate: '2027-02-01', endDate: '2027-02-28' },
    ],
  },
  profile: {
    payrollNumber: 'EMP-011',
    payrollNumberDuplicated: false,
    taxResidencyCode: 'RESIDENT',
    payrollHold: false,
    payrollHoldReason: null,
  },
  compensation: {
    id: 5,
    status: 'ACTIVE',
    effectiveFrom: '2026-06-01',
    effectiveTo: null,
    baseSalary: '1000000.00',
    currency: 'TZS',
    overrides: null,
  },
  structureCode: 'STAFF',
  structure: {
    code: 'STAFF',
    versionNumber: 2,
    status: 'ACTIVE',
    minimumBasic: '500000.00',
    lines: STRUCTURE_LINES,
  },
  gradeCode: 'G3',
  grade: {
    code: 'G3',
    minimumAmount: '800000.00',
    maximumAmount: '1500000.00',
  },
  paymentMethod: 'BANK_TRANSFER',
  bankAccountId: 3,
  bankAccount: { id: 3, employeeId: 11 },
  statutorySchemes: SCHEMES,
  memberships: [
    {
      schemeCode: 'NSSF',
      membershipNumber: 'NSSF-1',
      effectiveFrom: '2026-06-01',
      effectiveTo: null,
    },
  ],
  employerSector: 'PRIVATE',
  employerHeadcount: 25,
  negativeNetSalaryPolicy: NegativeNetSalaryPolicyEnum.BLOCK_PAYROLL,
});

const run = (change: (input: EnrollmentValidationInput) => void = () => {}) => {
  const input = base();
  change(input);
  return validateEnrollment(input);
};

const check = (result: ReturnType<typeof validateEnrollment>, code: string) => {
  const found = result.checks.find((item) => item.code === code);
  if (!found) throw new Error(`missing check ${code}`);
  return found;
};

describe('validateEnrollment', () => {
  it('passes every check for a complete enrollment and previews one month', () => {
    const result = run();
    expect(result.checks.map((item) => item.code)).toEqual([
      'SETUP_COMPLETE',
      'EMPLOYEE_STATUS',
      'EFFECTIVE_DATE',
      'PAYROLL_NUMBER',
      'TIN',
      'APPROVED_SALARY',
      'STRUCTURE_ACTIVE',
      'MINIMUM_BASIC',
      'GRADE_BAND',
      'BANK_ACCOUNT',
      'STATUTORY_MEMBERSHIP',
      'NET_PAY',
      'PAYROLL_HOLD',
    ]);
    expect(result.checks.filter((item) => !item.passed)).toEqual([]);
    expect(result).toMatchObject({
      enrollmentId: 7,
      checkedAt: '2027-01-02T08:00:00.000Z',
      ready: true,
      errorCount: 0,
      warningCount: 0,
    });
    // NSSF 10% = 100,000 before PAYE; PAYE on 900,000 = 68,000 + 25% × 140,000.
    expect(result.preview).toMatchObject({
      grossPay: '1000000.00',
      taxableIncome: '900000.00',
      totalDeductions: '203000.00',
      netPay: '797000.00',
      employerCost: '1100000.00',
    });
    expect(result.preview?.statutory).toEqual([
      {
        schemeCode: 'NSSF',
        employeeAmount: '100000.00',
        employerAmount: '100000.00',
      },
      {
        schemeCode: 'PAYE',
        employeeAmount: '103000.00',
        employerAmount: '0.00',
      },
    ]);
    expect(result.preview?.lines).toContainEqual({
      code: 'BASIC',
      name: 'Basic Salary',
      category: 'EARNING',
      amount: '1000000.00',
    });
    expect(failedErrors(result)).toEqual([]);
    expect(toValidationSummary(result)).not.toHaveProperty('preview');
  });

  it('blocks payroll readiness when the employee has no approved PAYE coverage', () => {
    const result = run((input) => {
      input.requirePayeCoverage = true;
      input.profile!.employmentTaxCategory = 'SECONDARY_EMPLOYMENT';
    });
    expect(result.ready).toBe(false);
    expect(check(result, 'STATUTORY_PAY_CYCLE')).toMatchObject({
      passed: false,
      severity: 'ERROR',
      message: expect.stringContaining('No approved PAYE rule'),
    });
    expect(
      result.preview?.statutory.map((item) => item.schemeCode),
    ).not.toContain('PAYE');
  });

  it('includes authorized deductions and premiums before checking net pay', () => {
    const result = run((input) => {
      input.additionalLines = [
        {
          code: 'STAFF_LOAN',
          name: 'Staff Loan',
          category: 'DEDUCTION',
          amount: '800000.00',
        },
        {
          code: 'MEDICAL',
          name: 'Medical Insurance',
          category: 'EMPLOYER_CONTRIBUTION',
          amount: '25000.00',
        },
      ];
    });
    expect(result.preview).toMatchObject({
      taxableIncome: '900000.00',
      totalDeductions: '1003000.00',
      netPay: '-3000.00',
      employerCost: '1125000.00',
    });
    expect(check(result, 'NET_PAY').passed).toBe(false);
    expect(result.ready).toBe(false);
  });

  it('SETUP_COMPLETE fails and points at the first incomplete step', () => {
    const result = run((input) => {
      input.setup = {
        complete: false,
        incompleteSteps: [
          { key: 'statutory', title: 'Statutory configuration' },
          { key: 'policies', title: 'Payroll policies' },
        ],
      };
    });
    const item = check(result, 'SETUP_COMPLETE');
    expect(item).toMatchObject({
      passed: false,
      severity: 'ERROR',
      fixHref: '/dashboard/payroll/setup?step=statutory',
    });
    expect(item.message).toContain('Payroll policies');
    expect(result.ready).toBe(false);
  });

  it('EMPLOYEE_STATUS warns for onboarding and blocks exited employees', () => {
    const onboarding = run((input) => {
      input.employee.employmentStatus = 'onboarding';
    });
    expect(check(onboarding, 'EMPLOYEE_STATUS')).toMatchObject({
      passed: false,
      severity: 'WARNING',
    });
    expect(onboarding.ready).toBe(true);
    expect(onboarding.warningCount).toBe(1);

    for (const status of ['terminated', 'exited']) {
      const result = run((input) => {
        input.employee.employmentStatus = status;
      });
      expect(check(result, 'EMPLOYEE_STATUS')).toMatchObject({
        passed: false,
        severity: 'ERROR',
      });
      expect(result.ready).toBe(false);
    }
  });

  it('allows earned payroll for a finalized leaver only through the exit date', () => {
    const validate = (effectiveFrom: string, earnedPayrollWindow: boolean) =>
      run((input) => {
        input.employee.employmentStatus = 'retired';
        input.employee.exitDate = '2027-01-15';
        input.effectiveFrom = effectiveFrom;
        input.earnedPayrollWindow = earnedPayrollWindow;
      });

    expect(check(validate('2027-01-15', true), 'EMPLOYEE_STATUS').passed).toBe(
      true,
    );
    expect(check(validate('2027-01-16', true), 'EMPLOYEE_STATUS').passed).toBe(
      false,
    );
    expect(check(validate('2027-01-15', false), 'EMPLOYEE_STATUS').passed).toBe(
      false,
    );
  });

  it('EFFECTIVE_DATE fails before the hire date, outside the periods or on an inactive calendar', () => {
    expect(
      check(
        run((input) => {
          input.employee.hireDate = '2027-01-15';
        }),
        'EFFECTIVE_DATE',
      ),
    ).toMatchObject({
      passed: false,
      fixHref: '/dashboard/payroll/enrollment/7',
    });
    expect(
      check(
        run((input) => {
          input.effectiveFrom = '2027-03-01';
        }),
        'EFFECTIVE_DATE',
      ).passed,
    ).toBe(false);
    expect(
      check(
        run((input) => {
          input.calendar!.status = 'DRAFT';
        }),
        'EFFECTIVE_DATE',
      ),
    ).toMatchObject({
      passed: false,
      fixHref: '/dashboard/payroll/setup?step=calendars',
    });
    expect(
      check(
        run((input) => {
          input.calendar = null;
        }),
        'EFFECTIVE_DATE',
      ).passed,
    ).toBe(false);
  });

  it('PAYROLL_NUMBER needs a profile with a unique number', () => {
    expect(
      check(
        run((input) => {
          input.profile = null;
        }),
        'PAYROLL_NUMBER',
      ),
    ).toMatchObject({
      passed: false,
      message: 'The employee has no payroll profile.',
    });
    expect(
      check(
        run((input) => {
          input.profile!.payrollNumberDuplicated = true;
        }),
        'PAYROLL_NUMBER',
      ).passed,
    ).toBe(false);
    expect(
      check(
        run((input) => {
          input.profile!.payrollNumber = '  ';
        }),
        'PAYROLL_NUMBER',
      ).passed,
    ).toBe(false);
  });

  it('TIN is required only while PAYE applies', () => {
    expect(
      check(
        run((input) => {
          input.hasVerifiedTaxId = false;
        }),
        'TIN',
      ),
    ).toMatchObject({
      passed: false,
      severity: 'ERROR',
      fixHref: '/dashboard/employees/profile/EMP-011?missing=identifications',
    });
    expect(
      check(
        run((input) => {
          input.hasVerifiedTaxId = false;
          input.statutorySchemes = SCHEMES.filter(
            (item) => item.schemeCode !== 'PAYE',
          );
        }),
        'TIN',
      ).passed,
    ).toBe(true);
  });

  it('APPROVED_SALARY needs an approved salary effective on the start date', () => {
    expect(
      check(
        run((input) => {
          input.compensation!.status = 'PENDING_APPROVAL';
        }),
        'APPROVED_SALARY',
      ).passed,
    ).toBe(false);
    expect(
      check(
        run((input) => {
          input.compensation!.effectiveFrom = '2027-02-01';
        }),
        'APPROVED_SALARY',
      ).passed,
    ).toBe(false);
    expect(
      check(
        run((input) => {
          input.compensation!.status = 'SCHEDULED';
        }),
        'APPROVED_SALARY',
      ).passed,
    ).toBe(true);
    const missing = run((input) => {
      input.compensation = null;
    });
    expect(check(missing, 'APPROVED_SALARY').passed).toBe(false);
    expect(missing.preview).toBeNull();
  });

  it('STRUCTURE_ACTIVE needs an active version on the start date', () => {
    expect(
      check(
        run((input) => {
          input.structure = null;
        }),
        'STRUCTURE_ACTIVE',
      ),
    ).toMatchObject({
      passed: false,
      fixHref: '/dashboard/payroll/setup?step=structures',
    });
    expect(
      check(
        run((input) => {
          input.structure!.status = 'RETIRED';
        }),
        'STRUCTURE_ACTIVE',
      ).passed,
    ).toBe(false);
  });

  it('MINIMUM_BASIC compares the salary with the structure minimum', () => {
    expect(
      check(
        run((input) => {
          input.structure!.minimumBasic = '1200000.00';
        }),
        'MINIMUM_BASIC',
      ).passed,
    ).toBe(false);
    expect(
      check(
        run((input) => {
          input.structure!.minimumBasic = '1000000.00';
        }),
        'MINIMUM_BASIC',
      ).passed,
    ).toBe(true);
    expect(
      check(
        run((input) => {
          input.structure!.minimumBasic = null;
        }),
        'MINIMUM_BASIC',
      ).passed,
    ).toBe(true);
  });

  it('GRADE_BAND only warns when the salary is outside the grade', () => {
    const result = run((input) => {
      input.grade!.maximumAmount = '900000.00';
    });
    expect(check(result, 'GRADE_BAND')).toMatchObject({
      passed: false,
      severity: 'WARNING',
    });
    expect(result.ready).toBe(true);
    expect(
      check(
        run((input) => {
          input.grade = null;
        }),
        'GRADE_BAND',
      ).passed,
    ).toBe(false);
    expect(
      check(
        run((input) => {
          input.gradeCode = null;
          input.grade = null;
        }),
        'GRADE_BAND',
      ).passed,
    ).toBe(true);
  });

  it('BANK_ACCOUNT needs an account of the employee for bank transfers', () => {
    expect(
      check(
        run((input) => {
          input.bankAccountId = null;
          input.bankAccount = null;
        }),
        'BANK_ACCOUNT',
      ).passed,
    ).toBe(false);
    expect(
      check(
        run((input) => {
          input.bankAccount = { id: 3, employeeId: 99 };
        }),
        'BANK_ACCOUNT',
      ).passed,
    ).toBe(false);
    expect(
      check(
        run((input) => {
          input.paymentMethod = 'CASH';
          input.bankAccountId = null;
          input.bankAccount = null;
        }),
        'BANK_ACCOUNT',
      ).passed,
    ).toBe(true);
  });

  it('STATUTORY_MEMBERSHIP requires numbers for the schemes that apply', () => {
    // NSSF applies to a private employer and has no number.
    const noNumber = run((input) => {
      input.memberships[0].membershipNumber = null;
    });
    expect(check(noNumber, 'STATUTORY_MEMBERSHIP')).toMatchObject({
      passed: false,
      message: 'No membership number for NSSF is effective on 2027-01-01.',
      fixHref:
        '/dashboard/employees/profile/EMP-011?missing=statutory-memberships',
    });

    // An ended membership does not count.
    expect(
      check(
        run((input) => {
          input.memberships[0].effectiveTo = '2026-12-31';
        }),
        'STATUTORY_MEMBERSHIP',
      ).passed,
    ).toBe(false);

    // PSSSF is for public employers: not required here, required there.
    const publicSector = run((input) => {
      input.employerSector = 'PUBLIC';
    });
    expect(check(publicSector, 'STATUTORY_MEMBERSHIP').message).toBe(
      'No membership number for PSSSF is effective on 2027-01-01.',
    );

    // Without a sector both apply and the fix points at General settings.
    const noSector = run((input) => {
      input.employerSector = null;
    });
    expect(check(noSector, 'STATUTORY_MEMBERSHIP')).toMatchObject({
      passed: false,
      message: 'No membership number for PSSSF is effective on 2027-01-01.',
      fixHref: '/dashboard/payroll/setup?step=general',
    });

    // HESLB applies only with a HESLB membership, and then needs its number.
    const heslb = run((input) => {
      input.memberships.push({
        schemeCode: 'HESLB',
        membershipNumber: null,
        effectiveFrom: '2026-06-01',
        effectiveTo: null,
      });
    });
    expect(check(heslb, 'STATUTORY_MEMBERSHIP').message).toBe(
      'No membership number for HESLB is effective on 2027-01-01.',
    );
    expect(heslb.preview?.statutory.map((item) => item.schemeCode)).toContain(
      'HESLB',
    );
  });

  it('NET_PAY blocks a negative net under BLOCK_PAYROLL and warns otherwise', () => {
    const withLoan = (input: EnrollmentValidationInput) => {
      input.structure!.lines = [
        ...STRUCTURE_LINES,
        line(
          {
            code: 'RECOVERY',
            name: 'Recovery',
            category: SalaryComponentCategoryEnum.DEDUCTION,
            calculationMethod: SalaryComponentCalculationEnum.FIXED_AMOUNT,
          },
          {
            calculationMethod: SalaryComponentCalculationEnum.FIXED_AMOUNT,
            amount: '900000.00',
          },
        ),
      ];
    };
    const blocked = run(withLoan);
    expect(check(blocked, 'NET_PAY')).toMatchObject({
      passed: false,
      severity: 'ERROR',
    });
    expect(blocked.preview?.netPay).toBe('-103000.00');
    expect(blocked.ready).toBe(false);

    const carried = run((input) => {
      withLoan(input);
      input.negativeNetSalaryPolicy = NegativeNetSalaryPolicyEnum.CARRY_FORWARD;
    });
    expect(check(carried, 'NET_PAY')).toMatchObject({
      passed: false,
      severity: 'WARNING',
    });
    expect(carried.ready).toBe(true);

    expect(
      check(
        run((input) => {
          input.structure = null;
        }),
        'NET_PAY',
      ).passed,
    ).toBe(false);
  });

  it('PAYROLL_HOLD warns while the profile is on hold', () => {
    const result = run((input) => {
      input.profile!.payrollHold = true;
      input.profile!.payrollHoldReason = 'Disciplinary review';
    });
    expect(check(result, 'PAYROLL_HOLD')).toMatchObject({
      passed: false,
      severity: 'WARNING',
      message: 'Payroll is on hold: Disciplinary review',
    });
    expect(result.ready).toBe(true);
    expect(result.warningCount).toBe(1);
  });
});
