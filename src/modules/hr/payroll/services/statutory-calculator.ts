import Decimal from 'decimal.js';
import { PayrollMoney } from './payroll-money.util';
import type {
  ApprovedPayeRelief,
  ApprovedPayeTransfer,
} from './paye-approved-inputs';
import {
  PayrollFrequencyEnum,
  StatutoryApplicabilityEnum,
  StatutoryCalculationBaseEnum,
  StatutoryCalculationMethodEnum,
  StatutorySchemeTypeEnum,
} from '../payroll.enums';
import type {
  PayeEarningSource,
  PayeEarningTreatment,
  StatutoryEligibilityRules,
} from '../entities/statutory.entities';
import {
  EmployeeTaxCategory,
  EmployeeTaxResidency,
} from '../../employees/entities/employee-tax-details.entity';

export type TaxBandInput = {
  lowerBound: string;
  upperBound: string | null;
  fixedAmount: string;
  rate: string;
};

export type SubmonthlyFrequency =
  | PayrollFrequencyEnum.WEEKLY
  | PayrollFrequencyEnum.FORTNIGHTLY;

export type StatutoryPayCycleRule = {
  frequency: SubmonthlyFrequency;
  method: 'MONTH_TO_DATE' | 'PER_PAY_RUN';
  baseCeiling: string | null;
  bands: TaxBandInput[];
};

export type StatutoryPayCycleContext = {
  frequency: SubmonthlyFrequency;
  contributionMonth: string;
  payeTransfer?: ApprovedPayeTransfer;
  prior: Pick<
    StatutoryLine,
    | 'scheme_code'
    | 'scheme_type'
    | 'version_id'
    | 'employee_amount'
    | 'employer_amount'
    | 'pay_cycle'
    | 'paye_special'
  >[];
};

const dec = (value: string | number | null | undefined) =>
  new Decimal(
    value === null || value === undefined || value === '' ? 0 : value,
  );

export type TaxBandValidationOptions = {
  requireMatchingFixedAmounts?: boolean;
};

/**
 * Checks a progressive table: bands start at 0, are contiguous and ordered,
 * and only the last band is open-ended. PAYE approval requires each fixed
 * amount after the first band to carry forward the preceding band's tax.
 */
export function taxBandProblems(
  bands: TaxBandInput[],
  { requireMatchingFixedAmounts = false }: TaxBandValidationOptions = {},
) {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!bands.length) {
    errors.push('A progressive scheme needs at least one tax band.');
    return { errors, warnings };
  }
  if (!dec(bands[0].lowerBound).isZero())
    errors.push('The first tax band must start at 0.');
  bands.forEach((band, index) => {
    const label = `Band ${index + 1}`;
    const isLast = index === bands.length - 1;
    if (dec(band.rate).lt(0) || dec(band.rate).gt(100))
      errors.push(`${label}: rate must be between 0 and 100.`);
    if (dec(band.fixedAmount).lt(0))
      errors.push(`${label}: fixed amount cannot be negative.`);
    if (band.upperBound === null && !isLast)
      errors.push(`${label}: only the last band can have no upper limit.`);
    if (band.upperBound !== null && isLast)
      errors.push('The last tax band must have no upper limit.');
    if (band.upperBound !== null && dec(band.upperBound).lte(band.lowerBound))
      errors.push(`${label}: upper limit must be above the lower limit.`);
    if (index > 0) {
      const previous = bands[index - 1];
      if (
        previous.upperBound === null ||
        !dec(previous.upperBound).eq(band.lowerBound)
      ) {
        errors.push(
          `${label} must start where band ${index} ends (${previous.upperBound ?? 'open'}).`,
        );
      } else {
        const expected = dec(previous.fixedAmount)
          .plus(
            dec(previous.upperBound)
              .minus(previous.lowerBound)
              .times(previous.rate)
              .div(100),
          )
          .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        if (!expected.eq(dec(band.fixedAmount))) {
          if (requireMatchingFixedAmounts) {
            errors.push(
              `${label} expects accumulated tax of ${expected.toFixed(2)} from band ${index}. Entered amount is ${band.fixedAmount}.`,
            );
          } else {
            warnings.push(
              `${label}: fixed amount ${band.fixedAmount} differs from the tax due at ${band.lowerBound} (${expected.toFixed(2)}).`,
            );
          }
        }
      }
    }
  });
  return { errors, warnings };
}

