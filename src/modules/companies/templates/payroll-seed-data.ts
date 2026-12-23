import {
  GlAccountTypeEnum,
  SalaryComponentBaseEnum,
  SalaryComponentCalculationEnum as Calc,
  SalaryComponentCategoryEnum as Category,
  SalaryComponentFrequencyEnum,
  StatutoryApplicabilityEnum,
  StatutoryCalculationBaseEnum,
  StatutoryCalculationMethodEnum,
  StatutorySchemeTypeEnum,
} from '../../hr/payroll/payroll.enums';
import type { StatutoryEligibilityRules } from '../../hr/payroll/entities/statutory.entities';
import type { SalaryComponentCalculationConfig } from '../../hr/payroll/entities/salary-component.entity';
import type { PayrollReportGroup } from '../../hr/payroll/entities/payroll-run.entity';

/*
 * Tanzania Mainland payroll configuration examples (Payroll → Setup).
 * Statutory rates are working examples: every version is seeded as a DRAFT
 * marked for verification and must be checked against the authorities and
 * approved before it is used. Salary grades are illustrative bands to be
 * replaced with the company's approved bands.
 */

export const STATUTORY_EFFECTIVE_FROM = '2026-07-01';

export type StatutorySeed = {
  code: string;
  name: string;
  schemeType: StatutorySchemeTypeEnum;
  employeeComponentCode: string | null;
  employerComponentCode: string | null;
  calculationMethod: StatutoryCalculationMethodEnum;
  calculationBase: StatutoryCalculationBaseEnum;
  employeeRate: string | null;
  employerRate: string | null;
  applicability: StatutoryApplicabilityEnum;
  eligibilityRules: StatutoryEligibilityRules | null;
  deductBeforePaye: boolean;
  membershipNumberRequired: boolean;
  legalReference: string;
  bands?: [string, string | null, string, string][];
};

