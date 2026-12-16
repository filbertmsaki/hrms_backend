import { ConflictException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type { PayrollPeriod } from '../entities/payroll-calendar.entities';
import {
  PayrollFrequencyEnum,
  StatutoryCalculationBaseEnum,
} from '../payroll.enums';
import { PayrollMoney as Money } from './payroll-money.util';
import {
  paymentMonthSpecialMatches,
  type PaymentMonthAllocation,
} from './payroll-payment-month-review';
import type {
  StatutoryLine,
  StatutoryPayCycleContext,
  SubmonthlyFrequency,
} from './statutory-calculator';

export function isSubmonthly(
  frequency: PayrollFrequencyEnum,
): frequency is SubmonthlyFrequency {
  return (
    frequency === PayrollFrequencyEnum.WEEKLY ||
    frequency === PayrollFrequencyEnum.FORTNIGHTLY
  );
}

type ReconciledAmounts = Record<
  string,
  {
    employee: string;
    employer: string;
    eligible_base?: string;
    separate_assessment?: StatutoryLine['paye_special'];
  }
>;

function withReconciledAmounts(
  lines: StatutoryLine[],
  corrections: ReconciledAmounts | null | undefined,
) {
  if (!corrections) return lines;
  const pretaxDifference = lines.reduce((difference, line) => {
    const corrected = corrections[line.scheme_code];
    return corrected && line.deduct_before_paye
      ? difference +
          Money.toCents(line.employee_amount) -
          Money.toCents(corrected.employee)
      : difference;
  }, 0n);
  return lines.map((line) => {
    const corrected = corrections[line.scheme_code];
    const payCycle = line.pay_cycle;
    return {
      ...line,
      ...(corrected && {
        employee_amount: corrected.employee,
        employer_amount: corrected.employer,
      }),
      ...(corrected?.separate_assessment && {
        paye_special: corrected.separate_assessment,
      }),
      ...(payCycle &&
        line.calculation_base ===
          StatutoryCalculationBaseEnum.TAXABLE_INCOME && {
          pay_cycle: {
            ...payCycle,
            eligible_base:
              corrected?.eligible_base ??
              Money.fromCents(
                Money.toCents(payCycle.eligible_base) + pretaxDifference,
              ),
          },
        }),
    };
  });
}

/** Uses locked results and, for historical replay, the evidence available at the original lock. */
export async function loadStatutoryPayCycle(
  manager: EntityManager,
  period: PayrollPeriod,
  employeeId: number,
  frequency: PayrollFrequencyEnum,
  asOf?: Date,
): Promise<StatutoryPayCycleContext | undefined> {
  const contributionMonth = period.paymentDate.slice(0, 7);
  const rows = await manager.query<
    {
      id: number;
      start_date: string;
      end_date: string;
      payment_date: string;
      frequency: PayrollFrequencyEnum;
      statutory: StatutoryLine[] | null;
      independent_settlement: boolean;
      late_payment: boolean;
      reviewed: PaymentMonthAllocation[] | null;
      corrected: ReconciledAmounts | null;
    }[]
  >(
    `
    SELECT p.id, p.start_date::text AS start_date, p.end_date::text AS end_date,
           p.payment_date::text AS payment_date, calendar.frequency,
           item.value #> '{report,statutory}' AS statutory, false AS independent_settlement,
           COALESCE(payment.late_payment, false) AS late_payment, review.allocations AS reviewed, correction.amounts AS corrected
    FROM payroll_runs run
    JOIN payroll_periods p ON (p.company_id,p.id)=(run.company_id,run.period_id)
    JOIN payroll_calendars calendar ON (calendar.company_id,calendar.id)=(p.company_id,p.calendar_id)
    CROSS JOIN LATERAL jsonb_array_elements(run.results) AS item(value)
    LEFT JOIN payroll_payment_month_reviews review ON (review.company_id,review.run_id,review.employee_id)=(run.company_id,run.id,$3::integer)
      AND (review.withdrawn_at IS NULL OR review.withdrawn_at > $8::timestamptz)
      AND ($8::timestamptz IS NULL OR review.reviewed_at <= $8::timestamptz)
      AND calendar.frequency <> 'MONTHLY'
    LEFT JOIN LATERAL (
      SELECT bool_or(date_trunc('month', entry.settlement_date) <> date_trunc('month', p.payment_date)) AS late_payment,
             bool_or(entry.settlement_date >= $4::date AND entry.settlement_date < $4::date + INTERVAL '1 month') AS in_month
      FROM payroll_settlement_entries entry
      WHERE entry.company_id=run.company_id AND entry.run_id=run.id AND entry.target=('salary:' || $3::integer::text)
        AND entry.kind='SETTLEMENT'
        AND ($8::timestamptz IS NULL OR entry.recorded_at <= $8::timestamptz)
        AND NOT EXISTS (SELECT 1 FROM payroll_settlement_entries reversal WHERE reversal.reverses_id = entry.id
          AND ($8::timestamptz IS NULL OR reversal.recorded_at <= $8::timestamptz))
    ) payment ON calendar.frequency <> 'MONTHLY' AND review.id IS NULL
    LEFT JOIN LATERAL (
      SELECT jsonb_object_agg(scheme_code, jsonb_build_object('employee', employee, 'employer', employer,
        'eligible_base', eligible_base, 'separate_assessment', separate_assessment)) AS amounts
      FROM (
        SELECT DISTINCT ON (scheme_code) scheme_code, corrected_employee::text AS employee, corrected_employer::text AS employer,
          CASE WHEN paye_calculation ? 'adjustments' THEN paye_calculation ->> 'eligible_base' END AS eligible_base,
          paye_calculation -> 'separate_assessment' AS separate_assessment
        FROM payroll_statutory_corrections c
        WHERE c.company_id=run.company_id AND c.source_run_id=run.id AND c.employee_id=$3::integer AND c.status='RECONCILED'
          AND ($8::timestamptz IS NULL OR EXISTS (
            SELECT 1 FROM payroll_audit_logs audit WHERE audit.company_id=c.company_id
              AND audit.entity_type='PAYROLL_STATUTORY_CORRECTION' AND audit.entity_id=c.id::text
              AND audit.action='payroll.statutory_correction.reconcile' AND audit.created_at <= $8::timestamptz
          ))
        ORDER BY scheme_code, id DESC
      ) latest
    ) correction ON calendar.frequency <> 'MONTHLY'
    WHERE run.company_id=$1 AND run.status='LOCKED' AND p.id<>$2
      AND ($8::timestamptz IS NULL OR COALESCE((
        SELECT max(audit.created_at) FROM payroll_audit_logs audit WHERE audit.company_id=run.company_id
          AND audit.entity_type='PAYROLL_RUN' AND audit.entity_id=run.id::text
          AND audit.action='payroll.internal_run.locked'
      ), (
        SELECT slip.published_at FROM published_payslips slip
        WHERE slip.company_id=run.company_id AND slip.payroll_run_id=run.id AND slip.employee_id=$3::integer
          AND slip.id::text=item.value->>'publishedPayslipId'
      ), run.updated_at) <= $8::timestamptz)
      AND item.value @> jsonb_build_object('employeeId', $3::integer)
      AND ($7::text <> 'MONTHLY' OR calendar.frequency <> 'MONTHLY')
      AND (
        (p.payment_date >= $4::date AND p.payment_date < ($4::date + INTERVAL '1 month')::date)
        OR (p.start_date <= $6::date AND p.end_date >= $5::date)
        OR (payment.late_payment AND payment.in_month)
        OR review.allocations @> jsonb_build_array(jsonb_build_object('line',
          jsonb_build_object('pay_cycle', jsonb_build_object('contribution_month', to_char($4::date,'YYYY-MM')))))
      )
    UNION ALL
    SELECT p.id, p.start_date::text, p.end_date::text, p.payment_date::text, calendar.frequency,
           NULL AS statutory, true AS independent_settlement, false AS late_payment, NULL AS reviewed, NULL AS corrected
    FROM payroll_exit_settlements settlement
    JOIN payroll_periods p ON (p.company_id,p.id)=(settlement.company_id,settlement.period_id)
    JOIN payroll_calendars calendar ON (calendar.company_id,calendar.id)=(p.company_id,p.calendar_id)
    WHERE settlement.company_id=$1 AND settlement.employee_id=$3 AND p.id<>$2
      AND settlement.route='INDEPENDENT'
      AND (CASE WHEN $8::timestamptz IS NULL THEN settlement.status IN ('APPROVED', 'IN_PAYMENT', 'PAID')
        ELSE settlement.approved_at <= $8::timestamptz AND NOT EXISTS (
          SELECT 1 FROM payroll_audit_logs audit WHERE audit.company_id=settlement.company_id
            AND audit.entity_type='EXIT_SETTLEMENT' AND audit.entity_id=settlement.id::text
            AND audit.action='final_settlement.void' AND audit.created_at <= $8::timestamptz
        ) END)
      AND ($7::text <> 'MONTHLY' OR calendar.frequency <> 'MONTHLY')
      AND p.payment_date >= $4::date AND p.payment_date < ($4::date + INTERVAL '1 month')::date
    ORDER BY payment_date, start_date, id
  `,
    [
      period.companyId,
      period.id,
      employeeId,
      `${contributionMonth}-01`,
      period.startDate,
      period.endDate,
      frequency,
      asOf ?? null,
    ],
  );

  const prior: StatutoryLine[] = [];
  for (const row of rows) {
    if (row.independent_settlement)
      throw new ConflictException(
        `Employee #${employeeId} has an independent final settlement in ${contributionMonth}. Reconcile the statutory amounts before continuing.`,
      );
    if (row.start_date <= period.endDate && row.end_date >= period.startDate)
      throw new ConflictException(
        `Employee #${employeeId} already has locked payroll covering these wage dates.`,
      );
    if (row.late_payment && !row.reviewed)
      throw new ConflictException({
        message: `Employee #${employeeId} has salary paid outside its scheduled month. Complete the payment month review in Payroll Reconciliation before processing ${contributionMonth}.`,
        paymentMonthReviewPeriodId: row.id,
      });
    const reviewed = row.reviewed?.filter(
      ({ line }) => line.pay_cycle?.contribution_month === contributionMonth,
    );
    if (reviewed && !reviewed.length) continue;
    if (
      row.reviewed &&
      row.statutory?.some((line) => {
        const correction = row.corrected?.[line.scheme_code];
        const parts = row.reviewed!.filter(
          (part) => part.line.scheme_code === line.scheme_code,
        );
        return (
          !paymentMonthSpecialMatches(
            parts,
            correction?.separate_assessment ?? line.paye_special,
          ) ||
          Boolean(
            correction &&
            (Money.add(...parts.map((part) => part.line.employee_amount)) !==
              Money.add(correction.employee) ||
              Money.add(...parts.map((part) => part.line.employer_amount)) !==
                Money.add(correction.employer) ||
              (correction.eligible_base &&
                Money.add(
                  ...parts.map((part) => part.line.pay_cycle?.eligible_base),
                ) !== Money.add(correction.eligible_base))),
          )
        );
      })
    )
      throw new ConflictException({
        message:
          'An earlier payroll has corrected amounts. Complete a fresh payment month review before continuing.',
        paymentMonthReviewPeriodId: row.id,
      });
    const statutory = reviewed
      ? reviewed.map(({ line }) => line)
      : row.statutory;
    if (
      row.frequency !== frequency ||
      !Array.isArray(statutory) ||
      statutory.some(({ pay_cycle }) => !pay_cycle)
    )
      throw new ConflictException(
        `Employee #${employeeId} has payroll in ${contributionMonth} from a different pay cycle. Move the frequency change to a new payment month or reconcile the previous payroll.`,
      );
    const date = reviewed
      ? reviewed
          .map((item) => item.date)
          .sort()
          .at(-1)!
      : row.payment_date;
    if (
      date > period.paymentDate ||
      (date === period.paymentDate && row.start_date > period.startDate)
    )
      throw new ConflictException(
        `Employee #${employeeId} already has a later locked pay run in ${contributionMonth}. Review the earlier payment as a correction.`,
      );
    prior.push(
      ...(reviewed
        ? statutory
        : withReconciledAmounts(statutory, row.corrected)),
    );
  }
  return isSubmonthly(frequency)
    ? { frequency, contributionMonth, prior }
    : undefined;
}