/** tax = fixed amount + rate × (income − lower bound) in the income's band. */
export function progressiveTax(income: string, bands: TaxBandInput[]) {
  const amount = dec(income);
  if (amount.lte(0)) return '0.00';
  const band = bands.find(
    (item) =>
      amount.gt(item.lowerBound) &&
      (item.upperBound === null || amount.lte(item.upperBound)),
  );
  if (!band) return '0.00';
  return PayrollMoney.add(
    dec(band.fixedAmount)
      .plus(amount.minus(band.lowerBound).times(band.rate).div(100))
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      .toFixed(2),
  );
}

export type StatutorySchemeInput = {
  schemeCode: string;
  schemeName: string;
  schemeType: StatutorySchemeTypeEnum;
  employeeComponentCode: string | null;
  employerComponentCode: string | null;
  versionId: number | null;
  versionNumber: number | null;
  membershipNumberRequired?: boolean;
  calculationMethod: StatutoryCalculationMethodEnum;
  calculationBase: StatutoryCalculationBaseEnum;
  employeeRate: string | null;
  employerRate: string | null;
  baseCeiling: string | null;
  applicability: StatutoryApplicabilityEnum;
  eligibilityRules: StatutoryEligibilityRules | null;
  deductBeforePaye: boolean;
  generatesLiability: boolean;
  remittanceDueRule?: import('../entities/statutory.entities').StatutorySchemeVersion['remittanceDueRule'];
  legalReference?: string | null;
  bands: TaxBandInput[];
  payCycleRules?: StatutoryPayCycleRule[];
  payeEarningTreatments?: PayeEarningTreatment[];
};

/** Earnings bases, built from components' inclusion flags. */
export type StatutoryEarnings = {
  gross: string;
  basic: string;
  /** Earnings flagged include_in_paye. */
  payeEarnings: string;
  separatePaye?: PayeSpecialAssessment;
  pensionable: string;
  sdlBase: string;
  wcfBase: string;
  consolidatedSalary?: string;
};

export type StatutoryEmployeeContext = {
  authorizedPreTaxDeductions?: string;
  /** Scheme codes the employee is a member of (membership number on file). */
  memberships: string[];
  pensionMemberships?: readonly PensionMembershipEvidence[];
  pensionJurisdiction?: string;
  pensionMembershipDate?: string;
  loanBeneficiary: boolean;
  loanSchemeCodes?: string[];
  studentLoanLimits?: Record<
    string,
    { id: number; remaining: string; installment?: string }
  >;
  employmentType?: string | null;
  taxResidencyCode?: string | null;
  employmentTaxCategory?: string | null;
  requirePayeCoverage?: boolean;
  payeJurisdiction?: string;
  historicalArrearsComponents?: readonly string[];
  payeReliefs?: ApprovedPayeRelief[];
  employerHeadcount?: number | null;
  employerSector?: 'PUBLIC' | 'PRIVATE' | null;
  payCycle?: StatutoryPayCycleContext;
};

export type PensionMembershipEvidence = {
  schemeCode: string;
  membershipNumber: string | null;
  verifiedAt: Date | null;
  verificationReference: string | null;
};

export function pensionFundJurisdiction(schemeCode: string) {
  switch (schemeCode) {
    case 'NSSF':
    case 'PSSSF':
      return 'TZ_MAINLAND';
    case 'ZSSF':
      return 'TZ_ZANZIBAR';
    default:
      return undefined;
  }
}

/** Empty employment categories on older PAYE versions cover primary employment. */
export function payeEmploymentCategories(
  rules?: StatutoryEligibilityRules | null,
) {
  return rules?.employment_tax_categories?.length
    ? rules.employment_tax_categories
    : [EmployeeTaxCategory.PRIMARY_EMPLOYMENT];
}

