import { ConflictException } from '@nestjs/common';
import { PayrollMoney as Money } from './payroll-money.util';
import {
  PayrollComponentTypeEnum as Type,
  PayrollComponentFrequencyEnum,
  PayrollCalculationMethodEnum,
  PayrollTaxTreatmentEnum as Tax,
} from '../payroll.enums';
import type {
  PayrollComponent,
  StatutoryRuleVersion,
  StatutoryTaxBand,
} from '../entities/payroll-configuration.entities';
import type { EmployeePayrollLineItem } from '../entities/payroll-run.entities';

export type CorrectionComponent = Pick<
  PayrollComponent,
  | 'componentType'
  | 'taxTreatment'
  | 'taxablePercentage'
  | 'pensionable'
  | 'healthInsuranceApplicable'
  | 'frequency'
  | 'calculationMethod'
  | 'includedInGross'
  | 'includedInNet'
  | 'includedInEmployerCost'
>;
export interface ContributionBasis {
  code: string;
  name: string;
  id: number;
  levy: boolean;
  basisCode: string;
  raw: string;
  minimum: string | null;
  maximum: string | null;
  employeeRate: string | null;
  employerRate: string | null;
  pretax: boolean;
}
export interface CorrectionTaxContext {
  components: Record<string, CorrectionComponent>;
  contributions: ContributionBasis[];
  taxable: string;
  paye: {
    code: string;
    name: string;
    rule: StatutoryRuleVersion;
    bands: StatutoryTaxBand[];
  };
  includedRunIds: number[];
}

export function contributionBasis(
  raw: string,
  minimum: string | null,
  maximum: string | null,
) {
  if (Money.toCents(raw) <= 0n) return '0.00';
  const basis =
    minimum && Money.toCents(raw) < Money.toCents(minimum) ? minimum : raw;
  return maximum ? Money.min(basis, maximum) : basis;
}

/** Difference between the original and corrected liabilities using the original rate versions and caps. */
export function correctionTaxDelta(
  original: CorrectionTaxContext,
  items: Partial<EmployeePayrollLineItem>[],
  tax: (
    income: string,
    rule: StatutoryRuleVersion,
    bands: StatutoryTaxBand[],
  ) => string,
) {
  const context: CorrectionTaxContext = structuredClone(original);
  const deltas: Record<string, string> = {};
  let taxable = '0.00';
  for (const line of items) {
    const component = context.components[line.componentCode!];
    if (
      !component ||
      ![Type.EARNING, Type.REIMBURSEMENT, Type.TAXABLE_BENEFIT].includes(
        component.componentType,
      ) ||
      Money.toCents(line.amount) < 0n
    )
      throw new ConflictException(
        'Automatic underpayment corrections require positive historical earning components. Use reviewed differences for other items.',
      );
    line.componentType = component.componentType;
    line.taxableAmount = [Tax.NON_TAXABLE, Tax.TAX_EXEMPT].includes(
      component.taxTreatment,
    )
      ? '0.00'
      : component.taxTreatment === Tax.PARTIALLY_TAXABLE
        ? Money.multiplyPercent(
            line.amount ?? 0,
            component.taxablePercentage ?? 0,
          )
        : Money.add(line.amount);
    taxable = Money.add(taxable, line.taxableAmount);
    const earning = component.componentType === Type.EARNING;
    const bases = {
      GROSS_EMOLUMENTS:
        earning || component.componentType === Type.TAXABLE_BENEFIT,
      PENSIONABLE_GROSS: earning && component.pensionable,
      HEALTH_INSURANCE_GROSS: earning && component.healthInsuranceApplicable,
      BASIC_PLUS_REGULAR_FIXED_ALLOWANCES:
        earning &&
        (line.componentCode === 'BASIC' ||
          (component.frequency === PayrollComponentFrequencyEnum.RECURRING &&
            component.calculationMethod ===
              PayrollCalculationMethodEnum.FIXED_AMOUNT)),
    };
    for (const [basis, applies] of Object.entries(bases))
      if (applies) deltas[basis] = Money.add(deltas[basis], line.amount);
  }
  const statutory: Partial<EmployeePayrollLineItem>[] = [];
  function add(
    code: string,
    name: string,
    id: number,
    amount: string,
    type: Type,
  ) {
    if (Money.toCents(amount) === 0n) return;
    const employer = type !== Type.DEDUCTION;
    statutory.push({
      componentCode: code,
      componentName: name,
      componentType: type,
      amount: employer ? '0.00' : amount,
      employerAmount: employer ? amount : '0.00',
      taxableAmount: '0.00',
      calculationOrder: 900,
      sourceType: 'STATUTORY',
      sourceReference: String(id),
      calculationSnapshot: {
        historical_rule_id: id,
        statutory_difference: true,
      },
    });
  }
  for (const scheme of context.contributions) {
    const before = contributionBasis(
      scheme.raw,
      scheme.minimum,
      scheme.maximum,
    );
    scheme.raw = Money.add(scheme.raw, deltas[scheme.basisCode]);
    const after = contributionBasis(scheme.raw, scheme.minimum, scheme.maximum);
    const delta = (rate: string | null) =>
      Money.fromCents(
        Money.toCents(Money.multiplyPercent(after, rate ?? 0)) -
          Money.toCents(Money.multiplyPercent(before, rate ?? 0)),
      );
    const employee = delta(scheme.employeeRate);
    add(
      scheme.code + '_EE',
      scheme.name + ' employee',
      scheme.id,
      employee,
      Type.DEDUCTION,
    );
    add(
      scheme.code + '_ER',
      scheme.name + ' employer',
      scheme.id,
      delta(scheme.employerRate),
      scheme.levy ? Type.EMPLOYER_LEVY : Type.EMPLOYER_CONTRIBUTION,
    );
    if (scheme.pretax)
      taxable = Money.fromCents(
        Money.toCents(taxable) - Money.toCents(employee),
      );
  }
  const before = tax(context.taxable, context.paye.rule, context.paye.bands);
  context.taxable = Money.add(context.taxable, taxable);
  const after = tax(context.taxable, context.paye.rule, context.paye.bands);
  add(
    context.paye.code,
    context.paye.name,
    context.paye.rule.id,
    Money.fromCents(Money.toCents(after) - Money.toCents(before)),
    Type.DEDUCTION,
  );
  const payeLine = statutory.find(
    (line) =>
      line.componentCode === context.paye.code &&
      line.componentType === Type.DEDUCTION,
  );
  if (payeLine)
    payeLine.calculationSnapshot = {
      ...payeLine.calculationSnapshot,
      taxable_income: taxable,
    };
  return { context, statutory, taxableDelta: taxable };
}
