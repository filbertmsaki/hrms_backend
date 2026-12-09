import Decimal from 'decimal.js';
import { PayrollMoney } from './payroll-money.util';
import {
  StatutoryApplicabilityEnum,
  StatutoryCalculationBaseEnum,
  StatutoryCalculationMethodEnum,
  StatutorySchemeTypeEnum,
} from '../payroll.enums';
import type { StatutoryEligibilityRules } from '../entities/statutory.entities';

export type TaxBandInput = {
  lowerBound: string;
  upperBound: string | null;
  fixedAmount: string;
  rate: string;
};

const dec = (value: string | number | null | undefined) =>
  new Decimal(
    value === null || value === undefined || value === '' ? 0 : value,
  );

/**
 * Checks a progressive table: bands start at 0, are contiguous and ordered,
 * and only the last band is open-ended. A fixed amount that does not equal
 * the tax due at the band's lower bound is reported as a warning.
 */
export function taxBandProblems(bands: TaxBandInput[]) {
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
        const expected = dec(previous.fixedAmount).plus(
          dec(previous.upperBound)
            .minus(previous.lowerBound)
            .times(previous.rate)
            .div(100),
        );
        if (!expected.toDecimalPlaces(2).eq(dec(band.fixedAmount)))
          warnings.push(
            `${label}: fixed amount ${band.fixedAmount} differs from the tax due at ${band.lowerBound} (${expected.toFixed(2)}).`,
          );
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
};

/** Earnings bases, built from components' inclusion flags. */
export type StatutoryEarnings = {
  gross: string;
  basic: string;
  /** Earnings flagged include_in_paye. */
  payeEarnings: string;
  pensionable: string;
  sdlBase: string;
  wcfBase: string;
};

export type StatutoryEmployeeContext = {
  /** Scheme codes the employee is a member of (membership number on file). */
  memberships: string[];
  loanBeneficiary: boolean;
  loanSchemeCodes?: string[];
  employmentType?: string | null;
  taxResidencyCode?: string | null;
  employerHeadcount?: number | null;
  employerSector?: 'PUBLIC' | 'PRIVATE' | null;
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
};

/**
 * Why a scheme does not apply to an employee (applicability, employer
 * headcount, employment type, tax residency and employer sector rules), or
 * null when it applies. Used by the calculator and by enrollment validation.
 */
export function statutorySkipReason(
  scheme: StatutorySchemeInput,
  context: StatutoryEmployeeContext,
): string | null {
  const rules = scheme.eligibilityRules ?? {};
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
    context.employmentType &&
    !rules.employment_types.includes(context.employmentType)
  )
    return `Not applicable to ${context.employmentType} employment.`;
  if (
    rules.tax_residency_codes?.length &&
    context.taxResidencyCode &&
    !rules.tax_residency_codes.includes(context.taxResidencyCode)
  )
    return `Not applicable to tax residency ${context.taxResidencyCode}.`;
  if (
    rules.sector &&
    context.employerSector &&
    rules.sector !== context.employerSector
  )
    return `Applies to ${rules.sector.toLowerCase()}-sector employers only.`;
  return null;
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
    case StatutoryCalculationBaseEnum.TAXABLE_INCOME:
      return taxableIncome;
  }
}

function capped(amount: string, ceiling: string | null) {
  return ceiling === null ? amount : PayrollMoney.min(amount, ceiling);
}

/**
 * Calculates statutory deductions and employer contributions for one
 * employee-month. Percentage schemes run first; employee contributions marked
 * deduct-before-PAYE reduce taxable income; progressive schemes (PAYE) run on
 * taxable income last.
 */
export function calculateStatutoryObligations(
  schemes: StatutorySchemeInput[],
  earnings: StatutoryEarnings,
  context: StatutoryEmployeeContext,
) {
  const lines: StatutoryLine[] = [];
  const skipped: { scheme_code: string; reason: string }[] = [];
  const percentage = schemes.filter(
    (item) =>
      item.calculationMethod === StatutoryCalculationMethodEnum.PERCENTAGE,
  );
  const progressive = schemes.filter(
    (item) =>
      item.calculationMethod === StatutoryCalculationMethodEnum.PROGRESSIVE,
  );

  const line = (
    scheme: StatutorySchemeInput,
    base: string,
    employeeAmount: string,
    employerAmount: string,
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
  });

  let preTaxDeductions = '0.00';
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
    const base = capped(
      baseAmount(scheme.calculationBase, earnings, '0.00'),
      scheme.baseCeiling,
    );
    const employee = scheme.employeeRate
      ? PayrollMoney.multiplyPercent(base, scheme.employeeRate)
      : '0.00';
    const employer = scheme.employerRate
      ? PayrollMoney.multiplyPercent(base, scheme.employerRate)
      : '0.00';
    if (scheme.deductBeforePaye)
      preTaxDeductions = PayrollMoney.add(preTaxDeductions, employee);
    lines.push(line(scheme, base, employee, employer));
  }

  const taxableRaw = PayrollMoney.add(
    earnings.payeEarnings,
    `-${preTaxDeductions}`,
  );
  const taxableIncome =
    PayrollMoney.toCents(taxableRaw) < 0n ? '0.00' : taxableRaw;

  for (const scheme of progressive) {
    const reason = statutorySkipReason(scheme, context);
    if (reason) {
      skipped.push({ scheme_code: scheme.schemeCode, reason });
      continue;
    }
    const base = capped(
      baseAmount(scheme.calculationBase, earnings, taxableIncome),
      scheme.baseCeiling,
    );
    lines.push(line(scheme, base, progressiveTax(base, scheme.bands), '0.00'));
  }

  return {
    taxable_income: taxableIncome,
    pre_tax_deductions: preTaxDeductions,
    lines,
    skipped,
    total_employee_deductions: PayrollMoney.add(
      ...lines.map((item) => item.employee_amount),
    ),
    total_employer_contributions: PayrollMoney.add(
      ...lines.map((item) => item.employer_amount),
    ),
  };
}
