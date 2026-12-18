import type { EntityManager } from 'typeorm';
import type { EmployeeStatutoryMembership } from '../entities/employee-payroll-enrollment.entities';
import { StatutorySchemeTypeEnum } from '../payroll.enums';
import type { StatutorySchemeInput } from './statutory-calculator';

export function studentLoanMembershipIds(
  memberships: Pick<
    EmployeeStatutoryMembership,
    'id' | 'schemeCode' | 'verifiedAt'
  >[],
  schemes: StatutorySchemeInput[],
) {
  const codes = new Set(
    schemes
      .filter(
        ({ schemeType }) => schemeType === StatutorySchemeTypeEnum.STUDENT_LOAN,
      )
      .map(({ schemeCode }) => schemeCode),
  );
  return memberships
    .filter(({ schemeCode, verifiedAt }) => verifiedAt && codes.has(schemeCode))
    .map(({ id }) => id);
}

export async function loadStudentLoanLimits(
  manager: EntityManager,
  companyId: number,
  employeeId: number,
  membershipIds: number[],
  date: string,
) {
  if (!membershipIds.length) return {};
  const rows = await manager.query<
    {
      scheme_code: string;
      id: number;
      remaining: string;
      installment: string | null;
    }[]
  >(
    `WITH latest AS (
      SELECT DISTINCT ON (member.scheme_code) member.scheme_code, member.effective_from, member.effective_to, statement.*,
        opening_loan.monthly_installment AS installment
      FROM employee_statutory_memberships member
      JOIN payroll_student_loan_statements statement ON statement.membership_id=member.id
      LEFT JOIN ob_posting_effects effect ON effect.company_id=member.company_id AND effect.entity='HESLB'
        AND effect.target_id=member.id AND effect.detail->>'entryId'=statement.id::text
      LEFT JOIN ob_loans opening_loan ON (opening_loan.company_id,opening_loan.batch_id,opening_loan.id)=
        (effect.company_id,effect.batch_id,effect.entity_id)
      WHERE member.company_id=$1 AND member.employee_id=$2 AND member.id=ANY($3::integer[])
        AND statement.balance_as_of <= $4
        AND NOT EXISTS (
          SELECT 1 FROM ob_batches reversal WHERE (reversal.company_id,reversal.reverses_batch_id)=(effect.company_id,effect.batch_id)
            AND reversal.status='LOCKED'
        )
      ORDER BY member.scheme_code, statement.balance_as_of DESC, statement.id DESC
    )
    SELECT latest.scheme_code, latest.id, latest.installment,
      GREATEST(0, latest.outstanding_amount - COALESCE(booked.amount, 0))::text AS remaining
    FROM latest LEFT JOIN LATERAL (
      SELECT SUM(amount) AS amount FROM (
      SELECT COALESCE(correction.corrected_employee, (line.value->>'employee_amount')::numeric) AS amount
      FROM payroll_runs run
      JOIN payroll_periods period ON (period.company_id,period.id)=(run.company_id,run.period_id)
      CROSS JOIN LATERAL jsonb_array_elements(run.results) AS result(value)
      CROSS JOIN LATERAL jsonb_array_elements(result.value #> '{report,statutory}') AS line(value)
      LEFT JOIN LATERAL (
        SELECT corrected_employee FROM payroll_statutory_corrections
        WHERE company_id=run.company_id AND source_run_id=run.id AND employee_id=$2
          AND scheme_code=latest.scheme_code AND currency='TZS' AND status='RECONCILED'
        ORDER BY id DESC LIMIT 1
      ) correction ON true
      WHERE run.company_id=$1 AND run.status='LOCKED'
        AND result.value @> jsonb_build_object('employeeId',$2::integer,'currency','TZS'::text)
        AND line.value->>'scheme_code'=latest.scheme_code AND period.payment_date > latest.balance_as_of
        AND period.end_date >= latest.effective_from AND (latest.effective_to IS NULL OR period.start_date <= latest.effective_to)
      UNION ALL
      SELECT (line.value->>'employee_amount')::numeric
      FROM payroll_exit_settlements settlement
      CROSS JOIN LATERAL jsonb_array_elements(settlement.calculation #> '{report,statutory}') AS line(value)
      WHERE settlement.company_id=$1 AND settlement.employee_id=$2 AND settlement.currency='TZS'
        AND settlement.status='PAID' AND settlement.route <> 'REGULAR' AND settlement.run_id IS NULL
        AND line.value->>'scheme_code'=latest.scheme_code
        AND settlement.exit_date >= latest.effective_from AND (latest.effective_to IS NULL OR settlement.exit_date <= latest.effective_to)
        AND COALESCE((SELECT MAX(payment.paid_on) FROM payroll_exit_settlement_payments payment
          WHERE payment.company_id=settlement.company_id AND payment.settlement_id=settlement.id AND payment.kind='PAYMENT'
            AND NOT EXISTS (SELECT 1 FROM payroll_exit_settlement_payments reversal
              WHERE reversal.company_id=payment.company_id AND reversal.settlement_id=payment.settlement_id
                AND reversal.kind='REVERSAL' AND reversal.reverses_id=payment.id)), settlement.due_date) > latest.balance_as_of
      ) deductions
    ) booked ON true`,
    [companyId, employeeId, membershipIds, date],
  );
  return Object.fromEntries(
    rows.map(({ scheme_code, id, remaining, installment }) => [
      scheme_code,
      { id, remaining, ...(installment != null && { installment }) },
    ]),
  );
}
