import type { SalaryComponentOverride } from '../../employee-movements/entities/employee-compensation-version.entity';
import { employeePayrollSourceHref } from '../../employees/employee-payroll-source';
import type {
  EnrollmentValidationCheck,
  EnrollmentValidationSummary,
} from '../entities/employee-payroll-enrollment.entities';
import {
  NegativeNetSalaryPolicyEnum,
  PayrollCalendarStatusEnum,
  PayrollPaymentMethodEnum,
  SalaryComponentCategoryEnum,
  SalaryStructureStatusEnum,
  StatutoryApplicabilityEnum,
  StatutorySchemeTypeEnum,
} from '../payroll.enums';
import { PayrollMoney } from './payroll-money.util';
import type { PayrollPeriodCalculation } from './payroll-proration';
import {
  buildSalaryBreakdown,
  StructureLineWithComponent,
} from './salary-breakdown';
import {
  StatutoryEmployeeContext,
  StatutorySchemeInput,
  statutorySkipReason,
} from './statutory-calculator';

/**
 * Phase 3 enrollment validation (Payroll → Activation). A pure function of a
 * snapshot the activation service loads, so every rule is unit-tested here.
 * See docs/payroll-enrollment-activation.md, "Validation checks".
 */

export type ValidationCheck = EnrollmentValidationCheck & {
  fixHint?: string;
  fixHref?: string;
};

export type EnrollmentValidationPreview = {
  grossPay: string;
  taxableIncome: string;
  totalDeductions: string;
  netPay: string;
  employerCost: string;
  lines: {
    code: string;
    name: string;
    category: 'EARNING' | 'DEDUCTION' | 'EMPLOYER_CONTRIBUTION';
    nonCash?: true;
    hiddenOnPayslip?: true;
    earningRuleId?: number;
    amount: string;
  }[];
  statutory: {
    schemeCode: string;
    employeeAmount: string;
    employerAmount: string;
  }[];
};

export type EnrollmentValidation = {
  enrollmentId: number;
  checkedAt: string;
  /** No failed ERROR check. */
  ready: boolean;
  errorCount: number;
  warningCount: number;
  checks: ValidationCheck[];
  preview: EnrollmentValidationPreview | null;
  statutoryDetails?: import('./statutory-calculator').StatutoryLine[];
};

/** Compensation statuses that count as an approved salary. */
export const APPROVED_COMPENSATION_STATUSES = ['ACTIVE', 'SCHEDULED'];

/** Employment statuses that may be enrolled with a warning only. */
const WARNING_EMPLOYMENT_STATUSES = ['onboarding', 'suspended'];

export type EnrollmentSchemeInput = StatutorySchemeInput & {
  membershipNumberRequired: boolean;
};

/** Everything validation reads, loaded by the activation service. */
export type EnrollmentValidationInput = {
  historicalArrearsComponents?: readonly string[];
  payeReliefs?: StatutoryEmployeeContext['payeReliefs'];
  payeJurisdiction?: string;
  authorizedPreTaxDeductions?: string;
  statutoryPayCycle?: import('./statutory-calculator').StatutoryPayCycleContext;
  studentLoanLimits?: StatutoryEmployeeContext['studentLoanLimits'];
  enrollmentStartDate?: string;
  periodComponents?: Parameters<
    typeof buildSalaryBreakdown
  >[0]['periodComponents'];
  periodCalculation?: PayrollPeriodCalculation;
  /** Set only when validating an intersecting regular payroll window. */
  earnedPayrollWindow?: boolean;
  enrollmentId: number;
  effectiveFrom: string;
  /** Defaults to now. */
  checkedAt?: string;
  setup: {
    complete: boolean;
    incompleteSteps: { key: string; title: string }[];
  };
  employee: {
    id: number;
    employeeNumber: string;
    employmentStatus: string;
    hireDate: string | null;
    exitDate?: string | null;
    employmentType?: string | null;
  };
  hasVerifiedTaxId: boolean;
  requirePayeCoverage?: boolean;
  pensionJurisdiction?: string;
  calendar: {
    id: number;
    name: string;
    status: string;
    periods: { startDate: string; endDate: string }[];
  } | null;
  profile: {
    payrollNumber: string | null;
    /** Another profile of the company uses the same payroll number. */
    payrollNumberDuplicated: boolean;
    taxResidencyCode: string | null;
    employmentTaxCategory?: string | null;
    payrollHold: boolean;
    payrollHoldReason: string | null;
  } | null;
  compensation: {
    id: number;
    status: string;
    effectiveFrom: string;
    effectiveTo: string | null;
    baseSalary: string;
    currency: string;
    overrides: Record<string, SalaryComponentOverride> | null;
  } | null;
  structureCode: string;
  /** The structure version resolved on effectiveFrom, or null. */
  structure: {
    code: string;
    versionNumber: number;
    status: string;
    minimumBasic: string | null;
    lines: StructureLineWithComponent[];
  } | null;
  /** The enrollment's grade, else the structure's grade. */
  gradeCode: string | null;
  /** The ACTIVE grade with gradeCode, or null when missing or inactive. */
  grade: { code: string; minimumAmount: string; maximumAmount: string } | null;
  paymentMethod: string;
  bankAccountId: number | null;
  bankAccount: { id: number; employeeId: number } | null;
  /** Active schemes with an approved version on effectiveFrom. */
  statutorySchemes: EnrollmentSchemeInput[];
  memberships: {
    schemeCode: string;
    membershipNumber: string | null;
    verifiedAt?: Date | null;
    verificationReference?: string | null;
    effectiveFrom: string;
    effectiveTo: string | null;
  }[];
  employerSector: 'PUBLIC' | 'PRIVATE' | null;
  employerHeadcount: number | null;
  negativeNetSalaryPolicy: string | null;
  earningRounding?: {
    precision: number;
    mode: import('./payroll-period-settings').PayrollRoundingMode;
  };
  /** Authorized period inputs layered over the recurring structure preview. */
  additionalLines?: EnrollmentValidationPreview['lines'];
};

