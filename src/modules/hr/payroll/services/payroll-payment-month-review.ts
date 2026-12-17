import { ConflictException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type { PayrollPaymentMonthAllocationDto } from '../dto/payroll-run.dto';
import {
  StatutoryCalculationBaseEnum,
  StatutorySchemeTypeEnum,
} from '../payroll.enums';
import { PayrollMoney as Money } from './payroll-money.util';
import type { StatutoryLine } from './statutory-calculator';

export type PaymentMonthAllocation = {
  date: string;
  line: StatutoryLine;
  basic_pay?: string;
  gross_pay?: string;
  non_statutory_pre_tax?: string;
  non_cash_benefits?: string;
};

export type PaymentMonthReview = {
  id: number;
  employee_id: number;
  allocations: PaymentMonthAllocation[];
  evidence_reference: string;
  later_payroll_reference: string | null;
  settlement_ids: number[];
};

type StatutoryAmounts = { employee: string; employer: string };

type AssessedAmounts = {
  adjustments?: unknown[];
  eligible_base: string;
  assessed_base: string;
  basic_pay_delta?: string;
  gross_pay_delta?: string;
  non_cash_benefits_delta?: string;
  pre_tax_deductions_delta?: string;
  separate_assessment?: StatutoryLine['paye_special'];
};

export type PaymentMonthCorrectionAmounts = StatutoryAmounts & {
  calculation?: AssessedAmounts | null;
};

type PaymentMonthEarnings = {
  basic_pay?: string | null;
  gross_pay?: string | null;
  non_cash_benefits?: string | null;
  non_statutory_pre_tax?: string | null;
};

// A transferred wage remains part of its original locked run. Preserve each
// verified exit payment date so Finance can allocate withholding if it spans
// months. Show the transferred principal once, once all exit cash is verified.
export const VERIFIED_TRANSFERRED_WAGE_PAYMENTS = `
  SELECT -entry.id AS id, (s.inputs #>> '{decision,prior_payroll,run_id}')::int AS run_id,
    ('salary:' || s.employee_id::text) AS target, s.currency, entry.paid_on AS settlement_date,
    CASE WHEN row_number() OVER (PARTITION BY s.id ORDER BY entry.paid_on DESC, entry.id DESC)=1
      THEN (s.inputs #>> '{decision,prior_payroll,transferred}')::numeric ELSE 0 END AS amount,
    entry.recorded_by, entry.reference, entry.evidence
  FROM payroll_exit_settlements s
  JOIN LATERAL (
    SELECT payment.*, sum(payment.amount) OVER () AS verified_total
    FROM payroll_exit_settlement_payments payment
    WHERE (payment.company_id,payment.settlement_id)=(s.company_id,s.id) AND payment.kind='PAYMENT'
      AND NOT EXISTS (SELECT 1 FROM payroll_exit_settlement_payments reversal
        WHERE (reversal.company_id,reversal.settlement_id,reversal.reverses_id)=(payment.company_id,payment.settlement_id,payment.id)
          AND reversal.kind='REVERSAL')
  ) entry ON entry.verified_total=s.net_amount
  WHERE s.company_id=$1 AND s.status='PAID' AND s.approved_at IS NOT NULL
    AND s.route <> 'REGULAR' AND s.run_id IS NULL
    AND (s.inputs #>> '{decision,prior_payroll,transferred}')::numeric > 0
`;

export function validatePaymentMonthEarnings(
  lines: StatutoryLine[],
  allocations: PayrollPaymentMonthAllocationDto[],
  earnings: {
    basicSalary: string;
    grossSalary: string;
    nonCashBenefits?: string;
    lines?: { category: string; amount: string }[];
    report?: { nonStatutoryPreTax?: string };
  },
) {
  const taxCodes = new Set(
    lines
      .filter((line) => line.scheme_type === StatutorySchemeTypeEnum.INCOME_TAX)
      .map((line) => line.scheme_code),
  );
  for (const allocation of allocations) {
    if (
      (allocation.basic_pay != null ||
        allocation.gross_pay != null ||
        allocation.non_statutory_pre_tax != null ||
        allocation.non_cash_benefits != null) &&
      !taxCodes.has(allocation.scheme_code)
    ) {
      throw new ConflictException(
        'Enter allocated earnings on PAYE rows only.',
      );
    }
  }
  for (const code of taxCodes) {
    const parts = allocations.filter(
      (allocation) => allocation.scheme_code === code,
    );
    const pretax = earnings.report?.nonStatutoryPreTax ?? '0.00';
    const nonCash =
      earnings.nonCashBenefits ??
      Money.add(
        ...(earnings.lines ?? [])
          .filter(({ category }) => category === 'NON_CASH_BENEFIT')
          .map(({ amount }) => amount),
      );
    if (
      (parts.length > 1 && Money.toCents(nonCash) !== 0n) ||
      parts.some((part) => part.non_cash_benefits != null)
    ) {
      if (
        parts.some((part) => part.non_cash_benefits == null) ||
        Money.add(...parts.map((part) => part.non_cash_benefits)) !== nonCash
      )
        throw new ConflictException(
          'Allocate the full locked non-cash benefits across the PAYE payment months.',
        );
    }
    if (
      (Money.toCents(pretax) !== 0n ||
        parts.some((part) => part.non_statutory_pre_tax != null)) &&
      (parts.some(
        (part) =>
          part.non_statutory_pre_tax == null ||
          part.gross_pay == null ||
          Money.toCents(part.non_statutory_pre_tax) >
            Money.toCents(part.gross_pay),
      ) ||
        Money.add(...parts.map((part) => part.non_statutory_pre_tax)) !==
          Money.add(pretax))
    )
      throw new ConflictException(
        'Allocate the full locked pre-tax non-statutory deduction across the PAYE payment months.',
      );
    if (!parts.some((part) => part.basic_pay != null || part.gross_pay != null))
      continue;
    if (
      parts.some(
        (part) =>
          part.basic_pay == null ||
          part.gross_pay == null ||
          Money.toCents(part.basic_pay) > Money.toCents(part.gross_pay),
      ) ||
      Money.add(...parts.map((part) => part.basic_pay)) !==
        Money.add(earnings.basicSalary) ||
      Money.add(...parts.map((part) => part.gross_pay)) !==
        Money.add(earnings.grossSalary)
    ) {
      throw new ConflictException(
        'PAYE basic and gross pay allocations must match the locked basic and gross pay totals.',
      );
    }
  }
}

export function paymentMonthReviewLines(lines: StatutoryLine[]) {
  const payCycle = lines.filter((line) => line.pay_cycle);
  return payCycle.length
    ? payCycle
    : lines.filter(
        (line) =>
          line.generates_liability &&
          (line.scheme_type === StatutorySchemeTypeEnum.INCOME_TAX ||
            line.scheme_type === StatutorySchemeTypeEnum.PENSION),
      );
}

export function validatePaymentMonthAllocations(
  lines: StatutoryLine[],
  allocations: PayrollPaymentMonthAllocationDto[],
  dates: ReadonlyMap<string, string>,
  amounts: ReadonlyMap<string, StatutoryAmounts>,
  actualMonths: readonly string[],
) {
  const seen = new Set<string>();
  const originals = new Map(lines.map((line) => [line.scheme_code, line]));
  for (const allocation of allocations) {
    const key = `${allocation.scheme_code}:${allocation.month}`;
    const original = originals.get(allocation.scheme_code);
    if (!original || !dates.has(allocation.month) || seen.has(key))
      throw new ConflictException(
        'Choose each statutory scheme and payment month once, using the recorded payment dates.',
      );
    if (
      original.calculation_base !==
        StatutoryCalculationBaseEnum.TAXABLE_INCOME &&
      Money.toCents(allocation.eligible_base) < 0n
    )
      throw new ConflictException(
        'Only a taxable-income base may be negative.',
      );
    if (
      (original.scheme_type === StatutorySchemeTypeEnum.INCOME_TAX ||
        !original.pay_cycle) &&
      !actualMonths.includes(allocation.month)
    )
      throw new ConflictException(
        'Allocate PAYE and monthly pension only to months with a verified salary payment.',
      );
    seen.add(key);
  }
  const pretaxAdjustment = lines.some(
    (line) => line.deduct_before_paye && amounts.has(line.scheme_code),
  );
  for (const original of lines) {
    const scheme = allocations.filter(
      ({ scheme_code }) => scheme_code === original.scheme_code,
    );
    const corrected = amounts.get(original.scheme_code);
    if (
      !scheme.length ||
      Money.add(...scheme.map(({ employee_amount }) => employee_amount)) !==
        Money.add(corrected?.employee ?? original.employee_amount) ||
      Money.add(...scheme.map(({ employer_amount }) => employer_amount)) !==
        Money.add(corrected?.employer ?? original.employer_amount)
    )
      throw new ConflictException(
        `${original.scheme_code} allocations must match the booked employee and employer totals or a reconciled statutory correction.`,
      );
    if (
      !corrected &&
      !(
        pretaxAdjustment &&
        original.calculation_base ===
          StatutoryCalculationBaseEnum.TAXABLE_INCOME
      ) &&
      Money.add(...scheme.map(({ eligible_base }) => eligible_base)) !==
        Money.add(original.pay_cycle?.eligible_base ?? original.base_amount)
    )
      throw new ConflictException(
        `${original.scheme_code} allocations must match the booked eligible base. Reconcile a statutory correction before changing the total base.`,
      );
    const separate = original.paye_special;
    const hasSeparateAllocation = scheme.some(
      (part) =>
        part.separate_paye_withheld != null ||
        part.separate_taxable_base != null,
    );
    if (!separate && hasSeparateAllocation)
      throw new ConflictException(
        `${original.scheme_code} has no separately assessed PAYE to allocate.`,
      );
    if (separate) {
      const specialParts = scheme.map((part) =>
        paymentMonthSpecial(original, part, scheme.length === 1),
      );
      if (
        specialParts.some(
          (part, index) =>
            !part ||
            Money.toCents(part.withholding) >
              Money.toCents(scheme[index].employee_amount),
        ) ||
        Money.add(...specialParts.map((part) => part?.withholding)) !==
          Money.add(separate.withholding) ||
        Money.add(...specialParts.map((part) => part?.taxable_base)) !==
          Money.add(separate.taxable_base)
      )
        throw new ConflictException(
          'Allocate the full separately assessed taxable base and withholding across the PAYE payment months.',
        );
    }
  }
}

export function paymentMonthSpecial(
  original: StatutoryLine,
  part: PayrollPaymentMonthAllocationDto,
  onlyAllocation: boolean,
): StatutoryLine['paye_special'] {
  if (part.separate_paye_withheld != null && part.separate_taxable_base != null)
    return {
      taxable_base: Money.add(part.separate_taxable_base),
      withholding: Money.add(part.separate_paye_withheld),
    };
  if (
    onlyAllocation &&
    part.separate_paye_withheld == null &&
    part.separate_taxable_base == null
  )
    return original.paye_special;
  return undefined;
}

export function paymentMonthSpecialMatches(
  parts: PaymentMonthAllocation[],
  expected: StatutoryLine['paye_special'],
) {
  return (
    Money.add(...parts.map(({ line }) => line.paye_special?.withholding)) ===
      Money.add(expected?.withholding) &&
    Money.add(...parts.map(({ line }) => line.paye_special?.taxable_base)) ===
      Money.add(expected?.taxable_base)
  );
}

export function paymentMonthReviewMatches(
  original: StatutoryLine,
  allocations: readonly PaymentMonthAllocation[],
  correction: PaymentMonthCorrectionAmounts | undefined,
  paidMonths: ReadonlySet<string>,
  earnings: PaymentMonthEarnings,
) {
  const parts = allocations.filter(
    ({ line }) => line.scheme_code === original.scheme_code,
  );
  const assessed = correction?.calculation?.adjustments?.length
    ? correction.calculation
    : undefined;
  if (
    !parts.length ||
    Money.add(...parts.map(({ line }) => line.employee_amount)) !==
      Money.add(correction?.employee ?? original.employee_amount) ||
    Money.add(...parts.map(({ line }) => line.employer_amount)) !==
      Money.add(correction?.employer ?? original.employer_amount) ||
    !paymentMonthSpecialMatches(
      parts,
      assessed?.separate_assessment ?? original.paye_special,
    ) ||
    (original.scheme_type === StatutorySchemeTypeEnum.INCOME_TAX &&
      parts.some(({ date }) => !paidMonths.has(date.slice(0, 7))))
  )
    return false;
  if (!assessed) return true;

  const eligibleBase = Money.add(
    ...parts.map(
      ({ line }) => line.pay_cycle?.eligible_base ?? line.base_amount,
    ),
  );
  if (
    eligibleBase !==
    Money.add(
      original.pay_cycle ? assessed.eligible_base : assessed.assessed_base,
    )
  )
    return false;
  return (
    paidMonths.size <= 1 ||
    (Money.add(...parts.map(({ basic_pay }) => basic_pay)) ===
      Money.add(earnings.basic_pay, assessed.basic_pay_delta) &&
      Money.add(...parts.map(({ gross_pay }) => gross_pay)) ===
        Money.add(earnings.gross_pay, assessed.gross_pay_delta) &&
      Money.add(...parts.map(({ non_cash_benefits }) => non_cash_benefits)) ===
        Money.add(
          earnings.non_cash_benefits,
          assessed.non_cash_benefits_delta,
        ) &&
      Money.add(
        ...parts.map(({ non_statutory_pre_tax }) => non_statutory_pre_tax),
      ) ===
        Money.add(
          earnings.non_statutory_pre_tax,
          assessed.pre_tax_deductions_delta,
        ))
  );
}

/** Prevents a review change from silently invalidating later locked withholding. */
export async function assertPaymentMonthReviewWindow(
  manager: EntityManager,
  companyId: number,
  runId: number,
  employeeId: number,
  wageStart: string,
  dates: ReadonlyMap<string, string>,
  reconciledLaterPayrollReference?: string,
) {
  const [later] = await manager.query<{ id: number }[]>(
    `
    SELECT run.id
    FROM payroll_runs run
    JOIN payroll_periods period ON (period.company_id, period.id) = (run.company_id, run.period_id)
    JOIN jsonb_to_recordset($4::jsonb) AS review(month_start date, payment_date date)
      ON period.payment_date >= review.month_start AND period.payment_date < review.month_start + INTERVAL '1 month'
    WHERE run.company_id = $1 AND run.id <> $2 AND run.status = 'LOCKED'
      AND run.results @> jsonb_build_array(jsonb_build_object('employeeId', $3::integer))
      AND (period.payment_date > review.payment_date OR (period.payment_date = review.payment_date AND period.start_date > $5::date))
    LIMIT 1
  `,
    [
      companyId,
      runId,
      employeeId,
      JSON.stringify(
        [...dates].map(([month, date]) => ({
          month_start: `${month}-01`,
          payment_date: date,
        })),
      ),
      wageStart,
    ],
  );
  if (later && !reconciledLaterPayrollReference)
    throw new ConflictException(
      'Later payroll is already locked in an affected month. For approval, reconcile those runs and provide the later payroll reconciliation reference. An approved review can only be withdrawn before later payroll is locked.',
    );
}
