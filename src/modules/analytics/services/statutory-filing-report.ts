import { BadRequestException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { StatutorySchemeTypeEnum as Scheme } from '../../hr/payroll/payroll.enums';
import { PayrollMoney as Money } from '../../hr/payroll/services/payroll-money.util';
import {
  paymentMonthSpecialMatches,
  VERIFIED_TRANSFERRED_WAGE_PAYMENTS,
  type PaymentMonthAllocation,
} from '../../hr/payroll/services/payroll-payment-month-review';
import { statutoryPayrollYear } from '../../hr/payroll/services/payroll-period-settings';
import { payrollBusinessDate } from '../../hr/payroll/services/payroll-setup.helpers';
import type { StatutoryLine } from '../../hr/payroll/services/statutory-calculator';
import type { StatutoryReportRunDto } from '../dto/analytics.dto';

export const STATUTORY_FILING_SOURCE_POLICY =
  'LOCKED_PAYROLL_AND_VERIFIED_SALARY_SETTLEMENTS';
export const CONTRIBUTION_FILING_SOURCE_POLICY =
  'LOCKED_PAYROLL_CONTRIBUTION_LIABILITIES';

export function isStatutoryReportId(id: string) {
  return /^[1-9]\d{0,18}$/.test(id) && BigInt(id) <= 9223372036854775807n;
}

const reportSchemes = {
  PAYE: [Scheme.INCOME_TAX],
  PENSION: [Scheme.PENSION],
  PAYE_PENSION: [Scheme.INCOME_TAX, Scheme.PENSION],
  CONTRIBUTIONS: [
    Scheme.HEALTH_INSURANCE,
    Scheme.STUDENT_LOAN,
    Scheme.EMPLOYER_LEVY,
    Scheme.WORKERS_COMPENSATION,
  ],
} as const;

export function statutoryFilingPeriod(
  dto: StatutoryReportRunDto,
  today = payrollBusinessDate(),
) {
  const code = dto.report_code.trim().toUpperCase();
  if (!Object.hasOwn(reportSchemes, code)) {
    throw new BadRequestException(
      'Choose PAYE, PENSION, PAYE_PENSION or CONTRIBUTIONS.',
    );
  }
  const reportCode = code as keyof typeof reportSchemes;
  const year = dto.tax_year ?? Number(today.slice(0, 4));
  const month =
    dto.month ?? (dto.tax_year == null ? Number(today.slice(5, 7)) : undefined);
  const yearRange = statutoryPayrollYear(`${year}-01-01`);
  const custom = dto.date_from != null || dto.date_to != null;
  if (
    custom &&
    (dto.tax_year != null ||
      dto.month != null ||
      !dto.date_from ||
      !dto.date_to)
  ) {
    throw new BadRequestException(
      'Choose a tax year and optional month, or enter both custom dates.',
    );
  }
  const dateFrom =
    dto.date_from ??
    (month == null
      ? yearRange.from
      : `${year}-${String(month).padStart(2, '0')}-01`);
  const dateTo =
    dto.date_to ??
    (month == null
      ? yearRange.to
      : new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10));
  if (dateFrom > dateTo || dateFrom.slice(0, 4) !== dateTo.slice(0, 4)) {
    throw new BadRequestException(
      'Use an ordered date range within one statutory tax year.',
    );
  }
  return {
    reportCode,
    schemes: reportSchemes[reportCode] as readonly Scheme[],
    bookedContributions: reportCode === 'CONTRIBUTIONS',
    dateFrom,
    dateTo,
    today,
    taxYear: statutoryPayrollYear(dateFrom),
  };
}

type FilingPeriod = ReturnType<typeof statutoryFilingPeriod>;
type Payment = { id: number; date: string; amount: string };
type Correction = {
  id: number;
  employee: string;
  employer: string;
  calculation?: {
    adjustments?: unknown[];
    eligible_base: string;
    assessed_base: string;
    basic_pay_delta?: string;
    gross_pay_delta?: string;
    non_cash_benefits_delta?: string;
    pre_tax_deductions_delta?: string;
    separate_assessment?: StatutoryLine['paye_special'];
  };
};

