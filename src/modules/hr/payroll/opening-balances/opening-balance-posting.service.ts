import { createHash } from 'node:crypto';
import { ConflictException, Injectable } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import {
  EmployeeFinanceAccount,
  EmployeeFinanceInstallment,
} from '../../employee-finance/entities/employee-finance-account.entities';
import { EmployeeFinanceApplication } from '../../employee-finance/entities/employee-finance-application.entities';
import { EmployeeFinanceProduct } from '../../employee-finance/entities/employee-finance-product.entities';
import {
  EmployeeFinanceAccountStatusEnum as AccountStatus,
  EmployeeFinanceApplicationStatusEnum as ApplicationStatus,
  EmployeeFinanceLedgerEntryTypeEnum as LedgerType,
  EmployeeFinanceProductTypeEnum as ProductType,
} from '../../employee-finance/employee-finance.enums';
import { EmployeeFinanceLedgerService } from '../../employee-finance/services/employee-finance-core.services';
import { Employee } from '../../employees/entities/employee.entity';
import { LeaveBalance } from '../../leave/entities/leave-balance.entity';
import { LeaveBalanceAdjustmentModeEnum as LeaveMode } from '../../leave/enums/leave-balance-adjustment-mode.enum';
import { LeaveBalanceTransactionTypeEnum as LeaveTransaction } from '../../leave/enums/leave-balance-transaction-type.enum';
import { LeaveBalanceLedgerService } from '../../leave/services/leave-balance-ledger.service';
import { LeaveBalanceService } from '../../leave/services/leave-balance.service';
import { calculateAvailableLeaveDays } from '../../leave/utils/leave-balance-rules.util';
import { PayrollMoney as Money } from '../services/payroll-money.util';
import type { Batch } from './opening-balance.service';

type Loan = {
  id: number;
  employee_id: number;
  loan_type: string;
  reference_no: string;
  lender: string | null;
  original_principal: string | null;
  start_date: string | null;
  outstanding_balance: string;
  monthly_installment: string;
  continue_deducting: boolean;
};
type Leave = {
  id: number;
  employee_id: number;
  leave_type_id: number;
  balance: string;
};
type Effect = {
  entity: 'LOAN' | 'HESLB' | 'LEAVE';
  entity_id: number;
  target_id: number;
  detail: {
    delta?: string;
    entryId?: number;
    installment?: string;
    status?: AccountStatus;
    newlyCreated?: boolean;
    reference?: string;
    previous?: string;
    continued?: boolean;
  };
};

export function installmentPlan(
  balance: string,
  monthly: string,
  firstDate: string,
) {
  const total = Money.toCents(balance);
  const installment = Money.toCents(monthly);
  if (total <= 0n || installment <= 0n) return [];
  const term = (total + installment - 1n) / installment;
  if (term > 600n)
    throw new ConflictException(
      'The installment would create more than 600 monthly entries. Review the repayment terms.',
    );
  const start = new Date(firstDate + 'T00:00:00Z');
  return Array.from({ length: Number(term) }, (_, index) => {
    const month = start.getUTCMonth() + index;
    const last = new Date(
      Date.UTC(start.getUTCFullYear(), month + 1, 0),
    ).getUTCDate();
    const date = new Date(
      Date.UTC(
        start.getUTCFullYear(),
        month,
        Math.min(start.getUTCDate(), last),
      ),
    );
    const remaining = total - installment * BigInt(index);
    const amount = Money.fromCents(
      remaining < installment ? remaining : installment,
    );
    return { number: index + 1, date: date.toISOString().slice(0, 10), amount };
  });
}

@Injectable()
export class OpeningBalancePostingService {
  constructor(
    private readonly loanLedger: EmployeeFinanceLedgerService,
    private readonly leaveBalances: LeaveBalanceService,
    private readonly leaveLedger: LeaveBalanceLedgerService,
  ) {}

  async post(manager: EntityManager, batch: Batch, member: number) {
    const params = [batch.company_id, batch.id];
    const [loans, leaves] = await Promise.all([
      manager.query<Loan[]>(
        'SELECT *,start_date::text FROM ob_loans WHERE (company_id,batch_id)=($1,$2) ORDER BY employee_id,id',
        params,
      ),
      manager.query<Leave[]>(
        'SELECT * FROM ob_leave WHERE (company_id,batch_id)=($1,$2) ORDER BY employee_id,id',
        params,
      ),
    ]);
    for (const loan of loans) {
      if (loan.loan_type === 'HESLB')
        await this.postHeslb(manager, batch, member, loan);
      else await this.postLoan(manager, batch, member, loan);
    }
    for (const leave of leaves)
      await this.postLeave(manager, batch, member, leave);
  }

