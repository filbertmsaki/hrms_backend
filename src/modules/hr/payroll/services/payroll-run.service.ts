import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  DataSource,
  EntityManager,
  In,
  LessThan,
  MoreThanOrEqual,
} from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { hasPermission } from '../../../../common/utils/permission.util';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import { authorizeCompanyAction } from '../../../../common/authorization/company-action-authorization';
import { User } from '../../../users/entities/user.entity';
import { Company } from '../../../companies/entities/company.entity';
import { EmployeeFinanceRepayment } from '../../employee-finance/entities/employee-finance-account.entities';
import { EmployeeFinanceRepaymentStatusEnum } from '../../employee-finance/employee-finance.enums';
import {
  EmployeeCompensationVersion,
  EmployeeCompensationVersionStatusEnum,
} from '../../employee-movements/entities/employee-compensation-version.entity';
import { Employee } from '../../employees/entities/employee.entity';
import { employeePayrollNumber } from '../../employees/employee-payroll-source';
import { HrAccessService } from '../../shared/hr-access.service';
import {
  PayrollMovementDto,
  PayrollPeriodInputDto,
  PayrollSettlementDto,
  PayrollStatementDto,
} from '../dto/payroll-run.dto';
import { EmployeePayrollEnrollment } from '../entities/employee-payroll-enrollment.entities';
import { EmployeePayrollProfile } from '../entities/employee-payroll-profile.entity';
import { PayrollAccountingMapping } from '../entities/payroll-accounting.entities';
import { PayrollApprovalWorkflow } from '../entities/payroll-approval.entities';
import { PayrollAuditLog } from '../entities/payroll-audit-log.entity';
import {
  PayrollCalendar,
  PayrollPeriod,
} from '../entities/payroll-calendar.entities';
import { PayrollPolicy } from '../entities/payroll-policy.entity';
import {
  PayrollPeriodInput,
  PayrollRun,
  PayrollRunApprovalLevel,
  PayrollRunResult,
  PayrollReportContext,
  PayrollReportIdentity,
} from '../entities/payroll-run.entity';
import { PayrollSettings } from '../entities/payroll-settings.entity';
import {
  FinanceSalaryLine,
  PublishedPayslip,
  PublishedPayslipLineCategory as Line,
  PublishedPayslipPaymentStatus,
} from '../entities/published-payslip.entity';
import { SalaryComponent } from '../entities/salary-component.entity';
import {
  EmployeePayrollEnrollmentStatusEnum,
  PayrollApprovalWorkflowTypeEnum,
  PayrollPeriodStatusEnum,
  PayrollProrationMethodEnum,
  PayrollRecordStatusEnum,
  SalaryComponentCategoryEnum,
  type PayrollRunStage,
} from '../payroll.enums';
import {
  EnrollmentReadinessService,
  enrollmentFingerprint,
  type SetupReadinessCache,
} from './enrollment-readiness.service';
import { failedErrors } from './enrollment-validation';
import { orderedLevels } from './enrollment-approval';
import { acceptsPeriodInput } from './employee-payroll-components.service';
import { PayrollAuditService } from './payroll-audit.service';
import { lockPayrollLifecycle } from './payroll-change-window';
import { PayrollMoney } from './payroll-money.util';
import { loadPayrollHolidayLookup } from './payroll-non-working-days';
import {
  calculatePayrollProration,
  periodPayableDates,
} from './payroll-proration';
import { buildPayrollRunReport } from './payroll-run-report';
import { loadActiveApprovalMembers } from './payroll-setup-status.service';
import { payrollBusinessDate } from './payroll-setup.helpers';
import { PublishedPayslipService } from './published-payslip.service';
import {
  PayrollSettlementService,
  validPayrollDate,
} from './payroll-settlement.service';

const PAYABLE = [
  EmployeeCompensationVersionStatusEnum.ACTIVE,
  EmployeeCompensationVersionStatusEnum.SCHEDULED,
  EmployeeCompensationVersionStatusEnum.SUPERSEDED,
];