export function payeCoverageOverlaps(
  left?: StatutoryEligibilityRules | null,
  right?: StatutoryEligibilityRules | null,
) {
  const intersects = (first?: string[] | null, second?: string[] | null) =>
    !first?.length ||
    !second?.length ||
    first.some((item) => second.includes(item));
  const residenciesOverlap = Object.values(EmployeeTaxResidency).some(
    (code) =>
      (!left?.tax_residency_codes?.length ||
        left.tax_residency_codes.includes(code)) &&
      (!right?.tax_residency_codes?.length ||
        right.tax_residency_codes.includes(code)),
  );
  return (
    (!left?.sector || !right?.sector || left.sector === right.sector) &&
    intersects(left?.employment_types, right?.employment_types) &&
    residenciesOverlap &&
    intersects(payeEmploymentCategories(left), payeEmploymentCategories(right))
  );
}

export type PayeSpecialAssessment = {
  taxable_base: string;
  withholding: string;
  earnings?: {
    source: PayeEarningSource;
    component_code: string | null;
    gross: string;
  }[];
};

export type StatutoryLine = {
  scheme_code: string;
  scheme_name: string;
  scheme_type: StatutorySchemeTypeEnum;
  version_id: number | null;
  version_number: number | null;
  calculation_base: StatutoryCalculationBaseEnum;
  base_amount: string;
  employee_amount: string;
  employer_amount: string;
  employee_component_code: string | null;
  employer_component_code: string | null;
  deduct_before_paye: boolean;
  generates_liability: boolean;
  remittance_due_rule?: StatutorySchemeInput['remittanceDueRule'];
  legal_reference?: string | null;
  loan_statement_id?: number;
  paye_special?: PayeSpecialAssessment;
  paye_ordinary_before_reliefs?: string;
  paye_reliefs?: {
    id: number;
    relief_code: string;
    amount: string;
    approved_limit?: string;
  }[];
  pay_cycle?: {
    frequency: SubmonthlyFrequency;
    method: StatutoryPayCycleRule['method'];
    contribution_month: string;
    eligible_base: string;
    transfer_review_id?: number;
  };
};

/**
 * Why a scheme does not apply to an employee (applicability, employer
 * headcount, employment type, tax residency and employer sector rules), or
 * null when it applies. Used by the calculator and by enrollment validation.
 */
export function statutorySkipReason(
  scheme: Pick<
    StatutorySchemeInput,
    'schemeCode' | 'schemeType' | 'applicability' | 'eligibilityRules'
  >,
  context: StatutoryEmployeeContext,
): string | null {
  const rules = scheme.eligibilityRules ?? {};
  if (rules.employer_exemption_reference)
    return `Employer exemption: ${rules.employer_exemption_reference}`;
  const requirePayeDetails =
    scheme.schemeType === StatutorySchemeTypeEnum.INCOME_TAX &&
    context.requirePayeCoverage;
  switch (scheme.applicability) {
    case StatutoryApplicabilityEnum.ENROLLED_MEMBERS:
      if (!context.memberships.includes(scheme.schemeCode))
        return 'Employee is not a member of this scheme.';
      break;
    case StatutoryApplicabilityEnum.LOAN_BENEFICIARIES: {
      const loanSchemes = context.loanSchemeCodes;
      const isBeneficiary = loanSchemes
        ? loanSchemes.includes(scheme.schemeCode)
        : context.loanBeneficiary;
      if (!isBeneficiary) return 'Employee is not a loan beneficiary.';
      break;
    }
    default:
      break;
  }
  if (
    rules.minimum_employer_headcount &&
    context.employerHeadcount !== null &&
    context.employerHeadcount !== undefined &&
    context.employerHeadcount < rules.minimum_employer_headcount
  )
    return `Applies to employers with at least ${rules.minimum_employer_headcount} employees.`;
  if (
    rules.employment_types?.length &&
    ((context.employmentType &&
      !rules.employment_types.includes(context.employmentType)) ||
      (!context.employmentType && requirePayeDetails))
  )
    return context.employmentType
      ? `Not applicable to ${context.employmentType} employment.`
      : 'Employment type is required for this PAYE rule.';
  if (
    rules.tax_residency_codes?.length &&
    context.taxResidencyCode !== undefined &&
    (!context.taxResidencyCode ||
      !rules.tax_residency_codes.includes(context.taxResidencyCode))
  )
    return context.taxResidencyCode
      ? `Not applicable to tax residency ${context.taxResidencyCode}.`
      : 'Tax residency is required for this scheme.';
  if (rules.employment_tax_categories?.length) {
    const category = context.employmentTaxCategory;
    if (!category || !rules.employment_tax_categories.includes(category)) {
      return 'A different employment tax category applies.';
    }
  } else if (
    scheme.schemeType === StatutorySchemeTypeEnum.INCOME_TAX &&
    context.employmentTaxCategory &&
    !payeEmploymentCategories(rules).includes(context.employmentTaxCategory)
  ) {
    return 'Secondary employment needs an explicitly approved PAYE rule.';
  }
  if (
    rules.sector &&
    ((context.employerSector && rules.sector !== context.employerSector) ||
      (!context.employerSector && requirePayeDetails))
  )
    return `Applies to ${rules.sector.toLowerCase()}-sector employers only.`;
  return null;
}