  private async saveEffect(
    manager: EntityManager,
    batch: Batch,
    member: number,
    effect: Effect,
  ) {
    await manager.query(
      `
      INSERT INTO ob_posting_effects(company_id,batch_id,entity,entity_id,target_id,detail,created_by,updated_by)
      VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$7)`,
      [
        batch.company_id,
        batch.id,
        effect.entity,
        effect.entity_id,
        effect.target_id,
        JSON.stringify(effect.detail),
        member,
      ],
    );
  }

  private async postLeave(
    manager: EntityManager,
    batch: Batch,
    member: number,
    leave: Leave,
  ) {
    const employee = await manager
      .getRepository(Employee)
      .findOneByOrFail({ id: leave.employee_id, company_id: batch.company_id });
    const current = await this.leaveBalances.ensureBalanceForEmployee(
      batch.company_id,
      employee,
      leave.leave_type_id,
      String(batch.payroll_year),
      manager,
      { asOfDate: batch.cutoff_date },
    );
    const [{ later }] = await manager.query<{ later: boolean }[]>(
      `
      SELECT EXISTS (
        SELECT 1 FROM leave_balance_transactions WHERE company_id=$1 AND employee_id=$2 AND leave_type_id=$3
          AND effective_date>$4 AND transaction_type IN ('TAKEN','ADJUSTMENT','MANUAL_CORRECTION','ENCASHMENT','ATTENDANCE_DEDUCTION')
      ) AS later`,
      [
        batch.company_id,
        leave.employee_id,
        leave.leave_type_id,
        batch.cutoff_date,
      ],
    );
    if (later)
      throw new ConflictException(
        'Reconcile leave transactions after cutoff before locking this opening entry.',
      );
    const delta =
      Money.toCents(leave.balance) -
      Money.toCents(calculateAvailableLeaveDays(current));
    const entry = await this.adjustLeave(
      manager,
      batch,
      member,
      current,
      delta,
      `opening-balance:leave:${leave.id}`,
    );
    await this.saveEffect(manager, batch, member, {
      entity: 'LEAVE',
      entity_id: leave.id,
      target_id: current.id,
      detail: { delta: Money.fromCents(delta), entryId: entry.transaction.id },
    });
  }

  private adjustLeave(
    manager: EntityManager,
    batch: Batch,
    member: number,
    balance: LeaveBalance,
    delta: bigint,
    key: string,
    priorEntry?: number,
  ) {
    return this.leaveLedger.applyManualAdjustment(
      balance,
      {
        companyId: batch.company_id,
        employeeId: balance.employee_id,
        leaveTypeId: balance.leave_type_id,
        leaveYear: balance.fiscal_year,
        effectiveDate: batch.cutoff_date,
        mode: delta < 0n ? LeaveMode.DEDUCT : LeaveMode.ADD,
        amount: Number(Money.fromCents(delta < 0n ? -delta : delta)),
        reason: `Payroll opening balance ${batch.reference}`,
        createdByCompanyUserId: member,
        idempotencyKey: key,
        reference: batch.reference,
        transactionType: priorEntry
          ? LeaveTransaction.MANUAL_CORRECTION
          : LeaveTransaction.INITIAL_ALLOCATION,
        metadata: {
          opening_balance_batch_id: batch.id,
          ...(priorEntry && { reverses_opening_entry: priorEntry }),
        },
      },
      manager,
    );
  }