export const STATUTORY_SEEDS: StatutorySeed[] = [
  {
    code: 'PAYE',
    name: 'Pay As You Earn',
    schemeType: StatutorySchemeTypeEnum.INCOME_TAX,
    employeeComponentCode: 'PAYE',
    employerComponentCode: null,
    calculationMethod: StatutoryCalculationMethodEnum.PROGRESSIVE,
    calculationBase: StatutoryCalculationBaseEnum.TAXABLE_INCOME,
    employeeRate: null,
    employerRate: null,
    applicability: StatutoryApplicabilityEnum.ALL_EMPLOYEES,
    eligibilityRules: { tax_residency_codes: ['RESIDENT'] },
    deductBeforePaye: false,
    membershipNumberRequired: false,
    legalReference:
      'Income Tax Act Cap. 332, First Schedule – monthly rates for resident individuals',
    // [lower, upper, fixed amount, rate %]
    bands: [
      ['0', '270000', '0', '0'],
      ['270000', '520000', '0', '8'],
      ['520000', '760000', '20000', '20'],
      ['760000', '1000000', '68000', '25'],
      ['1000000', null, '128000', '30'],
    ],
  },
  {
    code: 'PAYE_SECONDARY',
    name: 'PAYE – Secondary employment',
    schemeType: StatutorySchemeTypeEnum.INCOME_TAX,
    employeeComponentCode: 'PAYE',
    employerComponentCode: null,
    calculationMethod: StatutoryCalculationMethodEnum.PROGRESSIVE,
    calculationBase: StatutoryCalculationBaseEnum.TAXABLE_INCOME,
    employeeRate: null,
    employerRate: null,
    applicability: StatutoryApplicabilityEnum.ALL_EMPLOYEES,
    eligibilityRules: {
      tax_residency_codes: ['RESIDENT'],
      employment_tax_categories: ['SECONDARY_EMPLOYMENT'],
    },
    deductBeforePaye: false,
    membershipNumberRequired: false,
    legalReference:
      'Income Tax Act Cap. 332 – secondary employment withheld at 30%',
    // Flat rate: one band from zero with no upper limit.
    bands: [['0', null, '0', '30']],
  },
  {
    code: 'PAYE_NONRES',
    name: 'PAYE – Non-resident employees',
    schemeType: StatutorySchemeTypeEnum.INCOME_TAX,
    employeeComponentCode: 'PAYE',
    employerComponentCode: null,
    calculationMethod: StatutoryCalculationMethodEnum.PROGRESSIVE,
    calculationBase: StatutoryCalculationBaseEnum.TAXABLE_INCOME,
    employeeRate: null,
    employerRate: null,
    applicability: StatutoryApplicabilityEnum.ALL_EMPLOYEES,
    // Confirm with the tax adviser whether a non-resident's secondary
    // employment is 15% or the 30% secondary rate before approval.
    eligibilityRules: {
      tax_residency_codes: ['NON_RESIDENT'],
      employment_tax_categories: ['PRIMARY_EMPLOYMENT', 'SECONDARY_EMPLOYMENT'],
    },
    deductBeforePaye: false,
    membershipNumberRequired: false,
    legalReference:
      'Income Tax Act Cap. 332 – employment income of a non-resident employee of a resident employer, 15% final withholding',
    bands: [['0', null, '0', '15']],
  },
  {
    code: 'NSSF',
    name: 'National Social Security Fund',
    schemeType: StatutorySchemeTypeEnum.PENSION,
    employeeComponentCode: 'NSSF_EE',
    employerComponentCode: 'NSSF_ER',
    calculationMethod: StatutoryCalculationMethodEnum.PERCENTAGE,
    calculationBase: StatutoryCalculationBaseEnum.PENSIONABLE,
    employeeRate: '10',
    employerRate: '10',
    applicability: StatutoryApplicabilityEnum.ENROLLED_MEMBERS,
    eligibilityRules: { sector: 'PRIVATE' },
    deductBeforePaye: true,
    membershipNumberRequired: true,
    legalReference: 'National Social Security Fund Act Cap. 50',
  },
  {
    code: 'PSSSF',
    name: 'Public Service Social Security Fund',
    schemeType: StatutorySchemeTypeEnum.PENSION,
    employeeComponentCode: 'PSSSF_EE',
    employerComponentCode: 'PSSSF_ER',
    calculationMethod: StatutoryCalculationMethodEnum.PERCENTAGE,
    calculationBase: StatutoryCalculationBaseEnum.PENSIONABLE,
    employeeRate: '5',
    employerRate: '15',
    applicability: StatutoryApplicabilityEnum.ENROLLED_MEMBERS,
    eligibilityRules: { sector: 'PUBLIC' },
    deductBeforePaye: true,
    membershipNumberRequired: true,
    legalReference: 'Public Service Social Security Fund Act, 2018',
  },
  {
    code: 'NHIF',
    name: 'National Health Insurance Fund',
    schemeType: StatutorySchemeTypeEnum.HEALTH_INSURANCE,
    employeeComponentCode: 'NHIF_EE',
    employerComponentCode: 'NHIF_ER',
    calculationMethod: StatutoryCalculationMethodEnum.PERCENTAGE,
    calculationBase: StatutoryCalculationBaseEnum.BASIC,
    employeeRate: '3',
    employerRate: '3',
    applicability: StatutoryApplicabilityEnum.ENROLLED_MEMBERS,
    eligibilityRules: null,
    deductBeforePaye: false,
    membershipNumberRequired: true,
    legalReference: 'National Health Insurance Fund Act Cap. 395',
  },
  {
    code: 'HESLB',
    name: 'Higher Education Students Loans Board',
    schemeType: StatutorySchemeTypeEnum.STUDENT_LOAN,
    employeeComponentCode: 'HESLB',
    employerComponentCode: null,
    calculationMethod: StatutoryCalculationMethodEnum.PERCENTAGE,
    calculationBase: StatutoryCalculationBaseEnum.BASIC,
    employeeRate: '15',
    employerRate: null,
    applicability: StatutoryApplicabilityEnum.LOAN_BENEFICIARIES,
    eligibilityRules: null,
    deductBeforePaye: false,
    membershipNumberRequired: true,
    legalReference: 'Higher Education Students’ Loans Board Act Cap. 178',
  },
  {
    code: 'SDL',
    name: 'Skills and Development Levy',
    schemeType: StatutorySchemeTypeEnum.EMPLOYER_LEVY,
    employeeComponentCode: null,
    employerComponentCode: 'SDL',
    calculationMethod: StatutoryCalculationMethodEnum.PERCENTAGE,
    calculationBase: StatutoryCalculationBaseEnum.SDL_BASE,
    employeeRate: null,
    employerRate: '3.5',
    applicability: StatutoryApplicabilityEnum.EMPLOYER,
    eligibilityRules: { minimum_employer_headcount: 10 },
    deductBeforePaye: false,
    membershipNumberRequired: false,
    legalReference: 'Vocational Education and Training Act Cap. 82',
  },
  {
    code: 'WCF',
    name: 'Workers Compensation Fund',
    schemeType: StatutorySchemeTypeEnum.WORKERS_COMPENSATION,
    employeeComponentCode: null,
    employerComponentCode: 'WCF',
    calculationMethod: StatutoryCalculationMethodEnum.PERCENTAGE,
    calculationBase: StatutoryCalculationBaseEnum.WCF_BASE,
    employeeRate: null,
    employerRate: '0.5',
    applicability: StatutoryApplicabilityEnum.EMPLOYER,
    eligibilityRules: null,
    deductBeforePaye: false,
    membershipNumberRequired: false,
    legalReference: 'Workers Compensation Act Cap. 263',
  },
];