export const setupHref = (step: string) =>
  `/dashboard/payroll/setup?step=${step}`;
export const enrollmentHref = (id: number) =>
  `/dashboard/payroll/enrollment/${id}`;

/** Memberships not ended before the enrollment starts. */
function openMemberships(input: EnrollmentValidationInput) {
  return input.memberships.filter(
    (item) =>
      item.effectiveFrom <= input.effectiveFrom &&
      (!item.effectiveTo || item.effectiveTo >= input.effectiveFrom),
  );
}

/**
 * The statutory calculator's view of the employee. Every open membership
 * counts as membership (the number is checked separately); a membership of a
 * student-loan scheme (HESLB) makes the employee a loan beneficiary.
 */
export function enrollmentStatutoryContext(
  input: EnrollmentValidationInput,
): StatutoryEmployeeContext {
  const memberships = openMemberships(input);
  const codes = [
    ...new Set(memberships.map((item) => item.schemeCode.trim().toUpperCase())),
  ];
  const loanSchemes = new Set(
    input.statutorySchemes
      .filter(
        (scheme) =>
          scheme.applicability ===
            StatutoryApplicabilityEnum.LOAN_BENEFICIARIES ||
          scheme.schemeType === StatutorySchemeTypeEnum.STUDENT_LOAN,
      )
      .map((scheme) => scheme.schemeCode),
  );
  loanSchemes.add('HESLB');
  return {
    memberships: codes,
    pensionJurisdiction: input.pensionJurisdiction,
    pensionMembershipDate: input.effectiveFrom,
    pensionMemberships: input.pensionJurisdiction
      ? memberships.map((item) => ({
          schemeCode: item.schemeCode,
          membershipNumber: item.membershipNumber,
          verifiedAt: item.verifiedAt ?? null,
          verificationReference: item.verificationReference ?? null,
        }))
      : undefined,
    loanBeneficiary: codes.some((code) => loanSchemes.has(code)),
    authorizedPreTaxDeductions: input.authorizedPreTaxDeductions,
    loanSchemeCodes: codes.filter((code) => loanSchemes.has(code)),
    studentLoanLimits: input.studentLoanLimits,
    employmentType: input.employee.employmentType
      ? input.employee.employmentType.toUpperCase()
      : null,
    taxResidencyCode: input.profile?.taxResidencyCode ?? null,
    employmentTaxCategory: input.profile?.employmentTaxCategory ?? null,
    requirePayeCoverage: input.requirePayeCoverage,
    payeJurisdiction: input.payeJurisdiction,
    employerHeadcount: input.employerHeadcount,
    employerSector: input.employerSector,
    payCycle: input.statutoryPayCycle,
    historicalArrearsComponents: input.historicalArrearsComponents,
    payeReliefs: input.payeReliefs,
  };
}

