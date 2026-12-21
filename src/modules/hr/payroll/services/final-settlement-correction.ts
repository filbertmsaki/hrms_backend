import { ConflictException } from '@nestjs/common';
import { EntityManager, In } from 'typeorm';
import { EmployeeFinanceRepayment } from '../../employee-finance/entities/employee-finance-account.entities';
import { EmployeeFinanceRepaymentStatusEnum } from '../../employee-finance/employee-finance.enums';
import type {
  PayrollRun,
  PayrollRunResult,
} from '../entities/payroll-run.entity';
import type { PublishedPayslip } from '../entities/published-payslip.entity';
import type { PriorPayrollCorrection } from './final-settlement-source';
import { PayrollMoney as Money } from './payroll-money.util';
import { wagesPayable } from './payroll-wage-adjustments.service';

type AmountLine = { amount: string };

function difference(earned: string, paid: string | undefined) {
  return Money.fromCents(Money.toCents(earned) - Money.toCents(paid));
}

function differenceLines<T extends AmountLine>(
  current: T[],
  prior: T[],
  identity: (line: T) => string,
) {
  const balances = new Map<string, T>();
  for (const line of current) {
    const key = identity(line);
    balances.set(key, {
      ...line,
      amount: Money.add(balances.get(key)?.amount, line.amount),
    });
  }
  for (const line of prior) {
    const key = identity(line);
    const existing = balances.get(key);
    balances.set(key, {
      ...(existing ?? line),
      amount: difference(existing?.amount ?? '0.00', line.amount),
    });
  }
  return [...balances.values()].filter(
    (line) => Money.toCents(line.amount) !== 0n,
  );
}

export async function capturePriorPayroll(
  manager: EntityManager,
  run: PayrollRun,
  prior: PayrollRunResult,
  payslip: PublishedPayslip,
): Promise<PriorPayrollCorrection> {
  const [entries, office, repayments] = await Promise.all([
    manager.query<{ id: number; amount: string }[]>(
      `SELECT id, amount::text FROM payroll_settlement_entries
        WHERE company_id = $1 AND run_id = $2 AND target = $3 AND currency = $4 AND kind <> 'FAILED' ORDER BY id`,
      [run.companyId, run.id, `salary:${prior.employeeId}`, prior.currency],
    ),
    manager.query<
      { deduction_id: number; amount: string; collected: boolean }[]
    >(
      `SELECT a.deduction_id, a.amount::text, a.collected FROM payroll_deduction_allocations a
        JOIN payroll_employee_deductions d ON d.company_id = a.company_id AND d.id = a.deduction_id
       WHERE a.company_id = $1 AND a.run_id = $2 AND d.employee_id = $3 ORDER BY a.deduction_id`,
      [run.companyId, run.id, prior.employeeId],
    ),
    manager.getRepository(EmployeeFinanceRepayment).findBy({
      companyId: run.companyId,
      paymentReference: In(
        prior.recoveries.map((line) => `PAYROLL-${run.id}-${line.accountId}`),
      ),
    }),
  ]);
  const due = Money.toCents(wagesPayable(prior));
  const held = Money.toCents(prior.wageAdjustment?.hold?.amount);
  const releases = (prior.wageAdjustment?.releases ?? []).reduce(
    (total, release) => total + Money.toCents(release.amount),
    0n,
  );
  // Older locked runs could be marked paid by the payslip payment route.
  const paid =
    entries.length || payslip.paymentStatus !== 'PAID'
      ? entries.reduce((sum, entry) => sum + Money.toCents(entry.amount), 0n)
      : !prior.wageAdjustment && payslip.paymentDate && payslip.paymentReference
        ? due
        : 0n;
  if (
    paid < 0n ||
    paid > due ||
    (payslip.paymentStatus === 'PAID' && due !== paid)
  ) {
    throw new ConflictException(
      'Reconcile the original payroll payment evidence before preparing the correction.',
    );
  }
  if (releases && paid !== due) {
    throw new ConflictException(
      'Reconcile the earlier-period wage releases on the original payroll before transferring its unsettled current wages.',
    );
  }
  const expectedOffice = prior.employeeDeductions ?? [];
  if (
    office.length !== expectedOffice.length ||
    expectedOffice.some(
      (line) =>
        !office.some(
          (row) =>
            row.deduction_id === line.deductionId &&
            Money.toCents(row.amount) === Money.toCents(line.amount),
        ),
    )
  ) {
    throw new ConflictException(
      'The original office deductions do not match their payroll allocations.',
    );
  }
  const posted = prior.recoveries.flatMap((line) => {
    const repayment = repayments.find(
      (item) => item.paymentReference === `PAYROLL-${run.id}-${line.accountId}`,
    );
    if (!repayment) return [];
    if (
      repayment.status !== EmployeeFinanceRepaymentStatusEnum.POSTED ||
      repayment.repaymentType !== 'PAYROLL_REPAYMENT' ||
      repayment.accountId !== line.accountId ||
      Money.toCents(repayment.amount) !== Money.toCents(line.amount)
    ) {
      throw new ConflictException(
        'Reconcile the original Staff Finance recovery before preparing the correction.',
      );
    }
    return [line.accountId];
  });
  if (
    paid === due &&
    (posted.length !== prior.recoveries.length ||
      office.some((item) => !item.collected))
  ) {
    throw new ConflictException(
      'Reconcile the original paid payroll deductions before preparing the correction.',
    );
  }
  return {
    run_id: run.id,
    reference: payslip.reference,
    net: prior.netSalary,
    cash_paid: Money.fromCents(paid - releases),
    ...(held ? { held_wages: Money.fromCents(held) } : {}),
    transferred: Money.fromCents(due - paid),
    payment_entry_ids: entries.map(({ id }) => id),
    posted_account_ids: posted.sort((a, b) => a - b),
    collected_deduction_ids: office
      .filter(({ collected }) => collected)
      .map(({ deduction_id }) => deduction_id),
  };
}