export type ComponentSeed = {
  code: string;
  name: string;
  category: Category;
  reportGroup?: PayrollReportGroup;
  calculationMethod: Calc;
  calculationBase?: SalaryComponentBaseEnum;
  defaultPercentage?: string;
  calculationConfig?: SalaryComponentCalculationConfig;
  frequency?: SalaryComponentFrequencyEnum;
  statutorySchemeCode?: string;
  allowEmployeeOverride?: boolean;
  prorate?: boolean;
  /** Locked statutory treatment (Basic Salary and statutory components). */
  isSystem?: boolean;
};

export const COMPONENT_SEEDS: ComponentSeed[] = [
  // Earnings
  {
    code: 'BASIC',
    name: 'Basic Salary',
    category: Category.EARNING,
    calculationMethod: Calc.EMPLOYEE_SPECIFIC,
    prorate: true,
    isSystem: true,
  },
  {
    code: 'HOUSE',
    name: 'Housing Allowance',
    category: Category.EARNING,
    calculationMethod: Calc.PERCENTAGE,
    calculationBase: SalaryComponentBaseEnum.BASIC,
    defaultPercentage: '20',
    allowEmployeeOverride: true,
    prorate: true,
  },
  {
    code: 'TRANSPORT',
    name: 'Transport Allowance',
    category: Category.EARNING,
    calculationMethod: Calc.FIXED_AMOUNT,
    allowEmployeeOverride: true,
    prorate: true,
  },
  {
    code: 'MEAL',
    name: 'Meal Allowance',
    category: Category.EARNING,
    calculationMethod: Calc.FIXED_AMOUNT,
    allowEmployeeOverride: true,
    prorate: true,
  },
  {
    code: 'PHONE',
    name: 'Communication Allowance',
    category: Category.EARNING,
    calculationMethod: Calc.FIXED_AMOUNT,
    allowEmployeeOverride: true,
    prorate: true,
  },
  {
    code: 'RESPONSIBILITY',
    name: 'Responsibility Allowance',
    category: Category.EARNING,
    calculationMethod: Calc.FIXED_AMOUNT,
    allowEmployeeOverride: true,
    prorate: true,
  },
  {
    code: 'ACTING',
    reportGroup: 'ACTING',
    name: 'Acting Allowance',
    category: Category.EARNING,
    calculationMethod: Calc.FIXED_AMOUNT,
    allowEmployeeOverride: true,
    prorate: true,
  },
  {
    code: 'OVERTIME',
    name: 'Overtime',
    category: Category.EARNING,
    calculationMethod: Calc.HOURLY_FORMULA,
    calculationBase: SalaryComponentBaseEnum.BASIC,
    calculationConfig: {
      hourly_multiplier: '1.5',
      monthly_hours_divisor: '195',
    },
  },
  {
    code: 'BONUS',
    name: 'Performance Bonus',
    category: Category.EARNING,
    calculationMethod: Calc.VARIABLE,
    frequency: SalaryComponentFrequencyEnum.ONE_OFF,
  },
  {
    code: 'COMMISSION',
    name: 'Sales Commission',
    category: Category.EARNING,
    calculationMethod: Calc.VARIABLE,
  },
  {
    code: 'ARREARS',
    reportGroup: 'ARREARS',
    name: 'Salary Arrears',
    category: Category.EARNING,
    calculationMethod: Calc.CALCULATED,
    frequency: SalaryComponentFrequencyEnum.ONE_OFF,
  },
  {
    code: 'ATTENDANCE_REFUND',
    reportGroup: 'ARREARS',
    name: 'Attendance deduction refund',
    category: Category.EARNING,
    calculationMethod: Calc.CALCULATED,
    frequency: SalaryComponentFrequencyEnum.ONE_OFF,
  },
  {
    code: 'PER_DIEM',
    name: 'Per Diem',
    category: Category.EARNING,
    calculationMethod: Calc.DAILY_RATE,
  },
  {
    code: 'LEAVE_ALLOWANCE',
    name: 'Leave Allowance',
    category: Category.EARNING,
    calculationMethod: Calc.POLICY_BASED,
    frequency: SalaryComponentFrequencyEnum.ANNUAL,
  },
  {
    code: 'LEAVE_ENCASHMENT',
    name: 'Leave encashment',
    category: Category.EARNING,
    calculationMethod: Calc.VARIABLE,
    frequency: SalaryComponentFrequencyEnum.ONE_OFF,
  },
  // Employee deductions
  {
    code: 'UNPAID_LEAVE',
    name: 'Unpaid time adjustment',
    category: Category.DEDUCTION,
    calculationMethod: Calc.POLICY_BASED,
  },
  {
    code: 'PAYE',
    name: 'Income Tax',
    category: Category.DEDUCTION,
    calculationMethod: Calc.STATUTORY,
    statutorySchemeCode: 'PAYE',
    isSystem: true,
  },
  {
    code: 'NSSF_EE',
    name: 'Employee Pension (NSSF)',
    category: Category.DEDUCTION,
    calculationMethod: Calc.STATUTORY,
    statutorySchemeCode: 'NSSF',
    isSystem: true,
  },
  {
    code: 'PSSSF_EE',
    name: 'Employee Pension (PSSSF)',
    category: Category.DEDUCTION,
    calculationMethod: Calc.STATUTORY,
    statutorySchemeCode: 'PSSSF',
    isSystem: true,
  },
  {
    code: 'NHIF_EE',
    name: 'Employee Health Insurance',
    category: Category.DEDUCTION,
    calculationMethod: Calc.STATUTORY,
    statutorySchemeCode: 'NHIF',
    isSystem: true,
  },
  {
    code: 'HESLB',
    name: 'Student Loan',
    category: Category.DEDUCTION,
    calculationMethod: Calc.STATUTORY,
    statutorySchemeCode: 'HESLB',
    isSystem: true,
  },
  {
    code: 'STAFF_LOAN',
    reportGroup: 'LOAN',
    name: 'Staff Loan',
    category: Category.DEDUCTION,
    calculationMethod: Calc.INSTALMENT,
  },
  {
    code: 'ADVANCE',
    reportGroup: 'ADVANCE',
    name: 'Salary Advance',
    category: Category.DEDUCTION,
    calculationMethod: Calc.INSTALMENT,
  },
  {
    code: 'WELFARE',
    name: 'Staff Welfare',
    category: Category.DEDUCTION,
    calculationMethod: Calc.FIXED_AMOUNT,
    allowEmployeeOverride: true,
  },
  {
    code: 'SACCO',
    name: 'SACCOS Contribution',
    category: Category.DEDUCTION,
    calculationMethod: Calc.FIXED_AMOUNT,
    allowEmployeeOverride: true,
  },
  {
    code: 'UNION',
    name: 'Trade Union',
    category: Category.DEDUCTION,
    calculationMethod: Calc.FIXED_AMOUNT,
    allowEmployeeOverride: true,
  },
  {
    code: 'OVERPAYMENT',
    name: 'Overpayment Recovery',
    category: Category.DEDUCTION,
    calculationMethod: Calc.INSTALMENT,
  },
  // Employer contributions
  {
    code: 'NSSF_ER',
    name: 'Employer Pension (NSSF)',
    category: Category.EMPLOYER_CONTRIBUTION,
    calculationMethod: Calc.STATUTORY,
    statutorySchemeCode: 'NSSF',
    isSystem: true,
  },
  {
    code: 'PSSSF_ER',
    name: 'Employer Pension (PSSSF)',
    category: Category.EMPLOYER_CONTRIBUTION,
    calculationMethod: Calc.STATUTORY,
    statutorySchemeCode: 'PSSSF',
    isSystem: true,
  },
  {
    code: 'NHIF_ER',
    name: 'Employer Health Insurance',
    category: Category.EMPLOYER_CONTRIBUTION,
    calculationMethod: Calc.STATUTORY,
    statutorySchemeCode: 'NHIF',
    isSystem: true,
  },
  {
    code: 'SDL',
    name: 'Skills Development Levy',
    category: Category.EMPLOYER_CONTRIBUTION,
    calculationMethod: Calc.STATUTORY,
    statutorySchemeCode: 'SDL',
    isSystem: true,
  },
  {
    code: 'WCF',
    name: 'Workers Compensation Fund',
    category: Category.EMPLOYER_CONTRIBUTION,
    calculationMethod: Calc.STATUTORY,
    statutorySchemeCode: 'WCF',
    isSystem: true,
  },
  {
    code: 'MEDICAL',
    name: 'Medical Insurance',
    category: Category.EMPLOYER_CONTRIBUTION,
    calculationMethod: Calc.POLICY_BASED,
    allowEmployeeOverride: true,
  },
  {
    code: 'GROUP_LIFE',
    name: 'Group Life Insurance',
    category: Category.EMPLOYER_CONTRIBUTION,
    calculationMethod: Calc.POLICY_BASED,
    allowEmployeeOverride: true,
  },
];