export type FilingSource = {
  run_id: number | null;
  final_settlement_id?: number | null;
  period_id: number;
  scheduled_payment_date: string;
  period_end?: string;
  employee_id: number;
  employee_number: string | null;
  employee_name?: string | null;
  basic_pay?: string | null;
  gross_pay?: string | null;
  non_cash_benefits?: string | null;
  non_statutory_pre_tax?: string | null;
  currency: string;
  payable: string;
  statutory: StatutoryLine[] | null;
  payments: Payment[];
  review_id: number | null;
  allocations: PaymentMonthAllocation[] | null;
  settlement_ids: number[] | null;
  corrections: Record<string, Correction> | null;
};

export async function loadStatutoryFilingSource(
  source: Pick<DataSource, 'query'>,
  companyId: number,
  period: FilingPeriod,
) {
  const rows = await source.query<FilingSource[]>(
    `WITH payments AS MATERIALIZED (
       SELECT entry.id, entry.run_id, entry.target, entry.currency, entry.settlement_date, entry.amount
         FROM payroll_settlement_entries entry
        WHERE NOT $5::boolean AND entry.company_id = $1 AND entry.kind = 'SETTLEMENT' AND entry.target LIKE 'salary:%'
          AND NOT EXISTS (
            SELECT 1 FROM payroll_settlement_entries reversal
             WHERE reversal.company_id = $1 AND reversal.run_id = entry.run_id
               AND reversal.reverses_id = entry.id AND reversal.kind = 'REVERSAL'
          )
       UNION ALL
       SELECT id, run_id, target, currency, settlement_date, amount
       FROM (${VERIFIED_TRANSFERRED_WAGE_PAYMENTS}) transferred WHERE NOT $5::boolean
     ), candidate_runs AS (
       SELECT run.id, run.period_id, run.company_id, run.report_context, run.results, period.payment_date, period.end_date
         FROM payroll_runs run
         JOIN payroll_periods period ON (period.company_id, period.id) = (run.company_id, run.period_id)
        WHERE run.company_id = $1 AND run.status = 'LOCKED'
          AND (CASE WHEN $5::boolean THEN period.end_date BETWEEN $2::date AND $3::date
            ELSE (period.payment_date BETWEEN $2::date AND LEAST($3::date, $4::date)
              OR EXISTS (SELECT 1 FROM payments p WHERE p.run_id = run.id AND p.settlement_date BETWEEN $2::date AND $3::date)) END)
     ), employee_payments AS (
       SELECT p.run_id, p.target, p.currency,
              jsonb_agg(jsonb_build_object('id', p.id, 'date', p.settlement_date::text, 'amount', p.amount::text)
                ORDER BY p.settlement_date, p.id) AS items,
              bool_or(p.settlement_date BETWEEN $2::date AND $3::date) AS in_range
         FROM payments p JOIN candidate_runs run ON run.id = p.run_id
        GROUP BY p.run_id, p.target, p.currency
     )
     SELECT run.id AS run_id, NULL::int AS final_settlement_id, run.period_id, run.payment_date::text AS scheduled_payment_date, run.end_date::text AS period_end,
            result."employeeId" AS employee_id,
            COALESCE(result.report #>> '{identity,number}',
              run.report_context -> 'legacyIdentities' -> (result."employeeId"::text) ->> 'number') AS employee_number,
            COALESCE(result.report #>> '{identity,name}',
              run.report_context -> 'legacyIdentities' -> (result."employeeId"::text) ->> 'name') AS employee_name,
            result."basicSalary" AS basic_pay, result."grossSalary" AS gross_pay,
            (SELECT COALESCE(SUM((earning ->> 'amount')::numeric), 0)::text
               FROM jsonb_array_elements(result.lines) AS earning
              WHERE earning ->> 'category' = 'NON_CASH_BENEFIT') AS non_cash_benefits,
            result.currency, COALESCE(result."wageAdjustment" ->> 'payable', result."netSalary") AS payable,
            result.report -> 'statutory' AS statutory,
            COALESCE(payment.items, '[]'::jsonb) AS payments,
            review.id AS review_id, review.allocations, review.settlement_ids, correction.amounts AS corrections,
            result.report ->> 'nonStatutoryPreTax' AS non_statutory_pre_tax
       FROM candidate_runs run
       CROSS JOIN LATERAL jsonb_to_recordset(run.results) AS result(
         "employeeId" int, currency text, "netSalary" text, "basicSalary" text,
         "grossSalary" text, "wageAdjustment" jsonb, report jsonb, lines jsonb
       )
       LEFT JOIN employee_payments payment ON payment.run_id = run.id
         AND payment.target = 'salary:' || result."employeeId"::text AND payment.currency = result.currency
       LEFT JOIN payroll_payment_month_reviews review ON (review.company_id, review.run_id, review.employee_id)
         = (run.company_id, run.id, result."employeeId") AND review.withdrawn_at IS NULL AND NOT $5::boolean
       LEFT JOIN LATERAL (
         SELECT jsonb_object_agg(scheme_code, jsonb_build_object('id', id, 'employee', employee, 'employer', employer, 'calculation', paye_calculation)) AS amounts
           FROM (
             SELECT DISTINCT ON (scheme_code) id, scheme_code, corrected_employee::text AS employee,
                    corrected_employer::text AS employer, paye_calculation
               FROM payroll_statutory_corrections
              WHERE company_id = run.company_id AND source_run_id = run.id AND employee_id = result."employeeId"
                AND currency = result.currency AND status = 'RECONCILED'
              ORDER BY scheme_code, id DESC
           ) latest
       ) correction ON true
      WHERE $5::boolean OR payment.in_range OR (run.payment_date BETWEEN $2::date AND LEAST($3::date, $4::date)
        AND (payment.items IS NULL OR (payment.items -> 0 ->> 'date')::date <= LEAST($3::date, $4::date)))
       UNION ALL
       SELECT NULL::int, s.id, s.period_id, s.due_date::text, p.end_date::text,
              s.employee_id, s.calculation #>> '{report,identity,number}', s.calculation #>> '{report,identity,name}',
              s.calculation ->> 'basicSalary', s.calculation ->> 'grossSalary',
              (SELECT COALESCE(SUM((earning ->> 'amount')::numeric),0)::text
                 FROM jsonb_array_elements(s.calculation -> 'lines') earning WHERE earning ->> 'category' = 'NON_CASH_BENEFIT'),
              s.currency, s.net_amount::text, s.calculation #> '{report,statutory}',
              COALESCE(payment.items,'[]'::jsonb), review.id, review.allocations, review.payment_ids, NULL::jsonb,
              s.calculation #>> '{report,nonStatutoryPreTax}'
       FROM payroll_exit_settlements s
       JOIN payroll_periods p ON (p.company_id,p.id)=(s.company_id,s.period_id)
       LEFT JOIN payroll_exit_payment_month_reviews review ON (review.company_id,review.settlement_id)=(s.company_id,s.id)
         AND review.withdrawn_at IS NULL
       LEFT JOIN LATERAL (
         SELECT jsonb_agg(jsonb_build_object('id',entry.id,'date',entry.paid_on::text,'amount',entry.amount::text)
           ORDER BY entry.paid_on,entry.id) AS items,
           bool_or(entry.paid_on BETWEEN $2::date AND $3::date) AS in_range
         FROM payroll_exit_settlement_payments entry
         WHERE (entry.company_id,entry.settlement_id)=(s.company_id,s.id) AND entry.kind='PAYMENT'
           AND NOT EXISTS (SELECT 1 FROM payroll_exit_settlement_payments reversal
             WHERE (reversal.company_id,reversal.settlement_id,reversal.reverses_id)=(entry.company_id,entry.settlement_id,entry.id)
               AND reversal.kind='REVERSAL')
       ) payment ON true
       WHERE NOT $5::boolean AND s.company_id=$1 AND s.route <> 'REGULAR' AND s.run_id IS NULL
         AND s.status IN ('APPROVED','IN_PAYMENT','PAID') AND s.approved_at IS NOT NULL
         AND (payment.in_range OR (payment.items IS NULL AND s.due_date BETWEEN $2::date AND LEAST($3::date,$4::date)))
       ORDER BY run_id, final_settlement_id, employee_id`,
    [
      companyId,
      period.dateFrom,
      period.dateTo,
      period.today,
      period.bookedContributions,
    ],
  );
  return rows.map((row) => {
    const filing = { ...row };
    if (period.bookedContributions) {
      delete filing.non_statutory_pre_tax;
      delete filing.final_settlement_id;
    } else {
      delete filing.period_end;
      if (filing.final_settlement_id == null) delete filing.final_settlement_id;
      if (filing.non_statutory_pre_tax == null)
        delete filing.non_statutory_pre_tax;
    }
    return filing;
  });
}