/** The journal is the change to the locked wage calculation. Cash is the change plus the original unpaid balance. */
export function subtractSettledPayroll(
  current: PayrollRunResult,
  prior: PayrollRunResult,
  cashPaid: string,
): PayrollRunResult {
  if (
    current.currency !== prior.currency ||
    current.employeeId !== prior.employeeId ||
    !current.report ||
    !prior.report ||
    prior.finalSettlementId
  ) {
    throw new ConflictException(
      'The original wages need a Finance correction for their existing recoveries, currency, or payroll history.',
    );
  }
  const netSalary = difference(current.netSalary, cashPaid);
  if (Money.toCents(netSalary) < 0n) {
    throw new ConflictException(
      'The original pay exceeds the revised final dues. Review an authorized overpayment recovery in payroll.',
    );
  }

  const statutory = new Map(
    current.report.statutory.map((line) => [line.scheme_code, line]),
  );
  for (const line of prior.report.statutory) {
    const after = statutory.get(line.scheme_code);
    if (after && after.version_id !== line.version_id) {
      throw new ConflictException(
        'The statutory version changed since the original payroll. Review a same-period statutory correction.',
      );
    }
    const payCycle = after?.pay_cycle ?? line.pay_cycle;
    const payeSpecial =
      after?.paye_special || line.paye_special
        ? {
            taxable_base: difference(
              after?.paye_special?.taxable_base ?? '0.00',
              line.paye_special?.taxable_base,
            ),
            withholding: difference(
              after?.paye_special?.withholding ?? '0.00',
              line.paye_special?.withholding,
            ),
          }
        : undefined;
    if (
      Money.toCents(payeSpecial?.taxable_base) < 0n ||
      Money.toCents(payeSpecial?.withholding) < 0n
    )
      throw new ConflictException(
        'Reconcile the reduction in previously filed separate-rate PAYE through a statutory correction before settling the final wages.',
      );
    statutory.set(line.scheme_code, {
      ...(after ?? line),
      base_amount: difference(after?.base_amount ?? '0.00', line.base_amount),
      employee_amount: difference(
        after?.employee_amount ?? '0.00',
        line.employee_amount,
      ),
      employer_amount: difference(
        after?.employer_amount ?? '0.00',
        line.employer_amount,
      ),
      paye_special: payeSpecial,
      ...(payCycle && {
        pay_cycle: {
          ...payCycle,
          eligible_base: difference(
            after?.pay_cycle?.eligible_base ?? '0.00',
            line.pay_cycle?.eligible_base,
          ),
        },
      }),
    });
  }
  return {
    ...current,
    // The correction books the delta to the exit assignment. The cumulative allocation includes prior payroll.
    organizationalAllocations: undefined,
    netSalary,
    basicSalary: difference(current.basicSalary, prior.basicSalary),
    grossSalary: difference(current.grossSalary, prior.grossSalary),
    totalDeductions: difference(current.totalDeductions, prior.totalDeductions),
    employerContributions: difference(
      current.employerContributions,
      prior.employerContributions,
    ),
    lines: differenceLines(
      current.lines,
      prior.lines,
      (item) => `${item.category}:${item.code}`,
    ),
    journal: differenceLines(
      current.journal,
      prior.journal,
      (item) =>
        `${item.componentCode}:${item.debitAccountId}:${item.creditAccountId}`,
    ),
    report: {
      ...current.report,
      taxableIncome: difference(
        current.report.taxableIncome,
        prior.report.taxableIncome,
      ),
      ...(current.report.nonStatutoryPreTax || prior.report.nonStatutoryPreTax
        ? {
            nonStatutoryPreTax: difference(
              current.report.nonStatutoryPreTax ?? '0.00',
              prior.report.nonStatutoryPreTax ?? '0.00',
            ),
          }
        : {}),
      statutory: [...statutory.values()].filter(
        (line) =>
          Money.toCents(line.base_amount) !== 0n ||
          Money.toCents(line.employee_amount) !== 0n ||
          Money.toCents(line.employer_amount) !== 0n,
      ),
    },
  };
}
