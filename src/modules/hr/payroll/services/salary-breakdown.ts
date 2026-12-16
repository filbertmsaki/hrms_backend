import { BadRequestException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { SalaryComponentOverride } from '../../employee-movements/entities/employee-compensation-version.entity';
import { addDaysToDateOnly } from '../../shared/hr.utils';
import type { SalaryComponent } from '../entities/salary-component.entity';
import type { SalaryStructureLine } from '../entities/salary-structure.entities';
import type {
  PayeEarningSource,
  PayeEarningTreatment,
} from '../entities/statutory.entities';
import {
  PayrollRecordStatusEnum,
  SalaryComponentBaseEnum,
  SalaryComponentCalculationEnum,
  SalaryComponentCategoryEnum,
  StatutorySchemeTypeEnum,
  StructureLineApplicabilityEnum,
} from '../payroll.enums';
import { PayrollMoney } from './payroll-money.util';
import { earningFormulaOrder } from './earning-formula';
import { dayBefore } from './payroll-setup.helpers';
import type { PayrollPeriodCalculation } from './payroll-proration';
import {
  calculateStatutoryObligations,
  pensionFundJurisdiction,
  StatutoryEmployeeContext,
  StatutorySchemeInput,
  statutorySkipReason,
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
  earning_rule_id?: number;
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
  applicableEmploymentType?: SalaryStructureLine['applicableEmploymentType'];
  employmentType?: string;
  employeeAssignment?: boolean;
  earningRuleWindow?: true;
  structureWindow?: true;
  periodOverride?: SalaryComponentOverride | null;
  periodAmount?: true;
  payableDates?: { from: string; to: string; days: number; totalDays?: number };
};

export function hasStructureLineApplicabilityRule(
  method: SalaryComponentCalculationEnum,
  employmentType: SalaryStructureLine['applicableEmploymentType'] | undefined,
) {
  if (method === SalaryComponentCalculationEnum.EMPLOYEE_SPECIFIC) return false;
  return Boolean(
    employmentType ||
    method === SalaryComponentCalculationEnum.STATUTORY ||
    PERIOD_METHODS.has(method),
  );
}

export function structureLineApplies(
  line: StructureLineWithComponent,
  employmentType: string | null | undefined,
) {
  return (
    line.applicability !== StructureLineApplicabilityEnum.IF_APPLICABLE ||
    !line.applicableEmploymentType ||
    line.applicableEmploymentType === (line.employmentType ?? employmentType)
  );
}

function formulaSlices(
  lines: StructureLineWithComponent[],
  period?: PayrollPeriodCalculation,
) {
  if (
    !period ||
    !lines.some(
      ({ earningRuleWindow, structureWindow }) =>
        earningRuleWindow || structureWindow,
    )
  )
    return [{ lines, share: new Decimal(1), dates: null }];
  const { periodStart, periodEnd } = period.snapshot;
  const boundaries = new Set([periodStart, addDaysToDateOnly(periodEnd, 1)]);
  for (const { payableDates } of lines) {
    if (!payableDates) continue;
    boundaries.add(payableDates.from);
    boundaries.add(addDaysToDateOnly(payableDates.to, 1));
  }
  const dates = [...boundaries].sort();
  const divisor = period.count(periodStart, periodEnd);
  return dates.slice(0, -1).flatMap((from, index) => {
    const days = period.count(from, dayBefore(dates[index + 1]));
    if (!days) return [];
    // Expressions use completed period totals. Each approved expression earns its share of the period.
    return [
      {
        lines: lines.filter(
          ({ payableDates }) =>
            !payableDates ||
            (payableDates.from <= from && payableDates.to >= from),
        ),
        share: new Decimal(days).div(divisor),
        dates: { from, to: dayBefore(dates[index + 1]), days },
      },
    ];
  });
}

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
  periodComponents?: Array<{
    component: SalaryComponent;
    amount: string;
    payeSource?: Exclude<PayeEarningSource, 'BONUS'>;
  }>;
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
    consolidatedSalary: '0.00',
  };
  const percentageOfGross: StructureLineWithComponent[] = [];
  const formulaLines: StructureLineWithComponent[] = [];
  const payeSchemes = args.statutorySchemes.filter(
    (scheme) =>
      scheme.schemeType === StatutorySchemeTypeEnum.INCOME_TAX &&
      !statutorySkipReason(scheme, args.statutoryContext),
  );
  const treatments =
    payeSchemes.length === 1
      ? (payeSchemes[0].payeEarningTreatments ?? [])
      : [];
  const taxableByTreatment = new Map<PayeEarningTreatment, string>();
  const payeProblems = new Set<string>();
  const datedEarnings: {
    row: BreakdownLine;
    dates: StructureLineWithComponent['payableDates'];
    includeInGross: boolean;
    isBasic: boolean;
  }[] = [];
  const splitStructure = ordered.some(({ structureWindow }) => structureWindow);
  const basicForStructureDates = (from: string, to: string) => {
    if (!period) return args.baseSalary;
    if (period.monthlyAmountForDates) return period.basicForDates(from, to);
    const payableFrom = period.snapshot.payableFrom;
    const accrued = (through: string) => {
      const value = period.basicForDates(payableFrom, through);
      return args.earningRounding && !period.fullMonth
        ? PayrollMoney.round(
            value,
            args.earningRounding.precision,
            args.earningRounding.mode,
          )
        : value;
    };
    return PayrollMoney.fromCents(
      PayrollMoney.toCents(accrued(to)) -
        PayrollMoney.toCents(accrued(dayBefore(from))),
    );
  };
  const overrideFor = (line: StructureLineWithComponent) =>
    line.employeeAssignment
      ? undefined
      : line.structureWindow
        ? line.periodOverride
        : args.overrides?.[line.component.code];
  const amountIn = (
    earning: (typeof datedEarnings)[number],
    dates: NonNullable<StructureLineWithComponent['payableDates']>,
  ) => {
    if (!period) return new Decimal(earning.row.amount);
    const window = earning.dates;
    const from = window && window.from > dates.from ? window.from : dates.from;
    const to = window && window.to < dates.to ? window.to : dates.to;
    const overlap = period.count(from, to);
    if (!overlap) return new Decimal(0);
    if (earning.isBasic) return new Decimal(basicForStructureDates(from, to));
    const divisor =
      window?.days ??
      period.count(period.snapshot.periodStart, period.snapshot.periodEnd);
    return new Decimal(earning.row.amount).times(overlap).div(divisor);
  };

  const push = (
    component: SalaryComponent,
    calculatedAmount: string,
    calculation: string,
    structureLine?: StructureLineWithComponent,
    roundCalculated = false,
    payeSource?: Exclude<PayeEarningSource, 'BONUS'>,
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
      ...(component.earningRuleId == null
        ? {}
        : { earning_rule_id: component.earningRuleId }),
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
            item.calculation === row.calculation &&
            item.earning_rule_id === row.earning_rule_id,
        )
      : undefined;
    if (prior) prior.amount = PayrollMoney.add(prior.amount, amount);
    else target.push(row);
    if (component.category === SalaryComponentCategoryEnum.EARNING) {
      if (splitStructure)
        datedEarnings.push({
          row: { ...row },
          dates: structureLine?.payableDates,
          includeInGross: component.includeInGross,
          isBasic:
            structureLine?.calculationMethod ===
            SalaryComponentCalculationEnum.EMPLOYEE_SPECIFIC,
        });
      if (component.includeInGross)
        bases.gross = PayrollMoney.add(bases.gross, amount);
      const source =
        payeSource ??
        (component.reportGroup === 'ARREARS' ? 'ARREARS' : 'BONUS');
      const treatment =
        treatments.find(
          (rule) =>
            rule.source === source && rule.componentCode === component.code,
        ) ??
        (source === 'BONUS'
          ? undefined
          : treatments.find(
              (rule) => rule.source === source && rule.componentCode === null,
            ));
      if (treatment?.method === 'ORIGINAL_PERIOD') {
        if (
          !args.statutoryContext.historicalArrearsComponents?.includes(
            component.code,
          )
        )
          payeProblems.add(
            `${component.code} requires its linked original-period PAYE correction to be reconciled.`,
          );
      } else if (treatment) {
        taxableByTreatment.set(
          treatment,
          PayrollMoney.add(taxableByTreatment.get(treatment), amount),
        );
      } else if (component.includeInPaye) {
        bases.payeEarnings = PayrollMoney.add(bases.payeEarnings, amount);
      }
      if (component.includeInPension)
        bases.pensionable = PayrollMoney.add(bases.pensionable, amount);
      if (component.includeInSdl)
        bases.sdlBase = PayrollMoney.add(bases.sdlBase, amount);
      if (component.includeInWcf)
        bases.wcfBase = PayrollMoney.add(bases.wcfBase, amount);
      if (component.includeInConsolidatedSalary)
        bases.consolidatedSalary = PayrollMoney.add(
          bases.consolidatedSalary,
          amount,
        );
    }
  };

  for (const line of ordered) {
    const component = line.component;
    if (
      component.initialEarningReviewRequired &&
      component.status === PayrollRecordStatusEnum.INACTIVE
    )
      continue;
    if (!structureLineApplies(line, args.statutoryContext.employmentType)) {
      excluded.push(component.code);
      continue;
    }
    if (
      line.applicability === StructureLineApplicabilityEnum.IF_APPLICABLE &&
      !hasStructureLineApplicabilityRule(
        line.calculationMethod,
        line.applicableEmploymentType,
      )
    ) {
      const warning = `${component.code}: review the legacy conditional line and select an employment type or Always.`;
      if (!warnings.includes(warning)) warnings.push(warning);
    }
    const override = overrideFor(line);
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
    if (line.calculationMethod === SalaryComponentCalculationEnum.FORMULA) {
      formulaLines.push(line);
      continue;
    }
    if (
      line.calculationMethod ===
      SalaryComponentCalculationEnum.EMPLOYEE_SPECIFIC
    ) {
      const dates = line.payableDates;
      const basic =
        line.structureWindow && dates && period
          ? basicForStructureDates(dates.from, dates.to)
          : PayrollMoney.add(args.baseSalary);
      push(component, basic, 'Employee specific', line);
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
      if (period?.monthlyAmountForDates && period.percentageOfBasicForDates) {
        const rounding =
          component.category === SalaryComponentCategoryEnum.EARNING
            ? args.earningRounding
            : undefined;
        const amount =
          component.prorate || line.structureWindow
            ? period.percentageOfBasicForDates(
                rate,
                dates?.from ?? period.snapshot.payableFrom,
                dates?.to ?? period.snapshot.payableTo,
                rounding,
              )
            : period.monthlyAmountForDates(
                PayrollMoney.multiplyPercent(monthlyBasic, rate),
                line.earningRuleWindow && dates
                  ? dates.from
                  : period.snapshot.periodStart,
                line.earningRuleWindow && dates
                  ? dates.to
                  : period.snapshot.periodEnd,
                rounding,
              );
        push(component, amount, `${Number(rate)}% of basic`, line);
        continue;
      }
      const basic =
        period && line.structureWindow && dates
          ? period.basicForDates(dates.from, dates.to)
          : period && !component.prorate && line.earningRuleWindow && dates
            ? PayrollMoney.multiplyRatio(
                monthlyBasic,
                dates.days,
                dates.totalDays ?? period.snapshot.periodDays,
              )
            : period && component.prorate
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
    let roundedByWindow = false;
    if (!line.periodAmount && period?.monthlyAmountForDates) {
      const from =
        component.prorate || line.earningRuleWindow || line.structureWindow
          ? (line.payableDates?.from ?? period.snapshot.payableFrom)
          : period.snapshot.periodStart;
      const to =
        component.prorate || line.earningRuleWindow || line.structureWindow
          ? (line.payableDates?.to ?? period.snapshot.payableTo)
          : period.snapshot.periodEnd;
      const rounding =
        component.prorate &&
        component.category === SalaryComponentCategoryEnum.EARNING
          ? args.earningRounding
          : undefined;
      amount = period.monthlyAmountForDates(amount, from, to, rounding);
    } else if (
      !line.periodAmount &&
      period &&
      line.structureWindow &&
      line.payableDates
    ) {
      const { from, to, totalDays } = line.payableDates;
      const divisor =
        totalDays ?? period.componentDivisor(period.snapshot.eligibleDays);
      const rounding =
        !period.fullMonth &&
        component.prorate &&
        component.category === SalaryComponentCategoryEnum.EARNING
          ? args.earningRounding
          : undefined;
      const accrual = (end: string) =>
        PayrollMoney.toCents(
          PayrollMoney.multiplyRatio(
            amount,
            period.count(period.snapshot.payableFrom, end),
            divisor,
            rounding,
          ),
        );
      amount = PayrollMoney.fromCents(accrual(to) - accrual(dayBefore(from)));
      roundedByWindow = true;
    } else if (
      !line.periodAmount &&
      period &&
      (component.prorate || line.earningRuleWindow)
    ) {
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
      Boolean(
        period &&
        !roundedByWindow &&
        !period.fullMonth &&
        !period.monthlyAmountForDates &&
        component.prorate,
      ),
    );
  }

  for (const input of args.periodComponents ?? []) {
    push(
      input.component,
      input.amount,
      'Approved payroll period input',
      undefined,
      false,
      input.payeSource,
    );
  }

  const earningFormulas = formulaLines.filter(
    ({ component }) =>
      component.category === SalaryComponentCategoryEnum.EARNING,
  );
  if (earningFormulas.length) {
    const amounts = new Map<string, Decimal>();
    for (const line of earnings) {
      amounts.set(
        line.component_code,
        (amounts.get(line.component_code) ?? new Decimal(0)).plus(line.amount),
      );
    }
    const slices = formulaSlices(earningFormulas, period);
    const calculated = new Map<StructureLineWithComponent, Decimal>();
    for (const { lines, share, dates } of slices) {
      const applicable = new Map(
        lines.map((line) => [line.component.code, line]),
      );
      const expressions = new Map(
        lines.map(({ component }) => [
          component.code,
          component.calculationConfig?.formula ?? '',
        ]),
      );
      const resolved = new Map(amounts);
      if (splitStructure && dates) {
        resolved.clear();
        for (const earning of datedEarnings) {
          const code = earning.row.component_code;
          resolved.set(
            code,
            (resolved.get(code) ?? new Decimal(0)).plus(
              amountIn(earning, dates).div(share),
            ),
          );
        }
      }
      for (const [code, formula] of earningFormulaOrder(expressions)) {
        const result = formula.calculate(
          (dependency) => resolved.get(dependency) ?? new Decimal(0),
        );
        if (
          !result.isFinite() ||
          result.lt(0) ||
          result.gte('10000000000000000')
        ) {
          throw new BadRequestException(
            `Earning formula ${code} must return a valid non-negative payroll amount.`,
          );
        }
        const line = applicable.get(code)!;
        calculated.set(
          line,
          (calculated.get(line) ?? new Decimal(0)).plus(result.times(share)),
        );
        resolved.set(
          code,
          new Decimal(PayrollMoney.format(result, args.earningRounding)),
        );
      }
    }
    for (const [line, result] of calculated) {
      push(
        line.component,
        PayrollMoney.format(result, args.earningRounding),
        'Earning formula',
        line,
      );
    }
  }

  for (const line of percentageOfGross) {
    const override = overrideFor(line);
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
      splitStructure && line.structureWindow && line.payableDates
        ? datedEarnings
            .filter(({ includeInGross }) => includeInGross)
            .reduce(
              (total, earning) =>
                total.plus(amountIn(earning, line.payableDates!)),
              new Decimal(0),
            )
            .toFixed(2, Decimal.ROUND_HALF_UP)
        : period && line.payableDates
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

  const otherFormulas = formulaLines.filter(
    ({ component }) =>
      component.category !== SalaryComponentCategoryEnum.EARNING,
  );
  if (otherFormulas.length) {
    const amounts = new Map<string, Decimal>();
    for (const item of [...earnings, ...deductions, ...employer]) {
      amounts.set(
        item.component_code,
        (amounts.get(item.component_code) ?? new Decimal(0)).plus(item.amount),
      );
    }
    const calculated = new Map<StructureLineWithComponent, Decimal>();
    for (const { lines, share } of formulaSlices(otherFormulas, period)) {
      const formulas = new Map(
        lines.map((line) => [line.component.code, line]),
      );
      const resolved = new Map(amounts);
      const expressions = new Map(
        lines.map(({ component }) => [
          component.code,
          component.calculationConfig?.formula ?? '',
        ]),
      );
      for (const [code, formula] of earningFormulaOrder(expressions)) {
        const result = formula.calculate(
          (dependency) => resolved.get(dependency) ?? new Decimal(0),
        );
        if (
          !result.isFinite() ||
          result.lt(0) ||
          result.gte('10000000000000000')
        )
          throw new BadRequestException(
            `Formula ${code} must return a valid non-negative payroll amount.`,
          );
        const line = formulas.get(code)!;
        calculated.set(
          line,
          (calculated.get(line) ?? new Decimal(0)).plus(result.times(share)),
        );
        resolved.set(code, new Decimal(PayrollMoney.format(result)));
      }
    }
    for (const [line, amount] of calculated)
      push(
        line.component,
        PayrollMoney.format(amount),
        'Payroll formula',
        line,
      );
  }

  const separate = {
    taxable_base: '0.00',
    withholding: '0.00',
    earnings: [] as {
      source: PayeEarningSource;
      component_code: string | null;
      gross: string;
    }[],
  };
  for (const [treatment, amount] of taxableByTreatment) {
    const taxable = PayrollMoney.multiplyPercent(
      amount,
      treatment.taxablePercent,
    );
    if (treatment.method === 'SEPARATE_RATE') {
      separate.earnings.push({
        source: treatment.source,
        component_code: treatment.componentCode,
        gross: amount,
      });
      separate.taxable_base = PayrollMoney.add(separate.taxable_base, taxable);
      separate.withholding = PayrollMoney.add(
        separate.withholding,
        PayrollMoney.multiplyPercent(taxable, treatment.withholdingRate!),
      );
    } else {
      bases.payeEarnings = PayrollMoney.add(bases.payeEarnings, taxable);
    }
  }
  const statutory = calculateStatutoryObligations(
    args.statutorySchemes,
    {
      ...bases,
      ...(separate.earnings.length > 0 && { separatePaye: separate }),
      basic: PayrollMoney.add(args.baseSalary),
    },
    args.statutoryContext,
  );
  for (const code of statutoryCodes) {
    const fundJurisdiction = pensionFundJurisdiction(code);
    if (
      fundJurisdiction &&
      args.statutoryContext.pensionJurisdiction &&
      fundJurisdiction !== args.statutoryContext.pensionJurisdiction
    )
      continue;
    if (!args.statutorySchemes.some((scheme) => scheme.schemeCode === code))
      warnings.push(
        `${code} has no approved version effective on this date; not calculated.`,
      );
  }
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
    note: period?.monthlyAmountForDates
      ? 'Amounts for this pay cycle, based on contractual monthly salary.'
      : 'Monthly amounts before proration and period inputs (overtime, bonus, loans, arrears).',
    earnings,
    deductions,
    employer_contributions: employer,
    period_items: periodItems,
    excluded_components: excluded,
    statutory_skipped: statutory.skipped,
    statutory_problems: [...statutory.problems, ...payeProblems],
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
