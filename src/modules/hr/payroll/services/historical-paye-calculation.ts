import { ConflictException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { PayrollAuditLog } from '../entities/payroll-audit-log.entity';
import { PayrollPeriod } from '../entities/payroll-calendar.entities';
import type {
  PayrollRun,
  PayrollRunResult,
} from '../entities/payroll-run.entity';
import { PublishedPayslip } from '../entities/published-payslip.entity';
import {
  StatutoryScheme,
  StatutorySchemeVersion,
} from '../entities/statutory.entities';
import {
  PayrollFrequencyEnum,
  StatutoryCalculationBaseEnum,
  StatutoryCalculationMethodEnum,
  StatutorySchemeTypeEnum,
  StatutoryVersionStatusEnum,
} from '../payroll.enums';
import { PayrollMoney as Money } from './payroll-money.util';
import { loadStatutoryPayCycle } from './payroll-statutory-pay-cycle';
import {
  calculateStatutoryCharge,
  type PayeSpecialAssessment,
  type StatutoryLine,
  type StatutoryPayCycleContext,
  type StatutorySchemeInput,
  taxBandProblems,
} from './statutory-calculator';
import { toSchemeInput } from './statutory-configuration.service';
import type { HistoricalPayeAdjustmentDto } from '../dto/payroll-statutory-correction.dto';
import { loadApprovedPayeTransfer } from './paye-approved-inputs';

export type HistoricalPayeCalculation = {
  version_id: number;
  version_number: number;
  legal_reference: string | null;
  scheduled_payment_date: string;
  frequency: PayrollFrequencyEnum;
  method: 'MONTHLY' | 'PER_PAY_RUN' | 'MONTH_TO_DATE';
  withholding_month: string;
  eligible_base: string;
  assessed_base: string;
  earlier_eligible_base: string;
  earlier_paye_withheld: string;
  locked_paye: string;
  recalculated_paye: string;
  original_eligible_base?: string;
  adjustments?: HistoricalPayeAdjustmentDto[];
  basic_pay_delta?: string;
  gross_pay_delta?: string;
  non_cash_benefits_delta?: string;
  pre_tax_deductions_delta?: string;
  separate_assessment?: PayeSpecialAssessment;
};

function correctSeparateAssessment(
  original: PayeSpecialAssessment | undefined,
  rule: StatutorySchemeInput,
  adjustments: HistoricalPayeAdjustmentDto[],
) {
  const changes = adjustments.filter(
    ({ kind }) => kind === 'SEPARATELY_ASSESSED_EARNING',
  );
  if (!changes.length) return undefined;
  if (original && !original.earnings)
    throw new ConflictException(
      'The locked payroll lacks the separately assessed earnings breakdown needed to recalculate this change.',
    );
  const earnings = (original?.earnings ?? []).map((entry) => ({ ...entry }));
  const treatments = rule.payeEarningTreatments ?? [];
  for (const change of changes) {
    const treatment = treatments.find(
      ({ source, componentCode }) =>
        source === change.earning_source &&
        componentCode === (change.component_code ?? null),
    );
    if (treatment?.method !== 'SEPARATE_RATE')
      throw new ConflictException(
        'Select the earning source and component of a separate-rate treatment from the original approved PAYE rule.',
      );
    const existing = earnings.find(
      ({ source, component_code }) =>
        source === treatment.source &&
        component_code === treatment.componentCode,
    );
    if (existing) existing.gross = Money.add(existing.gross, change.amount);
    else
      earnings.push({
        source: treatment.source,
        component_code: treatment.componentCode,
        gross: change.amount,
      });
  }
  let taxableBase = '0.00';
  let withholding = '0.00';
  for (const entry of earnings) {
    const treatment = treatments.find(
      ({ source, componentCode }) =>
        source === entry.source && componentCode === entry.component_code,
    );
    if (
      treatment?.method !== 'SEPARATE_RATE' ||
      Money.toCents(entry.gross) < 0n
    )
      throw new ConflictException(
        'A separately assessed earning must have a verified original rule and a non-negative corrected balance.',
      );
    const taxable = Money.multiplyPercent(
      entry.gross,
      treatment.taxablePercent,
    );
    taxableBase = Money.add(taxableBase, taxable);
    withholding = Money.add(
      withholding,
      Money.multiplyPercent(taxable, treatment.withholdingRate!),
    );
  }
  return { taxable_base: taxableBase, withholding, earnings };
}

export async function recalculateHistoricalPaye(
  manager: EntityManager,
  run: PayrollRun,
  result: PayrollRunResult,
  line: StatutoryLine,
  scheme: StatutoryScheme,
  changes: HistoricalPayeAdjustmentDto[] = [],
): Promise<HistoricalPayeCalculation> {
  if (
    !line.version_id ||
    scheme.schemeType !== StatutorySchemeTypeEnum.INCOME_TAX
  )
    throw new ConflictException(
      'This locked payroll has no identifiable original PAYE rule. Use the documented manual correction process.',
    );

  const [version, period, lock] = await Promise.all([
    manager.getRepository(StatutorySchemeVersion).findOne({
      where: {
        companyId: run.companyId,
        schemeId: scheme.id,
        id: line.version_id,
      },
      relations: { taxBands: true },
    }),
    manager
      .getRepository(PayrollPeriod)
      .findOneBy({ companyId: run.companyId, id: run.periodId }),
    manager.getRepository(PayrollAuditLog).findOne({
      where: {
        companyId: run.companyId,
        entityType: 'PAYROLL_RUN',
        entityId: String(run.id),
        action: 'payroll.internal_run.locked',
      },
      order: { createdAt: 'DESC', id: 'DESC' },
    }),
  ]);
  const published =
    !lock &&
    result.publishedPayslipId &&
    line.pay_cycle?.method === 'MONTH_TO_DATE'
      ? await manager.getRepository(PublishedPayslip).findOneBy({
          companyId: run.companyId,
          id: result.publishedPayslipId,
          employeeId: result.employeeId,
          payrollRunId: run.id,
        })
      : null;
  const lockedAt = lock?.createdAt ?? published?.publishedAt;
  if (
    !version ||
    version.requiresVerification ||
    (version.status !== StatutoryVersionStatusEnum.APPROVED &&
      version.status !== StatutoryVersionStatusEnum.SUPERSEDED) ||
    (line.version_number != null &&
      line.version_number !== version.versionNumber) ||
    (version.approvedAt && version.approvedAt > (lockedAt ?? run.updatedAt)) ||
    version.calculationBase !== line.calculation_base
  )
    throw new ConflictException(
      'The approved PAYE version recorded by this payroll could not be verified. Use the documented manual correction process.',
    );

  const snapshot = run.reportContext?.period ?? period;
  if (!snapshot?.paymentDate)
    throw new ConflictException(
      'The original payroll payment date is missing.',
    );

  const rule = toSchemeInput(scheme, version);
  const payCycle = line.pay_cycle;
  const cycleRule =
    payCycle &&
    rule.payCycleRules?.find(
      ({ frequency }) => frequency === payCycle.frequency,
    );
  if (
    payCycle &&
    (!cycleRule ||
      cycleRule.method !== payCycle.method ||
      payCycle.contribution_month !== snapshot.paymentDate.slice(0, 7))
  )
    throw new ConflictException(
      'The recorded PAYE frequency, method or withholding month does not match the original payroll rule.',
    );

  if (rule.calculationMethod === StatutoryCalculationMethodEnum.PROGRESSIVE) {
    const bands =
      cycleRule?.method === 'PER_PAY_RUN' ? cycleRule.bands : rule.bands;
    if (taxBandProblems(bands).errors.length)
      throw new ConflictException(
        'The original approved PAYE bands are incomplete or inconsistent.',
      );
  }

  let cycle: StatutoryPayCycleContext | undefined;
  if (payCycle?.method === 'MONTH_TO_DATE') {
    if (!period || !lockedAt)
      throw new ConflictException(
        'The original payroll window or lock time needed for month-to-date PAYE is unavailable.',
      );
    cycle = await loadStatutoryPayCycle(
      manager,
      { ...period, ...snapshot },
      result.employeeId,
      payCycle.frequency,
      lockedAt,
    );
    if (cycle && payCycle.transfer_review_id) {
      const review = await loadApprovedPayeTransfer(
        manager,
        run.companyId,
        result.employeeId,
        period.id,
        line.scheme_code,
        version.id,
        cycle,
        payCycle.transfer_review_id,
      );
      if (!review)
        throw new ConflictException(
          'The original PAYE transfer review could not be verified against the locked inputs.',
        );
      cycle.payeTransfer = review;
    }
    if (
      !cycle ||
      (!cycle.payeTransfer &&
        cycle.prior.some(
          ({ scheme_type, scheme_code }) =>
            scheme_type === StatutorySchemeTypeEnum.INCOME_TAX &&
            scheme_code !== line.scheme_code,
        ))
    )
      throw new ConflictException(
        'The earlier PAYE rule in the original withholding month requires reconciliation.',
      );
  } else if (payCycle) {
    cycle = {
      frequency: payCycle.frequency,
      contributionMonth: payCycle.contribution_month,
      prior: [],
    };
  }

  const eligibleBase = payCycle
    ? payCycle.eligible_base
    : line.calculation_base === StatutoryCalculationBaseEnum.TAXABLE_INCOME
      ? line.paye_special && result.report?.taxableIncome != null
        ? Money.add(
            result.report.taxableIncome,
            `-${line.paye_special.taxable_base}`,
          )
        : result.report?.taxableIncome
      : line.base_amount;
  if (
    typeof eligibleBase !== 'string' ||
    !/^-?\d+(\.\d{1,2})?$/.test(eligibleBase) ||
    typeof line.employee_amount !== 'string' ||
    !/^\d+(\.\d{1,2})?$/.test(line.employee_amount)
  )
    throw new ConflictException(
      'The locked payroll has no usable PAYE calculation base or withheld amount.',
    );
  if (
    changes.length &&
    line.calculation_base !== StatutoryCalculationBaseEnum.TAXABLE_INCOME
  )
    throw new ConflictException(
      'Adjusting taxable inputs requires a historical rule assessed on taxable income.',
    );
  const adjustments = changes.map(
    ({
      kind,
      amount,
      evidence_reference,
      arrears_id,
      earning_source,
      component_code,
    }) => ({
      kind,
      amount: Money.add(amount),
      evidence_reference: evidence_reference.trim(),
      ...(arrears_id != null ? { arrears_id } : {}),
      ...(kind === 'SEPARATELY_ASSESSED_EARNING' && {
        earning_source,
        ...(component_code && { component_code }),
      }),
    }),
  );
  if (
    adjustments.some(
      ({ amount, evidence_reference }) =>
        !Money.toCents(amount) || !evidence_reference,
    )
  )
    throw new ConflictException(
      'Enter a non-zero change and evidence for each corrected input.',
    );
  const sum = (kind: HistoricalPayeAdjustmentDto['kind']) =>
    adjustments
      .filter((change) => change.kind === kind)
      .reduce((total, change) => total + Money.toCents(change.amount), 0n);
  const basicDelta = sum('BASIC_PAY');
  const ordinaryGrossDelta = basicDelta + sum('TAXABLE_EARNING');
  const grossDelta = ordinaryGrossDelta + sum('SEPARATELY_ASSESSED_EARNING');
  const benefitsDelta = sum('TAXABLE_BENEFIT');
  const deductionsDelta = sum('PRE_TAX_DEDUCTION');
  if (
    changes.length &&
    (Money.toCents(result.basicSalary) + basicDelta < 0n ||
      Money.toCents(result.grossSalary) + grossDelta <
        Money.toCents(result.basicSalary) + basicDelta ||
      (result.lines ?? [])
        .filter(({ category }) => category === 'NON_CASH_BENEFIT')
        .reduce((total, entry) => total + Money.toCents(entry.amount), 0n) +
        benefitsDelta <
        0n ||
      Money.toCents(result.report?.nonStatutoryPreTax) + deductionsDelta < 0n)
  )
    throw new ConflictException(
      'The corrected basic pay, gross pay, benefits or pre-tax deductions cannot be negative or inconsistent.',
    );
  const separateAssessment = correctSeparateAssessment(
    line.paye_special,
    rule,
    adjustments,
  );
  const ordinaryBeforeReliefs =
    line.paye_ordinary_before_reliefs ??
    Money.add(
      eligibleBase,
      ...(line.paye_reliefs ?? []).map(({ amount }) => amount),
    );
  let correctedBase =
    Money.toCents(ordinaryBeforeReliefs) +
    ordinaryGrossDelta +
    benefitsDelta -
    deductionsDelta +
    sum('ARREARS');
  for (const relief of line.paye_reliefs ?? []) {
    const limit = Money.toCents(relief.approved_limit ?? relief.amount);
    if (correctedBase <= 0n) break;
    correctedBase -= correctedBase < limit ? correctedBase : limit;
  }
  const effectiveBase = changes.length
    ? Money.fromCents(!cycle && correctedBase < 0n ? 0n : correctedBase)
    : eligibleBase;
  const amounts = calculateStatutoryCharge(rule, effectiveBase, cycle);
  if ('error' in amounts && amounts.error !== undefined)
    throw new ConflictException(amounts.error);

  const prior =
    cycle?.prior.filter(
      ({ scheme_code }) => scheme_code === line.scheme_code,
    ) ?? [];
  return {
    version_id: version.id,
    version_number: version.versionNumber,
    legal_reference: version.legalReference,
    scheduled_payment_date: snapshot.paymentDate,
    frequency: payCycle?.frequency ?? PayrollFrequencyEnum.MONTHLY,
    method: payCycle?.method ?? 'MONTHLY',
    withholding_month:
      payCycle?.contribution_month ?? snapshot.paymentDate.slice(0, 7),
    eligible_base: Money.add(effectiveBase),
    assessed_base: Money.add(amounts.base),
    earlier_eligible_base: Money.add(
      ...prior.map(({ pay_cycle }) => pay_cycle?.eligible_base),
    ),
    earlier_paye_withheld: Money.add(
      ...prior.map(({ employee_amount }) => employee_amount),
    ),
    locked_paye: Money.add(line.employee_amount),
    recalculated_paye: Money.add(
      amounts.employee,
      (separateAssessment ?? line.paye_special)?.withholding,
    ),
    ...(separateAssessment && { separate_assessment: separateAssessment }),
    ...(changes.length && {
      original_eligible_base: Money.add(eligibleBase),
      adjustments,
      basic_pay_delta: Money.fromCents(basicDelta),
      gross_pay_delta: Money.fromCents(grossDelta),
      non_cash_benefits_delta: Money.fromCents(benefitsDelta),
      pre_tax_deductions_delta: Money.fromCents(deductionsDelta),
    }),
  };
}