/** Schemes are scoped to the employee's branch and approved rule date by the caller. */
export function selectPensionScheme(
  schemes: StatutorySchemeInput[],
  context: StatutoryEmployeeContext,
): {
  scheme?: StatutorySchemeInput;
  problem?: string;
  missingCodes?: string[];
} {
  const membershipEvidence = context.pensionMemberships;
  const inBranch = (code: string) => {
    const fundJurisdiction = pensionFundJurisdiction(code);
    return (
      !context.pensionJurisdiction ||
      !fundJurisdiction ||
      fundJurisdiction === context.pensionJurisdiction
    );
  };
  const pensions = schemes.filter(
    ({ schemeType, schemeCode }) =>
      schemeType === StatutorySchemeTypeEnum.PENSION && inBranch(schemeCode),
  );
  const eligible = pensions.filter(
    (scheme) =>
      !statutorySkipReason(scheme, {
        ...context,
        memberships: [...context.memberships, scheme.schemeCode],
      }),
  );
  const requiresMembership = (scheme: StatutorySchemeInput) =>
    scheme.applicability === StatutoryApplicabilityEnum.ENROLLED_MEMBERS ||
    (!!membershipEvidence &&
      (Boolean(pensionFundJurisdiction(scheme.schemeCode)) ||
        scheme.membershipNumberRequired));
  const matching = eligible.filter((scheme) =>
    requiresMembership(scheme)
      ? context.memberships.includes(scheme.schemeCode)
      : !statutorySkipReason(scheme, context),
  );
  const jurisdiction = context.pensionJurisdiction
    ? ` in ${context.pensionJurisdiction}`
    : '';
  if (matching.length > 1) {
    const rules = matching.map(({ schemeCode, versionNumber }) =>
      versionNumber === null ? schemeCode : `${schemeCode} v${versionNumber}`,
    );
    return {
      problem: `Multiple approved pension rules apply${jurisdiction} (${rules.join(', ')}). Review the effective enrollments and approved rates so only one fund applies.`,
    };
  }
  const scheme = matching[0];
  if (!scheme) {
    if (membershipEvidence) {
      const missingCodes = [
        ...new Set(
          eligible
            .filter(requiresMembership)
            .map(({ schemeCode }) => schemeCode),
        ),
      ];
      if (missingCodes.length)
        return {
          missingCodes,
          problem: `Record an effective pension membership${jurisdiction} for ${missingCodes.join(' or ')}.`,
        };
      const hasLocalEnrollment = membershipEvidence.some(
        ({ schemeCode }) =>
          inBranch(schemeCode) &&
          (pensionFundJurisdiction(schemeCode) ||
            pensions.some((item) => item.schemeCode === schemeCode)),
      );
      if (
        hasLocalEnrollment ||
        (context.pensionJurisdiction && !pensions.length)
      )
        return {
          problem: `No approved pension rule applies to this employee${jurisdiction} on the calculation date.`,
        };
    }
    return {};
  }
  if (membershipEvidence && requiresMembership(scheme)) {
    const records = membershipEvidence.filter(
      ({ schemeCode }) => schemeCode === scheme.schemeCode,
    );
    if (records.length > 1)
      return {
        problem: `Multiple ${scheme.schemeCode} membership records are effective on the calculation date. Review the membership dates.`,
      };
    const record = records[0];
    const membershipDate = context.pensionMembershipDate;
    if (
      !record?.membershipNumber?.trim() &&
      (scheme.membershipNumberRequired ||
        pensionFundJurisdiction(scheme.schemeCode))
    )
      return {
        problem: membershipDate
          ? `The ${scheme.schemeCode} membership effective on ${membershipDate} has no membership number.`
          : `The effective ${scheme.schemeCode} membership needs a membership number.`,
      };
    if (!record?.verifiedAt || !record.verificationReference?.trim())
      return {
        problem: membershipDate
          ? `The ${scheme.schemeCode} membership effective on ${membershipDate} still needs verification.`
          : `Verify the effective ${scheme.schemeCode} membership before calculating pension.`,
      };
  }
  return { scheme };
}

