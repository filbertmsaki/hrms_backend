import { createHash } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import type { PayrollPeriod } from '../entities/payroll-calendar.entities';
import type { PayrollRunResult } from '../entities/payroll-run.entity';
import { PayrollMoney } from './payroll-money.util';

export const settlementRoutes = [
  'REGULAR',
  'OFF_CYCLE',
  'INDEPENDENT',
] as const;
export type FinalSettlementRoute = (typeof settlementRoutes)[number];
export const finalEarnings = [
  'LEAVE',
  'NOTICE',
  'SEVERANCE',
  'ARREARS',
  'ALLOWANCE',
  'COMMISSION',
  'BONUS',
  'GRATUITY',
  'EMPLOYER_BENEFIT',
  'TRANSPORT',
  'OTHER',
] as const;

export type FinalEarning = (typeof finalEarnings)[number];
export type FinalSettlementSupplement = {
  componentCode: string;
  amount: string;
  financeAccountId?: number;
};
export type FinalSettlementPreviewInput = {
  employeeId: number;
  exitDate: string;
  lines: FinalSettlementSupplement[];
  priorResult?: PayrollRunResult;
  priorCashPaid?: string;
  includeScheduledArrears?: boolean;
  arrearsPaymentDate?: string;
};

export type PriorPayrollCorrection = {
  run_id: number;
  reference: string;
  net: string;
  cash_paid: string;
  held_wages?: string;
  transferred: string;
  payment_entry_ids: number[];
  posted_account_ids: number[];
  collected_deduction_ids: number[];
};

export function sumSettlementInputs(lines: FinalSettlementSupplement[]) {
  const totals = new Map<string, bigint>();
  for (const { componentCode, amount } of lines) {
    totals.set(
      componentCode,
      (totals.get(componentCode) ?? 0n) + PayrollMoney.toCents(amount),
    );
  }
  return [...totals]
    .map(([componentCode, amount]) => ({
      componentCode,
      amount: PayrollMoney.fromCents(amount),
    }))
    .sort((a, b) => a.componentCode.localeCompare(b.componentCode));
}
export type FinalSettlementSourceLine = FinalSettlementSupplement & {
  kind: FinalEarning | 'LOAN' | 'ADVANCE' | 'NOTICE_RECOVERY';
  reference: string;
  title: string;
  itemId?: number;
  leave?: {
    balanceId: number;
    leaveTypeId: number;
    cycle: string;
    days: number;
  };
  recoveryId?: number;
};

export type SettlementInputs = {
  lines: FinalSettlementSourceLine[];
  decision: Record<string, unknown> & {
    prior_payroll?: PriorPayrollCorrection | null;
  };
  resolvedItemIds: number[];
};

export type FinalSettlement = {
  id: number;
  company_id: number;
  case_id: number;
  employee_id: number;
  policy_id: number;
  period_id: number;
  revision: number;
  reference: string;
  route: FinalSettlementRoute;
  status:
    | 'DRAFT'
    | 'SUBMITTED'
    | 'REJECTED'
    | 'APPROVED'
    | 'IN_PAYMENT'
    | 'PAID'
    | 'VOID';
  exit_date: string;
  due_date: string;
  currency: string;
  net_amount: string;
  inputs: SettlementInputs;
  calculation: PayrollRunResult;
  fingerprint: string;
  prepared_by: number;
  approved_by: number | null;
  run_id: number | null;
  version: number;
};

export function financialFingerprint(result: PayrollRunResult) {
  return createHash('sha256')
    .update(
      JSON.stringify({
        employeeId: result.employeeId,
        enrollmentId: result.enrollmentId,
        versionIds: result.compensationVersionIds,
        currency: result.currency,
        basic: result.basicSalary,
        gross: result.grossSalary,
        net: result.netSalary,
        deductions: result.totalDeductions,
        employer: result.employerContributions,
        period: [result.proration?.payableFrom, result.proration?.payableTo],
        lines: result.lines.map((line) => [
          line.code,
          line.label,
          line.category,
          line.amount,
        ]),
        journal: result.journal.map((line) => [
          line.componentCode,
          line.debitAccountId,
          line.creditAccountId,
          line.amount,
        ]),
        finance: result.recoveries.map((line) => [line.accountId, line.amount]),
        ...(result.arrears?.length && {
          arrears: result.arrears.map(({ arrearsId, policyId, amount }) => [
            arrearsId,
            policyId,
            amount,
          ]),
        }),
        office:
          result.employeeDeductions?.map((line) => [
            line.deductionId,
            line.componentCode,
            line.amount,
          ]) ?? [],
        statutory:
          result.report?.statutory.map((line) => [
            line.scheme_code,
            line.version_id,
            line.base_amount,
            line.employee_amount,
            line.employer_amount,
          ]) ?? [],
      }),
    )
    .digest('hex');
}

export async function settlementPayrollSources(
  manager: EntityManager,
  period: PayrollPeriod,
) {
  return manager.query<FinalSettlement[]>(
    `SELECT s.*, s.exit_date::text, s.due_date::text
       FROM payroll_exit_settlements s
       JOIN payroll_periods wage ON wage.company_id = s.company_id AND wage.id = s.period_id
      WHERE s.company_id = $1 AND s.status IN ('APPROVED', 'IN_PAYMENT', 'PAID')
        AND (s.period_id = $2 OR
          (s.route <> 'REGULAR' AND wage.start_date <= $4 AND wage.end_date >= $3))`,
    [period.companyId, period.id, period.startDate, period.endDate],
  );
}