  private async postHeslb(
    manager: EntityManager,
    batch: Batch,
    member: number,
    loan: Loan,
  ) {
    const [membership] = await manager.query<{ id: number }[]>(
      `
      SELECT id FROM employee_statutory_memberships
      WHERE (company_id,employee_id)=($1,$2) AND scheme_code='HESLB'
        AND membership_number=$3 AND verified_at IS NOT NULL
        AND effective_from<=$4 AND (effective_to IS NULL OR effective_to>=$4)
      ORDER BY effective_from DESC,id DESC LIMIT 1 FOR UPDATE`,
      [batch.company_id, loan.employee_id, loan.reference_no, batch.go_live_on],
    );
    if (!membership)
      throw new ConflictException(
        'An active, verified HESLB membership matching the loan reference is required.',
      );
    const [previous] = await manager.query<{ outstanding_amount: string }[]>(
      `
      SELECT outstanding_amount FROM payroll_student_loan_statements
      WHERE membership_id=$1 AND balance_as_of<=$2 ORDER BY balance_as_of DESC,id DESC LIMIT 1`,
      [membership.id, batch.cutoff_date],
    );
    const continued = loan.continue_deducting;
    const id = await this.heslbStatement(
      manager,
      batch,
      member,
      membership.id,
      `OPENING-${batch.id}-${loan.id}`,
      continued ? loan.outstanding_balance : '0.00',
    );
    await this.saveEffect(manager, batch, member, {
      entity: 'HESLB',
      entity_id: loan.id,
      target_id: membership.id,
      detail: {
        entryId: id,
        previous: previous?.outstanding_amount,
        continued,
      },
    });
  }