function baseAmount(
  base: StatutoryCalculationBaseEnum,
  earnings: StatutoryEarnings,
  taxableIncome: string,
) {
  switch (base) {
    case StatutoryCalculationBaseEnum.GROSS:
      return earnings.gross;
    case StatutoryCalculationBaseEnum.BASIC:
      return earnings.basic;
    case StatutoryCalculationBaseEnum.PENSIONABLE:
      return earnings.pensionable;
    case StatutoryCalculationBaseEnum.SDL_BASE:
      return earnings.sdlBase;
    case StatutoryCalculationBaseEnum.WCF_BASE:
      return earnings.wcfBase;
    case StatutoryCalculationBaseEnum.CONSOLIDATED_SALARY:
      return earnings.consolidatedSalary ?? '0.00';
    case StatutoryCalculationBaseEnum.TAXABLE_INCOME:
      return taxableIncome;
  }
}

function capped(amount: string, ceiling: string | null) {
  return ceiling === null ? amount : PayrollMoney.min(amount, ceiling);
}

function nonnegative(amount: string) {
  return PayrollMoney.toCents(amount) < 0n ? '0.00' : amount;
}

type StatutoryAmounts = { employee: string; employer: string };

function amountsForBase(
  scheme: StatutorySchemeInput,
  base: string,
  bands = scheme.bands,
): StatutoryAmounts {
  if (scheme.calculationMethod === StatutoryCalculationMethodEnum.PROGRESSIVE)
    return { employee: progressiveTax(base, bands), employer: '0.00' };
  return {
    employee: scheme.employeeRate
      ? PayrollMoney.multiplyPercent(base, scheme.employeeRate)
      : '0.00',
    employer: scheme.employerRate
      ? PayrollMoney.multiplyPercent(base, scheme.employerRate)
      : '0.00',
  };
}