type IssueReason =
  | 'MISSING_STATUTORY_SNAPSHOT'
  | 'MISSING_PAYMENT'
  | 'INCOMPLETE_PAYMENT'
  | 'PAYMENT_MONTH_REVIEW_REQUIRED'
  | 'PAYMENT_MONTH_REVIEW_OUTDATED';

export type FilingLine = {
  run_id: number | null;
  final_settlement_id?: number;
  period_id: number;
  employee_id: number;
  employee_number: string | null;
  employee_name: string | null;
  basic_pay: string | null;
  gross_pay: string | null;
  eligible_pay: string;
  non_cash_benefits: string | null;
  pretax_deductions: string | null;
  currency: string;
  payment_date: string;
  scheme_type: Scheme;
  scheme_code: string;
  scheme_name: string;
  employee_amount: string;
  employer_amount: string;
  contribution_month: string | null;
  contribution_date: string;
  pension_scheme_codes: string[];
  settlement_ids: number[];
  review_id: number | null;
  correction_id: number | null;
};

function groupTotals(lines: FilingLine[], monthly: boolean) {
  const groups = new Map<
    string,
    {
      payment_month: string | null;
      scheme_code: string;
      scheme_name: string;
      scheme_type: Scheme;
      currency: string;
      employee: bigint;
      employer: bigint;
      employees: Set<number>;
    }
  >();
  for (const line of lines) {
    const month = monthly ? line.payment_date.slice(0, 7) : null;
    const key = JSON.stringify([
      month,
      line.scheme_type,
      line.scheme_code,
      line.currency,
    ]);
    let total = groups.get(key);
    if (!total) {
      total = {
        payment_month: month,
        scheme_code: line.scheme_code,
        scheme_name: line.scheme_name,
        scheme_type: line.scheme_type,
        currency: line.currency,
        employee: 0n,
        employer: 0n,
        employees: new Set(),
      };
      groups.set(key, total);
    }
    total.employee += Money.toCents(line.employee_amount);
    total.employer += Money.toCents(line.employer_amount);
    total.employees.add(line.employee_id);
  }
  return [...groups.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([, total]) => {
      const { employee, employer, employees, ...dimensions } = total;
      return {
        ...dimensions,
        employee_count: employees.size,
        employee_amount: Money.fromCents(employee),
        employer_amount: Money.fromCents(employer),
        total_amount: Money.fromCents(employee + employer),
      };
    });
}