/** [code, name, minimum, midpoint, maximum] in TZS. Illustrative bands. */
export const GRADE_SEEDS: [string, string, string, string, string][] = [
  ['G01', 'Support Staff', '350000', '475000', '600000'],
  ['G02', 'Assistant Officer', '600000', '750000', '900000'],
  ['G03', 'Officer', '900000', '1200000', '1500000'],
  ['G04', 'Senior Officer', '1500000', '2000000', '2500000'],
  ['G05', 'Supervisor', '2000000', '2500000', '3000000'],
  ['G06', 'Assistant Manager', '2500000', '3250000', '4000000'],
  ['G07', 'Manager', '4000000', '5000000', '6000000'],
  ['G08', 'Senior Manager', '6000000', '7500000', '9000000'],
];

export type StructureLineSeed = {
  code: string;
  method?: Calc;
  amount?: string;
  percentage?: string;
  ifApplicable?: boolean;
};

/** Statutory lines for the supported Mainland sectors. */
const STATUTORY_LINES: StructureLineSeed[] = [
  { code: 'PAYE' },
  { code: 'NSSF_EE', ifApplicable: true },
  { code: 'PSSSF_EE', ifApplicable: true },
  { code: 'NHIF_EE', ifApplicable: true },
  { code: 'HESLB', ifApplicable: true },
  { code: 'NSSF_ER', ifApplicable: true },
  { code: 'PSSSF_ER', ifApplicable: true },
  { code: 'NHIF_ER', ifApplicable: true },
  { code: 'SDL' },
  { code: 'WCF' },
];