function amountsForPayCycle(
  scheme: StatutorySchemeInput,
  eligibleBase: string,
  cycle: StatutoryPayCycleContext,
) {
  const rule = scheme.payCycleRules?.find(
    ({ frequency }) => frequency === cycle.frequency,
  );
  if (!rule)
    return {
      error: `${scheme.schemeCode} needs an approved ${cycle.frequency.toLowerCase()} calculation rule.`,
    } as const;
  const transfer =
    scheme.schemeType === StatutorySchemeTypeEnum.INCOME_TAX
      ? cycle.payeTransfer
      : undefined;
  const carry = transfer?.method === 'CARRY_FORWARD';
  if (carry && rule.method !== 'MONTH_TO_DATE')
    return {
      error:
        'An approved PAYE carry-forward requires a month-to-date withholding rule.',
    } as const;
  const previous = cycle.prior.filter(
    (line) =>
      line.scheme_code === scheme.schemeCode ||
      (carry && line.scheme_type === StatutorySchemeTypeEnum.INCOME_TAX),
  );
  if (
    previous.some(
      (line) =>
        !line.pay_cycle ||
        line.pay_cycle.frequency !== cycle.frequency ||
        line.pay_cycle.contribution_month !== cycle.contributionMonth ||
        (line.scheme_code === scheme.schemeCode &&
          line.pay_cycle.method !== rule.method) ||
        (line.scheme_code === scheme.schemeCode &&
          rule.method === 'MONTH_TO_DATE' &&
          line.version_id !== scheme.versionId),
    )
  )
    return {
      error: `${scheme.schemeCode} changed pay-cycle treatment during ${cycle.contributionMonth}. Reconcile the previously posted statutory amounts before continuing.`,
    } as const;

  const payCycle = {
    frequency: cycle.frequency,
    method: rule.method,
    contribution_month: cycle.contributionMonth,
    eligible_base: eligibleBase,
    ...(transfer && { transfer_review_id: transfer.id }),
  };
  if (rule.method === 'PER_PAY_RUN') {
    const base = capped(nonnegative(eligibleBase), rule.baseCeiling);
    return { base, ...amountsForBase(scheme, base, rule.bands), payCycle };
  }

  const previousBase = PayrollMoney.add(
    ...previous.map((line) => line.pay_cycle!.eligible_base),
  );
  const base = capped(
    nonnegative(PayrollMoney.add(previousBase, eligibleBase)),
    scheme.baseCeiling,
  );
  const cumulative = amountsForBase(scheme, base);
  const employee =
    PayrollMoney.toCents(cumulative.employee) -
    previous.reduce(
      (total, line) =>
        total +
        PayrollMoney.toCents(line.employee_amount) -
        PayrollMoney.toCents(line.paye_special?.withholding),
      0n,
    );
  const employer =
    PayrollMoney.toCents(cumulative.employer) -
    previous.reduce(
      (total, line) => total + PayrollMoney.toCents(line.employer_amount),
      0n,
    );
  if (employee < 0n || employer < 0n)
    return {
      error: `${scheme.schemeCode} requires a statutory correction for ${cycle.contributionMonth} before the current run can be posted.`,
    } as const;
  return {
    base: nonnegative(
      PayrollMoney.fromCents(
        PayrollMoney.toCents(base) -
          PayrollMoney.toCents(
            capped(nonnegative(previousBase), scheme.baseCeiling),
          ),
      ),
    ),
    employee: PayrollMoney.fromCents(employee),
    employer: PayrollMoney.fromCents(employer),
    payCycle,
  };
}

/** Replays an assessed scheme on recorded earnings without resolving employee eligibility again. */
export function calculateStatutoryCharge(
  scheme: StatutorySchemeInput,
  eligibleBase: string,
  cycle?: StatutoryPayCycleContext,
) {
  if (cycle) return amountsForPayCycle(scheme, eligibleBase, cycle);
  const base = capped(eligibleBase, scheme.baseCeiling);
  return { base, ...amountsForBase(scheme, base) };
}

/**
 * Calculates statutory deductions and employer contributions for one
 * employee pay run. Percentage schemes run first; employee contributions marked
 * deduct-before-PAYE reduce taxable income; progressive schemes (PAYE) run on
 * taxable income last.
 */