/**
 * Monthly breakdown of the enrollment's salary on effectiveFrom (the shape of
 * the structure preview), or null when the salary or structure is missing.
 */
export function enrollmentSalaryBreakdown(input: EnrollmentValidationInput) {
  if (!input.structure?.lines.length || !input.compensation) return null;
  try {
    const grossBasic =
      input.periodCalculation?.basicSalary ?? input.compensation.baseSalary;
    const basicSalary =
      input.earningRounding &&
      input.periodCalculation &&
      !input.periodCalculation.monthlyAmountForDates &&
      !input.periodCalculation.fullMonth
        ? PayrollMoney.round(
            grossBasic,
            input.earningRounding.precision,
            input.earningRounding.mode,
          )
        : grossBasic;
    return {
      basic_salary: PayrollMoney.add(basicSalary),
      as_of: input.effectiveFrom,
      ...buildSalaryBreakdown({
        lines: input.structure.lines,
        baseSalary: basicSalary,
        overrides: input.compensation.overrides,
        statutorySchemes: input.statutorySchemes,
        statutoryContext: enrollmentStatutoryContext(input),
        periodComponents: input.periodComponents,
        periodCalculation: input.periodCalculation,
        earningRounding: input.earningRounding,
      }),
    };
  } catch {
    return null;
  }
}

function previewOf(
  breakdown: ReturnType<typeof enrollmentSalaryBreakdown>,
): EnrollmentValidationPreview | null {
  if (!breakdown) return null;
  const category = (value: SalaryComponentCategoryEnum) =>
    value as EnrollmentValidationPreview['lines'][number]['category'];
  return {
    grossPay: breakdown.gross_pay,
    taxableIncome: breakdown.taxable_income,
    totalDeductions: breakdown.total_deductions,
    netPay: breakdown.net_pay,
    employerCost: breakdown.employer_cost,
    lines: [
      ...breakdown.earnings,
      ...breakdown.deductions,
      ...breakdown.employer_contributions,
    ].map((line) => ({
      code: line.component_code,
      name: line.component_name,
      category: category(line.category),
      amount: line.amount,
      ...(line.non_cash ? { nonCash: true } : {}),
      ...(!line.show_on_payslip ? { hiddenOnPayslip: true } : {}),
      ...(line.earning_rule_id == null
        ? {}
        : { earningRuleId: line.earning_rule_id }),
    })),
    statutory: breakdown.statutory_lines.map((line) => ({
      schemeCode: line.scheme_code,
      employeeAmount: line.employee_amount,
      employerAmount: line.employer_amount,
    })),
  };
}

const cents = (value: string) => PayrollMoney.toCents(value);