@Injectable()
export class PayrollRunService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly access: HrAccessService,
    private readonly readiness: EnrollmentReadinessService,
    private readonly audit: PayrollAuditService,
    private readonly payslips: PublishedPayslipService,
    private readonly settlements: PayrollSettlementService,
  ) {}

  async exportReport(actor: AuthenticatedUser, periodId: number) {
    const { companyId } = authorizeCompanyAction(actor, 'payroll.run.export');
    const data = await this.dataSource.transaction(
      'REPEATABLE READ',
      async (manager) => {
        const printedAt = new Date();
        const period = await this.period(manager, companyId, periodId);
        const run = await manager
          .getRepository(PayrollRun)
          .findOneBy({ companyId, periodId });
        if (!run)
          throw new NotFoundException(
            'Calculate payroll for this period before downloading the report.',
          );
        const [user, previous, balances, payslips] = await Promise.all([
          manager.getRepository(User).findOneOrFail({
            where: { id: actor.id },
            select: { first_name: true, last_name: true },
          }),
          run.reportContext?.previousPeriodId
            ? manager.getRepository(PayrollRun).findOneBy({
                companyId,
                periodId: run.reportContext.previousPeriodId,
                status: 'LOCKED',
              })
            : null,
          run.status === 'LOCKED'
            ? this.settlements.balances(manager, run)
            : [],
          this.runPayslips(manager, run),
        ]);
        return {
          period: run.reportContext?.period ?? period,
          run,
          options: {
            printedBy:
              `${user.first_name.trim()} ${user.last_name.trim()}`.trim(),
            printedAt,
            context: run.reportContext,
            previous,
            balances,
            payslips,
          },
        };
      },
    );
    const { period, run, options } = data;
    const buffer = await buildPayrollRunReport(period, run, options);
    await this.audit.log({
      actor,
      companyId,
      action: 'payroll.report.exported',
      entityType: 'PAYROLL_RUN',
      entityId: run.id,
      summary: { periodId, version: run.version },
    });
    return {
      buffer,
      filename: `payroll-${period.startDate}-period-${periodId}.xlsx`,
    };
  }

  private runPayslips(manager: EntityManager, run: PayrollRun) {
    const ids = run.results.flatMap((row) =>
      row.publishedPayslipId ? [row.publishedPayslipId] : [],
    );
    return manager.getRepository(PublishedPayslip).find({
      where: { companyId: run.companyId, id: In(ids) },
      select: {
        id: true,
        employeeId: true,
        paymentStatus: true,
        paymentDate: true,
        paymentReference: true,
      },
    });
  }

  async movements(actor: AuthenticatedUser, periodId: number) {
    actor = narrowActorToPermissions(actor, ['payroll:runs-read']);
    const companyId = await this.companyRunScope(actor);
    const period = await this.period(
      this.dataSource.manager,
      companyId,
      periodId,
    );
    return period.reportMovements;
  }

  async recordMovement(
    actor: AuthenticatedUser,
    periodId: number,
    dto: PayrollMovementDto,
  ) {
    actor = narrowActorToPermissions(actor, [
      'payroll:inputs-approve',
      'payroll:workflow-manage',
    ]);
    const companyId = await this.companyRunScope(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const period = await this.period(manager, companyId, periodId);
      if (
        ![
          PayrollPeriodStatusEnum.OPEN,
          PayrollPeriodStatusEnum.PROCESSING,
        ].includes(period.status)
      )
        throw new ConflictException(
          'Movements can be recorded only for an open payroll period.',
        );
      if (
        !validPayrollDate(dto.date) ||
        dto.date < period.startDate ||
        dto.date > period.endDate
      )
        throw new BadRequestException(
          'The movement date must be in the payroll period.',
        );
      if (!dto.employee_id && !dto.payroll_number)
        throw new BadRequestException(
          'Select an employee or enter a payroll number.',
        );
      const employees = manager
        .getRepository(Employee)
        .createQueryBuilder('employee')
        .where('employee.company_id = :companyId', { companyId });
      if (dto.employee_id)
        employees.andWhere('employee.id = :id', { id: dto.employee_id });
      else
        employees.andWhere(
          'COALESCE(employee.payroll_external_number, employee.employee_no) = :number',
          { number: dto.payroll_number?.trim() },
        );
      const matches = await employees.take(2).getMany();
      if (matches.length !== 1)
        throw new NotFoundException(
          'The payroll number must identify one employee in this company.',
        );
      const employee = matches[0];
      if (
        dto.component_code &&
        !(await manager.getRepository(SalaryComponent).existsBy({
          companyId,
          code: dto.component_code,
        }))
      )
        throw new NotFoundException('Payroll component not found.');
      if (
        dto.acting_position_salary &&
        dto.movement_type !== 'Acting allowance'
      )
        throw new BadRequestException(
          'Acting position salary applies only to an acting allowance movement.',
        );
      const movement = {
        employeeId: employee.id,
        type: dto.movement_type,
        date: dto.date,
        reason: dto.reason.trim(),
        reference: dto.reference.trim(),
        identity: reportIdentity(employee),
        componentCode: dto.component_code,
        actingPositionSalary: dto.acting_position_salary,
      };
      const previous = period.reportMovements.find(
        (item) =>
          item.employeeId === movement.employeeId &&
          item.type === movement.type &&
          item.reference === movement.reference,
      );
      if (dto.remove && !previous) return period.reportMovements;
      period.reportMovements = period.reportMovements.filter(
        (item) => item !== previous,
      );
      if (!dto.remove) period.reportMovements.push(movement);
      await manager.getRepository(PayrollPeriod).save(period);
      await this.audit.log(
        {
          actor,
          companyId,
          action: dto.remove
            ? 'payroll.movement.removed'
            : 'payroll.movement.recorded',
          entityType: 'PAYROLL_PERIOD',
          entityId: period.id,
          beforeValues: previous,
          afterValues: dto.remove ? undefined : movement,
        },
        manager,
      );
      return period.reportMovements;
    });
  }

  async getReconciliation(actor: AuthenticatedUser, periodId: number) {
    actor = narrowActorToPermissions(actor, [
      'payroll:payments-confirm',
      'payroll:workflow-manage',
    ]);
    const companyId = await this.companyRunScope(actor);
    return this.dataSource.transaction('REPEATABLE READ', async (manager) => {
      const { run } = await this.lockedSettlementRun(
        manager,
        companyId,
        periodId,
      );
      const [balances, statements, payslips] = await Promise.all([
        this.settlements.balances(manager, run),
        this.settlements.statements(manager, run),
        this.runPayslips(manager, run),
      ]);
      const reported = new Map(payslips.map((row) => [row.employeeId, row]));
      return {
        balances: balances.map((balance) => {
          const row =
            balance.employeeId === undefined
              ? undefined
              : reported.get(balance.employeeId);
          return !balance.history.length &&
            row?.paymentStatus === PublishedPayslipPaymentStatus.PAID
            ? {
                ...balance,
                reportedPayment: {
                  date: row.paymentDate,
                  reference: row.paymentReference,
                },
              }
            : balance;
        }),
        statements,
      };
    });
  }

  async importStatement(
    actor: AuthenticatedUser,
    periodId: number,
    dto: PayrollStatementDto,
  ) {
    actor = narrowActorToPermissions(actor, [
      'payroll:payments-confirm',
      'payroll:workflow-manage',
    ]);
    const companyId = await this.companyRunScope(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const { run } = await this.lockedSettlementRun(
        manager,
        companyId,
        periodId,
      );
      return this.settlements.importStatement(manager, actor, run, dto);
    });
  }

  async recordSettlement(
    actor: AuthenticatedUser,
    periodId: number,
    dto: PayrollSettlementDto,
  ) {
    actor = narrowActorToPermissions(
      actor,
      dto.target.startsWith('statutory:')
        ? ['payroll:payments-confirm']
        : ['payroll:payments-confirm', 'payroll:workflow-manage'],
    );
    const companyId = await this.companyRunScope(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const { run } = await this.lockedSettlementRun(
        manager,
        companyId,
        periodId,
      );
      return this.settlements.record(manager, actor, run, dto);
    });
  }

  private async lockedSettlementRun(
    manager: EntityManager,
    companyId: number,
    periodId: number,
  ) {
    const period = await this.period(manager, companyId, periodId);
    const run = await manager
      .getRepository(PayrollRun)
      .findOneBy({ companyId, periodId, status: 'LOCKED' });
    if (!run)
      throw new ConflictException('Lock payroll before recording settlements.');
    return { run, period };
  }

  async get(actor: AuthenticatedUser, periodId: number) {
    const companyId = await this.companyRunScope(actor);
    const manager = this.dataSource.manager;
    const period = await this.period(manager, companyId, periodId);
    const run = await this.dataSource
      .getRepository(PayrollRun)
      .findOneBy({ companyId, periodId });
    if (!run) return null;
    const [levels, overrideEvents] = await Promise.all([
      this.approvalLevels(manager, run),
      manager.getRepository(PayrollAuditLog).find({
        where: {
          companyId,
          entityType: 'PAYROLL_RUN',
          entityId: String(run.id),
          action: 'payroll.internal_run.stage_overridden',
        },
        order: { id: 'ASC' },
      }),
    ]);
    const pending = levels.find((level) => !level.decision);
    const canDecide = pending
      ? await this.canDecideStage(manager, actor, run, levels, pending)
      : false;
    const workflow = {
      levels,
      overrides: overrideEvents.flatMap((event) => {
        const summary = event.summary;
        const level = summary?.level as PayrollRunApprovalLevel | undefined;
        return level?.decision?.overrideReason
          ? [
              {
                id: event.id,
                stage: level.name,
                reason: level.decision.overrideReason,
                at: event.createdAt,
                actorCompanyUserId: event.actorCompanyUserId,
                version: summary?.calculation_version,
              },
            ]
          : [];
      }),
      canReview: canDecide && pending?.name === 'Review',
      canApprove: canDecide && pending?.name === 'Approval',
      canOverride: Boolean(
        pending &&
        hasPermission(actor.permissions, 'payroll:workflow-override'),
      ),
      canLock:
        period.status === PayrollPeriodStatusEnum.PROCESSING &&
        !pending &&
        this.canLock(actor, run),
    };
    if (run.status !== 'LOCKED') return { ...run, workflow };
    const [payslips, balances] = await Promise.all([
      this.runPayslips(manager, run),
      this.settlements.balances(manager, run),
    ]);
    const salaryBalances = new Map(
      balances
        .filter((item) => item.employeeId)
        .map((item) => [item.employeeId, item]),
    );
    const payments = new Map(payslips.map((payslip) => [payslip.id, payslip]));
    return {
      ...run,
      workflow,
      results: run.results.map((result) => {
        const payment = result.publishedPayslipId
          ? payments.get(result.publishedPayslipId)
          : undefined;
        return {
          ...result,
          paymentStatus: payment?.paymentStatus,
          paymentDate: payment?.paymentDate ?? null,
          paymentReference: payment?.paymentReference ?? null,
          settlementStatus: salaryBalances.get(result.employeeId)?.status,
          confirmedAmount: salaryBalances.get(result.employeeId)?.settled,
          outstandingAmount: salaryBalances.get(result.employeeId)?.outstanding,
        };
      }),
    };
  }

  async calculate(
    actor: AuthenticatedUser,
    periodId: number,
    expectedVersion: number,
  ) {
    const companyId = await this.companyRunScope(actor);
    const preparedBy = this.access.ensureActorMembershipId(actor);
    return this.dataSource.transaction('REPEATABLE READ', async (manager) => {
      await lockPayrollLifecycle(manager, companyId, false);
      const period = await this.period(manager, companyId, periodId);
      if (
        ![
          PayrollPeriodStatusEnum.OPEN,
          PayrollPeriodStatusEnum.PROCESSING,
        ].includes(period.status)
      )
        throw new ConflictException(
          'Open the period before calculating payroll.',
        );
      const earlier = await manager.getRepository(PayrollPeriod).existsBy({
        companyId,
        calendarId: period.calendarId,
        sequence: LessThan(period.sequence),
        status: In([
          PayrollPeriodStatusEnum.OPEN,
          PayrollPeriodStatusEnum.PROCESSING,
          PayrollPeriodStatusEnum.LOCKED,
        ]),
      });
      if (earlier)
        throw new ConflictException(
          'Close earlier payroll periods before calculating this period.',
        );
      const repository = manager.getRepository(PayrollRun);
      const existing = await repository.findOneBy({ companyId, periodId });
      if ((existing?.version ?? 0) !== expectedVersion)
        throw new ConflictException(
          'The payroll run changed. Reload before calculating again.',
        );
      const approvalLevels =
        existing?.approvalLevels?.map(
          ({ name, levelOrder, approverType, roleId, companyUserId }) => ({
            name,
            levelOrder,
            approverType,
            roleId,
            companyUserId,
          }),
        ) ?? (await this.configuredLevels(manager, companyId));
      const { results, fingerprint, reportContext } =
        await this.calculateResults(manager, actor, period);
      const run = await repository.save(
        repository.create({
          ...existing,
          companyId,
          periodId,
          status: 'CALCULATED',
          results,
          reportContext,
          fingerprint,
          approvalLevels,
          preparedBy,
          approvedBy: null,
          lockedBy: null,
        }),
      );
      period.status = PayrollPeriodStatusEnum.PROCESSING;
      await manager.getRepository(PayrollPeriod).save(period);
      await this.auditRun(manager, actor, run, 'calculated', {
        approval_levels: approvalLevels,
        previous_calculation_version: existing?.version ?? null,
      });
      return run;
    });
  }

  async decideApproval(
    actor: AuthenticatedUser,
    periodId: number,
    expectedVersion: number,
    stage: PayrollRunStage,
    overrideReason?: string,
  ) {
    const override = overrideReason !== undefined;
    const reason = overrideReason?.trim();
    if (
      override &&
      !hasPermission(actor.permissions, 'payroll:workflow-override')
    )
      throw new ForbiddenException(
        'Payroll workflow override permission is required.',
      );
    if (override && (!reason || reason.length > 2000))
      throw new BadRequestException(
        'Enter a reason for the override (up to 2000 characters).',
      );
    return this.withRun(
      actor,
      periodId,
      expectedVersion,
      async (manager, period, run, memberId) => {
        if (
          period.status !== PayrollPeriodStatusEnum.PROCESSING ||
          run.status !== 'CALCULATED'
        )
          throw new ConflictException(
            'Calculate payroll before deciding a workflow stage.',
          );
        const levels = await this.approvalLevels(manager, run);
        const pending = levels.find((level) => !level.decision);
        if (!pending || pending.name !== stage)
          throw new ConflictException(
            'The requested payroll stage is not awaiting a decision.',
          );
        if (
          !override &&
          !(await this.canDecideStage(manager, actor, run, levels, pending))
        )
          throw new ForbiddenException(
            'This stage needs its assigned reviewer or approver, independent of preparation and earlier decisions.',
          );
        await this.assertUnchanged(manager, actor, period, run);
        const previousVersion = run.version;
        pending.decision = {
          companyUserId: memberId,
          at: new Date().toISOString(),
          ...(reason && { overrideReason: reason }),
        };
        run.approvalLevels = levels;
        if (pending.name === 'Approval') {
          run.status = 'APPROVED';
          run.approvedBy = override ? null : memberId;
        }
        const saved = await manager.getRepository(PayrollRun).save(run);
        await this.auditRun(
          manager,
          actor,
          saved,
          override
            ? 'stage_overridden'
            : pending.name === 'Review'
              ? 'reviewed'
              : 'approved',
          {
            level: pending,
            calculation_version: previousVersion,
            calculation_fingerprint: saved.fingerprint,
          },
        );
        return saved;
      },
    );
  }

  async lock(
    actor: AuthenticatedUser,
    periodId: number,
    expectedVersion: number,
  ) {
    return this.withRun(
      actor,
      periodId,
      expectedVersion,
      async (manager, period, run, memberId) => {
        if (period.status !== PayrollPeriodStatusEnum.PROCESSING)
          throw new ConflictException('Calculate payroll before locking it.');
        const levels = await this.approvalLevels(manager, run);
        if (levels.some((level) => !level.decision))
          throw new ConflictException(
            'Complete the assigned payroll stages before locking.',
          );
        if (!this.canLock(actor, run))
          throw new ForbiddenException(
            'Payroll workflow management or independent approved-run lock permission is required.',
          );
        const authority = hasPermission(
          actor.permissions,
          'payroll:workflow-manage',
        )
          ? 'payroll:workflow-manage'
          : 'payroll:runs-lock';
        await this.companyRunScope(
          narrowActorToPermissions(actor, [authority]),
        );
        if (payrollBusinessDate() < period.cutoffDate)
          throw new ConflictException(
            'This payroll period has not reached its cutoff date.',
          );
        await this.assertUnchanged(manager, actor, period, run);
        for (const result of run.results) {
          const published = await this.payslips.publish(
            actor,
            {
              employee_id: result.employeeId,
              reference: `RUN-${run.id}-${result.employeeId}`,
              approval_reference: `INTERNAL-RUN-${run.id}-V${run.version}`,
              confirmed_approved: true,
              period: period.startDate.slice(0, 7),
              currency: result.currency,
              basic_salary: result.basicSalary,
              gross_salary: result.grossSalary,
              net_salary: result.netSalary,
              total_deductions: result.totalDeductions,
              employer_contributions: result.employerContributions,
              lines: result.lines,
              payment_status: PublishedPayslipPaymentStatus.PENDING,
            },
            manager,
            result.proration,
          );
          result.publishedPayslipId = published.id;
          if (
            !PayrollMoney.toCents(result.netSalary) &&
            result.recoveries.length
          )
            await this.payslips.postInternalRunRecoveries(
              manager,
              actor,
              run,
              result,
              period.paymentDate,
            );
        }
        run.status = 'LOCKED';
        run.approvalLevels = levels;
        run.lockedBy = memberId;
        period.status = PayrollPeriodStatusEnum.LOCKED;
        await manager.getRepository(PayrollPeriod).save(period);
        const saved = await manager.getRepository(PayrollRun).save(run);
        await this.auditRun(manager, actor, saved, 'locked', {
          approval_levels: levels,
          authority,
        });
        return saved;
      },
    );
  }

  async close(
    actor: AuthenticatedUser,
    periodId: number,
    expectedVersion: number,
  ) {
    if (hasPermission(actor.permissions, 'payroll:workflow-manage'))
      actor = narrowActorToPermissions(actor, ['payroll:workflow-manage']);
    return this.withRun(
      actor,
      periodId,
      expectedVersion,
      async (manager, period, run) => {
        if (
          period.status !== PayrollPeriodStatusEnum.LOCKED ||
          run.status !== 'LOCKED'
        )
          throw new ConflictException(
            'Lock payroll before closing the period.',
          );
        const evidenceRequired = run.reportContext?.source === 'CALCULATION';
        if (
          evidenceRequired &&
          (await this.settlements.balances(manager, run)).some(
            (item) =>
              item.employeeId && PayrollMoney.toCents(item.outstanding) !== 0n,
          )
        )
          throw new ConflictException(
            'Verify the outstanding salary payments before closing payroll.',
          );
        for (const result of run.results) {
          if (
            !evidenceRequired &&
            PayrollMoney.toCents(result.netSalary) > 0n &&
            !(await manager.getRepository(PublishedPayslip).existsBy({
              companyId: period.companyId,
              employeeId: result.employeeId,
              period: period.startDate.slice(0, 7),
              paymentStatus: PublishedPayslipPaymentStatus.PAID,
              reference: `RUN-${run.id}-${result.employeeId}`,
            }))
          )
            throw new ConflictException(
              'Record the confirmed payment for every published payslip before closing.',
            );
          for (const recovery of result.recoveries) {
            if (
              !(await manager.getRepository(EmployeeFinanceRepayment).existsBy({
                companyId: run.companyId,
                accountId: recovery.accountId,
                paymentReference: `PAYROLL-${run.id}-${recovery.accountId}`,
                amount: recovery.amount,
                status: EmployeeFinanceRepaymentStatusEnum.POSTED,
              }))
            )
              throw new ConflictException(
                'Reconcile the payroll loan and advance recoveries in Staff Finance before closing.',
              );
          }
        }
        period.status = PayrollPeriodStatusEnum.CLOSED;
        await manager.getRepository(PayrollPeriod).save(period);
        await this.auditRun(manager, actor, run, 'period_closed');
        return run;
      },
    );
  }

  async inputWorkspace(actor: AuthenticatedUser, employeeId: number) {
    const companyId = await this.employeeScope(actor, employeeId);
    const active = await this.dataSource
      .getRepository(EmployeePayrollEnrollment)
      .findOneBy({
        companyId,
        employeeId,
        status: EmployeePayrollEnrollmentStatusEnum.ACTIVE,
      });
    const inputs = await this.dataSource
      .getRepository(PayrollPeriodInput)
      .find({
        where: { companyId, employeeId },
        order: { id: 'DESC' },
        take: 50,
      });
    if (!active)
      return { inputs, periods: [], sourcePeriods: [], components: [] };
    const [periods, sourcePeriods, components] = await Promise.all([
      this.dataSource.getRepository(PayrollPeriod).find({
        where: {
          companyId,
          calendarId: active.calendarId,
          cutoffDate: MoreThanOrEqual(payrollBusinessDate()),
          status: In([
            PayrollPeriodStatusEnum.SCHEDULED,
            PayrollPeriodStatusEnum.OPEN,
          ]),
        },
        order: { sequence: 'ASC' },
        take: 12,
      }),
      this.dataSource.getRepository(PayrollPeriod).find({
        where: {
          companyId,
          calendarId: active.calendarId,
          status: In([
            PayrollPeriodStatusEnum.LOCKED,
            PayrollPeriodStatusEnum.CLOSED,
          ]),
        },
        order: { sequence: 'DESC' },
        take: 24,
      }),
      this.dataSource.getRepository(SalaryComponent).find({
        where: { companyId, status: PayrollRecordStatusEnum.ACTIVE },
        order: { name: 'ASC' },
      }),
    ]);
    return {
      inputs,
      periods: periods.map(({ id, name, cutoffDate }) => ({
        id,
        name,
        cutoffDate,
      })),
      sourcePeriods: sourcePeriods.map(({ id, name }) => ({ id, name })),
      components: components
        .filter(acceptsPeriodInput)
        .map(({ code, name, category }) => ({ code, name, category })),
    };
  }

  async inputHistory(
    actor: AuthenticatedUser,
    employeeId: number,
    page: number,
  ) {
    const companyId = await this.employeeScope(actor, employeeId);
    const pageSize = 20;
    const [rows, total] = await this.dataSource
      .getRepository(PayrollPeriodInput)
      .findAndCount({
        where: { companyId, employeeId },
        order: { id: 'DESC' },
        skip: (page - 1) * pageSize,
        take: pageSize,
      });
    const [periods, components] = await Promise.all([
      this.dataSource
        .getRepository(PayrollPeriod)
        .findBy({ companyId, id: In(rows.map((row) => row.periodId)) }),
      this.dataSource
        .getRepository(SalaryComponent)
        .findBy({ companyId, code: In(rows.map((row) => row.componentCode)) }),
    ]);
    return {
      total,
      pageSize,
      entries: rows.map((row) => ({
        ...row,
        periodName:
          periods.find((period) => period.id === row.periodId)?.name ?? '',
        componentName:
          components.find((component) => component.code === row.componentCode)
            ?.name ?? row.componentCode,
      })),
    };
  }

  async createInput(
    actor: AuthenticatedUser,
    employeeId: number,
    dto: PayrollPeriodInputDto,
  ) {
    const companyId = await this.employeeScope(actor, employeeId);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const period = await this.period(manager, companyId, dto.period_id);
      this.assertInputWindow(period);
      const enrollment = await manager
        .getRepository(EmployeePayrollEnrollment)
        .findOneBy({
          companyId,
          employeeId,
          calendarId: period.calendarId,
          status: EmployeePayrollEnrollmentStatusEnum.ACTIVE,
        });
      if (
        !enrollment ||
        enrollment.effectiveFrom > period.endDate ||
        (enrollment.effectiveTo && enrollment.effectiveTo < period.startDate)
      )
        throw new BadRequestException(
          'Choose a period covered by the employee’s active enrollment.',
        );
      const component = await manager.getRepository(SalaryComponent).findOneBy({
        companyId,
        code: dto.component_code,
        status: PayrollRecordStatusEnum.ACTIVE,
      });
      if (!component || !acceptsPeriodInput(component))
        throw new BadRequestException(
          'Choose an active component configured for individual period inputs.',
        );
      const amount = PayrollMoney.add(dto.amount);
      const reason = dto.reason.trim();
      if (PayrollMoney.toCents(amount) <= 0n || !reason)
        throw new BadRequestException('Enter a positive amount and a reason.');
      const reference = dto.reference?.trim() || null;
      const deduction =
        component.category === SalaryComponentCategoryEnum.DEDUCTION;
      if (
        component.category !== SalaryComponentCategoryEnum.EARNING &&
        !reference
      )
        throw new BadRequestException('Enter the authorization reference.');
      const repository = manager.getRepository(PayrollPeriodInput);
      if (component.code === 'ARREARS' || (deduction && dto.source_period_id)) {
        if (!dto.source_period_id || !reference)
          throw new BadRequestException(
            'A correction needs the source period and a unique reference.',
          );
        const source = await this.period(
          manager,
          companyId,
          dto.source_period_id,
        );
        const original = await manager
          .getRepository(PayrollRun)
          .findOneBy({ companyId, periodId: source.id, status: 'LOCKED' });
        if (
          source.calendarId !== period.calendarId ||
          source.endDate >= period.startDate ||
          !original?.results.some((result) => result.employeeId === employeeId)
        )
          throw new BadRequestException(
            'Choose an earlier finalized internal payroll that paid this employee.',
          );
        if (
          await repository.existsBy({
            companyId,
            employeeId,
            sourcePeriodId: source.id,
            reference,
          })
        )
          throw new ConflictException(
            'This correction reference is already recorded.',
          );
      } else if (dto.source_period_id) {
        throw new BadRequestException(
          'A source period is only used for arrears or deduction corrections.',
        );
      } else if (
        await repository.existsBy({
          companyId,
          employeeId,
          periodId: period.id,
          componentCode: component.code,
          status: In(['DRAFT', 'APPROVED']),
        })
      ) {
        throw new ConflictException(
          'This employee already has an input for this component and period.',
        );
      }
      const row = await repository.save(
        repository.create({
          companyId,
          periodId: period.id,
          employeeId,
          componentCode: component.code,
          amount,
          reason,
          status: 'DRAFT',
          requestedBy: this.access.ensureActorMembershipId(actor),
          approvedBy: null,
          sourcePeriodId: dto.source_period_id ?? null,
          reference,
        }),
      );
      await this.auditInput(manager, actor, row, 'drafted');
      return row;
    });
  }

  async decideInput(
    actor: AuthenticatedUser,
    employeeId: number,
    id: number,
    expectedVersion: number,
    approve: boolean,
  ) {
    const companyId = await this.employeeScope(actor, employeeId);
    const memberId = this.access.ensureActorMembershipId(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const repository = manager.getRepository(PayrollPeriodInput);
      const row = await repository.findOneBy({ companyId, employeeId, id });
      if (!row) throw new NotFoundException('Payroll input not found.');
      if (row.status !== 'DRAFT' || row.version !== expectedVersion)
        throw new ConflictException('Only the current draft can be changed.');
      if (approve) {
        this.assertInputWindow(
          await this.period(manager, companyId, row.periodId),
        );
        const hrManaged = hasPermission(
          actor.permissions,
          'payroll:workflow-manage',
        );
        if (row.requestedBy === memberId && !hrManaged)
          throw new ForbiddenException(
            'The preparer cannot approve this payroll input.',
          );
        if (hrManaged && row.requestedBy === memberId) {
          await this.employeeScope(
            narrowActorToPermissions(actor, ['payroll:workflow-manage']),
            employeeId,
          );
          const employee = await manager
            .getRepository(Employee)
            .findOneByOrFail({ company_id: companyId, id: employeeId });
          if (employee.company_user_id === memberId)
            throw new ForbiddenException(
              'You cannot approve a payroll input you prepared for yourself.',
            );
        }
        const component = await manager
          .getRepository(SalaryComponent)
          .findOneBy({ companyId, code: row.componentCode });
        if (!component || !acceptsPeriodInput(component))
          throw new ConflictException(
            'The component is no longer eligible for period inputs.',
          );
      } else if (row.requestedBy !== memberId) {
        throw new ForbiddenException(
          'Only the preparer may cancel this payroll input.',
        );
      }
      row.status = approve ? 'APPROVED' : 'CANCELLED';
      row.approvedBy = approve ? memberId : null;
      const saved = await repository.save(row);
      await this.auditInput(
        manager,
        actor,
        saved,
        approve ? 'approved' : 'cancelled',
      );
      return saved;
    });
  }

  private async calculateResults(
    manager: EntityManager,
    actor: AuthenticatedUser,
    period: PayrollPeriod,
  ) {
    const companyId = period.companyId;
    const rows = await manager
      .getRepository(EmployeePayrollEnrollment)
      .createQueryBuilder('enrollment')
      .innerJoinAndSelect('enrollment.employee', 'employee')
      .where({
        companyId,
        calendarId: period.calendarId,
        status: In([
          EmployeePayrollEnrollmentStatusEnum.ACTIVE,
          EmployeePayrollEnrollmentStatusEnum.ENDED,
        ]),
      })
      .andWhere(
        'enrollment.effectiveFrom <= :end AND (enrollment.effectiveTo IS NULL OR enrollment.effectiveTo >= :start)',
        { start: period.startDate, end: period.endDate },
      )
      .orderBy('enrollment.employeeId', 'ASC')
      .addOrderBy('enrollment.id', 'ASC')
      .getMany();
    const [settings, mappings, profiles, inputs, newEmployeePolicy] =
      await Promise.all([
        manager.getRepository(PayrollSettings).findOneByOrFail({ companyId }),
        manager.getRepository(PayrollAccountingMapping).find({
          where: { companyId },
          relations: { component: true },
          order: { id: 'ASC' },
        }),
        manager.getRepository(EmployeePayrollProfile).findBy({
          companyId,
          employeeId: In(rows.map((row) => row.employeeId)),
          payrollHold: true,
        }),
        manager.getRepository(PayrollPeriodInput).findBy({
          companyId,
          periodId: period.id,
          status: In(['DRAFT', 'APPROVED']),
        }),
        manager.getRepository(PayrollPolicy).findOneBy({
          companyId,
          policyKey: 'NEW_EMPLOYEE_PRORATION',
          isActive: true,
          treatment: 'NEXT_PERIOD',
        }),
      ]);
    if (inputs.some((input) => input.status === 'DRAFT'))
      throw new ConflictException(
        'Approve or cancel outstanding period inputs before calculating payroll.',
      );
    const held = new Set(profiles.map((profile) => profile.employeeId));
    const componentMappings = new Map(
      [...mappings]
        .reverse()
        .map((mapping) => [mapping.component?.code, mapping]),
    );
    const employeeInputs = new Map<number, PayrollPeriodInput[]>();
    for (const input of inputs) {
      if (!employeeInputs.has(input.employeeId))
        employeeInputs.set(input.employeeId, []);
      employeeInputs.get(input.employeeId)!.push(input);
    }
    const excluded = new Map(
      profiles.map((profile) => [
        profile.employeeId,
        profile.payrollHoldReason || 'Payroll hold',
      ]),
    );
    const payableRows = rows.filter((row) => !held.has(row.employeeId));
    if (!payableRows.length)
      throw new ConflictException('No enrollment is payable for this period.');
    const results: PayrollRunResult[] = [];
    const fingerprints: string[] = [];
    const legacyFingerprints: string[] = [];
    const setupCache: SetupReadinessCache = new Map();
    const isHoliday =
      settings.prorationMethod === PayrollProrationMethodEnum.WORKING_DAYS
        ? await loadPayrollHolidayLookup(manager, companyId)
        : undefined;
    const paidEmployees = new Set<number>();
    for (const row of payableRows) {
      const hireDate = row.employee.hire_date;
      if (
        newEmployeePolicy &&
        hireDate &&
        hireDate > period.startDate &&
        hireDate <= period.endDate &&
        newEmployeePolicy.effectiveFrom <= hireDate
      ) {
        excluded.set(row.employeeId, 'New joiner deferred to next payroll');
        continue;
      }
      const window = periodPayableDates(
        period,
        hireDate,
        row.effectiveFrom,
        row.effectiveTo,
        row.employee.exit_date,
      );
      if (window.from > window.to) {
        excluded.set(row.employeeId, 'Outside the payable dates');
        continue;
      }
      const versions = await manager
        .getRepository(EmployeeCompensationVersion)
        .createQueryBuilder('salary')
        .where({ companyId, employeeId: row.employeeId, status: In(PAYABLE) })
        .andWhere(
          'salary.effectiveFrom <= :end AND (salary.effectiveTo IS NULL OR salary.effectiveTo >= :start)',
          { start: window.from, end: window.to },
        )
        .orderBy('salary.effectiveFrom', 'ASC')
        .addOrderBy('salary.id', 'ASC')
        .getMany();
      const last = versions.at(-1);
      if (!last)
        throw new ConflictException(
          `Employee #${row.employeeId} has no approved salary in the payable period.`,
        );
      if (
        versions.some(
          (version) =>
            version.currency !== last.currency ||
            version.salaryStructureCode !== row.salaryStructureCode ||
            enrollmentFingerprint(version.componentOverrides) !==
              enrollmentFingerprint(last.componentOverrides),
        )
      )
        throw new ConflictException(
          `Employee #${row.employeeId} has a mid-period structure, currency or component change requiring a reviewed payroll correction.`,
        );
      let calculation: ReturnType<typeof calculatePayrollProration>;
      try {
        calculation = calculatePayrollProration(
          period,
          window,
          hireDate,
          versions,
          settings.prorationMethod,
          isHoliday,
        );
      } catch (error) {
        if (!(error instanceof ConflictException)) throw error;
        throw new ConflictException(
          `Employee #${row.employeeId}: ${error.message}`,
        );
      }
      if (!calculation.snapshot.eligibleDays) {
        excluded.set(row.employeeId, 'No payable days');
        continue;
      }
      if (paidEmployees.has(row.employeeId))
        throw new ConflictException(
          `Employee #${row.employeeId} has multiple payable enrollments in this period. Review the enrollment change before calculating payroll.`,
        );
      const { validation, fingerprint, legacyFingerprint } =
        await this.readiness.evaluate(
          actor,
          manager,
          row,
          calculation.snapshot.payableTo,
          {
            setupCache,
            periodCalculation: calculation,
            periodSalary: versions,
          },
        );
      if (
        !validation.compensationVersionId ||
        !validation.preview ||
        !validation.ready ||
        PayrollMoney.toCents(validation.preview.netPay) < 0n
      )
        throw new ConflictException(
          `Employee #${row.employeeId} is not ready for payroll. ${failedErrors(validation).join(' ')}`,
        );
      const lines = validation.preview.lines.map(toPayslipLine);
      const cashEarnings = PayrollMoney.add(
        ...validation.preview.lines
          .filter((line) => line.category === 'EARNING' && !line.nonCash)
          .map((line) => line.amount),
      );
      const deducted = PayrollMoney.add(
        ...validation.preview.lines
          .filter((line) => line.category === 'DEDUCTION')
          .map((line) => line.amount),
      );
      if (
        cashEarnings !== validation.preview.grossPay ||
        deducted !== validation.preview.totalDeductions ||
        PayrollMoney.add(deducted, validation.preview.netPay) !== cashEarnings
      ) {
        throw new ConflictException(
          `Payroll lines for employee #${row.employeeId} do not reconcile with the calculated totals.`,
        );
      }
      const recoveries = validation.deductions.flatMap((item) =>
        item.accountId
          ? [{ accountId: item.accountId, amount: item.amount }]
          : [],
      );
      const journal = lines.map((line) => {
        const mapping = componentMappings.get(line.code);
        if (!mapping)
          throw new ConflictException(
            `Configure the GL mapping for ${line.code}.`,
          );
        return {
          componentCode: line.code,
          debitAccountId: mapping.debitAccountId,
          creditAccountId: mapping.creditAccountId,
          amount: line.amount,
        };
      });
      results.push({
        employeeId: row.employeeId,
        enrollmentId: row.id,
        compensationVersionId: validation.compensationVersionId,
        compensationVersionIds: versions.map((version) => version.id),
        currency: last.currency,
        basicSalary: calculation.basicSalary,
        proration: calculation.snapshot,
        grossSalary: validation.preview.grossPay,
        totalDeductions: validation.preview.totalDeductions,
        netSalary: validation.preview.netPay,
        employerContributions: PayrollMoney.add(
          ...lines
            .filter((line) => line.category === Line.EMPLOYER_CONTRIBUTION)
            .map((line) => line.amount),
        ),
        lines,
        journal,
        recoveries,
        report: {
          identity: reportIdentity(row.employee, last.baseSalary),
          taxableIncome: validation.preview.taxableIncome,
          statutory: validation.statutoryDetails ?? [],
          components: Object.fromEntries(
            lines.flatMap((line) => {
              const component = componentMappings.get(line.code)?.component;
              return component
                ? [
                    [
                      line.code,
                      {
                        order: component.displayOrder,
                        group: component.reportGroup,
                        version: component.version,
                      },
                    ],
                  ]
                : [];
            }),
          ),
          corrections: (employeeInputs.get(row.employeeId) ?? []).map(
            ({
              componentCode: code,
              amount,
              reason,
              reference,
              sourcePeriodId,
            }) => ({
              code,
              amount,
              reason,
              reference,
              sourcePeriodId,
            }),
          ),
        },
      });
      fingerprints.push(fingerprint);
      legacyFingerprints.push(legacyFingerprint);
      paidEmployees.add(row.employeeId);
    }
    if (inputs.some((input) => !paidEmployees.has(input.employeeId)))
      throw new ConflictException(
        'An approved period input belongs to an employee omitted from this run.',
      );
    if (!results.length)
      throw new ConflictException(
        'No enrollment has payable days for this period.',
      );
    const [company, calendar, previous] = await Promise.all([
      manager.getRepository(Company).findOneByOrFail({ id: companyId }),
      manager
        .getRepository(PayrollCalendar)
        .findOneByOrFail({ companyId, id: period.calendarId }),
      manager
        .getRepository(PayrollPeriod)
        .createQueryBuilder('period')
        .innerJoin(
          PayrollRun,
          'run',
          'run.period_id = period.id AND run.company_id = period.company_id AND run.status = :locked',
          { locked: 'LOCKED' },
        )
        .where(
          'period.company_id = :companyId AND period.calendar_id = :calendarId AND period.sequence < :sequence',
          {
            companyId,
            calendarId: period.calendarId,
            sequence: period.sequence,
          },
        )
        .orderBy('period.sequence', 'DESC')
        .getOne(),
    ]);
    const reportContext: PayrollReportContext = {
      source: 'CALCULATION',
      company: company.name,
      calendar: calendar.name,
      period: {
        name: period.name,
        startDate: period.startDate,
        endDate: period.endDate,
        paymentDate: period.paymentDate,
      },
      previousPeriodId: previous?.id ?? null,
      movements: period.reportMovements,
      excluded: [
        ...new Map(
          rows
            .filter(
              (row) =>
                excluded.has(row.employeeId) &&
                !paidEmployees.has(row.employeeId),
            )
            .map((row) => [
              row.employeeId,
              {
                employeeId: row.employeeId,
                identity: reportIdentity(row.employee),
                reason: excluded.get(row.employeeId)!,
              },
            ]),
        ).values(),
      ],
    };
    const source = {
      results: results.map((result) => {
        const financial = { ...result };
        delete financial.report;
        return financial;
      }),
      inputs: inputs.map((item) => item.id).sort((a, b) => a - b),
    };
    const priorSource = {
      ...source,
      results: source.results.map((result) => ({
        ...result,
        proration: undefined,
      })),
    };
    return {
      results,
      reportContext,
      fingerprint: enrollmentFingerprint({
        ...source,
        results,
        reportContext,
        fingerprints,
      }),
      financialFingerprint: enrollmentFingerprint({ ...source, fingerprints }),
      priorFingerprint: enrollmentFingerprint({ ...priorSource, fingerprints }),
      legacyFingerprint: enrollmentFingerprint({
        ...priorSource,
        fingerprints: legacyFingerprints,
      }),
    };
  }

  private async assertUnchanged(
    manager: EntityManager,
    actor: AuthenticatedUser,
    period: PayrollPeriod,
    run: PayrollRun,
  ) {
    const {
      results,
      reportContext,
      fingerprint,
      financialFingerprint,
      priorFingerprint,
      legacyFingerprint,
    } = await this.calculateResults(manager, actor, period);
    if (
      fingerprint !== run.fingerprint &&
      (run.reportContext?.source === 'CALCULATION' ||
        !(
          run.results.some((result) => result.proration)
            ? [financialFingerprint]
            : [priorFingerprint, legacyFingerprint]
        ).includes(run.fingerprint))
    )
      throw new ConflictException(
        'Payroll source data changed after calculation. Recalculate and approve the new results.',
      );
    run.fingerprint = fingerprint;
    // Add the snapshot when a pre-existing, unlocked calculation is unchanged.
    // The already approved financial amounts are identical.
    run.results = results;
    run.reportContext = reportContext;
  }

  private async withRun(
    actor: AuthenticatedUser,
    periodId: number,
    expectedVersion: number,
    transition: (
      manager: EntityManager,
      period: PayrollPeriod,
      run: PayrollRun,
      memberId: number,
    ) => Promise<PayrollRun>,
  ) {
    const companyId = await this.companyRunScope(actor);
    const memberId = this.access.ensureActorMembershipId(actor);
    return this.dataSource.transaction('REPEATABLE READ', async (manager) => {
      await lockPayrollLifecycle(manager, companyId, false);
      const period = await this.period(manager, companyId, periodId);
      const run = await manager
        .getRepository(PayrollRun)
        .findOneBy({ companyId, periodId });
      if (!run || run.version !== expectedVersion)
        throw new ConflictException(
          'The payroll run changed. Reload before continuing.',
        );
      return transition(manager, period, run, memberId);
    });
  }

  private async configuredLevels(
    manager: EntityManager,
    companyId: number,
  ): Promise<PayrollRunApprovalLevel[]> {
    const workflow = await manager
      .getRepository(PayrollApprovalWorkflow)
      .findOne({
        where: {
          companyId,
          workflowType: PayrollApprovalWorkflowTypeEnum.PAYROLL_RUN,
          isActive: true,
        },
        relations: { levels: true },
      });
    return orderedLevels(workflow?.levels ?? []).map((level) => ({
      name: level.name as PayrollRunStage,
      levelOrder: level.levelOrder,
      approverType: level.approverType,
      roleId: level.roleId,
      companyUserId: level.companyUserId,
    }));
  }

  private async approvalLevels(manager: EntityManager, run: PayrollRun) {
    // Existing undecided runs pick up the current workflow. Finalized runs
    // keep their original decision and never acquire new stages retroactively.
    return (
      run.approvalLevels ??
      (run.status === 'CALCULATED'
        ? await this.configuredLevels(manager, run.companyId)
        : [])
    );
  }

  private async canDecideStage(
    manager: EntityManager,
    actor: AuthenticatedUser,
    run: PayrollRun,
    levels: PayrollRunApprovalLevel[],
    level: PayrollRunApprovalLevel,
  ) {
    const memberId = actor.companyMembershipId;
    const permission =
      level.name === 'Review' ? 'payroll:runs-review' : 'payroll:runs-approve';
    if (
      !memberId ||
      !hasPermission(actor.permissions, permission) ||
      run.preparedBy === memberId ||
      levels.some(
        ({ decision }) =>
          decision?.companyUserId === memberId && !decision.overrideReason,
      )
    )
      return false;
    const members = await loadActiveApprovalMembers(manager, run.companyId, [
      level,
    ]);
    return members.get(level)?.has(memberId) ?? false;
  }

  private canLock(actor: AuthenticatedUser, run: PayrollRun) {
    return (
      hasPermission(actor.permissions, 'payroll:workflow-manage') ||
      (run.status === 'APPROVED' &&
        run.preparedBy !== actor.companyMembershipId &&
        hasPermission(actor.permissions, 'payroll:runs-lock'))
    );
  }

  private async companyRunScope(actor: AuthenticatedUser) {
    const companyId = this.access.ensureActorCompanyId(actor);
    if (!((await this.access.getAccessibleEmployeeIds(actor)) === null))
      throw new ForbiddenException(
        'Company-wide employee access is required to process payroll.',
      );
    return companyId;
  }

  private async employeeScope(actor: AuthenticatedUser, employeeId: number) {
    const companyId = this.access.ensureActorCompanyId(actor);
    const employee = await this.dataSource
      .getRepository(Employee)
      .findOneBy({ company_id: companyId, id: employeeId });
    if (!employee) throw new NotFoundException('Employee not found.');
    await this.access.assertCanAccessEmployee(actor, employee);
    return companyId;
  }

  private async period(manager: EntityManager, companyId: number, id: number) {
    const period = await manager
      .getRepository(PayrollPeriod)
      .findOneBy({ companyId, id });
    if (!period) throw new NotFoundException('Payroll period not found.');
    return period;
  }

  private assertInputWindow(period: PayrollPeriod) {
    if (
      ![
        PayrollPeriodStatusEnum.SCHEDULED,
        PayrollPeriodStatusEnum.OPEN,
      ].includes(period.status) ||
      period.cutoffDate < payrollBusinessDate()
    )
      throw new ConflictException(
        'Select a payroll period still accepting inputs.',
      );
  }

  private auditRun(
    manager: EntityManager,
    actor: AuthenticatedUser,
    run: PayrollRun,
    action: string,
    details: Record<string, unknown> = {},
  ) {
    return this.audit.log(
      {
        actor,
        entityType: 'PAYROLL_RUN',
        entityId: run.id,
        action: `payroll.internal_run.${action}`,
        summary: {
          period_id: run.periodId,
          employee_count: run.results.length,
          status: run.status,
          ...details,
        },
      },
      manager,
    );
  }

  private auditInput(
    manager: EntityManager,
    actor: AuthenticatedUser,
    input: PayrollPeriodInput,
    action: string,
  ) {
    return this.audit.log(
      {
        actor,
        entityType: 'PAYROLL_PERIOD_INPUT',
        entityId: input.id,
        action: `payroll.period_input.${action}`,
        summary: {
          period_id: input.periodId,
          employee_id: input.employeeId,
          status: input.status,
        },
      },
      manager,
    );
  }
}

