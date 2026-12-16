import {
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { EntityManager, In } from 'typeorm';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import { EmployeeFinanceExitRecoveryService } from '../../employee-finance/services/employee-finance-core.services';
import { Employee } from '../../employees/entities/employee.entity';
import { LeaveBalance } from '../../leave/entities/leave-balance.entity';
import { LeaveExitSettlement } from '../../leave/entities/leave-exit-settlement.entity';
import { LeaveBalanceLedgerService } from '../../leave/services/leave-balance-ledger.service';
import { OffboardingSettlementItem } from '../../offboarding/entities/offboarding-settlement-item.entity';
import { OffboardingSettlementStatusEnum } from '../../offboarding/enums/offboarding-settlement-status.enum';
import { HrAccessService } from '../../shared/hr-access.service';
import {
  PayrollRun,
  type PayrollRunResult,
} from '../entities/payroll-run.entity';
import type { FinalSettlement } from './final-settlement-source';
import { PayrollMoney } from './payroll-money.util';
import { payrollBusinessDate } from './payroll-setup.helpers';
import { PublishedPayslipService } from './published-payslip.service';
import { EmployeeDeductionsService } from './employee-deductions.service';
import {
  collectDeductionPayables,
  reserveDeductionPayables,
} from './payroll-deduction-cash';

@Injectable()
export class FinalSettlementPostingService {
  constructor(
    private readonly leaveLedger: LeaveBalanceLedgerService,
    private readonly finance: EmployeeFinanceExitRecoveryService,
    private readonly access: HrAccessService,
    private readonly payslips: PublishedPayslipService,
    private readonly deductions: EmployeeDeductionsService,
  ) {}

  async reserve(
    manager: EntityManager,
    actor: AuthenticatedUser,
    settlement: FinalSettlement,
  ) {
    for (const line of settlement.inputs.lines) {
      if (!line.leave) continue;
      const balance = await this.balance(
        manager,
        settlement,
        line.leave.balanceId,
      );
      if (
        !balance ||
        balance.leave_type_id !== line.leave.leaveTypeId ||
        balance.fiscal_year !== line.leave.cycle ||
        this.leaveLedger.calculateAvailableDays(balance) < line.leave.days
      ) {
        throw new ConflictException(
          'The leave balance changed before it could be reserved. Reconcile the employee leave again.',
        );
      }
      await this.leaveLedger.applyEncashment(
        balance,
        {
          companyId: settlement.company_id,
          employeeId: settlement.employee_id,
          leaveTypeId: line.leave.leaveTypeId,
          leaveYear: line.leave.cycle,
          effectiveDate: settlement.exit_date,
          days: line.leave.days,
          requestId: settlement.case_id,
          exitSettlementId: settlement.id,
          createdByCompanyUserId: actor.companyMembershipId,
          reason: 'Reserved for approved employee final settlement',
          idempotencyKey: `final-settlement:${settlement.id}:leave:${balance.id}`,
        },
        manager,
      );
    }
    if (settlement.route !== 'REGULAR') {
      await reserveDeductionPayables(
        manager,
        settlement.company_id,
        { settlementId: settlement.id },
        settlement.calculation,
      );
      for (const line of settlement.calculation.arrears ?? []) {
        await manager.query(
          `INSERT INTO payroll_exit_arrears_allocations (company_id,arrears_id,settlement_id,policy_id,amount)
           VALUES ($1,$2,$3,$4,$5)`,
          [
            settlement.company_id,
            line.arrearsId,
            settlement.id,
            line.policyId,
            line.amount,
          ],
        );
      }
      for (const line of settlement.calculation.employeeDeductions ?? []) {
        await manager.query(
          `INSERT INTO payroll_exit_office_allocations (company_id, settlement_id, deduction_id, amount)
           VALUES ($1,$2,$3,$4)`,
          [settlement.company_id, settlement.id, line.deductionId, line.amount],
        );
      }
    }
  }

  async release(
    manager: EntityManager,
    actor: AuthenticatedUser,
    settlement: FinalSettlement,
  ) {
    for (const line of settlement.inputs.lines) {
      if (!line.leave) continue;
      const balance = await this.balance(
        manager,
        settlement,
        line.leave.balanceId,
      );
      if (!balance)
        throw new ConflictException('A reserved leave balance is missing.');
      await this.leaveLedger.reverseEncashment(
        balance,
        {
          companyId: settlement.company_id,
          days: line.leave.days,
          requestId: settlement.case_id,
          exitSettlementId: settlement.id,
          createdByCompanyUserId: actor.companyMembershipId,
          reason: 'Released after voiding an unpaid final settlement',
          idempotencyKey: `final-settlement:${settlement.id}:release:${balance.id}`,
        },
        manager,
      );
    }
    await manager.query(
      'DELETE FROM payroll_exit_office_allocations WHERE company_id = $1 AND settlement_id = $2 AND NOT collected',
      [settlement.company_id, settlement.id],
    );
    await manager.query(
      'DELETE FROM payroll_deduction_payables WHERE company_id=$1 AND settlement_id=$2 AND NOT collected',
      [settlement.company_id, settlement.id],
    );
  }

  async linkRun(
    manager: EntityManager,
    actor: AuthenticatedUser,
    run: PayrollRun,
    date: string,
  ) {
    for (const result of run.results) {
      if (!result.finalSettlementId) continue;
      const settlement = await this.find(
        manager,
        run.companyId,
        result.finalSettlementId,
      );
      if (
        !settlement ||
        settlement.status !== 'APPROVED' ||
        settlement.route !== 'REGULAR' ||
        settlement.period_id !== run.periodId ||
        settlement.employee_id !== result.employeeId
      ) {
        throw new ConflictException(
          'This final settlement is no longer approved for the payroll run.',
        );
      }
      await manager.query(
        `UPDATE payroll_exit_settlements SET run_id = $3, status = 'IN_PAYMENT', version = version + 1
          WHERE company_id = $1 AND id = $2`,
        [run.companyId, settlement.id, run.id],
      );
      if (PayrollMoney.toCents(settlement.net_amount) === 0n) {
        await this.reconcile(
          manager,
          actor,
          settlement,
          true,
          date,
          `Payroll run ${run.id}`,
        );
      }
    }
  }

  async onRunPayment(
    manager: EntityManager,
    actor: AuthenticatedUser,
    run: PayrollRun,
    result: PayrollRunResult,
    paid: boolean,
    date: string,
    reference: string,
  ) {
    if (!result.finalSettlementId) return;
    const settlement = await this.find(
      manager,
      run.companyId,
      result.finalSettlementId,
    );
    if (
      !settlement ||
      settlement.run_id !== run.id ||
      settlement.employee_id !== result.employeeId
    ) {
      throw new ConflictException(
        'The payroll payment does not match the linked final settlement.',
      );
    }
    if (
      !actor.permissions.includes('payroll:exit-settlement-pay') ||
      actor.companyMembershipId === settlement.prepared_by ||
      actor.companyMembershipId === settlement.approved_by
    ) {
      throw new ForbiddenException(
        'A separate Treasury user must verify final settlement payment evidence.',
      );
    }
    const employee = await manager
      .getRepository(Employee)
      .findOneByOrFail({ company_id: run.companyId, id: result.employeeId });
    await this.access.assertCanAccessEmployee(
      narrowActorToPermissions(actor, ['payroll:exit-settlement-pay']),
      employee,
    );
    await this.reconcile(manager, actor, settlement, paid, date, reference);
  }

  async reconcile(
    manager: EntityManager,
    actor: AuthenticatedUser,
    settlement: FinalSettlement,
    paid: boolean,
    date: string,
    reference: string,
  ) {
    const status = paid ? 'PAID' : 'IN_PAYMENT';
    if (status === settlement.status) return;

    // A returned wage transfer reopens the cash payable. The approved
    // recoveries are still part of the same wage obligation on retry.
    if (paid) {
      const prior = settlement.inputs.decision.prior_payroll;
      if (prior && PayrollMoney.toCents(prior.transferred) > 0n) {
        const run = await manager.getRepository(PayrollRun).findOneBy({
          companyId: settlement.company_id,
          id: prior.run_id,
          status: 'LOCKED',
        });
        const result = run?.results.find(
          ({ employeeId }) => employeeId === settlement.employee_id,
        );
        if (!run || !result)
          throw new ConflictException(
            'The payroll run linked to the correction is unavailable.',
          );
        await this.deductions.assertPayableAllocations(
          manager,
          settlement.company_id,
          result.employeeDeductions
            ?.filter(
              (line) =>
                !prior.collected_deduction_ids.includes(line.deductionId),
            )
            .map(({ deductionId }) => deductionId) ?? [],
        );
        const outstandingRecoveries = result.recoveries.filter(
          ({ accountId }) => !prior.posted_account_ids.includes(accountId),
        );
        if (outstandingRecoveries.length) {
          await this.payslips.postInternalRunRecoveries(
            manager,
            actor,
            run,
            { ...result, recoveries: outstandingRecoveries },
            date,
          );
        }
        await this.deductions.reconcile(
          manager,
          run,
          settlement.employee_id,
          true,
        );
      }
      for (const line of settlement.inputs.lines) {
        if (!line.recoveryId || PayrollMoney.toCents(line.amount) <= 0n)
          continue;
        const [applied] = await manager.query<unknown[]>(
          `SELECT 1 FROM payroll_audit_logs WHERE company_id = $1 AND entity_type = 'EXIT_SETTLEMENT_RECOVERY'
            AND entity_id = $2 AND action = 'final_settlement.recovery_posted'`,
          [settlement.company_id, `${settlement.id}:${line.recoveryId}`],
        );
        if (applied) continue;
        await this.finance.confirmRecovery(
          actor,
          line.recoveryId,
          {
            amount: line.amount,
            payment_date: date,
            payment_reference: settlement.reference,
          },
          manager,
          settlement.id,
        );
        await manager.query(
          `INSERT INTO payroll_audit_logs (company_id, actor_company_user_id, action, entity_type, entity_id, summary)
           VALUES ($1,$2,'final_settlement.recovery_posted','EXIT_SETTLEMENT_RECOVERY',$3,$4)`,
          [
            settlement.company_id,
            actor.companyMembershipId ?? null,
            `${settlement.id}:${line.recoveryId}`,
            { amount: line.amount },
          ],
        );
      }
    }
    if (settlement.inputs.resolvedItemIds.length) {
      const items = manager.getRepository(OffboardingSettlementItem);
      const filters = {
        company_id: settlement.company_id,
        offboarding_request_id: settlement.case_id,
        id: In(settlement.inputs.resolvedItemIds),
      };
      if (paid) {
        await items.update(filters, {
          status: OffboardingSettlementStatusEnum.COMPLETED,
          completed_at: new Date(),
          paid_at: new Date(`${date}T12:00:00Z`),
          payment_reference: reference.slice(0, 150),
        });
      } else {
        await items.update(filters, {
          status: OffboardingSettlementStatusEnum.IN_PROGRESS,
          completed_at: null,
          paid_at: null,
          payment_reference: null,
        });
      }
    }
    for (const line of settlement.inputs.lines) {
      if (!line.leave) continue;
      await manager.getRepository(LeaveExitSettlement).update(
        {
          company_id: settlement.company_id,
          offboarding_request_id: settlement.case_id,
          leave_type_id: line.leave.leaveTypeId,
          exit_date: settlement.exit_date,
        },
        {
          status: paid ? 'paid' : 'final_settlement',
          settlement_days: String(line.leave.days),
        },
      );
    }
    if (settlement.route !== 'REGULAR') {
      await collectDeductionPayables(
        manager,
        settlement.company_id,
        settlement.employee_id,
        { settlementId: settlement.id },
        paid,
        date,
      );
      await manager.query(
        'UPDATE payroll_exit_office_allocations SET collected = $3 WHERE company_id = $1 AND settlement_id = $2',
        [settlement.company_id, settlement.id, paid],
      );
    }
    await manager.query(
      'UPDATE payroll_exit_settlements SET status = $3, version = version + 1 WHERE company_id = $1 AND id = $2',
      [settlement.company_id, settlement.id, status],
    );
  }

  async find(manager: EntityManager, companyId: number, id: number) {
    const [settlement] = await manager.query<FinalSettlement[]>(
      `SELECT *, exit_date::text, due_date::text FROM payroll_exit_settlements
         WHERE company_id = $1 AND id = $2 FOR UPDATE`,
      [companyId, id],
    );
    return settlement;
  }

  private balance(
    manager: EntityManager,
    settlement: FinalSettlement,
    id: number,
  ) {
    return manager.getRepository(LeaveBalance).findOne({
      where: {
        id,
        company_id: settlement.company_id,
        employee_id: settlement.employee_id,
      },
      lock: { mode: 'pessimistic_write' },
    });
  }

  validatePaymentDate(date: string) {
    if (date > payrollBusinessDate()) {
      throw new ConflictException(
        'Payment evidence cannot be dated in the future.',
      );
    }
  }
}