export type StructureSeed = {
  code: string;
  name: string;
  targetEmployees: string;
  gradeCode: string | null;
  lines: StructureLineSeed[];
};

export const STRUCTURE_SEEDS: StructureSeed[] = [
  {
    code: 'STR001',
    name: 'Support Staff Structure',
    targetEmployees: 'Support staff',
    gradeCode: 'G01',
    lines: [{ code: 'BASIC' }, ...STATUTORY_LINES],
  },
  {
    code: 'STR002',
    name: 'Officer Structure',
    targetEmployees: 'Officers',
    gradeCode: 'G03',
    lines: [{ code: 'BASIC' }, ...STATUTORY_LINES],
  },
  {
    code: 'STR003',
    name: 'Senior Officer Salary Structure',
    targetEmployees: 'Senior officers',
    gradeCode: 'G04',
    lines: [
      { code: 'BASIC' },
      { code: 'HOUSE', method: Calc.PERCENTAGE, percentage: '20' },
      { code: 'TRANSPORT', amount: '150000' },
      { code: 'MEAL', amount: '100000' },
      { code: 'PHONE', amount: '50000' },
      { code: 'RESPONSIBILITY', amount: '100000' },
      ...STATUTORY_LINES,
    ],
  },
  {
    code: 'STR004',
    name: 'Management Structure',
    targetEmployees: 'Managers',
    gradeCode: 'G07',
    lines: [{ code: 'BASIC' }, ...STATUTORY_LINES],
  },
  {
    code: 'STR005',
    name: 'Executive Structure',
    targetEmployees: 'Executives',
    gradeCode: 'G08',
    lines: [{ code: 'BASIC' }, ...STATUTORY_LINES],
  },
  {
    code: 'STR006',
    name: 'Contract Employee Structure',
    targetEmployees: 'Contract staff',
    gradeCode: null,
    lines: [{ code: 'BASIC' }, ...STATUTORY_LINES],
  },
  {
    code: 'STR007',
    name: 'Intern Structure',
    targetEmployees: 'Interns',
    gradeCode: null,
    lines: [{ code: 'BASIC' }, ...STATUTORY_LINES],
  },
];

