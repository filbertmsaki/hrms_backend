import { BadRequestException } from '@nestjs/common';
import type { SalaryComponentOverride } from '../../employee-movements/entities/employee-compensation-version.entity';
import type { SalaryComponent } from '../entities/salary-component.entity';
import type { SalaryStructureLine } from '../entities/salary-structure.entities';
import {
  SalaryComponentBaseEnum,
  SalaryComponentCalculationEnum,
  SalaryComponentCategoryEnum,
} from '../payroll.enums';
import { PayrollMoney } from './payroll-money.util';
import type { PayrollPeriodCalculation } from './payroll-proration';
import {
  calculateStatutoryObligations,
  StatutoryEmployeeContext,
  StatutorySchemeInput,
} from './statutory-calculator';

/** Methods whose amount is only known when a period is processed. */
const PERIOD_METHODS = new Set([
  SalaryComponentCalculationEnum.HOURLY_FORMULA,
  SalaryComponentCalculationEnum.DAILY_RATE,
  SalaryComponentCalculationEnum.VARIABLE,
  SalaryComponentCalculationEnum.CALCULATED,
  SalaryComponentCalculationEnum.INSTALMENT,
  SalaryComponentCalculationEnum.POLICY_BASED,
]);

const NOT_OVERRIDABLE = new Set([
  SalaryComponentCalculationEnum.EMPLOYEE_SPECIFIC,
  SalaryComponentCalculationEnum.STATUTORY,
]);

export type SalaryOverrideInput = {
  component_code: string;
  amount?: string | null;
  rate?: string | null;
  excluded?: boolean;
};

/** Component facts override validation needs, keyed by component code. */
export type OverridableComponents = Map<
  string,
  Pick<SalaryComponent, 'allowEmployeeOverride' | 'calculationMethod'>
>;

const hasValue = (value: string | null | undefined): value is string =>
  value !== null && value !== undefined && String(value).trim() !== '';

/**
 * Validates employee overrides against a structure's components and returns
 * them keyed by code, or null when there are none. Only components that allow
 * employee-level overrides accept them; employee-specific (basic) and
 * statutory amounts never do.
 */
export function normalizeSalaryOverrideInputs(
  overrides: SalaryOverrideInput[],
  structureComponents: OverridableComponents,
  structureCode: string,
): Record<string, SalaryComponentOverride> | null {
  const result: Record<string, SalaryComponentOverride> = {};
  for (const item of overrides) {
    const code = item.component_code.trim().toUpperCase();
    const component = structureComponents.get(code);
    if (!component)
      throw new BadRequestException(
        `${code} is not part of salary structure ${structureCode}.`,
      );
    if (NOT_OVERRIDABLE.has(component.calculationMethod))
      throw new BadRequestException(
        component.calculationMethod ===
          SalaryComponentCalculationEnum.EMPLOYEE_SPECIFIC
          ? `${code} cannot be overridden; change the base salary instead.`
          : `${code} is statutory and cannot be overridden.`,
      );
    if (!component.allowEmployeeOverride)
      throw new BadRequestException(
        `${code} does not allow employee-level overrides.`,
      );
    if (result[code])
      throw new BadRequestException(`Duplicate override for ${code}.`);
    if (!item.excluded && !hasValue(item.amount) && !hasValue(item.rate))
      throw new BadRequestException(
        `Override for ${code} needs an amount, a rate, or excluded=true.`,
      );
    if (hasValue(item.amount)) {
      const amount = Number(item.amount);
      if (!Number.isFinite(amount) || amount < 0)
        throw new BadRequestException(`${code} override amount is invalid.`);
    }
    if (hasValue(item.rate)) {
      const rate = Number(item.rate);
      if (!Number.isFinite(rate) || rate < 0 || rate > 1000)
        throw new BadRequestException(
          `${code} override rate must be a percentage between 0 and 1000.`,
        );
    }
    result[code] = {
      amount: hasValue(item.amount) ? item.amount : null,
      rate: hasValue(item.rate) ? item.rate : null,
      excluded: item.excluded ?? false,
    };
  }
  return Object.keys(result).length ? result : null;
}

/**
 * Keeps only the overrides whose component exists in the given structure, so
 * custom amounts survive a move to a structure that shares those components.
 */
export function fitSalaryOverridesToStructure(
  overrides: Record<string, SalaryComponentOverride> | null | undefined,
  structureComponentCodes: { has(code: string): boolean },
): Record<string, SalaryComponentOverride> | null {
  if (!overrides) return null;
  const kept = Object.entries(overrides).filter(([code]) =>
    structureComponentCodes.has(code),
  );
  return kept.length ? Object.fromEntries(kept) : null;
}

export type BreakdownLine = {
  component_code: string;
  component_name: string;
  category: SalaryComponentCategoryEnum;
  calculation: string;
  amount: string;
  show_on_payslip: boolean;
  non_cash?: true;
};

