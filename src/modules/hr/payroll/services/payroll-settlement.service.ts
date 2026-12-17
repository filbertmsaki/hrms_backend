import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import ExcelJS from 'exceljs';
import { type EntityManager, In } from 'typeorm';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { hasPermission } from '../../../../common/utils/permission.util';
import { NotificationsService } from '../../../notifications/notifications.service';
import { Employee } from '../../employees/entities/employee.entity';
import { HrAccessService } from '../../shared/hr-access.service';
import type {
  PayrollSettlementDto,
  PayrollStatementDto,
  ReviewPayrollPaymentMonthsDto,
  WithdrawPayrollPaymentMonthReviewDto,
} from '../dto/payroll-run.dto';
import type {
  PayrollRun,
  PayrollRunResult,
} from '../entities/payroll-run.entity';
import { StatutoryScheme } from '../entities/statutory.entities';
import { StatutorySchemeTypeEnum } from '../payroll.enums';
import { PayrollAuditService } from './payroll-audit.service';
import { PayrollMoney } from './payroll-money.util';
import {
  assertPaymentMonthReviewWindow,
  paymentMonthReviewLines,
  paymentMonthSpecial,
  paymentMonthSpecialMatches,
  VERIFIED_TRANSFERRED_WAGE_PAYMENTS,
  validatePaymentMonthAllocations,
  validatePaymentMonthEarnings,
  type PaymentMonthAllocation,
  type PaymentMonthReview,
} from './payroll-payment-month-review';
import type { HistoricalPayeCalculation } from './historical-paye-calculation';
import type { PayePaymentRuleEvidence } from './payroll-statutory-corrections.service';
import type { StatutoryLine } from './statutory-calculator';
import { loadEffectiveStatutorySchemes } from './statutory-configuration.service';
import { payrollAdjustmentChannels } from './payroll-adjustment-reminders.service';
import { payrollBusinessDate } from './payroll-setup.helpers';
import { synchronizePayrollLedger } from './payroll-ledger-posting';
import { assertNoPaymentBatchReservation } from './payroll-payment-reservation';
import { PublishedPayslipService } from './published-payslip.service';
import { EmployeeDeductionsService } from './employee-deductions.service';
import { FinalSettlementPostingService } from './final-settlement-posting.service';
import {
  assertUnusedDirectWageReceipt,
  PayrollWageAdjustmentsService,
  wagesPayable,
} from './payroll-wage-adjustments.service';

type StatementLine = {
  lineNumber: number;
  payrollNumber: string;
  date: string;
  currency: string;
  amount: string;
  reference: string;
};

type Statement = {
  id: number;
  source: string;
  fileName: string;
  rows: StatementLine[];
};

type Entry = {
  id: number;
  target: string;
  currency: string;
  amount: string;
  kind: PayrollSettlementDto['kind'];
  date: string;
  reference: string;
  evidence: string | null;
  transactionKey: string | null;
  reversesId: number | null;
  recordedBy: number;
};

type Obligation = {
  target: string;
  label: string;
  currency: string;
  due: string;
  employeeId?: number;
  dueDate?: string | null;
  legalReference?: string | null;
};

const money = (value: bigint) => PayrollMoney.fromCents(value);
const cents = (value?: string) => PayrollMoney.toCents(value);
type ReconciledStatutoryLine = {
  employee_id: number;
  scheme_code: string;
  employee: string;
  employer: string;
  calculation?: HistoricalPayeCalculation;
  payment_rule_evidence?: PayePaymentRuleEvidence[];
};

function filingEarnings(
  result: PayrollRunResult,
  calculation?: HistoricalPayeCalculation,
) {
  return {
    basicSalary: PayrollMoney.add(
      result.basicSalary,
      calculation?.basic_pay_delta,
    ),
    grossSalary: PayrollMoney.add(
      result.grossSalary,
      calculation?.gross_pay_delta,
    ),
    nonCashBenefits: PayrollMoney.add(
      calculation?.non_cash_benefits_delta,
      ...(result.lines ?? [])
        .filter(({ category }) => category === 'NON_CASH_BENEFIT')
        .map(({ amount }) => amount),
    ),
    report: {
      nonStatutoryPreTax: PayrollMoney.add(
        result.report?.nonStatutoryPreTax,
        calculation?.pre_tax_deductions_delta,
      ),
    },
  };
}

function correctedPaymentMonthLine(
  line: StatutoryLine,
  correction?: ReconciledStatutoryLine,
): StatutoryLine {
  if (!correction) return line;
  const calculation = correction.calculation;
  return {
    ...line,
    employee_amount: correction.employee,
    employer_amount: correction.employer,
    ...(calculation?.adjustments?.length && {
      base_amount: calculation.assessed_base,
      ...(line.pay_cycle && {
        pay_cycle: {
          ...line.pay_cycle,
          eligible_base: calculation.eligible_base,
        },
      }),
      ...(calculation.separate_assessment && {
        paye_special: calculation.separate_assessment,
      }),
    }),
  };
}
const digest = (...inputs: unknown[]) =>
  createHash('sha256').update(JSON.stringify(inputs)).digest('hex');
const bankKey = (source: string, reference: string) =>
  digest('BANK', source.toUpperCase(), reference.toUpperCase());

export function validPayrollDate(date: string) {
  const parsed = new Date(`${date}T00:00:00Z`);
  return (
    Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === date
  );
}