export function validateEnrollment(
  input: EnrollmentValidationInput,
): EnrollmentValidation {
  const checks: ValidationCheck[] = [];
  const date = input.effectiveFrom;
  const toEnrollment = enrollmentHref(input.enrollmentId);
  const context = enrollmentStatutoryContext(input);
  const add = (
    code: string,
    severity: ValidationCheck['severity'],
    passed: boolean,
    message: string,
    fix?: { hint?: string; href?: string },
  ) =>
    checks.push({
      code,
      severity,
      passed,
      message,
      ...(!passed && fix?.hint ? { fixHint: fix.hint } : {}),
      ...(!passed && fix?.href ? { fixHref: fix.href } : {}),
    });

  // SETUP_COMPLETE
  const firstStep = input.setup.incompleteSteps[0];
  add(
    'SETUP_COMPLETE',
    'ERROR',
    input.setup.complete,
    input.setup.complete
      ? 'Payroll setup is complete.'
      : `Payroll setup is incomplete: ${input.setup.incompleteSteps.map((step) => step.title).join(', ') || 'see the setup overview'}.`,
    {
      hint: 'Finish the payroll setup steps.',
      href: setupHref(firstStep?.key ?? 'overview'),
    },
  );

  // EMPLOYEE_STATUS
  const status = (input.employee.employmentStatus ?? '').toLowerCase();
  const earnedBeforeExit =
    (input.earnedPayrollWindow || Boolean(input.periodCalculation)) &&
    Boolean(
      input.employee.exitDate &&
      date <= input.employee.exitDate &&
      (!input.employee.hireDate || date >= input.employee.hireDate) &&
      [
        'resigned',
        'terminated',
        'retired',
        'deceased',
        'contract_expired',
        'exited',
        'inactive',
      ].includes(status),
    );
  if (status === 'active') {
    add('EMPLOYEE_STATUS', 'ERROR', true, 'The employee is active.');
  } else if (earnedBeforeExit) {
    add(
      'EMPLOYEE_STATUS',
      'ERROR',
      true,
      'The employee has earned pay through the end of employment.',
    );
  } else if (WARNING_EMPLOYMENT_STATUSES.includes(status)) {
    add(
      'EMPLOYEE_STATUS',
      'WARNING',
      false,
      `The employee is ${status}, not active.`,
      {
        hint:
          status === 'onboarding'
            ? 'Complete onboarding before the first payroll run.'
            : 'Confirm the employee should be paid while suspended.',
      },
    );
  } else {
    add(
      'EMPLOYEE_STATUS',
      'ERROR',
      false,
      `The employee is ${status || 'in an unknown status'} and cannot be paid.`,
      { hint: 'End this enrollment instead of activating it.' },
    );
  }

  // EFFECTIVE_DATE
  const dateProblems: string[] = [];
  let dateFix = toEnrollment;
  const enrollmentStart = input.enrollmentStartDate ?? date;
  if (
    input.employee.hireDate &&
    enrollmentStart < input.employee.hireDate &&
    !input.periodCalculation
  )
    dateProblems.push(
      `The enrollment starts on ${enrollmentStart}, before the hire date ${input.employee.hireDate}.`,
    );
  if (!input.calendar) {
    dateProblems.push('The enrollment has no payroll calendar.');
  } else {
    if (input.calendar.status !== String(PayrollCalendarStatusEnum.ACTIVE)) {
      dateProblems.push(`Calendar ${input.calendar.name} is not active.`);
      dateFix = setupHref('calendars');
    }
    if (
      !input.calendar.periods.some(
        (period) => period.startDate <= date && period.endDate >= date,
      )
    ) {
      dateProblems.push(
        `${date} is outside the periods of calendar ${input.calendar.name}.`,
      );
    }
  }
  add(
    'EFFECTIVE_DATE',
    'ERROR',
    !dateProblems.length,
    dateProblems.length
      ? dateProblems.join(' ')
      : `Starts on ${date}, inside calendar ${input.calendar?.name}.`,
    {
      hint: 'Change the effective date or the calendar.',
      href: dateFix,
    },
  );

  // PAYROLL_NUMBER
  const payrollNumber = input.profile?.payrollNumber?.trim() || null;
  add(
    'PAYROLL_NUMBER',
    'ERROR',
    Boolean(payrollNumber) && !input.profile?.payrollNumberDuplicated,
    !input.profile
      ? 'The employee has no payroll profile.'
      : !payrollNumber
        ? 'The payroll number is missing.'
        : input.profile.payrollNumberDuplicated
          ? `Payroll number ${payrollNumber} is used by another employee.`
          : `Payroll number ${payrollNumber}.`,
    { hint: 'Set a unique payroll number.', href: toEnrollment },
  );

  // TIN
  const paye = input.statutorySchemes.some(
    (scheme) =>
      scheme.schemeType === StatutorySchemeTypeEnum.INCOME_TAX &&
      // A missing tax profile is reported separately. Keep the TIN action
      // visible while the employee's applicable rule is still unknown.
      (!context.taxResidencyCode || !statutorySkipReason(scheme, context)),
  );
  add(
    'TIN',
    'ERROR',
    !paye || input.hasVerifiedTaxId,
    !paye
      ? 'No income tax scheme applies, so a TIN is not required.'
      : input.hasVerifiedTaxId
        ? 'A verified TIN is on file in the employee profile.'
        : `Add or verify an employee tax ID in Employee Management that is valid on ${date}.`,
    {
      hint: 'Open the employee’s Identifications section.',
      href: `/dashboard/employees/profile/${encodeURIComponent(input.employee.employeeNumber)}?missing=identifications`,
    },
  );

  // APPROVED_SALARY
  const compensation = input.compensation;
  const salaryApproved =
    !!compensation &&
    APPROVED_COMPENSATION_STATUSES.includes(compensation.status);
  const salaryEffective =
    !!compensation &&
    compensation.effectiveFrom <= date &&
    (!compensation.effectiveTo || compensation.effectiveTo >= date);
  add(
    'APPROVED_SALARY',
    'ERROR',
    salaryApproved && salaryEffective,
    !compensation
      ? 'No approved salary is linked to the enrollment.'
      : !salaryApproved
        ? `The linked salary is ${compensation.status.toLowerCase().replace(/_/g, ' ')}, not approved.`
        : !salaryEffective
          ? `The linked salary runs from ${compensation.effectiveFrom} to ${compensation.effectiveTo ?? 'open'}, not on ${date}.`
          : `Approved salary ${compensation.baseSalary} ${compensation.currency} effective on ${date}.`,
    {
      hint: 'Approve a salary effective on the start date and link it.',
      href: toEnrollment,
    },
  );

  // STRUCTURE_ACTIVE
  const structure = input.structure;
  const structureActive =
    !!structure &&
    structure.status === String(SalaryStructureStatusEnum.ACTIVE);
  add(
    'STRUCTURE_ACTIVE',
    'ERROR',
    structureActive,
    !structure
      ? `Salary structure ${input.structureCode} has no version in force on ${date}.`
      : !structureActive
        ? `Salary structure ${structure.code} v${structure.versionNumber} is ${structure.status.toLowerCase()}.`
        : `Salary structure ${structure.code} v${structure.versionNumber} is active on ${date}.`,
    {
      hint: 'Approve a structure version effective on the start date, or pick another structure.',
      href: setupHref('structures'),
    },
  );

  // MINIMUM_BASIC
  if (!compensation || !structure) {
    add(
      'MINIMUM_BASIC',
      'ERROR',
      false,
      'Cannot compare the salary with the minimum basic without an approved salary and a structure.',
      { href: toEnrollment },
    );
  } else if (!structure.minimumBasic) {
    add(
      'MINIMUM_BASIC',
      'ERROR',
      true,
      `Salary structure ${structure.code} sets no minimum basic.`,
    );
  } else {
    const ok = cents(compensation.baseSalary) >= cents(structure.minimumBasic);
    add(
      'MINIMUM_BASIC',
      'ERROR',
      ok,
      ok
        ? `Base salary ${compensation.baseSalary} meets the minimum basic ${structure.minimumBasic}.`
        : `Base salary ${compensation.baseSalary} is below the minimum basic ${structure.minimumBasic} of ${structure.code}.`,
      {
        hint: 'Raise the salary or use a structure whose minimum fits.',
        href: toEnrollment,
      },
    );
  }

  // GRADE_BAND
  if (!input.gradeCode) {
    add('GRADE_BAND', 'WARNING', true, 'No salary grade is assigned.');
  } else if (!input.grade) {
    add(
      'GRADE_BAND',
      'WARNING',
      false,
      `Salary grade ${input.gradeCode} does not exist or is inactive.`,
      { href: setupHref('grades') },
    );
  } else if (!compensation) {
    add(
      'GRADE_BAND',
      'WARNING',
      false,
      `No salary to compare with grade ${input.grade.code}.`,
      { href: toEnrollment },
    );
  } else {
    const base = cents(compensation.baseSalary);
    const ok =
      base >= cents(input.grade.minimumAmount) &&
      base <= cents(input.grade.maximumAmount);
    add(
      'GRADE_BAND',
      'WARNING',
      ok,
      `Base salary ${compensation.baseSalary} is ${ok ? 'within' : 'outside'} grade ${input.grade.code} (${input.grade.minimumAmount}–${input.grade.maximumAmount}).`,
      { hint: 'Check the grade or the salary.', href: toEnrollment },
    );
  }

  // BANK_ACCOUNT
  if (input.paymentMethod !== String(PayrollPaymentMethodEnum.BANK_TRANSFER)) {
    add(
      'BANK_ACCOUNT',
      'ERROR',
      true,
      `Paid by ${input.paymentMethod.toLowerCase().replace(/_/g, ' ')}; no bank account needed.`,
    );
  } else {
    const owned =
      !!input.bankAccount && input.bankAccount.employeeId === input.employee.id;
    add(
      'BANK_ACCOUNT',
      'ERROR',
      owned,
      !input.bankAccountId
        ? 'Bank transfer needs a bank account.'
        : !owned
          ? 'The bank account does not belong to the employee.'
          : 'Bank account on file.',
      {
        hint: "Pick one of the employee's bank accounts.",
        href: toEnrollment,
      },
    );
  }

  // STATUTORY_MEMBERSHIP
  const open = openMemberships(input);
  const required = input.statutorySchemes.filter(
    (scheme) =>
      scheme.membershipNumberRequired &&
      (!context.pensionMemberships ||
        scheme.schemeType !== StatutorySchemeTypeEnum.PENSION) &&
      !statutorySkipReason(scheme, context),
  );
  const missing = required.filter(
    (scheme) =>
      !open.some(
        (item) =>
          item.schemeCode.trim().toUpperCase() === scheme.schemeCode &&
          Boolean(item.membershipNumber?.trim()),
      ),
  );
  const sectorUnknown =
    !input.employerSector &&
    missing.some((scheme) => scheme.eligibilityRules?.sector);
  add(
    'STATUTORY_MEMBERSHIP',
    'ERROR',
    !missing.length,
    missing.length
      ? `No membership number for ${missing.map((scheme) => scheme.schemeCode).join(', ')} is effective on ${date}.`
      : required.length
        ? `Membership numbers on file for ${required.map((scheme) => scheme.schemeCode).join(', ')}.`
        : 'No applicable scheme requires a membership number.',
    sectorUnknown
      ? {
          hint: 'Set the employer sector so public- and private-sector schemes can be told apart, or add the membership numbers.',
          href: setupHref('general'),
        }
      : {
          hint: 'Review the membership numbers and effective dates in Employee Profile → Statutory Memberships.',
          href: employeePayrollSourceHref(
            input.employee.employeeNumber,
            'statutory-memberships',
          ),
        },
  );

  // NET_PAY
  const breakdown = enrollmentSalaryBreakdown(input);
  if (breakdown?.statutory_problems.length)
    add(
      'STATUTORY_PAY_CYCLE',
      'ERROR',
      false,
      breakdown.statutory_problems.join(' '),
      { href: setupHref('statutory') },
    );
  const preview = previewOf(breakdown);
  if (preview && input.additionalLines?.length) {
    const deductions = input.additionalLines.filter(
      (line) => line.category === 'DEDUCTION',
    );
    const employer = input.additionalLines.filter(
      (line) => line.category === 'EMPLOYER_CONTRIBUTION',
    );
    preview.lines.push(...input.additionalLines);
    preview.totalDeductions = PayrollMoney.add(
      preview.totalDeductions,
      ...deductions.map((line) => line.amount),
    );
    preview.netPay = PayrollMoney.fromCents(
      cents(preview.grossPay) - cents(preview.totalDeductions),
    );
    preview.employerCost = PayrollMoney.add(
      preview.employerCost,
      ...employer.map((line) => line.amount),
    );
  }
  const netSeverity: ValidationCheck['severity'] =
    input.negativeNetSalaryPolicy &&
    input.negativeNetSalaryPolicy !==
      String(NegativeNetSalaryPolicyEnum.BLOCK_PAYROLL)
      ? 'WARNING'
      : 'ERROR';
  add(
    'NET_PAY',
    netSeverity,
    !!preview && cents(preview.netPay) >= 0n,
    !preview
      ? 'The salary preview cannot be built without an approved salary and a structure.'
      : cents(preview.netPay) >= 0n
        ? `Net pay ${preview.netPay}.`
        : `Net pay ${preview.netPay} is negative.`,
    { hint: 'Review the deductions and the salary.', href: toEnrollment },
  );

  // PAYROLL_HOLD
  add(
    'PAYROLL_HOLD',
    'WARNING',
    !input.profile?.payrollHold,
    input.profile?.payrollHold
      ? `Payroll is on hold${input.profile.payrollHoldReason ? `: ${input.profile.payrollHoldReason}` : '.'}`
      : 'Payroll is not on hold.',
    { hint: 'Release the hold when the employee should be paid.' },
  );

  const errorCount = checks.filter(
    (check) => !check.passed && check.severity === 'ERROR',
  ).length;
  return {
    enrollmentId: input.enrollmentId,
    checkedAt: input.checkedAt ?? new Date().toISOString(),
    ready: errorCount === 0,
    errorCount,
    warningCount: checks.filter(
      (check) => !check.passed && check.severity === 'WARNING',
    ).length,
    checks,
    preview,
    statutoryDetails: breakdown?.statutory_lines,
  };
}

/** What is stored in `validation_summary` (the result without the preview). */
export function toValidationSummary(
  validation: EnrollmentValidation,
): EnrollmentValidationSummary {
  return {
    checkedAt: validation.checkedAt,
    ready: validation.ready,
    errorCount: validation.errorCount,
    warningCount: validation.warningCount,
    checks: validation.checks,
  };
}

/** Messages of the failed ERROR checks. */
export function failedErrors(validation: { checks: ValidationCheck[] }) {
  return validation.checks
    .filter((check) => !check.passed && check.severity === 'ERROR')
    .map((check) => check.message);
}
