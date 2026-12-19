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
  ILike,
  In,
  LessThan,
  MoreThanOrEqual,
} from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { hasPermission } from '../../../../common/utils/permission.util';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import { loadPayrollExitDates } from './payroll-exit-dates';
import { EmployeeDeductionsService } from './employee-deductions.service';
import { FinalSettlementPostingService } from './final-settlement-posting.service';
import {
  financialFingerprint,
  settlementPayrollSources,
  sumSettlementInputs,
  type FinalSettlementPreviewInput,
} from './final-settlement-source';
import { authorizeCompanyAction } from '../../../../common/authorization/company-action-authorization';
import { User } from '../../../users/entities/user.entity';
import { Company } from '../../../companies/entities/company.entity';
import { CompanyUser } from '../../../companies/entities/company-user.entity';
import { NotificationCategoryEnum } from '../../../notifications/enums/notification-category.enum';
import { NotificationPriorityEnum } from '../../../notifications/enums/notification-priority.enum';
import { NotificationsService } from '../../../notifications/notifications.service';
import { ActionItemsService } from '../../action-inbox/action-items.service';
import { ActionItem } from '../../action-inbox/entities/action-item.entity';
import { ActionItemStatusEnum } from '../../action-inbox/enums/action-item-status.enum';
import { ActionItemTypeEnum } from '../../action-inbox/enums/action-item-type.enum';
import { EmployeeFinanceRepayment } from '../../employee-finance/entities/employee-finance-account.entities';
import { EmployeeFinanceRepaymentStatusEnum } from '../../employee-finance/employee-finance.enums';
import {
  EmployeeCompensationVersion,
  EmployeeCompensationVersionStatusEnum,
} from '../../employee-movements/entities/employee-compensation-version.entity';
import { Employee } from '../../employees/entities/employee.entity';
import { employeePayrollNumber } from '../../employees/employee-payroll-source';
import { employeeNumberMatches } from '../../employees/employee-number-lookup';
import { HrAccessService } from '../../shared/hr-access.service';
import {
  addDaysToDateOnly,
  getMembershipPermissions,
} from '../../shared/hr.utils';
import {
  PayrollMovementDto,
  PayrollPeriodInputDto,
  PayrollSettlementDto,
  ReviewPayrollPaymentMonthsDto,
  WithdrawPayrollPaymentMonthReviewDto,
  PayrollStatementDto,
} from '../dto/payroll-run.dto';
import { EmployeePayrollEnrollment } from '../entities/employee-payroll-enrollment.entities';
import { EmployeePayrollProfile } from '../entities/employee-payroll-profile.entity';
import { PayrollAccountingMapping } from '../entities/payroll-accounting.entities';
import { PayrollApprovalWorkflow } from '../entities/payroll-approval.entities';
import { PayrollAuditLog } from '../entities/payroll-audit-log.entity';
import { PayrollEnrollmentInputs } from '../entities/payroll-enrollment-inputs.entity';
import { loadGradeCatalog } from './payroll-grade-timeline';
import {
  PayrollCalendar,
  PayrollPeriod,
} from '../entities/payroll-calendar.entities';
import {
  loadPayrollPolicyTimeline,
  payrollPolicyOn,
} from './payroll-policy-timeline';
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
  findSalaryComponentOn,
  resolveEarningRules,
} from './payroll-earning-rules';
import {
  EmployeePayrollEnrollmentStatusEnum,
  NegativeNetSalaryPolicyEnum,
  DEFAULT_PAYROLL_CARRY_FORWARD_RULES,
  PayrollApprovalWorkflowTypeEnum,
  PayrollPeriodStatusEnum,
  PayrollProrationMethodEnum,
  PayrollRecordStatusEnum,
  SalaryComponentCategoryEnum,
  SalaryComponentCalculationEnum,
  StatutorySchemeTypeEnum,
  SalaryComponentFrequencyEnum,
  type PayrollRunStage,
} from '../payroll.enums';
import {
  EnrollmentReadinessService,
  enrollmentFingerprint,
  type SetupReadinessCache,
} from './enrollment-readiness.service';
import { failedErrors } from './enrollment-validation';
import { orderedLevels } from './enrollment-approval';
import {
  acceptsPeriodInput,
  periodInputAmount,
  takesDailyInput,
} from './employee-payroll-components.service';
import { PayrollAuditService } from './payroll-audit.service';
import { PayrollArrearsService } from './payroll-arrears.service';
import { lockPayrollLifecycle } from './payroll-change-window';
import { requireOpeningBalance } from '../opening-balances/opening-balance-workflow.service';
import { synchronizePayrollLedger } from './payroll-ledger-posting';
import {
  DEFAULT_PAYROLL_REFERENCE_FORMAT,
  payrollRunReference,
  earningsRounding,
  periodSettings,
} from './payroll-period-settings';
import {
  PayrollWageAdjustmentsService,
  wagesPayable,
} from './payroll-wage-adjustments.service';
import { PayrollMoney } from './payroll-money.util';
import {
  loadPayrollHolidayLookup,
  loadPayrollScheduledWorkDates,
} from './payroll-non-working-days';
import {
  calculatePayrollProration,
  periodPayableDates,
} from './payroll-proration';
import { buildPayrollRunReport } from './payroll-run-report';
import { loadPayrollAdjustmentReport } from './payroll-adjustment-report';
import {
  allocatePayrollOrganization,
  loadPayrollOrganizationHistory,
} from './payroll-organization-allocation';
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
    private readonly employeeDeductions: EmployeeDeductionsService,
    private readonly finalSettlementPosting: FinalSettlementPostingService,
    private readonly actions: ActionItemsService,
    private readonly notifications: NotificationsService,
    private readonly wages: PayrollWageAdjustmentsService,
    private readonly arrears: PayrollArrearsService,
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
        if (!run || run.status === 'CANCELLED')
          throw new NotFoundException(
            'Calculate payroll for this period before downloading the report.',
          );
        const [user, previous, balances, payslips, adjustments] =
          await Promise.all([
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
            loadPayrollAdjustmentReport(manager, period, printedAt),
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
            adjustments,
            reference: run.reportContext?.settings
              ? payrollRunReference(
                  run.reportContext.settings.referenceFormat,
                  run,
                  period,
                )
              : undefined,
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
          `(employee.payroll_external_number=:number OR (employee.payroll_external_number IS NULL AND ${employeeNumberMatches('employee', ':number')}))`,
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

  async reviewPaymentMonths(
    actor: AuthenticatedUser,
    periodId: number,
    dto: ReviewPayrollPaymentMonthsDto,
  ) {
    actor = narrowActorToPermissions(actor, ['payroll:payments-confirm']);
    const companyId = await this.companyRunScope(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const { run } = await this.lockedSettlementRun(
        manager,
        companyId,
        periodId,
      );
      return this.settlements.reviewPaymentMonths(manager, actor, run, dto);
    });
  }

  async withdrawPaymentMonthReview(
    actor: AuthenticatedUser,
    periodId: number,
    dto: WithdrawPayrollPaymentMonthReviewDto,
  ) {
    actor = narrowActorToPermissions(actor, ['payroll:payments-confirm']);
    const companyId = await this.companyRunScope(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const { run } = await this.lockedSettlementRun(
        manager,
        companyId,
        periodId,
      );
      return this.settlements.withdrawPaymentMonthReview(
        manager,
        actor,
        run,
        dto,
      );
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
    const needsNetPayReview = run.results.some(
      (result) => PayrollMoney.toCents(result.netSalary) < 0n,
    );
    const reference = payrollRunReference(
      run.reportContext?.settings?.referenceFormat,
      run,
      period,
    );
    const canDecide =
      run.status === 'CALCULATED' && pending && !needsNetPayReview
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
        run.status === 'CALCULATED' &&
        !needsNetPayReview &&
        pending &&
        hasPermission(actor.permissions, 'payroll:workflow-override'),
      ),
      canLock:
        period.status === PayrollPeriodStatusEnum.PROCESSING &&
        !needsNetPayReview &&
        !pending &&
        this.canLock(actor, run),
    };
    if (run.status === 'CANCELLED')
      return {
        ...run,
        reference,
        results: [],
        workflow: { ...workflow, levels: [] },
      };
    if (run.status !== 'LOCKED')
      return { ...run, reference, needsNetPayReview, workflow };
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
      reference,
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
          transferredAmount: salaryBalances.get(result.employeeId)?.transferred,
          correctionReference: salaryBalances.get(result.employeeId)
            ?.correctionReference,
        };
      }),
    };
  }

  async calculate(
    actor: AuthenticatedUser,
    periodId: number,
    expectedVersion: number,
    automatic = false,
  ) {
    const companyId = await this.companyRunScope(actor);
    const preparedBy = this.access.ensureActorMembershipId(actor);
    return this.dataSource.transaction('REPEATABLE READ', async (manager) => {
      await lockPayrollLifecycle(manager, companyId, false);
      const period = await this.period(manager, companyId, periodId);
      const settings = await manager
        .getRepository(PayrollSettings)
        .findOneByOrFail({ companyId });
      const schedule = periodSettings(period, settings);
      if (schedule.beforeOpeningPeriod)
        throw new ConflictException(
          'This period is before the first live payroll period.',
        );
      await requireOpeningBalance(manager, companyId, periodId);
      if (
        automatic &&
        (settings.automaticPreparerId !== preparedBy ||
          period.status !== PayrollPeriodStatusEnum.OPEN ||
          schedule.processingDate > payrollBusinessDate())
      )
        throw new ConflictException(
          'This period is no longer due for automatic calculation.',
        );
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
      if (existing?.status === 'LOCKED')
        throw new ConflictException(
          'Locked payroll requires a linked correction.',
        );
      if ((existing?.version ?? 0) !== expectedVersion)
        throw new ConflictException(
          'The payroll run changed. Reload before calculating again.',
        );
      const approvalLevels =
        (existing?.status !== 'CANCELLED'
          ? existing?.approvalLevels?.map(
              ({ name, levelOrder, approverType, roleId, companyUserId }) => ({
                name,
                levelOrder,
                approverType,
                roleId,
                companyUserId,
              }),
            )
          : undefined) ?? (await this.configuredLevels(manager, companyId));
      if (
        settings.payrollApprovalRequired &&
        !approvalLevels.some(({ name }) => name === 'Approval')
      )
        throw new ConflictException(
          'Configure a payroll approver in Accounting & approvals. Cancel any existing calculation before applying a new workflow.',
        );
      if (hasPermission(actor.permissions, 'payroll:arrears-prepare')) {
        await this.arrears.prepareClosedLeaveCorrections(
          manager,
          actor,
          period,
        );
        await this.arrears.prepareClosedAttendanceCorrections(
          manager,
          actor,
          period,
        );
        await this.arrears.prepareClosedAttendanceDeductionCorrections(
          manager,
          actor,
          period,
        );
        await this.arrears.prepareClosedOvertimeCorrections(
          manager,
          actor,
          period,
        );
      }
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
      period.automaticCalculationError = null;
      await manager.getRepository(PayrollPeriod).save(period);
      await this.auditRun(manager, actor, run, 'calculated', {
        approval_levels: approvalLevels,
        previous_calculation_version: existing?.version ?? null,
        automatic,
      });
      await this.syncApprovalActions(
        manager,
        run,
        results.some((result) => PayrollMoney.toCents(result.netSalary) < 0n)
          ? []
          : approvalLevels,
      );
      return run;
    });
  }

  async cancelCalculation(
    actor: AuthenticatedUser,
    periodId: number,
    version: number,
    reason: string,
  ) {
    return this.withRun(
      actor,
      periodId,
      version,
      async (manager, period, run) => {
        if (
          period.status !== PayrollPeriodStatusEnum.PROCESSING ||
          !['CALCULATED', 'APPROVED'].includes(run.status)
        )
          throw new ConflictException(
            'Only an unposted payroll calculation can be cancelled.',
          );
        if (
          run.status === 'APPROVED' &&
          !hasPermission(actor.permissions, 'payroll:runs-approve') &&
          !hasPermission(actor.permissions, 'payroll:workflow-manage')
        )
          throw new ForbiddenException(
            'Approval or workflow management permission is required to cancel an approved calculation.',
          );
        const [posted] = await manager.query<{ exists: boolean }[]>(
          `
        SELECT EXISTS (SELECT 1 FROM payroll_arrears_allocations WHERE (company_id,run_id) = ($1,$2))
          OR EXISTS (SELECT 1 FROM payroll_deduction_allocations WHERE (company_id,run_id) = ($1,$2)) AS exists`,
          [run.companyId, run.id],
        );
        if (
          posted.exists ||
          run.results.some(({ publishedPayslipId }) => publishedPayslipId)
        )
          throw new ConflictException(
            'Posted payroll requires a linked correction.',
          );
        const previousStatus = run.status;
        run.status = 'CANCELLED';
        period.status = PayrollPeriodStatusEnum.OPEN;
        const saved = await manager.getRepository(PayrollRun).save(run);
        await manager.getRepository(PayrollPeriod).save(period);
        await this.syncApprovalActions(manager, saved, []);
        await this.auditRun(manager, actor, saved, 'calculation_cancelled', {
          previousStatus,
          reason: reason.trim(),
        });
        return { ...saved, results: [] };
      },
    );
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
        this.assertPayable(run);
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
        await this.syncApprovalActions(manager, saved, levels);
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
        await requireOpeningBalance(manager, period.companyId, period.id);
        const levels = await this.approvalLevels(manager, run);
        if (levels.some((level) => !level.decision))
          throw new ConflictException(
            'Complete the assigned payroll stages before locking.',
          );
        if (
          run.reportContext?.settings?.approvalRequired &&
          !levels.some(({ name, decision }) => name === 'Approval' && decision)
        )
          throw new ConflictException(
            'A payroll approval is required before locking.',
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
        this.assertPayable(run);
        const reference = payrollRunReference(
          run.reportContext?.settings?.referenceFormat,
          run,
          period,
        );
        const administrativeHolds = await manager
          .getRepository(EmployeePayrollProfile)
          .findBy({
            companyId: period.companyId,
            employeeId: In(
              run.results
                .filter(
                  (result) =>
                    !result.wageAdjustment?.hold &&
                    PayrollMoney.toCents(result.netSalary) > 0n,
                )
                .map((result) => result.employeeId),
            ),
            payrollHold: true,
          });
        if (administrativeHolds.length)
          throw new ConflictException(
            'Resolve existing payroll hold flags by authorizing a wage hold for this period or clearing the administrative hold before locking.',
          );
        await this.wages.post(manager, run);
        await this.arrears.post(manager, run);
        for (const result of run.results) {
          const published = await this.payslips.publish(
            actor,
            {
              employee_id: result.employeeId,
              reference: `${reference}-${result.employeeId}`,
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
            result.wageAdjustment,
            run.id,
            {
              start: period.startDate,
              end: period.endDate,
              scheduledPaymentDate: period.paymentDate,
              financialYearStartMonth: run.reportContext?.settings
                ?.financialYear
                ? Number(
                    run.reportContext.settings.financialYear.from.slice(5, 7),
                  )
                : undefined,
              result,
            },
          );
          result.publishedPayslipId = published.id;
          if (result.leaveEncashmentIds?.length)
            await manager.query(
              `
            UPDATE leave_encashment_requests SET payroll_run_id=$1,payroll_result_id=$2,updated_at=now()
            WHERE company_id=$3 AND employee_id=$4 AND internal_payroll_period_id=$5 AND id=ANY($6::int[])
          `,
              [
                run.id,
                published.id,
                run.companyId,
                result.employeeId,
                period.id,
                result.leaveEncashmentIds,
              ],
            );
          if (
            !PayrollMoney.toCents(wagesPayable(result)) &&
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
        if (run.reportContext?.settings) {
          const { processingDate, financialYear, taxYear } =
            run.reportContext.settings;
          period.readinessSnapshot = {
            ...period.readinessSnapshot,
            payrollSchedule: { processingDate, financialYear, taxYear },
          };
        }
        await this.employeeDeductions.reserve(manager, run);
        await this.finalSettlementPosting.linkRun(
          manager,
          actor,
          run,
          period.paymentDate,
        );
        await manager.getRepository(PayrollPeriod).save(period);
        const saved = await manager.getRepository(PayrollRun).save(run);
        await synchronizePayrollLedger(manager, run.companyId, 20, {
          kind: 'RUN',
          key: String(saved.id),
        });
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
        const salaryBalances = (
          await this.settlements.balances(manager, run)
        ).filter((item) => item.employeeId);
        if (
          evidenceRequired &&
          salaryBalances.some(
            (item) => PayrollMoney.toCents(item.outstanding) !== 0n,
          )
        )
          throw new ConflictException(
            'Verify the outstanding salary payments before closing payroll.',
          );
        for (const result of run.results) {
          if (
            !evidenceRequired &&
            !salaryBalances.some(
              (item) =>
                item.employeeId === result.employeeId &&
                item.correctionReference,
            ) &&
            PayrollMoney.toCents(wagesPayable(result)) > 0n &&
            !(await manager.getRepository(PublishedPayslip).existsBy({
              companyId: period.companyId,
              employeeId: result.employeeId,
              period: period.startDate.slice(0, 7),
              paymentStatus: PublishedPayslipPaymentStatus.PAID,
              ...(result.publishedPayslipId
                ? { id: result.publishedPayslipId }
                : {
                    reference: `${payrollRunReference(run.reportContext?.settings?.referenceFormat, run, period)}-${result.employeeId}`,
                  }),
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
      this.dataSource
        .getRepository(SalaryComponent)
        .find({
          where: { companyId, status: PayrollRecordStatusEnum.ACTIVE },
          order: { name: 'ASC' },
        })
        .then((rows) =>
          resolveEarningRules(
            this.dataSource.manager,
            rows,
            payrollBusinessDate(),
          ),
        ),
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
        .filter(
          (component) =>
            acceptsPeriodInput(component) &&
            !managedAdjustmentComponent(component),
        )
        .map((component) => ({
          code: component.code,
          name: component.name,
          category: component.category,
          paidPerDay: takesDailyInput(component),
          dailyRate: component.calculationConfig?.daily_rate || null,
          dailyRateLocked:
            Boolean(component.calculationConfig?.daily_rate) &&
            !component.allowEmployeeOverride,
          oncePerYear:
            component.frequency === SalaryComponentFrequencyEnum.ANNUAL,
        })),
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

  async importApprovedEarnings(
    actor: AuthenticatedUser,
    periodId: number,
    dto: import('../dto/payroll-run.dto').ImportApprovedEarningsDto,
  ) {
    const companyId = this.access.ensureActorCompanyId(actor);
    const source = dto.source.toUpperCase();
    if (source === 'MANUAL' || source === 'HRMS_REWARD')
      throw new BadRequestException('Use an external earnings source code.');
    const employeeIds = [
      ...new Set(dto.entries.map(({ employee_id }) => employee_id)),
    ];
    await Promise.all(
      employeeIds.map((employeeId) => this.employeeScope(actor, employeeId)),
    );
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const period = await this.period(manager, companyId, periodId);
      const repository = manager.getRepository(PayrollPeriodInput);
      const created: number[] = [];
      const existing: number[] = [];
      for (const entry of dto.entries) {
        const reference = `IMPORT:${source}:${entry.source_reference.toUpperCase()}`;
        const prior = await repository.findOneBy({ companyId, reference });
        if (prior) {
          if (
            prior.periodId !== periodId ||
            prior.employeeId !== entry.employee_id ||
            prior.componentCode !== entry.component_code ||
            prior.earnedOn !== (entry.earned_on ?? null) ||
            PayrollMoney.toCents(prior.amount) !==
              PayrollMoney.toCents(entry.amount)
          ) {
            throw new ConflictException(
              `Source record ${entry.source_reference} was already imported with different payroll details.`,
            );
          }
          existing.push(prior.id);
          continue;
        }
        const component = await findSalaryComponentOn(
          manager,
          { companyId, code: entry.component_code },
          entry.earned_on ?? period.startDate,
        );
        if (
          !component ||
          component.category !== SalaryComponentCategoryEnum.EARNING ||
          component.calculationMethod !==
            SalaryComponentCalculationEnum.VARIABLE ||
          !acceptsPeriodInput(component) ||
          managedAdjustmentComponent(component)
        ) {
          throw new BadRequestException(
            `${entry.component_code} must be an approved variable earning for this period.`,
          );
        }
        const input = await this.createInput(
          actor,
          entry.employee_id,
          {
            period_id: periodId,
            component_code: entry.component_code,
            earned_on: entry.earned_on,
            amount: entry.amount,
            reference,
            reason: `Approved ${dto.source} earning ${entry.source_reference}`,
          },
          manager,
        );
        created.push(input.id);
      }
      return { created, existing };
    });
  }

  async createInput(
    actor: AuthenticatedUser,
    employeeId: number,
    dto: PayrollPeriodInputDto,
    transactionManager?: EntityManager,
  ) {
    const companyId = await this.employeeScope(actor, employeeId);
    const stage = async (manager: EntityManager) => {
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
      const component = await findSalaryComponentOn(
        manager,
        {
          companyId,
          code: dto.component_code,
          status: PayrollRecordStatusEnum.ACTIVE,
        },
        dto.earned_on ?? period.startDate,
      );
      if (!component || !acceptsPeriodInput(component))
        throw new BadRequestException(
          'Choose an active component configured for individual period inputs.',
        );
      if (
        dto.earned_on &&
        (component.category !== SalaryComponentCategoryEnum.EARNING ||
          dto.earned_on < period.startDate ||
          dto.earned_on > period.endDate ||
          dto.earned_on < enrollment.effectiveFrom ||
          (enrollment.effectiveTo && dto.earned_on > enrollment.effectiveTo))
      ) {
        throw new BadRequestException(
          'Choose an earning date within the selected period and active enrollment.',
        );
      }
      const { amount, quantity, rate } = periodInputAmount(component, dto);
      const reason = dto.reason.trim();
      if (!reason) throw new BadRequestException('Enter a reason.');
      const reference = dto.reference?.trim() || null;
      if (
        !transactionManager &&
        reference?.toUpperCase().startsWith('IMPORT:')
      ) {
        throw new BadRequestException(
          'Use the approved earnings import for this source reference.',
        );
      }
      if (
        !transactionManager &&
        reference?.toUpperCase().startsWith('HRMS-REWARD-')
      ) {
        throw new BadRequestException(
          'Reward input references are assigned by the employee reward workflow.',
        );
      }
      assertEarningInputSource(component, reference);
      const deduction =
        component.category === SalaryComponentCategoryEnum.DEDUCTION;
      if (
        !transactionManager &&
        (managedAdjustmentComponent(component) ||
          (deduction && dto.source_period_id))
      ) {
        throw new BadRequestException(
          'Record arrears and recoveries in the payroll adjustment register.',
        );
      }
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
      } else if (takesDailyInput(component)) {
        // An employee can have several trips in a period, each paid once.
        if (!reference)
          throw new BadRequestException(
            'Enter the reference of the authorized trip.',
          );
        if (
          await repository.existsBy({
            companyId,
            employeeId,
            componentCode: component.code,
            reference: ILike(reference.replace(/[\\%_]/g, '\\$&')),
            status: In(['DRAFT', 'APPROVED']),
          })
        )
          throw new ConflictException(
            `${component.name} is already recorded for trip ${reference}.`,
          );
      } else if (
        component.frequency === SalaryComponentFrequencyEnum.ANNUAL &&
        (await this.paidInYear(manager, period, employeeId, component.code))
      ) {
        throw new ConflictException(
          `${component.name} is paid once a year and this employee already has one for ${period.startDate.slice(0, 4)}.`,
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
          quantity,
          rate,
          reason,
          earnedOn: dto.earned_on ?? null,
          status: 'DRAFT',
          requestedBy: this.access.ensureActorMembershipId(actor),
          approvedBy: null,
          sourcePeriodId: dto.source_period_id ?? null,
          reference,
        }),
      );
      await this.auditInput(manager, actor, row, 'drafted');
      return row;
    };
    return transactionManager
      ? stage(transactionManager)
      : this.dataSource.transaction(stage);
  }

  private paidInYear(
    manager: EntityManager,
    period: PayrollPeriod,
    employeeId: number,
    componentCode: string,
  ) {
    const year = period.startDate.slice(0, 4);
    return manager
      .getRepository(PayrollPeriodInput)
      .createQueryBuilder('input')
      .innerJoin(PayrollPeriod, 'period', 'period.id = input.periodId')
      .where({
        companyId: period.companyId,
        employeeId,
        componentCode,
        status: In(['DRAFT', 'APPROVED']),
      })
      .andWhere('period.startDate BETWEEN :from AND :to', {
        from: `${year}-01-01`,
        to: `${year}-12-31`,
      })
      .getExists();
  }

  async cancelExpiredRewardInput(
    actor: AuthenticatedUser,
    row: PayrollPeriodInput,
    manager: EntityManager,
  ) {
    const companyId = await this.employeeScope(actor, row.employeeId);
    if (
      row.companyId !== companyId ||
      !row.reference?.startsWith('HRMS-REWARD-') ||
      !['DRAFT', 'APPROVED'].includes(row.status)
    ) {
      throw new ConflictException(
        'Only an unprocessed reward input can be carried forward.',
      );
    }
    const period = await this.period(manager, companyId, row.periodId);
    if (
      this.acceptingInputs(period) ||
      (await manager.existsBy(PayrollRun, {
        companyId,
        periodId: row.periodId,
      }))
    ) {
      throw new ConflictException(
        'Carry-forward requires a closed input window and no calculated payroll.',
      );
    }
    row.status = 'CANCELLED';
    const saved = await manager.save(row);
    await this.auditInput(manager, actor, saved, 'cancelled');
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
        const inputPeriod = await this.period(manager, companyId, row.periodId);
        const component = await findSalaryComponentOn(
          manager,
          { companyId, code: row.componentCode },
          row.earnedOn ?? inputPeriod.startDate,
        );
        if (!component || !acceptsPeriodInput(component))
          throw new ConflictException(
            'The component is no longer eligible for period inputs.',
          );
        assertEarningInputSource(component, row.reference);
        if (takesDailyInput(component)) {
          periodInputAmount(component, {
            amount: row.amount,
            days: row.quantity ?? undefined,
            daily_rate: row.rate ?? undefined,
          });
        }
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

  async previewFinalPayroll(
    manager: EntityManager,
    actor: AuthenticatedUser,
    period: PayrollPeriod,
    preview: FinalSettlementPreviewInput,
  ) {
    const { results } = await this.calculateResults(
      manager,
      actor,
      period,
      preview,
    );
    return results[0];
  }

  private async calculateResults(
    manager: EntityManager,
    actor: AuthenticatedUser,
    period: PayrollPeriod,
    preview?: FinalSettlementPreviewInput,
  ) {
    const companyId = period.companyId;
    const calendar = await manager
      .getRepository(PayrollCalendar)
      .findOneByOrFail({ companyId, id: period.calendarId });
    const rows = await manager
      .getRepository(EmployeePayrollEnrollment)
      .createQueryBuilder('enrollment')
      .innerJoinAndSelect('enrollment.employee', 'employee')
      .where({
        companyId,
        ...(preview && { employeeId: preview.employeeId }),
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
    const [
      settings,
      mappings,
      rawInputs,
      newEmployeePolicies,
      finalSettlements,
    ] = await Promise.all([
      manager.getRepository(PayrollSettings).findOneByOrFail({ companyId }),
      manager.getRepository(PayrollAccountingMapping).find({
        where: { companyId },
        relations: { component: true },
        order: { id: 'ASC' },
      }),
      manager.getRepository(PayrollPeriodInput).findBy({
        companyId,
        periodId: period.id,
        ...(preview && { employeeId: preview.employeeId }),
        status: In(['DRAFT', 'APPROVED']),
      }),
      loadPayrollPolicyTimeline(
        manager,
        companyId,
        ['NEW_EMPLOYEE_PRORATION'],
        period.endDate,
      ),
      preview ? Promise.resolve([]) : settlementPayrollSources(manager, period),
    ]);
    const specialEmployees = new Set(
      finalSettlements
        .filter((item) => item.route !== 'REGULAR')
        .map((item) => item.employee_id),
    );
    const regularSettlements = new Map(
      finalSettlements
        .filter((item) => item.route === 'REGULAR')
        .map((item) => [item.employee_id, item]),
    );
    const inputs = rawInputs.filter(
      (row) => !specialEmployees.has(row.employeeId),
    );
    if (inputs.some((input) => input.status === 'DRAFT'))
      throw new ConflictException(
        'Approve or cancel outstanding period inputs before calculating payroll.',
      );
    const componentMappings = new Map(
      [...mappings]
        .reverse()
        .map((mapping) => [mapping.component?.code, mapping]),
    );
    const calculationComponents = new Map(
      (
        await resolveEarningRules(
          manager,
          mappings.flatMap(({ component }) => (component ? [component] : [])),
          period.startDate,
        )
      ).map((component) => [component.code, component]),
    );
    const employeeInputs = new Map<number, PayrollPeriodInput[]>();
    for (const input of inputs) {
      if (!employeeInputs.has(input.employeeId))
        employeeInputs.set(input.employeeId, []);
      employeeInputs.get(input.employeeId)!.push(input);
    }
    const rewardInputs = inputs.filter(({ reference }) =>
      reference?.startsWith('HRMS-REWARD-'),
    );
    const rewardAllocations: NonNullable<
      PayrollRunResult['rewardAllocations']
    > = rewardInputs.length
      ? await manager.query(
          `SELECT r.id AS "recipientId", r.case_id AS "caseId", r.employee_id AS "employeeId",
          r.payroll_input_id AS "inputId", r.amount::text AS amount, i.component_code AS "componentCode", c.policy->>'currency' AS currency
        FROM engagement_recipients r
        JOIN engagement_cases reward ON reward.id = r.case_id AND reward.company_id = r.company_id
        JOIN engagement_category_versions c ON c.id = reward.category_id AND c.company_id = reward.company_id
        JOIN employee_payroll_period_inputs i ON i.id = r.payroll_input_id AND i.company_id = r.company_id AND i.employee_id = r.employee_id
        WHERE r.company_id = $1 AND r.payroll_input_id = ANY($2::int[]) AND reward.kind = 'REWARD'
        ORDER BY r.id`,
          [companyId, rewardInputs.map(({ id }) => id)],
        )
      : [];
    for (const input of rewardInputs) {
      const allocated = rewardAllocations.filter(
        ({ inputId }) => inputId === input.id,
      );
      if (
        !allocated.length ||
        PayrollMoney.add(...allocated.map(({ amount }) => amount)) !==
          PayrollMoney.add(input.amount)
      ) {
        throw new ConflictException(
          'An employee reward payroll input does not reconcile with its approved allocations.',
        );
      }
    }
    const excluded = new Map<number, string>();
    const payableByEmployee = new Map<number, EmployeePayrollEnrollment[]>();
    for (const row of rows) {
      if (specialEmployees.has(row.employeeId)) continue;
      const assignments = payableByEmployee.get(row.employeeId) ?? [];
      assignments.push(row);
      payableByEmployee.set(row.employeeId, assignments);
    }
    const overlappingPeriodIds = [...payableByEmployee.values()]
      .filter((assignments) => assignments.length > 1)
      .flatMap((assignments) => assignments.map(({ id }) => id));
    const enrollmentInputs = new Map(
      overlappingPeriodIds.length
        ? (
            await manager.getRepository(PayrollEnrollmentInputs).findBy({
              enrollmentId: In(overlappingPeriodIds),
            })
          ).map(({ enrollmentId, payload }) => [
            enrollmentId,
            enrollmentFingerprint(payload),
          ])
        : [],
    );
    const payableRows = [...payableByEmployee.values()].flatMap(
      (assignments) => {
        if (assignments.length === 1) return assignments;
        assignments.sort((a, b) =>
          a.effectiveFrom.localeCompare(b.effectiveFrom),
        );
        const last = assignments.at(-1)!;
        const structureChanged = assignments.some(
          (row) => row.salaryStructureCode !== last.salaryStructureCode,
        );
        const compatible =
          structureChanged &&
          assignments
            .slice(0, -1)
            .every(
              (row, index) =>
                row.effectiveTo &&
                addDaysToDateOnly(row.effectiveTo, 1) ===
                  assignments[index + 1].effectiveFrom &&
                row.paymentMethod === last.paymentMethod &&
                row.bankAccountId === last.bankAccountId &&
                enrollmentInputs.get(row.id) ===
                  enrollmentInputs.get(last.id) &&
                row.costCenterOverride === last.costCenterOverride &&
                (!row.costCenterOverride || row.costCenter === last.costCenter),
            );
        return compatible
          ? [{ ...last, effectiveFrom: assignments[0].effectiveFrom }]
          : assignments;
      },
    );
    for (const id of specialEmployees)
      excluded.set(id, 'Wages allocated to an approved final settlement');
    const results: PayrollRunResult[] = [];
    const fingerprints: string[] = [];
    const legacyFingerprints: string[] = [];
    const setupCache: SetupReadinessCache = new Map();
    const gradeCatalog = await loadGradeCatalog(manager, companyId);
    const isHoliday =
      settings.prorationMethod === PayrollProrationMethodEnum.WORKING_DAYS
        ? await loadPayrollHolidayLookup(manager, companyId)
        : undefined;
    const scheduledWorkDates =
      settings.prorationMethod === PayrollProrationMethodEnum.WORKING_DAYS
        ? await loadPayrollScheduledWorkDates(
            manager,
            companyId,
            period.id,
            payableRows.map(({ employeeId }) => employeeId),
          )
        : new Map<number, Map<string, boolean>>();
    const paidEmployees = new Set<number>();
    const organizationHistory = await loadPayrollOrganizationHistory(
      manager,
      companyId,
      payableRows.map(({ employeeId }) => employeeId),
      period.startDate,
      period.endDate,
    );
    const scheduledExits = await loadPayrollExitDates(
      manager,
      companyId,
      payableRows.map((row) => row.employeeId),
    );
    const handoffs = await manager.query<
      {
        employee_id: number;
        incoming: boolean;
        mode: string;
        status: string;
        effective_date: string;
        end_date: string | null;
      }[]
    >(
      `SELECT employee_id, incoming, mode, status, effective_date::text, end_date::text FROM (
      SELECT receiving_employee_id AS employee_id, true AS incoming, mode, status, effective_date, end_date
      FROM intercompany_employment_handoffs WHERE receiving_company_id = $1 AND status IN ('RECEIVING_APPROVED','READY','COMPLETED')
      UNION ALL
      SELECT source_employee_id AS employee_id, false AS incoming, mode, status, effective_date, end_date
      FROM intercompany_employment_handoffs WHERE source_company_id = $1 AND status IN ('READY','COMPLETED') AND mode <> 'SECONDMENT'
    ) h WHERE employee_id = ANY($2::int[]) AND effective_date <= $3::date`,
      [
        companyId,
        payableRows.map(({ employeeId }) => employeeId),
        period.endDate,
      ],
    );
    for (const row of payableRows) {
      const hireDate = row.employee.hire_date;
      if (
        !preview &&
        !regularSettlements.has(row.employeeId) &&
        hireDate &&
        hireDate > period.startDate &&
        hireDate <= period.endDate &&
        payrollPolicyOn(newEmployeePolicies, 'NEW_EMPLOYEE_PRORATION', hireDate)
          ?.treatment === 'NEXT_PERIOD'
      ) {
        excluded.set(row.employeeId, 'New joiner deferred to next payroll');
        continue;
      }
      const finalSettlement = regularSettlements.get(row.employeeId);
      const exitDate =
        preview?.exitDate ??
        finalSettlement?.exit_date ??
        row.employee.exit_date ??
        scheduledExits.get(row.employeeId) ??
        null;
      const window = periodPayableDates(
        period,
        hireDate,
        row.effectiveFrom,
        row.effectiveTo,
        exitDate,
      );
      const employeeHandoffs = handoffs.filter(
        (handoff) => handoff.employee_id === row.employeeId,
      );
      for (const handoff of employeeHandoffs) {
        if (!handoff.incoming && window.to >= handoff.effective_date) {
          const precedingDay = new Date(
            Date.parse(`${handoff.effective_date}T00:00:00Z`) - 86_400_000,
          )
            .toISOString()
            .slice(0, 10);
          window.to = precedingDay;
        } else if (handoff.incoming && window.to >= handoff.effective_date) {
          const secondment =
            handoff.mode === 'SECONDMENT' &&
            (!handoff.end_date || window.from <= handoff.end_date);
          if (secondment || handoff.status !== 'COMPLETED') {
            throw new ConflictException(
              `Employee #${row.employeeId} has an intercompany payroll handoff requiring reconciliation before receiving payroll.`,
            );
          }
          if (
            handoff.mode !== 'SECONDMENT' &&
            window.from < handoff.effective_date
          )
            window.from = handoff.effective_date;
        }
      }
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
      if (versions.some((version) => version.currency !== last.currency))
        throw new ConflictException(
          `Employee #${row.employeeId} has a mid-period currency change requiring a reviewed payroll correction.`,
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
          (date) => scheduledWorkDates.get(row.employeeId)?.get(date),
          calendar.frequency,
          earningsRounding(settings),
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
      const arrears =
        preview && !preview.includeScheduledArrears
          ? []
          : await this.arrears.due(
              manager,
              period,
              row.employeeId,
              last.currency,
              preview?.arrearsPaymentDate,
            );
      const cumulativeArrears = [
        ...(preview?.priorResult?.arrears ?? []),
        ...arrears,
      ];
      const arrearsAmounts = new Map<string, string>();
      for (const { componentCode, amount } of cumulativeArrears)
        arrearsAmounts.set(
          componentCode,
          PayrollMoney.add(arrearsAmounts.get(componentCode), amount),
        );
      const {
        validation,
        fingerprint,
        legacyFingerprint,
        employeeDeductions,
        nonStatutoryPreTax,
        deferredDeductions,
        overtimeSources,
        attendancePremiumSources,
        leaveEncashmentIds,
        leaveAllowanceSources,
        attendancePayDays,
      } = await this.readiness.evaluate(
        actor,
        manager,
        row,
        calculation.snapshot.payableTo,
        {
          setupCache,
          gradeCatalog,
          periodCalculation: calculation,
          periodSalary: versions,
          arrearsSources: cumulativeArrears,
          arrearsInputs: [...arrearsAmounts].map(([componentCode, amount]) => ({
            componentCode,
            amount,
          })),
          settlementInputs: sumSettlementInputs(
            preview?.lines ?? finalSettlement?.inputs.lines ?? [],
          ),
          settlementFinance: (
            preview?.lines ??
            finalSettlement?.inputs.lines ??
            []
          ).flatMap((item) =>
            item.financeAccountId == null
              ? []
              : [
                  {
                    accountId: item.financeAccountId,
                    componentCode: item.componentCode,
                  },
                ],
          ),
          assessedStatutory: preview?.priorResult?.report?.statutory,
          lockedFinanceDeductions: preview?.priorResult?.lines.filter(
            ({ code }) => code === 'STAFF_LOAN' || code === 'ADVANCE',
          ),
          payrollRecoveries: {
            priorCashPaid: preview?.priorCashPaid,
            lockedApplications: preview?.priorResult?.employeeDeductions,
          },
        },
      );
      if (
        !validation.compensationVersionId ||
        !validation.preview ||
        !validation.ready ||
        (settings.negativeNetSalaryPolicy !==
          NegativeNetSalaryPolicyEnum.REVIEW &&
          PayrollMoney.toCents(validation.preview.netPay) < 0n)
      )
        throw new ConflictException(
          `Employee #${row.employeeId} is not ready for payroll. ${failedErrors(validation).join(' ')}`,
        );
      const statutoryTypes = new Map(
        validation.statutoryDetails?.flatMap((line) =>
          line.employee_component_code
            ? [[line.employee_component_code, line.scheme_type] as const]
            : [],
        ) ?? [],
      );
      const lines = validation.preview.lines.map((item) => {
        const line = toPayslipLine(item, statutoryTypes.get(item.code));
        if (!arrearsAmounts.has(line.code)) return line;
        const original = [
          ...new Set(
            cumulativeArrears
              .filter(({ componentCode }) => componentCode === line.code)
              .map(({ sourcePeriod }) => sourcePeriod.slice(0, 7)),
          ),
        ].sort();
        const periods =
          original.length <= 2
            ? original.join(', ')
            : `${original[0]} to ${original.at(-1)}`;
        const periodLabel = ` (${periods})`;
        return {
          ...line,
          category: Line.ARREARS,
          label: line.label.slice(0, 150 - periodLabel.length) + periodLabel,
        };
      });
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
      const journal = lines.flatMap((line) => {
        const mapping = componentMappings.get(line.code);
        if (!mapping)
          throw new ConflictException(
            `Configure the GL mapping for ${line.code}.`,
          );
        const entry = {
          componentCode: line.code,
          debitAccountId: mapping.debitAccountId,
          creditAccountId: mapping.creditAccountId,
          amount: line.amount,
        };
        if (line.category !== Line.ARREARS) return [entry];
        const opening = cumulativeArrears.filter(
          (item) => item.componentCode === line.code && item.openingAccountId,
        );
        if (!opening.length) return [entry];
        const unaccrued =
          PayrollMoney.toCents(line.amount) -
          opening.reduce(
            (total, item) => total + PayrollMoney.toCents(item.amount),
            0n,
          );
        if (unaccrued < 0n)
          throw new ConflictException(
            'Opening arrears exceed the calculated earning.',
          );
        return [
          ...(unaccrued > 0n
            ? [{ ...entry, amount: PayrollMoney.fromCents(unaccrued) }]
            : []),
          ...opening.flatMap((item) =>
            item.openingAccountId &&
            item.openingAccountId !== entry.creditAccountId
              ? [
                  {
                    ...entry,
                    debitAccountId: item.openingAccountId,
                    amount: item.amount,
                  },
                ]
              : [],
          ),
        ];
      });
      const employerContributions = PayrollMoney.add(
        ...lines
          .filter((line) => line.category === Line.EMPLOYER_CONTRIBUTION)
          .map((line) => line.amount),
      );
      const accountingHistory = organizationHistory.filter(
        (assignment) => assignment.employee_id === row.employeeId,
      );
      const dimensionAtEnd = (kind: 'branch' | 'department' | 'costCentre') =>
        accountingHistory.find(
          (item) =>
            item.kind === kind &&
            item.starts <= calculation.snapshot.payableTo &&
            (!item.ends || item.ends >= calculation.snapshot.payableTo),
        );
      const branch = dimensionAtEnd('branch');
      const department = dimensionAtEnd('department');
      const costCentre = dimensionAtEnd('costCentre');
      const organizationalAllocations = allocatePayrollOrganization(
        accountingHistory,
        calculation,
        validation.preview.grossPay,
        employerContributions,
      );
      const employeeRewards = rewardAllocations.filter(
        ({ employeeId }) => employeeId === row.employeeId,
      );
      if (employeeRewards.some(({ currency }) => currency !== last.currency)) {
        throw new ConflictException(
          'An approved reward uses a different currency from the payroll result.',
        );
      }
      const result: PayrollRunResult = {
        employeeId: row.employeeId,
        enrollmentId: row.id,
        compensationVersionId: validation.compensationVersionId,
        compensationVersionIds: versions.map((version) => version.id),
        structureVersions: validation.structureVersions,
        gradeVersions: validation.gradeVersions,
        ...(overtimeSources.length && { overtimeSources }),
        ...(attendancePremiumSources.length && { attendancePremiumSources }),
        ...(leaveEncashmentIds.length && { leaveEncashmentIds }),
        ...(leaveAllowanceSources.length && { leaveAllowanceSources }),
        ...(attendancePayDays?.length && { attendancePayDays }),
        currency: last.currency,
        accountingDimensions: {
          branch: branch?.label ?? null,
          department: department?.label ?? null,
          costCentre: costCentre?.label ?? row.costCenter ?? null,
          branchId: branch?.dimension_id ?? null,
          departmentId: department?.dimension_id ?? null,
          costCentreId: costCentre?.dimension_id ?? null,
        },
        basicSalary: lines.some(({ code }) => code === 'BASIC')
          ? PayrollMoney.add(
              ...lines
                .filter(({ code }) => code === 'BASIC')
                .map(({ amount }) => amount),
            )
          : calculation.basicSalary,
        proration: calculation.snapshot,
        ...(organizationalAllocations && { organizationalAllocations }),
        grossSalary: validation.preview.grossPay,
        totalDeductions: deducted,
        netSalary: validation.preview.netPay,
        ...(employeeDeductions.length > 0 && { employeeDeductions }),
        ...(deferredDeductions.length > 0 && { deferredDeductions }),
        ...(arrears.length > 0 && { arrears }),
        ...(employeeRewards.length > 0 && {
          rewardAllocations: employeeRewards,
        }),
        ...(finalSettlement && { finalSettlementId: finalSettlement.id }),
        employerContributions,
        lines,
        journal,
        recoveries,
        report: {
          identity: {
            ...reportIdentity(row.employee, last.baseSalary),
            exitDate,
          },
          taxableIncome: validation.preview.taxableIncome,
          statutory: validation.statutoryDetails ?? [],
          ...(nonStatutoryPreTax && { nonStatutoryPreTax }),
          components: Object.fromEntries(
            lines.flatMap((line) => {
              const component = calculationComponents.get(line.code);
              return component
                ? [
                    [
                      line.code,
                      {
                        order: component.displayOrder,
                        group: component.reportGroup,
                        version: component.version,
                        ...(component.earningRuleId != null && {
                          earningRuleId: component.earningRuleId,
                        }),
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
      };
      if (
        finalSettlement &&
        financialFingerprint(result) !== finalSettlement.fingerprint
      ) {
        throw new ConflictException(
          `The final settlement ${finalSettlement.reference} changed. Review and approve a new calculation.`,
        );
      }
      results.push(result);
      fingerprints.push(fingerprint);
      legacyFingerprints.push(legacyFingerprint);
      paidEmployees.add(row.employeeId);
    }
    if (inputs.some((input) => !paidEmployees.has(input.employeeId)))
      throw new ConflictException(
        'An approved period input belongs to an employee omitted from this run.',
      );
    if ([...regularSettlements.keys()].some((id) => !paidEmployees.has(id))) {
      throw new ConflictException(
        'An approved final settlement is missing from its scheduled payroll.',
      );
    }
    if (!preview) await this.wages.apply(manager, period, results);
    if (!results.length)
      throw new ConflictException(
        'No enrollment has payable days or approved wage releases for this period.',
      );
    const [company, previous] = await Promise.all([
      manager.getRepository(Company).findOneByOrFail({ id: companyId }),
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
    const { processingDate, financialYear, taxYear } = periodSettings(
      period,
      settings,
    );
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
      settings: {
        processingDate,
        financialYear,
        taxYear,
        referenceFormat:
          settings.runReferenceFormat ?? DEFAULT_PAYROLL_REFERENCE_FORMAT,
        approvalRequired: settings.payrollApprovalRequired,
        ...(settings.negativeNetSalaryPolicy ===
          NegativeNetSalaryPolicyEnum.CARRY_FORWARD && {
          carryForwardRules:
            settings.carryForwardRules ?? DEFAULT_PAYROLL_CARRY_FORWARD_RULES,
        }),
      },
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
    const fingerprintResults = results.map((result) => {
      const calculation = { ...result };
      delete calculation.structureVersions;
      delete calculation.gradeVersions;
      return calculation;
    });
    const source = {
      results: fingerprintResults.map((result) => {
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
    const previousReportContext = { ...reportContext };
    delete previousReportContext.settings;
    return {
      results,
      reportContext,
      fingerprint: enrollmentFingerprint({
        ...source,
        results: fingerprintResults,
        reportContext,
        fingerprints,
      }),
      previousReportFingerprint: enrollmentFingerprint({
        ...source,
        results: fingerprintResults,
        reportContext: previousReportContext,
        fingerprints,
      }),
      previousProrationFingerprint: enrollmentFingerprint({
        ...source,
        results: fingerprintResults.map((result) => {
          if (!result.proration) return result;
          const proration = { ...result.proration };
          delete proration.historicalBasis;
          return { ...result, proration };
        }),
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
      previousReportFingerprint,
      previousProrationFingerprint,
      financialFingerprint,
      priorFingerprint,
      legacyFingerprint,
    } = await this.calculateResults(manager, actor, period);
    if (
      fingerprint !== run.fingerprint &&
      (run.results.some(({ proration }) => proration?.historicalBasis) ||
        run.fingerprint !== previousProrationFingerprint) &&
      (run.reportContext?.settings ||
        run.fingerprint !== previousReportFingerprint) &&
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

  private assertPayable(run: PayrollRun) {
    if (
      run.results.some((result) => PayrollMoney.toCents(result.netSalary) < 0n)
    )
      throw new ConflictException(
        'Resolve negative net pay and recalculate before approving or locking payroll.',
      );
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

  private async syncApprovalActions(
    manager: EntityManager,
    run: PayrollRun,
    levels: PayrollRunApprovalLevel[],
  ) {
    const pending =
      run.status === 'CALCULATED'
        ? levels.find((level) => !level.decision)
        : undefined;
    const repo = manager.getRepository(ActionItem);
    const sourceKey =
      'payroll-run:' + run.id + ':stage:' + (pending?.levelOrder ?? 0);
    const eligible = new Set<number>();
    if (pending) {
      const assignments = await loadActiveApprovalMembers(
        manager,
        run.companyId,
        [pending],
      );
      const acted = new Set(
        levels.flatMap(({ decision }) =>
          decision && !decision.overrideReason ? [decision.companyUserId] : [],
        ),
      );
      const ids = [...(assignments.get(pending) ?? [])].filter(
        (id) => id !== run.preparedBy && !acted.has(id),
      );
      const members = ids.length
        ? await manager.getRepository(CompanyUser).find({
            where: { id: In(ids), company_id: run.companyId, status: 'active' },
            relations: {
              role_assignments: { role: { permissions: true } },
              permission_assignments: { permission: true },
            },
          })
        : [];
      const required =
        pending.name === 'Review'
          ? 'payroll:runs-review'
          : 'payroll:runs-approve';
      for (const member of members) {
        if (hasPermission(getMembershipPermissions(member), required))
          eligible.add(member.id);
      }
    }
    const previous = await repo.find({
      where: {
        companyId: run.companyId,
        sourceModule: 'payroll',
        sourceEntityType: 'PAYROLL_RUN',
        sourceEntityId: String(run.id),
        status: In([
          ActionItemStatusEnum.OPEN,
          ActionItemStatusEnum.IN_PROGRESS,
        ]),
      },
    });
    for (const item of previous) {
      if (
        item.sourceKey === sourceKey &&
        eligible.has(item.assigneeCompanyUserId)
      )
        continue;
      item.status = levels.some(
        (level) =>
          level.decision &&
          item.sourceKey ===
            'payroll-run:' + run.id + ':stage:' + level.levelOrder,
      )
        ? ActionItemStatusEnum.COMPLETED
        : ActionItemStatusEnum.CANCELLED;
      item.completedAt = new Date();
      await repo.save(item);
    }
    if (!pending) return;
    const url =
      '/dashboard/payroll/activation?tab=periods&period=' + run.periodId;
    const title =
      pending.name === 'Review'
        ? 'Payroll review required'
        : 'Payroll approval required';
    for (const recipient of eligible) {
      const item = await this.actions.upsertOpen(
        {
          companyId: run.companyId,
          assigneeCompanyUserId: recipient,
          actionType: ActionItemTypeEnum.APPROVAL,
          sourceModule: 'payroll',
          sourceEntityType: 'PAYROLL_RUN',
          sourceEntityId: run.id,
          sourceKey,
          priority: NotificationPriorityEnum.HIGH,
          title,
          actionUrl: url,
          dueAt: run.reportContext?.period.paymentDate
            ? new Date(`${run.reportContext.period.paymentDate}T00:00:00+03:00`)
            : undefined,
          metadata: { period_id: run.periodId, stage: pending.name },
        },
        {},
        manager,
      );
      await this.notifications.createAndPush(
        {
          company_id: run.companyId,
          receiver_company_user_id: recipient,
          category: NotificationCategoryEnum.HR,
          priority: NotificationPriorityEnum.HIGH,
          type: 'PAYROLL_RUN_APPROVAL_PENDING',
          event_key: 'hr.payroll.approval_pending',
          recipient_type: 'APPROVER',
          title,
          message:
            'Open Payroll Activation to review the pending workflow stage.',
          related_module: 'payroll',
          entity_type: 'PAYROLL_RUN',
          entity_id: run.id,
          action_url: url,
          metadata: { action_item_id: item.id },
          dedupe_key: `payroll:run:${run.id}:${run.version}:${pending.levelOrder}:${recipient}`,
        },
        manager,
      );
    }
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

  acceptingInputs(period: PayrollPeriod) {
    return (
      [
        PayrollPeriodStatusEnum.SCHEDULED,
        PayrollPeriodStatusEnum.OPEN,
      ].includes(period.status) && period.cutoffDate >= payrollBusinessDate()
    );
  }

  private assertInputWindow(period: PayrollPeriod) {
    if (!this.acceptingInputs(period))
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
          ...(input.earnedOn ? { earned_on: input.earnedOn } : {}),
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

function toPayslipLine(
  item: {
    code: string;
    name: string;
    amount: string;
    category: string;
    nonCash?: true;
    hiddenOnPayslip?: true;
    earningRuleId?: number;
  },
  statutoryType?: StatutorySchemeTypeEnum,
): FinanceSalaryLine {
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
  const statutoryCategory =
    statutoryType === StatutorySchemeTypeEnum.INCOME_TAX
      ? Line.PAYE
      : statutoryType === StatutorySchemeTypeEnum.PENSION
        ? Line.PENSION
        : statutoryType === StatutorySchemeTypeEnum.HEALTH_INSURANCE
          ? Line.HEALTH_INSURANCE
          : statutoryType
            ? Line.OTHER_STATUTORY
            : undefined;
  return {
    category: item.nonCash
      ? Line.NON_CASH_BENEFIT
      : item.category === 'EMPLOYER_CONTRIBUTION'
        ? Line.EMPLOYER_CONTRIBUTION
        : (statutoryCategory ??
          categories[item.code] ??
          (item.category === 'DEDUCTION'
            ? Line.OTHER_DEDUCTION
            : Line.OTHER_EARNING)),
    code: item.code,
    label: item.name,
    amount: item.amount,
    ...(item.hiddenOnPayslip ? { hiddenOnPayslip: true } : {}),
    ...(item.earningRuleId == null
      ? {}
      : { earningRuleId: item.earningRuleId }),
  };
}

function assertEarningInputSource(
  component: SalaryComponent,
  reference: string | null,
) {
  const required = component.calculationConfig?.period_input_source;
  if (!required) return;
  const source = reference?.startsWith('IMPORT:')
    ? reference.split(':')[1]
    : reference?.startsWith('HRMS-REWARD-')
      ? 'HRMS_REWARD'
      : 'MANUAL';
  if (source !== required)
    throw new BadRequestException(
      `${component.code} accepts period inputs from ${required} only.`,
    );
}

function managedAdjustmentComponent(component: SalaryComponent) {
  return (
    component.reportGroup === 'ARREARS' ||
    ['ARREARS', 'OVERPAYMENT'].includes(component.code)
  );
}