function listObligations(run: PayrollRun): Obligation[] {
  const statutory = new Map<string, Obligation>();
  for (const result of run.results) {
    for (const line of result.report?.statutory ?? []) {
      if (!line.generates_liability) continue;
      const target = `statutory:${line.scheme_code}:${line.version_id ?? 0}`;
      const key = `${target}:${result.currency}`;
      const amount = cents(line.employee_amount) + cents(line.employer_amount);
      if (!amount) continue;
      const rule = line.remittance_due_rule;
      const period = run.reportContext?.period;
      let dueDate: string | null = null;
      if (rule && period) {
        const basis = new Date(
          `${rule.basis === 'PAYMENT_DATE' ? period.paymentDate : period.endDate}T00:00:00Z`,
        );
        if (rule.type === 'NEXT_MONTH_END' || rule.type === 'NEXT_MONTH_DAY') {
          basis.setUTCMonth(basis.getUTCMonth() + 2, 0);
          if (rule.type === 'NEXT_MONTH_DAY')
            basis.setUTCDate(Math.min(rule.days ?? 1, basis.getUTCDate()));
        } else {
          basis.setUTCDate(basis.getUTCDate() + (rule.days ?? 0));
        }
        dueDate = basis.toISOString().slice(0, 10);
      }
      statutory.set(key, {
        target,
        label: line.scheme_name,
        currency: result.currency,
        due: money(cents(statutory.get(key)?.due) + amount),
        dueDate,
        legalReference: line.legal_reference,
      });
    }
  }
  return [
    ...run.results.map((result) => ({
      target: `salary:${result.employeeId}`,
      label:
        result.report?.identity.name ??
        run.reportContext?.legacyIdentities?.[result.employeeId]?.name ??
        `Employee #${result.employeeId}`,
      currency: result.currency,
      due: wagesPayable(result),
      employeeId: result.employeeId,
    })),
    ...statutory.values(),
  ];
}

function activePayments(history: Entry[]) {
  const reversed = new Set(history.map(({ reversesId }) => reversesId));
  return history.filter(
    ({ kind, id }) => kind === 'SETTLEMENT' && !reversed.has(id),
  );
}

function paymentMonthDates(
  scheduled: string,
  payments: Entry[],
  boundary: 'first' | 'last' = 'last',
) {
  const scheduledMonth = scheduled.slice(0, 7);
  const dates = new Map<string, string>();
  if (boundary === 'first') dates.set(scheduledMonth, scheduled);
  for (const { date } of payments) {
    const month = date.slice(0, 7);
    const prior = dates.get(month);
    if (!prior || (boundary === 'first' ? date < prior : date > prior))
      dates.set(month, date);
  }
  if (!dates.has(scheduledMonth)) dates.set(scheduledMonth, scheduled);
  return dates;
}

@Injectable()
export class PayrollSettlementService {
  constructor(
    private readonly access: HrAccessService,
    private readonly audit: PayrollAuditService,
    private readonly payslips: PublishedPayslipService,
    private readonly deductions: EmployeeDeductionsService,
    private readonly finalSettlementPosting: FinalSettlementPostingService,
    private readonly wages: PayrollWageAdjustmentsService,
    private readonly notifications: NotificationsService,
  ) {}

  private async entries(manager: EntityManager, run: PayrollRun) {
    return manager.query<Entry[]>(
      `
      SELECT id, target, currency, amount, kind, settlement_date::text AS date, reference, evidence,
             transaction_key AS "transactionKey", reverses_id AS "reversesId", recorded_by AS "recordedBy"
      FROM payroll_settlement_entries WHERE company_id = $1 AND run_id = $2 ORDER BY id
    `,
      [run.companyId, run.id],
    );
  }

  private corrections(
    manager: EntityManager,
    run: PayrollRun,
    employeeId?: number,
  ) {
    return manager.query<ReconciledStatutoryLine[]>(
      `
      SELECT DISTINCT ON (employee_id, scheme_code) employee_id, scheme_code, corrected_employee::text AS employee,
        corrected_employer::text AS employer, paye_calculation AS calculation, payment_rule_evidence
      FROM payroll_statutory_corrections
      WHERE company_id = $1 AND source_run_id = $2 AND ($3::int IS NULL OR employee_id = $3) AND status = 'RECONCILED'
      ORDER BY employee_id, scheme_code, id DESC
    `,
      [run.companyId, run.id, employeeId ?? null],
    );
  }