function reportIdentity(
  employee: Employee,
  monthlyBasic?: string,
): PayrollReportIdentity {
  return {
    number: employeePayrollNumber(employee),
    name: [employee.first_name, employee.middle_name, employee.last_name]
      .map((part) => part?.trim())
      .filter(Boolean)
      .join(' '),
    hireDate: employee.hire_date,
    exitDate: employee.exit_date,
    exitReason: employee.exit_reason,
    monthlyBasic,
  };
}

function toPayslipLine(item: {
  code: string;
  name: string;
  amount: string;
  category: string;
  nonCash?: true;
}): FinanceSalaryLine {
  const categories: Record<string, FinanceSalaryLine['category']> = {
    BASIC: Line.BASIC,
    PAYE: Line.PAYE,
    BONUS: Line.BONUS,
    COMMISSION: Line.BONUS,
    ARREARS: Line.ARREARS,
    OVERTIME: Line.OVERTIME,
    STAFF_LOAN: Line.LOAN,
    ADVANCE: Line.SALARY_ADVANCE,
    NSSF_EE: Line.PENSION,
    PSSSF_EE: Line.PENSION,
    NHIF_EE: Line.HEALTH_INSURANCE,
  };
  return {
    category: item.nonCash
      ? Line.NON_CASH_BENEFIT
      : item.category === 'EMPLOYER_CONTRIBUTION'
        ? Line.EMPLOYER_CONTRIBUTION
        : (categories[item.code] ??
          (item.category === 'DEDUCTION'
            ? Line.OTHER_DEDUCTION
            : Line.OTHER_EARNING)),
    code: item.code,
    label: item.name,
    amount: item.amount,
  };
}