export function statutoryFilingSnapshot(
  source: FilingSource[],
  period: FilingPeriod,
) {
  const issues = [] as Array<{
    run_id: number | null;
    final_settlement_id?: number;
    period_id: number;
    employee_id: number;
    employee_number: string | null;
    currency: string;
    scheduled_payment_date: string;
    actual_payment_dates: string[];
    reason: IssueReason;
  }>;
  const lines: FilingLine[] = [];
  for (const row of source) {
    const {
      run_id,
      period_id,
      employee_id,
      employee_number,
      currency,
      scheduled_payment_date,
    } = row;
    const identity = {
      run_id,
      period_id,
      employee_id,
      employee_number,
      currency,
      ...(row.final_settlement_id
        ? { final_settlement_id: row.final_settlement_id }
        : {}),
    };
    const paymentsByMonth = new Map(
      row.payments.map((payment) => [payment.date.slice(0, 7), payment.date]),
    );
    const lastPayment = row.payments.at(-1);
    const issue = (reason: IssueReason) =>
      issues.push({
        ...identity,
        scheduled_payment_date,
        actual_payment_dates: [
          ...new Set(row.payments.map(({ date }) => date)),
        ],
        reason,
      });

    if (!Array.isArray(row.statutory)) {
      issue('MISSING_STATUTORY_SNAPSHOT');
      continue;
    }
    const schemes = row.statutory.filter(
      (line) =>
        period.schemes.includes(line.scheme_type) &&
        line.generates_liability !== false,
    );
    if (
      !schemes.some((line) => {
        const correction = row.corrections?.[line.scheme_code];
        return (
          line.scheme_type === Scheme.INCOME_TAX ||
          Money.toCents(correction?.employee ?? line.employee_amount) !== 0n ||
          Money.toCents(correction?.employer ?? line.employer_amount) !== 0n
        );
      })
    )
      continue;
    if (period.bookedContributions) {
      const date = row.period_end;
      if (!date || date < period.dateFrom || date > period.dateTo) continue;
      for (const line of schemes) {
        const correction = row.corrections?.[line.scheme_code];
        const employee = correction?.employee ?? line.employee_amount;
        const employer = correction?.employer ?? line.employer_amount;
        if (!Money.toCents(employee) && !Money.toCents(employer)) continue;
        lines.push({
          ...identity,
          employee_name: row.employee_name ?? null,
          basic_pay: row.basic_pay ?? null,
          gross_pay: row.gross_pay ?? null,
          eligible_pay: line.pay_cycle?.eligible_base ?? line.base_amount,
          non_cash_benefits: row.non_cash_benefits ?? null,
          pretax_deductions: null,
          payment_date: date,
          scheme_type: line.scheme_type,
          scheme_code: line.scheme_code,
          scheme_name: line.scheme_name,
          employee_amount: employee,
          employer_amount: employer,
          contribution_month: date.slice(0, 7),
          contribution_date: date,
          pension_scheme_codes: [],
          settlement_ids: [],
          review_id: null,
          correction_id: correction?.id ?? null,
        });
      }
      continue;
    }
    if (!lastPayment) {
      issue('MISSING_PAYMENT');
      continue;
    }
    if (
      row.payments.reduce(
        (sum, payment) => sum + Money.toCents(payment.amount),
        0n,
      ) !== Money.toCents(row.payable)
    ) {
      issue('INCOMPLETE_PAYMENT');
      continue;
    }
    const requiresReview =
      paymentsByMonth.size > 1 ||
      ((row.final_settlement_id || row.payments.some(({ id }) => id < 0)) &&
        !paymentsByMonth.has(scheduled_payment_date.slice(0, 7))) ||
      schemes.some(
        (line) =>
          line.pay_cycle &&
          !paymentsByMonth.has(line.pay_cycle.contribution_month),
      );
    if (requiresReview && !row.review_id) {
      issue('PAYMENT_MONTH_REVIEW_REQUIRED');
      continue;
    }
    const allocations: PaymentMonthAllocation[] = row.review_id
      ? (row.allocations ?? [])
      : schemes.map((line) => {
          const correction = row.corrections?.[line.scheme_code];
          const assessed = correction?.calculation?.adjustments?.length
            ? correction.calculation
            : undefined;
          return {
            date: lastPayment.date,
            line: {
              ...line,
              employee_amount: correction?.employee ?? line.employee_amount,
              employer_amount: correction?.employer ?? line.employer_amount,
              ...(assessed && { base_amount: assessed.assessed_base }),
              ...(assessed?.separate_assessment && {
                paye_special: assessed.separate_assessment,
              }),
              ...(assessed &&
                line.pay_cycle && {
                  pay_cycle: {
                    ...line.pay_cycle,
                    eligible_base: assessed.eligible_base,
                  },
                }),
            },
          };
        });
    if (
      row.review_id &&
      (row.settlement_ids?.length !== row.payments.length ||
        row.payments.some(
          (payment) => !row.settlement_ids?.includes(payment.id),
        ) ||
        schemes.some((line) => {
          const parts = allocations.filter(
            (allocation) => allocation.line.scheme_code === line.scheme_code,
          );
          const correction = row.corrections?.[line.scheme_code];
          const assessed = correction?.calculation?.adjustments?.length
            ? correction.calculation
            : undefined;
          const special = assessed?.separate_assessment ?? line.paye_special;
          return (
            !parts.length ||
            Money.add(...parts.map((part) => part.line.employee_amount)) !==
              Money.add(correction?.employee ?? line.employee_amount) ||
            Money.add(...parts.map((part) => part.line.employer_amount)) !==
              Money.add(correction?.employer ?? line.employer_amount) ||
            (assessed &&
              Money.add(
                ...parts.map(
                  (part) =>
                    part.line.pay_cycle?.eligible_base ?? part.line.base_amount,
                ),
              ) !==
                Money.add(
                  line.pay_cycle
                    ? assessed.eligible_base
                    : assessed.assessed_base,
                )) ||
            !paymentMonthSpecialMatches(parts, special) ||
            (assessed &&
              paymentsByMonth.size > 1 &&
              (Money.add(...parts.map((part) => part.basic_pay)) !==
                Money.add(row.basic_pay, assessed.basic_pay_delta) ||
                Money.add(...parts.map((part) => part.gross_pay)) !==
                  Money.add(row.gross_pay, assessed.gross_pay_delta) ||
                Money.add(...parts.map((part) => part.non_cash_benefits)) !==
                  Money.add(
                    row.non_cash_benefits,
                    assessed.non_cash_benefits_delta,
                  ) ||
                Money.add(
                  ...parts.map((part) => part.non_statutory_pre_tax),
                ) !==
                  Money.add(
                    row.non_statutory_pre_tax,
                    assessed.pre_tax_deductions_delta,
                  ))) ||
            (line.scheme_type === Scheme.INCOME_TAX &&
              parts.some((part) => !paymentsByMonth.has(part.date.slice(0, 7))))
          );
        }))
    ) {
      issue('PAYMENT_MONTH_REVIEW_OUTDATED');
      continue;
    }

    for (const {
      date,
      line,
      basic_pay,
      gross_pay,
      non_cash_benefits,
    } of allocations) {
      if (!schemes.some((scheme) => scheme.scheme_code === line.scheme_code))
        continue;
      // Reviewed pension can retain the contribution month of the wages.
      // The filing window still uses verified salary settlement dates.
      const paymentDate =
        paymentsByMonth.get(date.slice(0, 7)) ?? lastPayment.date;
      if (paymentDate < period.dateFrom || paymentDate > period.dateTo)
        continue;
      if (
        line.scheme_type !== Scheme.INCOME_TAX &&
        !Money.toCents(line.employee_amount) &&
        !Money.toCents(line.employer_amount)
      )
        continue;
      const payeCorrection = schemes.find(
        ({ scheme_type }) => scheme_type === Scheme.INCOME_TAX,
      );
      const calculation = payeCorrection
        ? row.corrections?.[payeCorrection.scheme_code]?.calculation
        : undefined;
      const assessed = calculation?.adjustments?.length
        ? calculation
        : undefined;
      lines.push({
        ...identity,
        employee_name: row.employee_name ?? null,
        basic_pay:
          paymentsByMonth.size === 1
            ? row.basic_pay == null
              ? null
              : Money.add(row.basic_pay, assessed?.basic_pay_delta)
            : (basic_pay ?? null),
        gross_pay:
          paymentsByMonth.size === 1
            ? row.gross_pay == null
              ? null
              : Money.add(row.gross_pay, assessed?.gross_pay_delta)
            : (gross_pay ?? null),
        eligible_pay: line.paye_special
          ? Money.add(
              line.pay_cycle?.eligible_base ?? line.base_amount,
              line.paye_special.taxable_base,
            )
          : (line.pay_cycle?.eligible_base ?? line.base_amount),
        non_cash_benefits:
          paymentsByMonth.size === 1 ||
          Money.toCents(row.non_cash_benefits ?? undefined) === 0n
            ? Money.add(
                row.non_cash_benefits,
                assessed?.non_cash_benefits_delta,
              )
            : (non_cash_benefits ?? null),
        pretax_deductions:
          paymentsByMonth.size === 1
            ? Money.add(
                row.non_statutory_pre_tax ?? '0.00',
                assessed?.pre_tax_deductions_delta,
                ...row.statutory
                  .filter((item) => item.deduct_before_paye)
                  .map(
                    (item) =>
                      row.corrections?.[item.scheme_code]?.employee ??
                      item.employee_amount,
                  ),
              )
            : row.statutory.some(
                  (item) =>
                    item.deduct_before_paye &&
                    !allocations.some(
                      (part) => part.line.scheme_code === item.scheme_code,
                    ),
                )
              ? null
              : Money.add(
                  ...allocations
                    .filter(
                      (part) =>
                        part.line.scheme_type === Scheme.INCOME_TAX &&
                        (paymentsByMonth.get(part.date.slice(0, 7)) ??
                          lastPayment.date) === paymentDate,
                    )
                    .map((part) => part.non_statutory_pre_tax ?? '0.00'),
                  ...allocations
                    .filter(
                      (part) =>
                        part.line.deduct_before_paye &&
                        (paymentsByMonth.get(part.date.slice(0, 7)) ??
                          lastPayment.date) === paymentDate,
                    )
                    .map((part) => part.line.employee_amount),
                ),
        payment_date: paymentDate,
        scheme_type: line.scheme_type,
        scheme_code: line.scheme_code,
        scheme_name: line.scheme_name,
        employee_amount: line.employee_amount,
        employer_amount: line.employer_amount,
        contribution_month: line.pay_cycle?.contribution_month ?? null,
        contribution_date: date,
        pension_scheme_codes: row.statutory
          .filter((item) => item.scheme_type === Scheme.PENSION)
          .map((item) => item.scheme_code),
        settlement_ids: row.payments
          .filter(
            (payment) => payment.date.slice(0, 7) === paymentDate.slice(0, 7),
          )
          .map(({ id }) => id),
        review_id: row.review_id,
        correction_id: row.corrections?.[line.scheme_code]?.id ?? null,
      });
    }
  }
  const monetaryLines = lines.filter(
    (line) =>
      Money.toCents(line.employee_amount) !== 0n ||
      Money.toCents(line.employer_amount) !== 0n,
  );
  return {
    totals: groupTotals(monetaryLines, false),
    monthly_totals: groupTotals(monetaryLines, true),
    lines,
    issues,
  };
}