/** [code, name, type] */
export const GL_ACCOUNT_SEEDS: [string, string, GlAccountTypeEnum][] = [
  ['SALARY_EXPENSE', 'Salary Expense', GlAccountTypeEnum.EXPENSE],
  ['ALLOWANCE_EXPENSE', 'Allowance Expense', GlAccountTypeEnum.EXPENSE],
  ['PENSION_EXPENSE', 'Pension Expense', GlAccountTypeEnum.EXPENSE],
  ['HEALTH_EXPENSE', 'Health Insurance Expense', GlAccountTypeEnum.EXPENSE],
  ['BENEFITS_EXPENSE', 'Staff Benefits Expense', GlAccountTypeEnum.EXPENSE],
  ['SDL_EXPENSE', 'SDL Expense', GlAccountTypeEnum.EXPENSE],
  ['WCF_EXPENSE', 'WCF Expense', GlAccountTypeEnum.EXPENSE],
  ['SALARY_PAYABLE', 'Salary Payable', GlAccountTypeEnum.LIABILITY],
  ['PAYE_PAYABLE', 'PAYE Payable', GlAccountTypeEnum.LIABILITY],
  ['NSSF_PAYABLE', 'NSSF Payable', GlAccountTypeEnum.LIABILITY],
  ['PSSSF_PAYABLE', 'PSSSF Payable', GlAccountTypeEnum.LIABILITY],
  ['NHIF_PAYABLE', 'NHIF Payable', GlAccountTypeEnum.LIABILITY],
  ['HESLB_PAYABLE', 'HESLB Payable', GlAccountTypeEnum.LIABILITY],
  ['SDL_PAYABLE', 'SDL Payable', GlAccountTypeEnum.LIABILITY],
  ['WCF_PAYABLE', 'WCF Payable', GlAccountTypeEnum.LIABILITY],
  [
    'DEDUCTIONS_PAYABLE',
    'Other Deductions Payable',
    GlAccountTypeEnum.LIABILITY,
  ],
  [
    'PREMIUMS_PAYABLE',
    'Insurance Premiums Payable',
    GlAccountTypeEnum.LIABILITY,
  ],
  ['STAFF_LOAN_RECEIVABLE', 'Staff Loan Receivable', GlAccountTypeEnum.ASSET],
  ['ADVANCE_RECEIVABLE', 'Salary Advance Receivable', GlAccountTypeEnum.ASSET],
  ['OVERPAYMENT_RECEIVABLE', 'Overpayment Receivable', GlAccountTypeEnum.ASSET],
  ['BANK', 'Bank Account', GlAccountTypeEnum.BANK],
];