export type StructureLineWithComponent = Pick<
  SalaryStructureLine,
  | 'calculationMethod'
  | 'calculationBase'
  | 'amount'
  | 'percentage'
  | 'applicability'
  | 'displayOrder'
> & {
  component: SalaryComponent;
  employeeAssignment?: boolean;
  payableDates?: { from: string; to: string; days: number; totalDays?: number };
};

/**
 * Monthly salary breakdown for one employee from a structure: earnings,
 * fixed deductions, statutory deductions and employer contributions, before
 * proration and period inputs (overtime, bonus, loans…).
 */
export function buildSalaryBreakdown(args: {
  lines: StructureLineWithComponent[];
  baseSalary: string;
  overrides: Record<string, SalaryComponentOverride> | null;
  statutorySchemes: StatutorySchemeInput[];
  statutoryContext: StatutoryEmployeeContext;
  periodComponents?: Array<{ component: SalaryComponent; amount: string }>;
  periodCalculation?: PayrollPeriodCalculation;
  earningRounding?: {
    precision: number;
    mode: import('./payroll-period-settings').PayrollRoundingMode;
  };
}) {
  const period = args.periodCalculation;
  const monthlyBasic =
    period && !period.fullMonth
      ? period.snapshot.monthlyBasicSalary
      : args.baseSalary;
  const ordered = [...args.lines].sort(
    (a, b) =>
      a.displayOrder - b.displayOrder ||
      a.component.displayOrder - b.component.displayOrder,
  );
  const earnings: BreakdownLine[] = [];
  const deductions: BreakdownLine[] = [];
  const employer: BreakdownLine[] = [];
  const periodItems: {
    component_code: string;
    component_name: string;
    calculation: string;
  }[] = [];
  const excluded: string[] = [];
  const warnings: string[] = [];
  const statutoryCodes = new Set<string>();
  const bases = {
    gross: '0.00',
    payeEarnings: '0.00',
    pensionable: '0.00',
    sdlBase: '0.00',
    wcfBase: '0.00',
  };
  const percentageOfGross: StructureLineWithComponent[] = [];

  const push = (
    component: SalaryComponent,
    calculatedAmount: string,
    calculation: string,
    structureLine?: StructureLineWithComponent,
    roundCalculated = false,
  ) => {
    const amount =
      roundCalculated &&
      component.category === SalaryComponentCategoryEnum.EARNING &&
      args.earningRounding
        ? PayrollMoney.round(
            calculatedAmount,
            args.earningRounding.precision,
            args.earningRounding.mode,
          )
        : calculatedAmount;
    const row: BreakdownLine = {
      component_code: component.code,
      component_name: component.name,
      category: component.category,
      calculation: structureLine?.employeeAssignment
        ? 'Approved employee assignment'
        : calculation,
      amount,
      show_on_payslip: component.showOnPayslip,
      ...(component.category === SalaryComponentCategoryEnum.EARNING &&
      !component.includeInGross
        ? { non_cash: true }
        : {}),
    };
    const target =
      component.category === SalaryComponentCategoryEnum.EARNING
        ? earnings
        : component.category === SalaryComponentCategoryEnum.DEDUCTION
          ? deductions
          : employer;
    const prior = structureLine?.employeeAssignment
      ? target.find(
          (item) =>
            item.component_code === component.code &&
            item.calculation === row.calculation,
        )
      : undefined;
    if (prior) prior.amount = PayrollMoney.add(prior.amount, amount);
    else target.push(row);
    if (component.category === SalaryComponentCategoryEnum.EARNING) {
      if (component.includeInGross)
        bases.gross = PayrollMoney.add(bases.gross, amount);
      if (component.includeInPaye)
        bases.payeEarnings = PayrollMoney.add(bases.payeEarnings, amount);
      if (component.includeInPension)
        bases.pensionable = PayrollMoney.add(bases.pensionable, amount);
      if (component.includeInSdl)
        bases.sdlBase = PayrollMoney.add(bases.sdlBase, amount);
      if (component.includeInWcf)
        bases.wcfBase = PayrollMoney.add(bases.wcfBase, amount);
    }
  };

  for (const line of ordered) {
    const component = line.component;
    const override = line.employeeAssignment
      ? undefined
      : args.overrides?.[component.code];
    if (override?.excluded) {
      excluded.push(component.code);
      continue;
    }
    if (line.calculationMethod === SalaryComponentCalculationEnum.STATUTORY) {
      if (component.statutorySchemeCode)
        statutoryCodes.add(component.statutorySchemeCode);
      continue;
    }
    if (PERIOD_METHODS.has(line.calculationMethod)) {
      periodItems.push({
        component_code: component.code,
        component_name: component.name,
        calculation: line.calculationMethod,
      });
      continue;
    }
    if (
      line.calculationMethod ===
      SalaryComponentCalculationEnum.EMPLOYEE_SPECIFIC
    ) {
      push(component, PayrollMoney.add(args.baseSalary), 'Employee specific');
      continue;
    }
    if (line.calculationMethod === SalaryComponentCalculationEnum.PERCENTAGE) {
      const base = line.calculationBase ?? component.calculationBase;
      if (base === SalaryComponentBaseEnum.GROSS) {
        percentageOfGross.push(line);
        continue;
      }
      const rate =
        override?.rate ?? line.percentage ?? component.defaultPercentage ?? '0';
      const dates = line.payableDates;
      const basic =
        period && component.prorate
          ? dates
            ? period.basicForDates(dates.from, dates.to)
            : args.baseSalary
          : monthlyBasic;
      push(
        component,
        PayrollMoney.multiplyPercent(basic, rate),
        `${Number(rate)}% of basic`,
        line,
        true,
      );
      continue;
    }
    let amount = PayrollMoney.add(
      override?.amount ?? line.amount ?? component.defaultAmount ?? '0',
    );
    if (period && component.prorate) {
      const days = line.payableDates?.days ?? period.snapshot.eligibleDays;
      const totalDays =
        line.payableDates?.totalDays ?? period.componentDivisor(days);
      amount = PayrollMoney.multiplyRatio(amount, days, totalDays);
    }
    push(
      component,
      amount,
      override?.amount ? 'Employee override' : 'Fixed',
      line,
      Boolean(period && !period.fullMonth && component.prorate),
    );
  }

  for (const input of args.periodComponents ?? []) {
    push(input.component, input.amount, 'Approved payroll period input');
  }

  for (const line of percentageOfGross) {
    const override = line.employeeAssignment
      ? undefined
      : args.overrides?.[line.component.code];
    const rate =
      override?.rate ??
      line.percentage ??
      line.component.defaultPercentage ??
      '0';
    if (line.component.category === SalaryComponentCategoryEnum.EARNING) {
      warnings.push(
        `${line.component.code}: an earning cannot be a percentage of gross; skipped.`,
      );
      continue;
    }
    const gross =
      period && line.payableDates
        ? PayrollMoney.multiplyRatio(
            bases.gross,
            line.payableDates.days,
            period.snapshot.eligibleDays,
          )
        : bases.gross;
    push(
      line.component,
      PayrollMoney.multiplyPercent(gross, rate),
      `${Number(rate)}% of gross`,
      line,
    );
  }

  const statutory = calculateStatutoryObligations(
    args.statutorySchemes,
    { ...bases, basic: PayrollMoney.add(args.baseSalary) },
    args.statutoryContext,
  );
  for (const code of statutoryCodes)
    if (!args.statutorySchemes.some((scheme) => scheme.schemeCode === code))
      warnings.push(
        `${code} has no approved version effective on this date; not calculated.`,
      );
  for (const line of statutory.lines) {
    if (PayrollMoney.toCents(line.employee_amount) > 0n)
      deductions.push({
        component_code: line.employee_component_code ?? line.scheme_code,
        component_name: line.scheme_name,
        category: SalaryComponentCategoryEnum.DEDUCTION,
        calculation: `Statutory (${line.scheme_code} v${line.version_number})`,
        amount: line.employee_amount,
        show_on_payslip: true,
      });
    if (PayrollMoney.toCents(line.employer_amount) > 0n)
      employer.push({
        component_code: line.employer_component_code ?? line.scheme_code,
        component_name: line.scheme_name,
        category: SalaryComponentCategoryEnum.EMPLOYER_CONTRIBUTION,
        calculation: `Statutory (${line.scheme_code} v${line.version_number})`,
        amount: line.employer_amount,
        show_on_payslip: true,
      });
  }

  const totalDeductions = PayrollMoney.add(
    ...deductions.map((item) => item.amount),
  );
  const totalEmployer = PayrollMoney.add(
    ...employer.map((item) => item.amount),
  );
  return {
    note: 'Monthly amounts before proration and period inputs (overtime, bonus, loans, arrears).',
    earnings,
    deductions,
    employer_contributions: employer,
    period_items: periodItems,
    excluded_components: excluded,
    statutory_skipped: statutory.skipped,
    /** Per-scheme statutory amounts (also included in the lines above). */
    statutory_lines: statutory.lines,
    warnings,
    gross_pay: bases.gross,
    taxable_income: statutory.taxable_income,
    total_deductions: totalDeductions,
    net_pay: PayrollMoney.add(bases.gross, `-${totalDeductions}`),
    total_employer_contributions: totalEmployer,
    employer_cost: PayrollMoney.add(bases.gross, totalEmployer),
  };
}