  private async heslbStatement(
    manager: EntityManager,
    batch: Batch,
    member: number,
    membership: number,
    reference: string,
    amount: string,
  ) {
    const [{ id }] = await manager.query<{ id: number }[]>(
      `
      INSERT INTO payroll_student_loan_statements(membership_id,balance_as_of,outstanding_amount,authority_reference,confirmed_by)
      VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [membership, batch.cutoff_date, amount, reference, member],
    );
    return id;
  }

  private async firstPayment(manager: EntityManager, batch: Batch) {
    const [period] = await manager.query<{ payment_date: string }[]>(
      `
      SELECT next.payment_date::text
      FROM payroll_periods start
      JOIN payroll_periods next ON (next.company_id,next.calendar_id)=(start.company_id,start.calendar_id)
      WHERE (start.company_id,start.id)=($1,$2) AND (next.id=start.id OR next.start_date>start.start_date)
        AND next.status IN ('SCHEDULED','OPEN','PROCESSING')
        AND NOT EXISTS(SELECT 1 FROM payroll_runs r WHERE (r.company_id,r.period_id)=(next.company_id,next.id) AND r.status='LOCKED')
      ORDER BY next.start_date,next.id LIMIT 1`,
      [batch.company_id, batch.go_live_period_id],
    );
    return period?.payment_date ?? batch.go_live_on;
  }

  private async postLoan(
    manager: EntityManager,
    batch: Batch,
    member: number,
    loan: Loan,
  ) {
    const accounts = manager.getRepository(EmployeeFinanceAccount);
    const matches = await accounts
      .createQueryBuilder('account')
      .where('account.company_id=:company AND account.employee_id=:employee', {
        company: batch.company_id,
        employee: loan.employee_id,
      })
      .andWhere(
        "(lower(account.account_no)=lower(:reference) OR lower(account.agreement_snapshot->>'external_reference')=lower(:reference))",
        { reference: loan.reference_no },
      )
      .setLock('pessimistic_write')
      .getMany();
    if (matches.length > 1)
      throw new ConflictException(
        'More than one staff loan matches the opening reference.',
      );
    const first = await this.firstPayment(manager, batch);
    const payment = loan.continue_deducting ? loan.monthly_installment : '0.00';
    const schedule = installmentPlan(loan.outstanding_balance, payment, first);
    const account =
      matches[0] ??
      (await this.createLoan(manager, batch, member, loan, first, schedule));
    const newlyCreated = !matches.length;
    const previous = await this.loanLedger.calculateBalance(
      batch.company_id,
      account.id,
      manager,
    );
    const delta =
      Money.toCents(loan.outstanding_balance) - Money.toCents(previous.total);
    if (Money.toCents(previous.principal) + delta < 0n)
      throw new ConflictException(
        'The proposed balance would change booked loan interest or fees. Reconcile the account first.',
      );
    const entry = await this.adjustLoan(
      manager,
      batch,
      member,
      account.id,
      delta,
      `opening-balance:loan:${loan.id}`,
    );
    await this.saveEffect(manager, batch, member, {
      entity: 'LOAN',
      entity_id: loan.id,
      target_id: account.id,
      detail: {
        delta: Money.fromCents(delta),
        entryId: entry?.id,
        installment: account.scheduledMonthlyInstallment,
        status: account.status,
        newlyCreated,
        reference: loan.reference_no,
      },
    });
    await this.schedule(
      manager,
      account,
      schedule,
      payment,
      first,
      loan.outstanding_balance,
      newlyCreated,
    );
  }

  private async createLoan(
    manager: EntityManager,
    batch: Batch,
    member: number,
    loan: Loan,
    first: string,
    schedule: ReturnType<typeof installmentPlan>,
  ) {
    const productType =
      loan.loan_type === 'SALARY_ADVANCE'
        ? ProductType.SALARY_ADVANCE
        : ProductType.STAFF_LOAN;
    const products = manager.getRepository(EmployeeFinanceProduct);
    const product = await products.findOne({
      where: { companyId: batch.company_id, productType, status: 'ACTIVE' },
      order: { versionNumber: 'DESC', id: 'ASC' },
    });
    if (!product)
      throw new ConflictException(
        'Configure an active Staff Finance product for this loan type before locking.',
      );
    const snapshot = {
      product_type: productType,
      code: product.code,
      name: product.name,
      opening_balance: true,
    };
    const hash = createHash('sha256')
      .update(JSON.stringify(snapshot))
      .digest('hex');
    const reference = createHash('sha256')
      .update(`${loan.employee_id}:${loan.reference_no.toLowerCase()}`)
      .digest('hex')
      .slice(0, 24);
    const principal = loan.original_principal ?? loan.outstanding_balance;
    const duration = Math.max(1, schedule.length);
    const applications = manager.getRepository(EmployeeFinanceApplication);
    const application = await applications.save(
      applications.create({
        companyId: batch.company_id,
        employeeId: loan.employee_id,
        productId: product.id,
        productType,
        applicationNo: `OB-${batch.company_id}-${reference}`,
        status: ApplicationStatus.DISBURSED,
        requestedAmount: principal,
        approvedAmount: principal,
        requestedTermMonths: duration,
        approvedTermMonths: duration,
        approvedInterestRate: '0',
        purpose: `Opening balance for ${loan.reference_no}`,
        productSnapshot: snapshot,
        productSnapshotHash: hash,
        eligibilitySnapshot: { opening_balance: true },
        eligibilitySnapshotHash: hash,
        employeeSnapshot: { id: loan.employee_id },
        createdByCompanyUserId: member,
        metadata: {
          external_reference: loan.reference_no,
          opening_balance_batch_id: batch.id,
        },
        approvedAt: new Date(),
      }),
    );
    const accounts = manager.getRepository(EmployeeFinanceAccount);
    return accounts.save(
      accounts.create({
        companyId: batch.company_id,
        employeeId: loan.employee_id,
        applicationId: application.id,
        productId: product.id,
        productType,
        accountNo: `EF-OB-${reference}`,
        status: AccountStatus.ACTIVE,
        principalAmount: principal,
        totalPayable: loan.outstanding_balance,
        outstandingPrincipal: '0.00',
        outstandingTotal: '0.00',
        scheduledMonthlyInstallment: '0.00',
        termMonths: duration,
        firstRepaymentDate: first,
        maturityDate: schedule.at(-1)?.date ?? first,
        disbursedAt: new Date(
          (loan.start_date ?? batch.cutoff_date) + 'T00:00:00Z',
        ),
        productSnapshot: snapshot,
        agreementSnapshot: {
          external_reference: loan.reference_no,
          opening_balance_batch_id: batch.id,
          loan_type: loan.loan_type,
          lender: loan.lender,
        },
      }),
    );
  }

  private async adjustLoan(
    manager: EntityManager,
    batch: Batch,
    member: number,
    accountId: number,
    delta: bigint,
    key: string,
    reverses?: number,
  ) {
    if (delta === 0n) return;
    return this.loanLedger.post(
      {
        companyId: batch.company_id,
        accountId,
        entryType: reverses
          ? LedgerType.REVERSAL
          : delta > 0n
            ? LedgerType.ADJUSTMENT_DEBIT
            : LedgerType.ADJUSTMENT_CREDIT,
        direction: delta > 0n ? 'DEBIT' : 'CREDIT',
        principalAmount: Money.fromCents(delta > 0n ? delta : -delta),
        effectiveDate: batch.cutoff_date,
        sourceType: 'PAYROLL_OPENING_BALANCE',
        sourceId: String(batch.id),
        idempotencyKey: key,
        postedByCompanyUserId: member,
        reversesEntryId: reverses,
        description: `Payroll opening balance ${batch.reference}`,
      },
      manager,
    );
  }

  private async schedule(
    manager: EntityManager,
    account: EmployeeFinanceAccount,
    schedule: ReturnType<typeof installmentPlan>,
    installment: string,
    first: string,
    balance: string,
    initial = false,
    status?: AccountStatus,
  ) {
    const nextVersion = initial
      ? account.scheduleVersion
      : account.scheduleVersion + 1;
    if (!initial)
      await manager.query(
        `
      UPDATE employee_finance_installments SET status='CANCELLED'
      WHERE (company_id,account_id,schedule_version)=($1,$2,$3) AND status IN ('SCHEDULED','OVERDUE','DEFERRED')`,
        [account.companyId, account.id, account.scheduleVersion],
      );
    const installments = manager.getRepository(EmployeeFinanceInstallment);
    const outstanding = await this.loanLedger.calculateBalance(
      account.companyId,
      account.id,
      manager,
    );
    let interest = Money.toCents(outstanding.interest);
    let fees = Money.toCents(outstanding.fees);
    if (interest < 0n || fees < 0n)
      throw new ConflictException(
        'Reconcile negative outstanding loan interest or fees before changing the schedule.',
      );
    await installments.save(
      schedule.map(({ number, date, amount }) => {
        const total = Money.toCents(amount);
        const feeDue = fees < total ? fees : total;
        const available = total - feeDue;
        const interestDue = interest < available ? interest : available;
        fees -= feeDue;
        interest -= interestDue;
        return installments.create({
          companyId: account.companyId,
          accountId: account.id,
          employeeId: account.employeeId,
          scheduleVersion: nextVersion,
          installmentNumber: number,
          dueDate: date,
          originalDueDate: date,
          principalDue: Money.fromCents(available - interestDue),
          interestDue: Money.fromCents(interestDue),
          feeDue: Money.fromCents(feeDue),
          totalDue: amount,
        });
      }),
    );
    await manager.getRepository(EmployeeFinanceAccount).update(
      { companyId: account.companyId, id: account.id },
      {
        scheduleVersion: nextVersion,
        termMonths: Math.max(1, schedule.length),
        scheduledMonthlyInstallment: installment,
        firstRepaymentDate: first,
        maturityDate: schedule.at(-1)?.date ?? first,
        status:
          Money.toCents(balance) === 0n
            ? AccountStatus.SETTLED
            : (status ??
              (schedule.length
                ? AccountStatus.ACTIVE
                : AccountStatus.DEFERRED)),
      },
    );
  }

  async reverse(
    manager: EntityManager,
    original: Batch,
    reversal: Batch,
    member: number,
  ) {
    const effects = await manager.query<Effect[]>(
      `
      SELECT entity,entity_id,target_id,detail FROM ob_posting_effects
      WHERE (company_id,batch_id)=($1,$2) ORDER BY entity,entity_id`,
      [original.company_id, original.id],
    );
    for (const effect of effects) {
      const delta = -Money.toCents(effect.detail.delta);
      if (effect.entity === 'LEAVE') {
        const balance = await manager
          .getRepository(LeaveBalance)
          .findOneOrFail({
            where: { company_id: original.company_id, id: effect.target_id },
            lock: { mode: 'pessimistic_write' },
          });
        if (delta !== 0n)
          await this.adjustLeave(
            manager,
            reversal,
            member,
            balance,
            delta,
            `opening-balance:leave:reverse:${effect.entity_id}`,
            effect.detail.entryId,
          );
      } else if (effect.entity === 'LOAN') {
        const account = await manager
          .getRepository(EmployeeFinanceAccount)
          .findOneOrFail({
            where: { companyId: original.company_id, id: effect.target_id },
            lock: { mode: 'pessimistic_write' },
          });
        const balance = await this.loanLedger.calculateBalance(
          original.company_id,
          account.id,
          manager,
        );
        if (Money.toCents(balance.principal) + delta < 0n)
          throw new ConflictException(
            'The employee repaid part of this opening loan. Reconcile it before reversing the opening.',
          );
        const next = Money.fromCents(Money.toCents(balance.total) + delta);
        await this.adjustLoan(
          manager,
          reversal,
          member,
          account.id,
          delta,
          `opening-balance:loan:reverse:${effect.entity_id}`,
          effect.detail.entryId,
        );
        const installment = effect.detail.installment ?? '0.00';
        const first = await this.firstPayment(manager, reversal);
        await this.schedule(
          manager,
          account,
          installmentPlan(next, installment, first),
          installment,
          first,
          next,
          false,
          effect.detail.status,
        );
      }
    }
  }
}