export function calculateStatutoryObligations(
  schemes: StatutorySchemeInput[],
  earnings: StatutoryEarnings,
  context: StatutoryEmployeeContext,
) {
  const lines: StatutoryLine[] = [];
  const problems: string[] = [];
  const skipped: { scheme_code: string; reason: string }[] = [];
  const missingTaxDetails =
    context.requirePayeCoverage &&
    (!Object.values<string>(EmployeeTaxResidency).includes(
      context.taxResidencyCode ?? '',
    ) ||
      !Object.values<string>(EmployeeTaxCategory).includes(
        context.employmentTaxCategory ?? '',
      ));
  const incomeTaxSchemes = schemes.filter(
    ({ schemeType }) => schemeType === StatutorySchemeTypeEnum.INCOME_TAX,
  );
  const applicableTax = missingTaxDetails
    ? []
    : incomeTaxSchemes.filter(
        (scheme) => !statutorySkipReason(scheme, context),
      );
  const overlappingTax = applicableTax.length > 1;
  if (missingTaxDetails) {
    problems.push(
      'Effective tax residency and employment tax category are required to select a PAYE rule.',
    );
  } else if (overlappingTax) {
    problems.push(
      `More than one approved PAYE rule applies (${applicableTax.map(({ schemeCode }) => schemeCode).join(', ')}). Make the eligibility rules mutually exclusive.`,
    );
  } else if (context.requirePayeCoverage && !applicableTax.length) {
    problems.push(
      `No approved PAYE rule applies to ${context.taxResidencyCode} / ${context.employmentTaxCategory} in ${context.payeJurisdiction ?? 'the payroll jurisdiction'} on the calculation date.`,
    );
  }
  const blockedTax = missingTaxDetails
    ? incomeTaxSchemes
    : overlappingTax
      ? applicableTax
      : [];
  const pension = selectPensionScheme(schemes, context);
  if (pension.problem) problems.push(pension.problem);
  const calculable = schemes.filter((scheme) => {
    if (scheme.schemeType !== StatutorySchemeTypeEnum.PENSION)
      return !blockedTax.includes(scheme);
    if (scheme === pension.scheme) return true;
    skipped.push({
      scheme_code: scheme.schemeCode,
      reason:
        statutorySkipReason(scheme, context) ??
        pension.problem ??
        'The employee is enrolled in a different pension fund.',
    });
    return false;
  });
  const percentage = calculable.filter(
    (item) =>
      item.calculationMethod === StatutoryCalculationMethodEnum.PERCENTAGE,
  );
  const progressive = calculable.filter(
    (item) =>
      item.calculationMethod === StatutoryCalculationMethodEnum.PROGRESSIVE,
  );

  const line = (
    scheme: StatutorySchemeInput,
    base: string,
    employeeAmount: string,
    employerAmount: string,
    payCycle?: StatutoryLine['pay_cycle'],
  ): StatutoryLine => ({
    scheme_code: scheme.schemeCode,
    scheme_name: scheme.schemeName,
    scheme_type: scheme.schemeType,
    version_id: scheme.versionId,
    version_number: scheme.versionNumber,
    calculation_base: scheme.calculationBase,
    base_amount: base,
    employee_amount: employeeAmount,
    employer_amount: employerAmount,
    employee_component_code: scheme.employeeComponentCode,
    employer_component_code: scheme.employerComponentCode,
    deduct_before_paye: scheme.deductBeforePaye,
    generates_liability: scheme.generatesLiability,
    remittance_due_rule: scheme.remittanceDueRule,
    legal_reference: scheme.legalReference,
    ...(payCycle ? { pay_cycle: payCycle } : {}),
  });

  const append = (scheme: StatutorySchemeInput, eligibleBase: string) => {
    const amounts = calculateStatutoryCharge(
      scheme,
      eligibleBase,
      context.payCycle,
    );
    if ('error' in amounts && amounts.error !== undefined) {
      problems.push(amounts.error);
      return '0.00';
    }
    const limit =
      scheme.schemeType === StatutorySchemeTypeEnum.STUDENT_LOAN
        ? context.studentLoanLimits?.[scheme.schemeCode]
        : undefined;
    const employee = limit
      ? PayrollMoney.min(
          nonnegative(amounts.employee),
          limit.installment == null
            ? limit.remaining
            : PayrollMoney.min(limit.remaining, limit.installment),
        )
      : amounts.employee;
    const result = line(
      scheme,
      amounts.base,
      employee,
      amounts.employer,
      'payCycle' in amounts ? amounts.payCycle : undefined,
    );
    if (
      scheme.schemeType === StatutorySchemeTypeEnum.INCOME_TAX &&
      earnings.separatePaye
    ) {
      result.paye_special = earnings.separatePaye;
      result.employee_amount = PayrollMoney.add(
        employee,
        earnings.separatePaye.withholding,
      );
    }
    if (limit) result.loan_statement_id = limit.id;
    lines.push(result);
    return employee;
  };

  let preTaxDeductions = context.authorizedPreTaxDeductions ?? '0.00';
  for (const scheme of percentage) {
    const reason = statutorySkipReason(scheme, context);
    if (reason) {
      skipped.push({ scheme_code: scheme.schemeCode, reason });
      continue;
    }
    if (
      scheme.calculationBase === StatutoryCalculationBaseEnum.TAXABLE_INCOME
    ) {
      skipped.push({
        scheme_code: scheme.schemeCode,
        reason: 'Percentage schemes cannot use taxable income as their base.',
      });
      continue;
    }
    const employee = append(
      scheme,
      baseAmount(scheme.calculationBase, earnings, '0.00'),
    );
    if (scheme.deductBeforePaye)
      preTaxDeductions = PayrollMoney.add(preTaxDeductions, employee);
  }

  let taxableRaw = PayrollMoney.add(
    earnings.payeEarnings,
    `-${preTaxDeductions}`,
  );
  const ordinaryBeforeReliefs = taxableRaw;
  const payableIncomeTax =
    applicableTax.length === 1 ? applicableTax[0] : undefined;
  const reliefs: NonNullable<StatutoryLine['paye_reliefs']> = [];
  if (payableIncomeTax && context.payeReliefs?.length) {
    if (
      payableIncomeTax.calculationBase !==
      StatutoryCalculationBaseEnum.TAXABLE_INCOME
    )
      problems.push(
        'The approved PAYE relief requires a rule based on taxable income.',
      );
    else {
      for (const relief of context.payeReliefs) {
        const approvedLimit = PayrollMoney.min(
          relief.amount,
          relief.maximum_per_payment,
        );
        const amount = PayrollMoney.min(nonnegative(taxableRaw), approvedLimit);
        taxableRaw = PayrollMoney.add(taxableRaw, `-${amount}`);
        reliefs.push({
          id: relief.id,
          relief_code: relief.relief_code,
          amount,
          approved_limit: approvedLimit,
        });
      }
    }
  }
  const taxableIncome =
    PayrollMoney.toCents(taxableRaw) < 0n ? '0.00' : taxableRaw;

  for (const scheme of progressive) {
    const reason = statutorySkipReason(scheme, context);
    if (reason) {
      skipped.push({ scheme_code: scheme.schemeCode, reason });
      continue;
    }
    append(
      scheme,
      baseAmount(
        scheme.calculationBase,
        earnings,
        context.payCycle ? taxableRaw : taxableIncome,
      ),
    );
  }

  const currentWithholding = lines.find(
    ({ scheme_type }) => scheme_type === StatutorySchemeTypeEnum.INCOME_TAX,
  );
  if (currentWithholding && reliefs.length)
    currentWithholding.paye_reliefs = reliefs;
  if (
    currentWithholding?.calculation_base ===
    StatutoryCalculationBaseEnum.TAXABLE_INCOME
  )
    currentWithholding.paye_ordinary_before_reliefs = ordinaryBeforeReliefs;

  const priorTaxes =
    context.payCycle?.prior.filter(
      ({ scheme_type }) => scheme_type === StatutorySchemeTypeEnum.INCOME_TAX,
    ) ?? [];
  if (
    !context.payCycle?.payeTransfer &&
    priorTaxes.some((prior) =>
      lines.some(
        (line) =>
          line.scheme_type === prior.scheme_type &&
          line.scheme_code !== prior.scheme_code,
      ),
    )
  )
    problems.push(
      'The applicable PAYE scheme changed in the same payment month. Reconcile the earlier payroll before continuing.',
    );

  return {
    taxable_income: PayrollMoney.add(
      taxableIncome,
      earnings.separatePaye?.taxable_base,
    ),
    pre_tax_deductions: preTaxDeductions,
    lines,
    skipped,
    problems,
    total_employee_deductions: PayrollMoney.add(
      ...lines.map((item) => item.employee_amount),
    ),
    total_employer_contributions: PayrollMoney.add(
      ...lines.map((item) => item.employer_amount),
    ),
  };
}