  async balances(manager: EntityManager, run: PayrollRun) {
    const entries = await this.entries(manager, run);
    const payrollResults = new Map(
      run.results.map((result) => [result.employeeId, result]),
    );
    const corrections = await manager.query<
      { employee_id: number; reference: string; transferred: string }[]
    >(
      `SELECT employee_id, reference, inputs #>> '{decision,prior_payroll,transferred}' AS transferred
         FROM payroll_exit_settlements WHERE company_id = $1 AND inputs #>> '{decision,prior_payroll,run_id}' = $2
          AND status IN ('APPROVED','IN_PAYMENT','PAID')
          AND coalesce((inputs #>> '{decision,prior_payroll,transferred}')::numeric, 0) > 0`,
      [run.companyId, String(run.id)],
    );
    const transferredByEmployee = new Map(
      corrections.map((row) => [row.employee_id, row]),
    );
    const releasedWages = transferredByEmployee.size
      ? await manager.query<Entry[]>(
          `
      SELECT id, target, currency, amount::text, settlement_date::text AS date, 'SETTLEMENT' AS kind,
        reference, evidence, recorded_by AS "recordedBy", NULL::int AS "reversesId", NULL::text AS "transactionKey"
      FROM (${VERIFIED_TRANSFERRED_WAGE_PAYMENTS}) transferred WHERE run_id=$2
      ORDER BY settlement_date, id
    `,
          [run.companyId, run.id],
        )
      : [];
    const releasedByTarget = new Map<string, Entry[]>();
    for (const payment of releasedWages) {
      const key = `${payment.target}:${payment.currency}`;
      const entries = releasedByTarget.get(key) ?? [];
      entries.push(payment);
      releasedByTarget.set(key, entries);
    }
    const attributed = run.results.some((result) => result.wageAdjustment)
      ? await manager.query<(Entry & { from_release: boolean })[]>(
          `
          SELECT id,target,currency,amount::text,settlement_date::text AS date,reference,evidence,
            'SETTLEMENT' AS kind,recorded_by AS "recordedBy",NULL::int AS "reversesId",
            NULL::text AS "transactionKey",from_release
          FROM payroll_verified_wage_payments WHERE company_id=$1 AND run_id=$2 ORDER BY settlement_date,id
        `,
          [run.companyId, run.id],
        )
      : [];
    const statutory = new Map(
      run.results.flatMap((result) => {
        const lines = paymentMonthReviewLines(result.report?.statutory ?? []);
        return lines.length ? [[result.employeeId, lines] as const] : [];
      }),
    );
    const reviews = statutory.size
      ? await manager.query<PaymentMonthReview[]>(
          `
      SELECT id, employee_id, settlement_ids, allocations, evidence_reference, later_payroll_reference
      FROM payroll_payment_month_reviews WHERE company_id = $1 AND run_id = $2 AND withdrawn_at IS NULL
    `,
          [run.companyId, run.id],
        )
      : [];
    const reviewByEmployee = new Map(
      reviews.map((review) => [review.employee_id, review]),
    );
    const statutoryCorrections = statutory.size
      ? await this.corrections(manager, run)
      : [];
    const statutoryCorrectionByKey = new Map(
      statutoryCorrections.map((correction) => [
        `${correction.employee_id}:${correction.scheme_code}`,
        correction,
      ]),
    );
    const groups = new Map<string, Entry[]>();
    for (const entry of entries) {
      const key = `${entry.target}:${entry.currency}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(entry);
    }
    const asOf = payrollBusinessDate();
    return listObligations(run).map((item) => {
      const history = groups.get(`${item.target}:${item.currency}`) ?? [];
      const settled = history.reduce(
        (total, entry) => total + cents(entry.amount),
        0n,
      );
      const correction = item.employeeId
        ? transferredByEmployee.get(item.employeeId)
        : undefined;
      const transferred = cents(correction?.transferred);
      const outstanding = cents(item.due) - settled - transferred;
      const lines = item.employeeId
        ? statutory.get(item.employeeId)
        : undefined;
      const payCycleMonth = lines?.[0].pay_cycle?.contribution_month;
      const scheduledMonth =
        payCycleMonth ?? run.reportContext?.period.paymentDate.slice(0, 7);
      const released =
        releasedByTarget.get(`${item.target}:${item.currency}`) ?? [];
      const lockedResult =
        item.employeeId == null
          ? undefined
          : payrollResults.get(item.employeeId);
      const wagePayments = lockedResult?.wageAdjustment
        ? attributed.filter(
            (payment) =>
              payment.target === item.target &&
              payment.currency === item.currency,
          )
        : undefined;
      const payments = lines
        ? [...(wagePayments ?? activePayments(history)), ...released]
        : [];
      const hasVerifiedSalary =
        cents(wagePayments ? lockedResult?.netSalary : item.due) ===
        payments.reduce((total, payment) => total + cents(payment.amount), 0n);
      const actualMonths = [
        ...new Set(payments.map(({ date }) => date.slice(0, 7))),
      ].sort();
      const savedReview = item.employeeId
        ? reviewByEmployee.get(item.employeeId)
        : undefined;
      const changedEvidence =
        savedReview &&
        (payments.length !== savedReview.settlement_ids.length ||
          payments.some(({ id }) => !savedReview.settlement_ids.includes(id)));
      const reviewOutdated =
        changedEvidence ||
        (savedReview &&
          lines?.some((original) => {
            const correction = statutoryCorrectionByKey.get(
              `${item.employeeId}:${original.scheme_code}`,
            );
            const line = correctedPaymentMonthLine(original, correction);
            const parts = savedReview.allocations.filter(
              (part) => part.line.scheme_code === line.scheme_code,
            );
            if (!paymentMonthSpecialMatches(parts, line.paye_special))
              return true;
            if (!correction) return false;
            const calculation = correction.calculation;
            const earnings =
              lockedResult && calculation?.adjustments?.length
                ? filingEarnings(lockedResult, calculation)
                : undefined;
            return (
              PayrollMoney.add(
                ...parts.map((part) => part.line.employee_amount),
              ) !== PayrollMoney.add(line.employee_amount) ||
              PayrollMoney.add(
                ...parts.map((part) => part.line.employer_amount),
              ) !== PayrollMoney.add(line.employer_amount) ||
              Boolean(
                earnings &&
                (PayrollMoney.add(
                  ...parts.map(
                    (part) =>
                      part.line.pay_cycle?.eligible_base ??
                      part.line.base_amount,
                  ),
                ) !==
                  PayrollMoney.add(
                    line.pay_cycle?.eligible_base ?? line.base_amount,
                  ) ||
                  (actualMonths.length > 1 &&
                    (PayrollMoney.add(
                      ...parts.map((part) => part.basic_pay),
                    ) !== earnings.basicSalary ||
                      PayrollMoney.add(
                        ...parts.map((part) => part.gross_pay),
                      ) !== earnings.grossSalary ||
                      PayrollMoney.add(
                        ...parts.map((part) => part.non_cash_benefits),
                      ) !== earnings.nonCashBenefits ||
                      PayrollMoney.add(
                        ...parts.map((part) => part.non_statutory_pre_tax),
                      ) !== earnings.report.nonStatutoryPreTax))),
              )
            );
          }));
      const paymentMonthReview =
        item.employeeId &&
        scheduledMonth &&
        lines &&
        (savedReview ||
          actualMonths.length > 1 ||
          ((payCycleMonth ||
            released.length ||
            wagePayments?.some((payment) => payment.from_release)) &&
            actualMonths.some((month) => month !== scheduledMonth)))
          ? {
              scheduledMonth,
              actualMonths,
              settlementIds: payments.map(({ id }) => id),
              verified: hasVerifiedSalary,
              payments,
              statutory: lines.map((original) => {
                const correction = statutoryCorrectionByKey.get(
                  `${item.employeeId}:${original.scheme_code}`,
                );
                const line = correctedPaymentMonthLine(original, correction);
                const earnings =
                  lockedResult &&
                  filingEarnings(lockedResult, correction?.calculation);
                return {
                  schemeCode: line.scheme_code,
                  schemeName: line.scheme_name,
                  actualPaymentOnly:
                    line.scheme_type === StatutorySchemeTypeEnum.INCOME_TAX ||
                    !line.pay_cycle,
                  eligibleBase:
                    line.pay_cycle?.eligible_base ?? line.base_amount,
                  employeeAmount: line.employee_amount,
                  employerAmount: line.employer_amount,
                  separatePaye: line.paye_special,
                  ...(line.scheme_type === StatutorySchemeTypeEnum.INCOME_TAX &&
                    earnings &&
                    (actualMonths.length > 1 ||
                      cents(earnings.report.nonStatutoryPreTax) !== 0n) && {
                      filingEarnings: {
                        basicPay: earnings.basicSalary,
                        grossPay: earnings.grossSalary,
                        nonStatutoryPreTax:
                          cents(earnings.report.nonStatutoryPreTax) !== 0n
                            ? earnings.report.nonStatutoryPreTax
                            : undefined,
                        nonCashBenefits: earnings.nonCashBenefits,
                      },
                    }),
                };
              }),
              review: savedReview ?? null,
              reviewOutdated: Boolean(reviewOutdated),
            }
          : undefined;
      const status = correction
        ? 'TRANSFERRED'
        : !cents(item.due)
          ? 'NOT_DUE'
          : !outstanding
            ? 'PAID'
            : settled > 0n
              ? 'PARTIAL'
              : history.at(-1)?.kind === 'FAILED'
                ? 'FAILED'
                : 'PENDING';
      return {
        ...item,
        settled: money(settled),
        outstanding: money(outstanding),
        ...(correction && {
          transferred: money(transferred),
          correctionReference: correction.reference,
        }),
        status,
        history,
        ...(paymentMonthReview && { paymentMonthReview }),
        overdue: Boolean(
          item.dueDate && item.dueDate < asOf && outstanding > 0n,
        ),
      };
    });
  }

  async reviewPaymentMonths(
    manager: EntityManager,
    actor: AuthenticatedUser,
    run: PayrollRun,
    dto: ReviewPayrollPaymentMonthsDto,
  ) {
    const member = this.access.ensureActorMembershipId(actor);
    const balance = (await this.balances(manager, run)).find(
      ({ employeeId }) => employeeId === dto.employee_id,
    );
    const pending = balance?.paymentMonthReview;
    const period = run.reportContext?.period;
    const lockedResult = run.results.find(
      ({ employeeId }) => employeeId === dto.employee_id,
    );
    const bookedStatutory = paymentMonthReviewLines(
      lockedResult?.report?.statutory ?? [],
    );
    if (
      !balance ||
      !pending ||
      !period ||
      !lockedResult ||
      (pending.review && !pending.reviewOutdated) ||
      !pending.verified
    )
      throw new ConflictException(
        'Review is available once the full salary has been verified and its payments require a withholding month allocation.',
      );
    const payments = pending.payments;
    if (
      payments.length !== dto.settlement_ids.length ||
      payments.some(({ id }) => !dto.settlement_ids.includes(id))
    )
      throw new ConflictException(
        'Payment evidence changed. Reload and review the current transactions.',
      );
    if (payments.some(({ recordedBy }) => recordedBy === member))
      throw new ForbiddenException(
        'A Finance reviewer who did not record the salary payments must approve their withholding months.',
      );

    const dates = paymentMonthDates(period.paymentDate, payments);
    const corrections = await this.corrections(manager, run, dto.employee_id);
    const byScheme = new Map(corrections.map((row) => [row.scheme_code, row]));
    const statutory = bookedStatutory.map((line) =>
      correctedPaymentMonthLine(line, byScheme.get(line.scheme_code)),
    );
    validatePaymentMonthAllocations(
      statutory,
      dto.allocations,
      dates,
      new Map(
        corrections
          .filter((row) => !row.calculation?.adjustments?.length)
          .map((row) => [row.scheme_code, row]),
      ),
      pending.actualMonths,
    );
    const paye = statutory.find(
      ({ scheme_type }) => scheme_type === StatutorySchemeTypeEnum.INCOME_TAX,
    );
    validatePaymentMonthEarnings(
      statutory,
      dto.allocations,
      filingEarnings(
        lockedResult,
        paye && byScheme.get(paye.scheme_code)?.calculation,
      ),
    );
    await assertPaymentMonthReviewWindow(
      manager,
      run.companyId,
      run.id,
      dto.employee_id,
      period.startDate,
      paymentMonthDates(period.paymentDate, payments, 'first'),
      dto.later_payroll_reference?.trim(),
    );

    const actualDates = [
      ...new Set(
        dto.allocations
          .filter(({ month }) => month !== pending.scheduledMonth)
          .map(({ month }) => dates.get(month)!),
      ),
    ];
    // Review a late payment against the jurisdiction of the original locked scheme.
    const reviewedCodes = statutory
      .filter(
        ({ pay_cycle, scheme_type }) =>
          pay_cycle || scheme_type === StatutorySchemeTypeEnum.INCOME_TAX,
      )
      .map(({ scheme_code }) => scheme_code);
    const reviewedSchemes =
      actualDates.length && reviewedCodes.length
        ? await manager.getRepository(StatutoryScheme).findBy({
            companyId: run.companyId,
            code: In(reviewedCodes),
          })
        : [];
    const jurisdictions = [
      ...new Set(
        reviewedSchemes.map(({ jurisdictionCode }) => jurisdictionCode),
      ),
    ];
    const effective = new Map(
      await Promise.all(
        actualDates.map(
          async (date) =>
            [
              date,
              (
                await Promise.all(
                  jurisdictions.map((jurisdiction) =>
                    loadEffectiveStatutorySchemes(
                      manager,
                      run.companyId,
                      date,
                      jurisdiction,
                    ),
                  ),
                )
              ).flat(),
            ] as const,
        ),
      ),
    );
    const allocations = dto.allocations.map((input): PaymentMonthAllocation => {
      const date = dates.get(input.month)!;
      const original = statutory.find(
        ({ scheme_code }) => scheme_code === input.scheme_code,
      )!;
      const amounts = {
        employee_amount: money(cents(input.employee_amount)),
        employer_amount: money(cents(input.employer_amount)),
        paye_special: paymentMonthSpecial(
          original,
          input,
          dto.allocations.filter(
            ({ scheme_code }) => scheme_code === input.scheme_code,
          ).length === 1,
        ),
      };
      const earnings = {
        ...(input.basic_pay != null && input.gross_pay != null
          ? {
              basic_pay: money(cents(input.basic_pay)),
              gross_pay: money(cents(input.gross_pay)),
            }
          : {}),
        ...(input.non_statutory_pre_tax != null
          ? { non_statutory_pre_tax: money(cents(input.non_statutory_pre_tax)) }
          : {}),
        ...(input.non_cash_benefits != null
          ? { non_cash_benefits: money(cents(input.non_cash_benefits)) }
          : {}),
      };
      const payCycle = original.pay_cycle;
      const assessed = byScheme
        .get(input.scheme_code)
        ?.payment_rule_evidence?.find((entry) => entry.date === date);
      const scheme = effective
        .get(date)
        ?.find(
          ({ schemeCode }) =>
            schemeCode === (assessed?.scheme_code ?? input.scheme_code),
        );
      if (
        original.scheme_type === StatutorySchemeTypeEnum.INCOME_TAX &&
        input.month !== pending.scheduledMonth &&
        original.version_id != null &&
        reviewedSchemes.some(({ code }) => code === input.scheme_code) &&
        (!scheme ||
          (scheme.versionId !== original.version_id &&
            assessed?.version_id !== scheme.versionId))
      )
        throw new ConflictException(
          `Reconcile a PAYE correction with the approved actual payment rule for ${date} before confirming the withholding month.`,
        );
      if (!payCycle) {
        return {
          date,
          ...earnings,
          line: {
            ...original,
            ...(scheme?.schemeCode === original.scheme_code && {
              version_id: scheme.versionId,
              version_number: scheme.versionNumber,
              legal_reference: scheme.legalReference,
            }),
            ...amounts,
            base_amount: money(cents(input.eligible_base)),
          },
        };
      }
      const rule = scheme?.payCycleRules?.find(
        ({ frequency }) => frequency === payCycle.frequency,
      );
      if (input.month !== pending.scheduledMonth && (!scheme || !rule))
        throw new ConflictException(
          `${input.scheme_code} needs an approved pay-cycle rule on ${date}.`,
        );
      return {
        date,
        ...earnings,
        line: {
          ...original,
          ...(scheme?.schemeCode === original.scheme_code && {
            version_id: scheme.versionId,
            version_number: scheme.versionNumber,
            legal_reference: scheme.legalReference,
          }),
          ...amounts,
          pay_cycle: {
            ...payCycle,
            method: rule?.method ?? payCycle.method,
            contribution_month: input.month,
            eligible_base: money(cents(input.eligible_base)),
          },
        },
      };
    });
    if (pending.review)
      await manager.query(
        'UPDATE payroll_payment_month_reviews SET withdrawn_at=now() WHERE company_id=$1 AND run_id=$2 AND id=$3 AND withdrawn_at IS NULL',
        [run.companyId, run.id, pending.review.id],
      );
    const [review] = await manager.query<PaymentMonthReview[]>(
      `
      INSERT INTO payroll_payment_month_reviews (company_id, run_id, employee_id, settlement_ids, allocations, evidence_reference, reviewed_by, later_payroll_reference)
      VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8)
      RETURNING id, employee_id, settlement_ids, allocations, evidence_reference, later_payroll_reference
    `,
      [
        run.companyId,
        run.id,
        dto.employee_id,
        pending.settlementIds,
        JSON.stringify(allocations),
        dto.evidence_reference.trim(),
        member,
        dto.later_payroll_reference?.trim() ?? null,
      ],
    );
    await this.audit.log(
      {
        actor,
        companyId: run.companyId,
        entityType: 'PAYROLL_RUN',
        entityId: run.id,
        action: 'payroll.payment_month_review.approved',
        summary: { review, supersededReviewId: pending.review?.id },
      },
      manager,
    );
    return review;
  }

  async withdrawPaymentMonthReview(
    manager: EntityManager,
    actor: AuthenticatedUser,
    run: PayrollRun,
    dto: WithdrawPayrollPaymentMonthReviewDto,
  ) {
    const balance = (await this.balances(manager, run)).find(
      ({ paymentMonthReview }) =>
        paymentMonthReview?.review?.id === dto.review_id,
    );
    const period = run.reportContext?.period;
    if (!balance?.employeeId || !period)
      throw new NotFoundException('Active payment month review not found.');
    await assertPaymentMonthReviewWindow(
      manager,
      run.companyId,
      run.id,
      balance.employeeId,
      period.startDate,
      paymentMonthDates(
        period.paymentDate,
        balance.paymentMonthReview?.payments ?? activePayments(balance.history),
        'first',
      ),
    );
    await manager.query(
      `UPDATE payroll_payment_month_reviews SET withdrawn_at = now() WHERE company_id = $1 AND run_id = $2 AND id = $3 AND withdrawn_at IS NULL`,
      [run.companyId, run.id, dto.review_id],
    );
    await this.audit.log(
      {
        actor,
        companyId: run.companyId,
        entityType: 'PAYROLL_RUN',
        entityId: run.id,
        action: 'payroll.payment_month_review.withdrawn',
        summary: { reviewId: dto.review_id, reason: dto.reason.trim() },
      },
      manager,
    );
    return { withdrawn: true };
  }

  async statements(manager: EntityManager, run: PayrollRun) {
    const batches = await manager.query<Statement[]>(
      `
      SELECT id, source, file_name AS "fileName", rows FROM payroll_statement_batches
      WHERE company_id = $1 AND run_id = $2 ORDER BY id DESC
    `,
      [run.companyId, run.id],
    );
    const balances = await this.balances(manager, run);
    const remaining = new Map(
      balances.map((item) => [item.target, cents(item.outstanding)]),
    );
    const payrollNumbers = new Map<string, number[]>();
    for (const result of run.results) {
      const number =
        result.report?.identity.number ??
        run.reportContext?.legacyIdentities?.[result.employeeId]?.number;
      if (!number) continue;
      const key = `${number}:${result.currency}`;
      if (!payrollNumbers.has(key)) payrollNumbers.set(key, []);
      payrollNumbers.get(key)!.push(result.employeeId);
    }
    const keys = batches.flatMap((batch) =>
      batch.rows.map((line) => bankKey(batch.source, line.reference)),
    );
    const used = new Set(
      (
        await manager.query<{ transaction_key: string }[]>(
          `
      SELECT transaction_key FROM payroll_settlement_entries
      WHERE company_id = $1 AND transaction_key = ANY($2::varchar[])
    `,
          [run.companyId, keys],
        )
      ).map((row) => row.transaction_key),
    );
    return batches.map((batch) => ({
      ...batch,
      rows: batch.rows.map((line) => {
        const matches =
          payrollNumbers.get(`${line.payrollNumber}:${line.currency}`) ?? [];
        const recorded = used.has(bankKey(batch.source, line.reference));
        const target = matches.length === 1 ? `salary:${matches[0]}` : null;
        return {
          ...line,
          recorded,
          suggestedTarget:
            !recorded &&
            target &&
            (remaining.get(target) ?? 0n) >= cents(line.amount)
              ? target
              : null,
        };
      }),
    }));
  }

  async importStatement(
    manager: EntityManager,
    actor: AuthenticatedUser,
    run: PayrollRun,
    dto: PayrollStatementDto,
  ) {
    const rows: StatementLine[] = [];
    const expected = [
      'payroll_number',
      'currency',
      'amount',
      'payment_date',
      'transaction_reference',
    ];
    let worksheet: ExcelJS.Worksheet;
    try {
      worksheet = await new ExcelJS.Workbook().csv.read(
        Readable.from([dto.csv]),
        {
          map: (value: string) => value.trim(),
        },
      );
    } catch {
      throw new BadRequestException('The bank statement is not a valid CSV.');
    }
    const headers = new Map(expected.map((header) => [header, 0]));
    worksheet.getRow(1).eachCell((cell, column) => {
      const key = cell.text.replace(/^\uFEFF/, '').toLowerCase();
      if (headers.has(key) && headers.get(key))
        throw new BadRequestException(`Duplicate CSV column: ${key}.`);
      if (headers.has(key)) headers.set(key, column);
    });
    if ([...headers.values()].some((index) => !index))
      throw new BadRequestException(
        `CSV columns required: ${expected.join(', ')}.`,
      );
    if (worksheet.rowCount > 20_001)
      throw new BadRequestException(
        'Use up to 20,000 transactions per statement.',
      );
    const references = new Set<string>();
    worksheet.eachRow((row, lineNumber) => {
      if (lineNumber === 1) return;
      const [payrollNumber, currency, amount, date, reference] = expected.map(
        (header) => row.getCell(headers.get(header)!).text,
      );
      if (
        !reference ||
        reference.length > 200 ||
        payrollNumber.length > 60 ||
        !/^[A-Z]{3}$/.test(currency) ||
        !/^\d{1,16}(\.\d{1,2})?$/.test(amount) ||
        cents(amount) <= 0n ||
        !validPayrollDate(date) ||
        date > payrollBusinessDate()
      )
        throw new BadRequestException(
          `Invalid bank statement transaction on row ${lineNumber}.`,
        );
      if (references.has(reference.toUpperCase()))
        throw new BadRequestException(
          `Duplicate transaction reference on row ${lineNumber}.`,
        );
      references.add(reference.toUpperCase());
      rows.push({
        lineNumber,
        payrollNumber,
        currency,
        amount: money(cents(amount)),
        date,
        reference,
      });
    });
    if (!rows.length)
      throw new BadRequestException('The statement has no transactions.');
    const source = dto.source.trim().toUpperCase();
    const checksum = digest(rows);
    const [saved] = await manager.query<{ id: number }[]>(
      `
      INSERT INTO payroll_statement_batches (company_id, run_id, source, file_name, digest, rows, recorded_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (company_id, run_id, source, digest) DO NOTHING RETURNING id
    `,
      [
        run.companyId,
        run.id,
        source,
        dto.file_name.trim(),
        checksum,
        JSON.stringify(rows),
        this.access.ensureActorMembershipId(actor),
      ],
    );
    if (saved) {
      await this.audit.log(
        {
          actor,
          companyId: run.companyId,
          action: 'payroll.statement.imported',
          entityType: 'PAYROLL_RUN',
          entityId: run.id,
          summary: {
            statementId: saved.id,
            records: rows.length,
            digest: checksum,
          },
        },
        manager,
      );
    }
    return { imported: Boolean(saved), records: rows.length };
  }

  async record(
    manager: EntityManager,
    actor: AuthenticatedUser,
    run: PayrollRun,
    dto: PayrollSettlementDto,
    batch?: { lineId: number },
  ) {
    if (dto.reverses_id && dto.kind !== 'REVERSAL')
      throw new BadRequestException(
        'A reversed entry can only be supplied for a reversal.',
      );
    const balance = (await this.balances(manager, run)).find(
      (item) => item.target === dto.target && item.currency === dto.currency,
    );
    if (!balance) throw new NotFoundException('Payroll obligation not found.');
    if (
      !balance.employeeId &&
      !hasPermission(actor.permissions, 'payroll:payments-confirm')
    )
      throw new ForbiddenException(
        'Finance payment confirmation permission is required for statutory remittances.',
      );
    const statement = dto.statement_id
      ? (
          await manager.query<Statement[]>(
            `
          SELECT id, source, rows FROM payroll_statement_batches WHERE id = $1 AND company_id = $2 AND run_id = $3
        `,
            [dto.statement_id, run.companyId, run.id],
          )
        )[0]
      : undefined;
    const line = statement?.rows.find(
      (item) => item.lineNumber === dto.line_number,
    );
    if (
      (dto.statement_id || dto.line_number) &&
      (!line ||
        !statement ||
        dto.kind !== 'SETTLEMENT' ||
        line.currency !== dto.currency)
    )
      throw new BadRequestException(
        'Choose an available statement line in the obligation currency.',
      );
    const original = balance.history.find(
      (entry) => entry.id === dto.reverses_id && entry.kind === 'SETTLEMENT',
    );
    if (dto.kind === 'REVERSAL' && !original)
      throw new ConflictException('Choose the original settlement entry.');
    const date = line?.date ?? dto.date;
    const reference = line?.reference ?? dto.reference?.trim();
    const evidence =
      statement && line
        ? `Statement #${statement.id}, line ${line.lineNumber}`
        : dto.evidence?.trim();
    if (
      !date ||
      !validPayrollDate(date) ||
      date > payrollBusinessDate() ||
      !reference ||
      !evidence ||
      (dto.kind === 'REVERSAL' && original && date < original.date)
    )
      throw new BadRequestException(
        'Provide a valid settlement date, reference, and evidence.',
      );
    const result = run.results.find(
      ({ employeeId }) => employeeId === balance.employeeId,
    );
    if (dto.kind === 'SETTLEMENT' && balance.employeeId)
      await assertUnusedDirectWageReceipt(
        manager,
        run.companyId,
        balance.employeeId,
        reference,
        date,
      );
    const reviewLines = paymentMonthReviewLines(
      result?.report?.statutory ?? [],
    );
    const scheduledMonth = reviewLines[0]?.pay_cycle?.contribution_month;
    const reviewRequired =
      dto.kind === 'SETTLEMENT' &&
      reviewLines.length > 0 &&
      ((!!scheduledMonth && date.slice(0, 7) !== scheduledMonth) ||
        activePayments(balance.history).some(
          (payment) => payment.date.slice(0, 7) !== date.slice(0, 7),
        ));
    const amount =
      dto.kind === 'SETTLEMENT'
        ? cents(line?.amount ?? dto.amount)
        : dto.kind === 'REVERSAL'
          ? -cents(original!.amount)
          : 0n;
    const transactionKey =
      statement && line
        ? bankKey(statement.source, line.reference)
        : digest(
            run.id,
            dto.target,
            dto.currency,
            dto.kind,
            reference.toUpperCase(),
            date,
          );
    const [existing] = await manager.query<
      {
        run_id: number;
        target: string;
        amount: string;
        currency: string;
      }[]
    >(
      `
      SELECT run_id, target, amount, currency FROM payroll_settlement_entries
      WHERE company_id = $1 AND transaction_key = $2
    `,
      [run.companyId, transactionKey],
    );
    if (existing) {
      if (
        existing.run_id === run.id &&
        existing.target === dto.target &&
        existing.currency === dto.currency &&
        cents(existing.amount) === amount
      )
        return {
          recorded: false,
          ...(reviewRequired && { reviewRequired: true }),
        };
      throw new ConflictException(
        'This transaction reference has already been allocated.',
      );
    }
    if (!batch && balance.employeeId)
      await assertNoPaymentBatchReservation(
        manager,
        run.companyId,
        run.id,
        balance.employeeId,
        original?.id,
      );
    if (
      original &&
      balance.history.some((entry) => entry.reversesId === original.id)
    )
      throw new ConflictException('This settlement has already been reversed.');
    if (dto.kind === 'REVERSAL' && balance.employeeId) {
      if (balance.paymentMonthReview?.review)
        throw new ConflictException(
          'Withdraw the approved payment month review before reversing the salary evidence.',
        );
      await this.deductions.assertCollectionCanReverse(
        manager,
        run.companyId,
        balance.employeeId,
        run.id,
        null,
      );
      const [correction] = await manager.query<unknown[]>(
        `SELECT 1 FROM payroll_exit_settlements WHERE company_id = $1 AND employee_id = $2
           AND inputs #>> '{decision,prior_payroll,run_id}' = $3::text
           AND status IN ('APPROVED', 'IN_PAYMENT', 'PAID') LIMIT 1`,
        [run.companyId, balance.employeeId, String(run.id)],
      );
      if (correction)
        throw new ConflictException(
          'Reconcile the linked final wage correction before reversing the original payroll transfer.',
        );
    }
    if (balance.correctionReference) {
      throw new ConflictException(
        `The unpaid salary was transferred to final settlement ${balance.correctionReference}.`,
      );
    }
    if (
      dto.kind === 'SETTLEMENT' &&
      (amount <= 0n || amount > cents(balance.outstanding))
    )
      throw new ConflictException(
        'The settlement must be positive and cannot exceed the outstanding amount.',
      );
    if (dto.kind === 'FAILED' && !cents(balance.outstanding))
      throw new ConflictException(
        'There is no outstanding payment to mark failed.',
      );
    const [saved] = await manager.query<{ id: number }[]>(
      `
      INSERT INTO payroll_settlement_entries
        (company_id, run_id, target, currency, amount, kind, settlement_date, reference, evidence, transaction_key, reverses_id, recorded_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id
    `,
      [
        run.companyId,
        run.id,
        dto.target,
        dto.currency,
        money(amount),
        dto.kind,
        date,
        reference,
        evidence,
        transactionKey,
        original?.id ?? null,
        this.access.ensureActorMembershipId(actor),
      ],
    );
    if (result?.publishedPayslipId) {
      if (dto.kind === 'SETTLEMENT')
        await this.deductions.assertPayableAllocations(
          manager,
          run.companyId,
          result.employeeDeductions?.map((line) => line.deductionId) ?? [],
        );
      const outstanding = cents(balance.outstanding) - amount;
      await this.wages.reconcileReleasePayments(
        manager,
        run,
        result,
        cents(balance.settled) + amount,
      );
      const reversed = new Set(
        balance.history.map((entry) => entry.reversesId),
      );
      const latest =
        dto.kind === 'SETTLEMENT' && outstanding === 0n
          ? balance.history
              .filter(
                (entry) =>
                  entry.kind === 'SETTLEMENT' &&
                  !reversed.has(entry.id) &&
                  entry.date > date,
              )
              .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id)[0]
          : undefined;
      await this.payslips.applyInternalSettlement(
        manager,
        actor,
        run,
        result,
        outstanding === 0n
          ? 'PAID'
          : dto.kind === 'FAILED'
            ? 'FAILED'
            : 'PENDING',
        latest?.date ?? date,
        latest?.reference ?? reference,
      );
      await this.deductions.reconcile(
        manager,
        run,
        result.employeeId,
        outstanding === 0n,
        latest?.date ?? date,
      );
      if (result.leaveEncashmentIds?.length && !result.wageAdjustment?.hold) {
        const confirmed = outstanding === 0n;
        await manager.query(
          `UPDATE leave_encashment_requests SET
          payment_status=$1,payment_confirmed_via=$2,paid_at=$3,payment_reference=$4,payment_synced_at=now(),updated_at=now()
          WHERE company_id=$5 AND employee_id=$6 AND payroll_run_id=$7 AND id=ANY($8::int[])`,
          [
            confirmed
              ? 'PAID'
              : dto.kind === 'FAILED'
                ? 'FAILED'
                : 'IN_PAYROLL',
            confirmed ? 'payroll' : null,
            confirmed ? `${latest?.date ?? date}T00:00:00` : null,
            confirmed ? (latest?.reference ?? reference) : null,
            run.companyId,
            result.employeeId,
            run.id,
            result.leaveEncashmentIds,
          ],
        );
      }
      const affectedHolds = [
        ...(result.wageAdjustment?.hold ? [result.wageAdjustment.hold.id] : []),
        ...(result.wageAdjustment?.releases.map(({ holdId }) => holdId) ?? []),
      ];
      if (affectedHolds.length)
        await this.wages.reconcileHeldLeave(
          manager,
          run.companyId,
          result.employeeId,
          affectedHolds,
          date,
          reference,
        );
      if (
        dto.kind === 'SETTLEMENT' &&
        outstanding === 0n &&
        (result.arrears?.length || result.employeeDeductions?.length)
      ) {
        const employee = await manager.getRepository(Employee).findOne({
          where: { company_id: run.companyId, id: result.employeeId },
          select: { company_user_id: true },
        });
        if (employee?.company_user_id)
          await this.notifications.createAndPush(
            {
              company_id: run.companyId,
              receiver_company_user_id: employee.company_user_id,
              sender_company_user_id:
                this.access.ensureActorMembershipId(actor),
              title: 'Payroll adjustments settled',
              message:
                'Your settled payroll adjustments are available in My Finance.',
              related_module: 'PAYROLL',
              entity_type: 'PAYROLL_SETTLEMENT',
              entity_id: String(saved.id),
              action_url: result.arrears?.length
                ? '/dashboard/me/finance/arrears'
                : '/dashboard/me/finance/deductions',
              dedupe_key: `payroll:adjustments:settled:${saved.id}`,
              event_key: 'payroll.adjustment.settled',
              channels: payrollAdjustmentChannels,
            },
            manager,
          );
      }
      await this.finalSettlementPosting.onRunPayment(
        manager,
        actor,
        run,
        result,
        outstanding === 0n,
        date,
        reference,
      );
    }
    await this.audit.log(
      {
        actor,
        companyId: run.companyId,
        action: `payroll.settlement.${dto.kind.toLowerCase()}`,
        entityType: 'PAYROLL_RUN',
        entityId: run.id,
        summary: {
          settlementId: saved.id,
          target: dto.target,
          currency: dto.currency,
          amount: money(amount),
          ...(batch && { paymentBatchLineId: batch.lineId }),
          ...(reviewRequired && {
            scheduledMonth,
            actualMonth: date.slice(0, 7),
          }),
        },
      },
      manager,
    );
    if (!batch && dto.kind !== 'FAILED')
      await synchronizePayrollLedger(manager, run.companyId, 1, {
        kind: 'RUN_CASH',
        key: String(saved.id),
      });
    return {
      recorded: true,
      ...(batch && { settlementId: saved.id }),
      ...(reviewRequired && { reviewRequired: true }),
    };
  }
}