/** component code (or NET_SALARY_PAYMENT) → [debit, credit] */
export const ACCOUNTING_MAPPING_SEEDS: Record<string, [string, string]> = {
  BASIC: ['SALARY_EXPENSE', 'SALARY_PAYABLE'],
  HOUSE: ['ALLOWANCE_EXPENSE', 'SALARY_PAYABLE'],
  TRANSPORT: ['ALLOWANCE_EXPENSE', 'SALARY_PAYABLE'],
  MEAL: ['ALLOWANCE_EXPENSE', 'SALARY_PAYABLE'],
  PHONE: ['ALLOWANCE_EXPENSE', 'SALARY_PAYABLE'],
  RESPONSIBILITY: ['ALLOWANCE_EXPENSE', 'SALARY_PAYABLE'],
  ACTING: ['ALLOWANCE_EXPENSE', 'SALARY_PAYABLE'],
  PER_DIEM: ['ALLOWANCE_EXPENSE', 'SALARY_PAYABLE'],
  LEAVE_ALLOWANCE: ['ALLOWANCE_EXPENSE', 'SALARY_PAYABLE'],
  LEAVE_ENCASHMENT: ['ALLOWANCE_EXPENSE', 'SALARY_PAYABLE'],
  UNPAID_LEAVE: ['SALARY_PAYABLE', 'SALARY_EXPENSE'],
  OVERTIME: ['SALARY_EXPENSE', 'SALARY_PAYABLE'],
  BONUS: ['SALARY_EXPENSE', 'SALARY_PAYABLE'],
  COMMISSION: ['SALARY_EXPENSE', 'SALARY_PAYABLE'],
  ARREARS: ['SALARY_EXPENSE', 'SALARY_PAYABLE'],
  ATTENDANCE_REFUND: ['SALARY_EXPENSE', 'SALARY_PAYABLE'],
  PAYE: ['SALARY_PAYABLE', 'PAYE_PAYABLE'],
  NSSF_EE: ['SALARY_PAYABLE', 'NSSF_PAYABLE'],
  PSSSF_EE: ['SALARY_PAYABLE', 'PSSSF_PAYABLE'],
  NHIF_EE: ['SALARY_PAYABLE', 'NHIF_PAYABLE'],
  HESLB: ['SALARY_PAYABLE', 'HESLB_PAYABLE'],
  STAFF_LOAN: ['SALARY_PAYABLE', 'STAFF_LOAN_RECEIVABLE'],
  ADVANCE: ['SALARY_PAYABLE', 'ADVANCE_RECEIVABLE'],
  OVERPAYMENT: ['SALARY_PAYABLE', 'OVERPAYMENT_RECEIVABLE'],
  WELFARE: ['SALARY_PAYABLE', 'DEDUCTIONS_PAYABLE'],
  SACCO: ['SALARY_PAYABLE', 'DEDUCTIONS_PAYABLE'],
  UNION: ['SALARY_PAYABLE', 'DEDUCTIONS_PAYABLE'],
  NSSF_ER: ['PENSION_EXPENSE', 'NSSF_PAYABLE'],
  PSSSF_ER: ['PENSION_EXPENSE', 'PSSSF_PAYABLE'],
  NHIF_ER: ['HEALTH_EXPENSE', 'NHIF_PAYABLE'],
  SDL: ['SDL_EXPENSE', 'SDL_PAYABLE'],
  WCF: ['WCF_EXPENSE', 'WCF_PAYABLE'],
  MEDICAL: ['BENEFITS_EXPENSE', 'PREMIUMS_PAYABLE'],
  GROUP_LIFE: ['BENEFITS_EXPENSE', 'PREMIUMS_PAYABLE'],
  NET_SALARY_PAYMENT: ['SALARY_PAYABLE', 'BANK'],
};

/** Salary enrollment approval chain; each level is assigned to a company role. */
export const ENROLLMENT_APPROVAL_SEEDS: {
  name: string;
  responsibility: string;
  roleName: string;
}[] = [
  {
    name: 'HR Manager',
    responsibility: 'Review contract and compensation',
    roleName: 'HR_ADMIN',
  },
  {
    name: 'Finance Manager',
    responsibility: 'Validate financial and statutory details',
    roleName: 'PAYROLL_OFFICER',
  },
  {
    name: 'Final Authorized Approver',
    responsibility: 'Authorize salary enrollment',
    roleName: 'PAYROLL_APPROVER',
  },
];
