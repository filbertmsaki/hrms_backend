import { BadRequestException } from '@nestjs/common';
import Decimal from 'decimal.js';
import type { EntityManager } from 'typeorm';
import { addDaysToDateOnly, buildDateOnlyRange } from '../../shared/hr.utils';
import type { BenefitValuationEvidence } from '../benefit-valuation';

type LoanEntry = {
  account: number;
  term: number;
  date: string;
  principal: string;
  interestPaid: string;
};

export function staffFinanceBenefitRate(evidence: BenefitValuationEvidence) {
  const rate = evidence.statutory_annual_rate;
  if (
    evidence.staff_finance !== '1' ||
    Object.keys(evidence).some(
      (key) => !['staff_finance', 'statutory_annual_rate'].includes(key),
    ) ||
    typeof rate !== 'string' ||
    !/^\d{1,3}(?:\.\d{1,6})?$/.test(rate)
  ) {
    throw new BadRequestException(
      'Enter the verified statutory annual interest rate for the Staff Finance benefit.',
    );
  }
  return new Decimal(rate);
}

function twelveMonthsBefore(date: string) {
  const value = new Date(`${date}T00:00:00.000Z`);
  const targetYear = value.getUTCFullYear() - 1;
  const month = value.getUTCMonth();
  value.setUTCDate(1);
  value.setUTCFullYear(targetYear);
  const lastDay = new Date(Date.UTC(targetYear, month + 1, 0)).getUTCDate();
  value.setUTCDate(Math.min(Number(date.slice(8)), lastDay));
  return value.toISOString().slice(0, 10);
}

export function quantifyStaffFinanceBenefit(
  entries: LoanEntry[],
  from: string,
  to: string,
  monthlyBasic: string,
  annualRate: Decimal,
) {
  const threshold = new Decimal(monthlyBasic).times(3);
  const opening = twelveMonthsBefore(from);
  const balances = new Map<number, { term: number; principal: Decimal }>();
  const periodsAboveThreshold: string[] = [];
  const sums = new Map<number, Decimal>();
  let aggregate = new Decimal(0);
  let index = 0;
  let firstRelevantPeak = 0;
  for (const date of buildDateOnlyRange(opening, to)) {
    const startOfLookback = twelveMonthsBefore(date);
    const apply = (entry: LoanEntry) => {
      const principal = (
        balances.get(entry.account)?.principal ?? new Decimal(0)
      ).plus(entry.principal);
      balances.set(entry.account, { term: entry.term, principal });
      aggregate = aggregate.plus(entry.principal);
    };
    while (index < entries.length && entries[index].date < date)
      apply(entries[index++]);
    let peak = aggregate;
    while (index < entries.length && entries[index].date === date) {
      const entry = entries[index++];
      apply(entry);
      peak = Decimal.max(peak, aggregate);
    }
    if (peak.gt(threshold)) periodsAboveThreshold.push(date);
    if (date < from) continue;
    while (
      firstRelevantPeak < periodsAboveThreshold.length &&
      periodsAboveThreshold[firstRelevantPeak] < startOfLookback
    ) {
      firstRelevantPeak++;
    }
    const exempt = firstRelevantPeak === periodsAboveThreshold.length;
    const year = Number(date.slice(0, 4));
    const daysInYear = (Date.UTC(year + 1, 0) - Date.UTC(year, 0)) / 86400000;
    for (const [id, loan] of balances) {
      if (loan.principal.lte(0) || (exempt && loan.term < 12)) continue;
      sums.set(
        id,
        (sums.get(id) ?? new Decimal(0)).plus(
          loan.principal.times(annualRate).div(100 * daysInYear),
        ),
      );
    }
  }
  const interestPaid = new Map<number, Decimal>();
  for (const entry of entries) {
    if (entry.date < from || entry.date > to) continue;
    interestPaid.set(
      entry.account,
      (interestPaid.get(entry.account) ?? new Decimal(0)).plus(
        entry.interestPaid,
      ),
    );
  }
  return [...sums]
    .reduce(
      (total, [id, interest]) =>
        total.plus(Decimal.max(0, interest.minus(interestPaid.get(id) ?? 0))),
      new Decimal(0),
    )
    .toFixed(2, Decimal.ROUND_HALF_UP);
}

export async function staffFinanceBenefit(
  manager: EntityManager,
  companyId: number,
  employeeId: number,
  from: string,
  to: string,
  monthlyBasic: string,
  evidence: BenefitValuationEvidence,
) {
  const rate = staffFinanceBenefitRate(evidence);
  const entries = await manager.query<LoanEntry[]>(
    `SELECT a.id AS account, a.term_months AS term, e.effective_date::text AS date,
            (CASE e.direction WHEN 'DEBIT' THEN e.principal_amount ELSE -e.principal_amount END)::text AS principal,
            (CASE WHEN e.entry_type IN ('PAYROLL_REPAYMENT','DIRECT_REPAYMENT','ADDITIONAL_REPAYMENT','SETTLEMENT_REPAYMENT')
                THEN e.interest_amount
              WHEN reversed.entry_type IN ('PAYROLL_REPAYMENT','DIRECT_REPAYMENT','ADDITIONAL_REPAYMENT','SETTLEMENT_REPAYMENT')
                THEN -e.interest_amount ELSE 0 END)::text AS "interestPaid"
       FROM employee_finance_accounts a
       JOIN employee_finance_ledger_entries e ON e.company_id=a.company_id AND e.account_id=a.id
       LEFT JOIN employee_finance_ledger_entries reversed ON reversed.company_id=e.company_id AND reversed.id=e.reverses_entry_id
       WHERE a.company_id=$1 AND a.employee_id=$2 AND e.effective_date <= $3
       ORDER BY e.effective_date,e.id`,
    [companyId, employeeId, to],
  );
  return quantifyStaffFinanceBenefit(entries, from, to, monthlyBasic, rate);
}

export function loanBenefitMonthEnd(date: string) {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const next = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
  return addDaysToDateOnly(next, -1);
}
