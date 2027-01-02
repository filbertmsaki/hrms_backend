import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  forwardRef,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Not } from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import {
  HR_PRIVATE_DOCUMENT_MAX_BYTES,
  HR_PRIVATE_DOCUMENT_MIME_TYPES,
} from '../../../files/file-policy';
import { FilesService } from '../../../files/files.service';
import type { Base64FileDto } from '../../../files/dtos/base64-file.dto';
import { AttendanceDailySummaryService } from '../../attendance/processing/attendance-daily-summary.service';
import { Employee } from '../../employees/entities/employee.entity';
import { EmployeeConfirmationStatusEnum } from '../../employees/enums/employee-confirmation-status.enum';
import { HrAccessService } from '../../shared/hr-access.service';
import { buildDateOnlyRange, normalizeDateInput } from '../../shared/hr.utils';
import {
  ActivateHrLeaveRecordDto,
  CancelHrLeaveRecordDto,
  CreateHrLeaveRecordDto,
  HrLeaveConfirmationDto,
  HrLeaveFieldsDto,
  PreviewHrLeaveRecordDto,
  UpdateHrLeaveRecordDto,
} from '../dtos/hr-leave-record.dto';
import { LeaveBalance } from '../entities/leave-balance.entity';
import { LeaveDocument } from '../entities/leave-document.entity';
import { LeaveRequest } from '../entities/leave-request.entity';
import { LeaveType } from '../entities/leave-type.entity';
import { LeaveDurationTypeEnum } from '../enums/leave-duration-type.enum';
import { LeaveHalfDaySessionEnum } from '../enums/leave-half-day-session.enum';
import { LeaveRecordStatusEnum } from '../enums/leave-record-status.enum';
import { LeaveStatusEnum } from '../enums/leave-status.enum';
import { LeaveService, PolicyContext } from '../leave.service';
import { emitLeaveLifecycle } from '../utils/leave-lifecycle-notify.util';
import { isEmployeeEligibleForLeaveType } from '../utils/leave-balance-rules.util';
import { leaveBusinessDate } from '../utils/leave-request-execution.util';
import { LeaveActingAssignmentService } from './leave-acting-assignment.service';
import { LeaveAuditService } from './leave-audit.service';
import { LeaveBalanceLedgerService } from './leave-balance-ledger.service';
import { LeaveBalanceService } from './leave-balance.service';
import { LeaveDurationCalculatorService } from './leave-duration-calculator.service';
import { LeaveHrRecordingSettingsService } from './leave-hr-recording-settings.service';
import { LeaveStatutoryService } from './leave-statutory.service';
import { LeaveWorkflowService } from './leave-workflow.service';

/** Requests waiting in the approval workflow (days reserved). */
const PENDING_STATUSES = [
  LeaveStatusEnum.PENDING_DEPARTMENT_MANAGER,
  LeaveStatusEnum.PENDING_HR,
  LeaveStatusEnum.IN_REVIEW,
];
/** HR may complete and activate these directly. */
const ACTIVATABLE_STATUSES = [
  LeaveStatusEnum.DRAFT,
  ...PENDING_STATUSES,
  LeaveStatusEnum.RETURNED_FOR_CORRECTION,
];
/** Leave that blocks other leave on the same dates. Drafts never do. */
const BLOCKING_STATUSES = [
  ...PENDING_STATUSES,
  LeaveStatusEnum.RETURNED_FOR_CORRECTION,
  LeaveStatusEnum.APPROVED,
];
const MIN_REASON_LENGTH = 5;

type LeaveFields = {
  leave_type_id: number;
  duration_type: LeaveDurationTypeEnum;
  start_date: string;
  end_date: string;
  half_day_session: LeaveHalfDaySessionEnum | null;
  start_time: string | null;
  end_time: string | null;
  event_date: string | null;
};

type Calculation = Awaited<ReturnType<LeaveService['calculateLeaveDuration']>>;

export type HrLeaveBalanceImpact = {
  leave_type_id: number;
  leave_type_name: string;
  leave_year: string;
  /** Leave year closed by the year-end rollover: it cannot change. */
  closed: boolean;
  /** Available now, before this action. */
  available_before: number;
  /** Days this request already holds in that year (pending or taken). */
  days_before: number;
  /** Days it will hold after this action. */
  days_after: number;
  change_days: number;
  available_after: number;
};

type Plan = {
  employee: Employee;
  /** HR is acting on their own leave (the company setting allows it). */
  ownLeave: boolean;
  leaveType: LeaveType;
  policyContext: PolicyContext;
  fields: LeaveFields;
  calculation: Calculation;
  totalDays: number;
  impacts: HrLeaveBalanceImpact[];
  balances: Map<string, LeaveBalance>;
  requiresBalanceOverride: boolean;
  clockInDates: string[];
  adjustmentDates: string[];
  /** Dates whose attendance must be rebuilt: old and new range together. */
  window: { from: string; to: string };
  overlap: { leave_no: string; status: LeaveStatusEnum } | null;
  lockedPeriodMessage: string | null;
};

const balanceKey = (leaveTypeId: number, year: string) =>
  `${leaveTypeId}:${year}`;
const round2 = (value: number) => Math.round(value * 100) / 100;
const asText = (value: unknown): string => {
  if (value === null || value === undefined) return '';
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  )
    return String(value);
  return JSON.stringify(value) ?? '';
};

/**
 * HR records leave on behalf of employees (docs: hr-recorded-leave).
 *
 * Draft leave has no effect. Active leave is stored as APPROVED, so balance
 * rebuilds, attendance, payroll and the leave PDF treat it as taken. Each
 * action runs in one transaction: leave status, balance ledger, attendance
 * and audit are saved together or not at all. Ledger idempotency keys carry
 * the request id plus its approval cycle or revision, so a retried or
 * repeated action never deducts twice.
 */
@Injectable()
export class LeaveHrRecordingService {
  private readonly logger = new Logger(LeaveHrRecordingService.name);

  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    private readonly leaveService: LeaveService,
    private readonly leaveBalanceService: LeaveBalanceService,
    private readonly ledger: LeaveBalanceLedgerService,
    private readonly leaveWorkflowService: LeaveWorkflowService,
    private readonly leaveAuditService: LeaveAuditService,
    private readonly leaveDurationCalculatorService: LeaveDurationCalculatorService,
    private readonly hrAccessService: HrAccessService,
    private readonly filesService: FilesService,
    private readonly settings: LeaveHrRecordingSettingsService,
    @Inject(forwardRef(() => AttendanceDailySummaryService))
    private readonly attendanceDailySummaryService: AttendanceDailySummaryService,
    @Optional()
    private readonly eventEmitter?: EventEmitter2,
    @Optional()
    private readonly leaveStatutoryService?: LeaveStatutoryService,
    @Optional()
    private readonly leaveActingAssignmentService?: LeaveActingAssignmentService,
  ) {}

  // ---------------------------------------------------------------- preview

  /** Everything HR must see before saving. Changes nothing. */
  async preview(
    companyId: number,
    dto: PreviewHrLeaveRecordDto,
    actor: AuthenticatedUser,
  ) {
    return this.inRolledBackTransaction(async (manager) => {
      const existing = dto.leave_request_id
        ? await this.findRequestOrFail(manager, companyId, dto.leave_request_id)
        : null;
      const employeeId = existing?.employee_id ?? dto.employee_id;
      if (!employeeId) {
        throw new BadRequestException('employee_id is required for new leave');
      }
      const plan = await this.plan(
        manager,
        companyId,
        actor,
        employeeId,
        existing,
        dto,
      );
      return this.presentPlan(plan, existing);
    });
  }

  // ----------------------------------------------------------------- create

  async create(
    companyId: number,
    dto: CreateHrLeaveRecordDto,
    actor: AuthenticatedUser,
  ) {
    for (const field of ['leave_type_id', 'start_date', 'end_date'] as const) {
      if (dto[field] === undefined || dto[field] === null || dto[field] === '')
        throw new BadRequestException(`${field} is required`);
    }

    const reason = this.requireLeaveReason(dto.reason);
    const activate = dto.status === 'active';
    const { requestId, plan } = await this.dataSource.transaction(
      async (manager) => {
        await this.lockEmployee(manager, companyId, dto.employee_id);
        const plan = await this.plan(
          manager,
          companyId,
          actor,
          dto.employee_id,
          null,
          dto,
        );
        this.assertOwnLeaveReason(plan, dto);
        this.assertNoOverlap(plan);
        if (activate) this.assertCanActivate(plan, dto);

        const repository = manager.getRepository(LeaveRequest);
        const created = await repository.save(
          repository.create({
            company_id: companyId,
            employee_id: dto.employee_id,
            leave_no: await this.leaveService.generateLeaveNo(
              companyId,
              manager,
            ),
            ...this.requestColumns(plan, reason),
            calculation_version: 1,
            current_approval_level: 0,
            status: LeaveStatusEnum.DRAFT,
            entry_mode: 'hr_recorded',
            applied_at: null,
            created_by_company_user_id: actor.companyMembershipId!,
          }),
        );
        if (dto.attachment)
          await this.saveAttachment(manager, created, dto.attachment, actor);

        await this.leaveAuditService.log(
          {
            company_id: companyId,
            leave_request_id: created.id,
            action: 'leave_request.hr_recorded',
            entity_name: 'leave_request',
            entity_id: created.id,
            actor,
            payload: {
              status: activate ? 'active' : 'draft',
              new_values: this.auditValues(created),
              ...this.ownLeaveAudit(plan.ownLeave, dto.own_leave_reason),
            },
          },
          manager,
        );

        if (activate)
          await this.activateInTransaction(
            manager,
            companyId,
            created,
            plan,
            dto,
            actor,
            null,
          );
        return { requestId: created.id, plan };
      },
    );

    if (activate)
      await this.afterActivation(
        companyId,
        requestId,
        plan,
        actor,
        dto.own_leave_reason,
      );
    return this.leaveService.findOneLeaveRequest(companyId, requestId, actor);
  }

  // --------------------------------------------- activate draft / take over

  /**
   * Activates an HR draft, or completes and activates an employee's request
   * that is waiting for approval: the reserved days are released, the open
   * approval steps are skipped, and the (corrected) leave is deducted.
   */
  async activate(
    companyId: number,
    leaveRequestId: number,
    dto: ActivateHrLeaveRecordDto,
    actor: AuthenticatedUser,
  ) {
    const plan = await this.dataSource.transaction(async (manager) => {
      const request = await this.findRequestOrFail(
        manager,
        companyId,
        leaveRequestId,
        true,
      );
      if (!ACTIVATABLE_STATUSES.includes(request.status)) {
        throw new BadRequestException(
          'Only draft leave or leave waiting for approval can be activated here.',
        );
      }
      await this.lockEmployee(manager, companyId, request.employee_id);
      const plan = await this.plan(
        manager,
        companyId,
        actor,
        request.employee_id,
        request,
        dto,
      );
      const reason = this.requireLeaveReason(dto.reason ?? request.reason);
      this.assertOwnLeaveReason(plan, dto);
      this.assertNoOverlap(plan);
      this.assertCanActivate(plan, dto);

      const before = this.auditValues(request);
      if (PENDING_STATUSES.includes(request.status)) {
        await this.ledger.releaseReservedLeaveByYear(
          this.balancesForRequest(plan, request),
          {
            companyId,
            employeeId: request.employee_id,
            leaveTypeId: request.leave_type_id,
            leaveYear: this.leaveBalanceService.getFiscalYearFromDate(
              request.start_date,
            ),
            effectiveDate: leaveBusinessDate(),
            days: this.leaveBalanceService.toNumber(request.total_days),
            leaveRequestId: request.id,
            createdByCompanyUserId: actor.companyMembershipId ?? null,
            reason: 'HR took over the request: reserved days released',
            metadata: { calculation_snapshot: request.calculation_snapshot },
            idempotencyKey: `leave-request:${request.id}:cycle:${request.approval_cycle}:hr-activation-release`,
          },
          manager,
        );
      }
      if (request.status !== LeaveStatusEnum.DRAFT) {
        await this.leaveWorkflowService.closeAllPendingApprovals(
          request.id,
          'Skipped: HR activated this leave directly',
          manager,
        );
        // A new cycle gives the direct activation its own ledger keys.
        request.approval_cycle += 1;
      }

      Object.assign(request, this.requestColumns(plan, reason));
      request.calculation_version += 1;
      request.status = LeaveStatusEnum.DRAFT;
      request.current_approval_level = 0;
      await manager.getRepository(LeaveRequest).save(request);
      if (dto.attachment)
        await this.saveAttachment(manager, request, dto.attachment, actor);

      await this.activateInTransaction(
        manager,
        companyId,
        request,
        plan,
        dto,
        actor,
        before,
      );
      return plan;
    });

    await this.afterActivation(
      companyId,
      leaveRequestId,
      plan,
      actor,
      dto.own_leave_reason,
    );
    return this.leaveService.findOneLeaveRequest(
      companyId,
      leaveRequestId,
      actor,
    );
  }

  // ------------------------------------------------------------ edit active

  /** Edits active leave. The balance changes only by the difference. */
  async update(
    companyId: number,
    leaveRequestId: number,
    dto: UpdateHrLeaveRecordDto,
    actor: AuthenticatedUser,
  ) {
    const result = await this.dataSource.transaction(async (manager) => {
      const request = await this.findRequestOrFail(
        manager,
        companyId,
        leaveRequestId,
        true,
      );
      if (request.status !== LeaveStatusEnum.APPROVED) {
        throw new BadRequestException('Only active leave can be edited here.');
      }
      await this.assertNoReturnOrExtension(manager, companyId, request);
      await this.lockEmployee(manager, companyId, request.employee_id);
      const plan = await this.plan(
        manager,
        companyId,
        actor,
        request.employee_id,
        request,
        dto,
      );
      const reason = this.requireLeaveReason(dto.reason ?? request.reason);
      this.assertNoOverlap(plan);
      this.assertCanActivate(plan, dto);

      const before = this.auditValues(request);
      const columns = this.requestColumns(plan, reason);
      const editable = [
        'leave_type_id',
        'start_date',
        'end_date',
        'duration_type',
        'half_day_session',
        'start_time',
        'end_time',
        'reason',
      ];
      if (
        !plan.impacts.some((impact) => impact.change_days !== 0) &&
        editable.every(
          (field) =>
            asText(before[field]) ===
            asText((columns as Record<string, unknown>)[field]),
        )
      ) {
        throw new BadRequestException('Nothing was changed.');
      }

      await this.assertFamilyLeaveLimits(manager, companyId, plan, request);
      const revision = request.calculation_version + 1;
      const today = leaveBusinessDate();
      for (const impact of plan.impacts) {
        if (impact.change_days === 0) continue;
        const balance = plan.balances.get(
          balanceKey(impact.leave_type_id, impact.leave_year),
        )!;
        const key = `leave-request:${request.id}:revision:${revision}:type:${impact.leave_type_id}:year:${impact.leave_year}`;
        const common = {
          companyId,
          employeeId: request.employee_id,
          leaveTypeId: impact.leave_type_id,
          leaveYear: impact.leave_year,
          effectiveDate: today,
          leaveRequestId: request.id,
          createdByCompanyUserId: actor.companyMembershipId ?? null,
          metadata: {
            change_reason: dto.change_reason.trim(),
            calculation_snapshot: plan.calculation.snapshot,
            previous_calculation_snapshot: request.calculation_snapshot,
          },
        };
        if (impact.change_days > 0) {
          await this.ledger.reserveLeave(
            balance,
            {
              ...common,
              days: impact.change_days,
              allowNegativeBalance: true,
              reason: 'Active leave edited by HR: extra days reserved',
              idempotencyKey: `${key}:reserve`,
            },
            manager,
          );
          await this.ledger.consumeReservedLeave(
            balance,
            {
              ...common,
              days: impact.change_days,
              reason: 'Active leave edited by HR: extra days deducted',
              idempotencyKey: `${key}:take`,
            },
            manager,
          );
        } else {
          await this.ledger.reverseApprovedLeave(
            balance,
            {
              ...common,
              days: -impact.change_days,
              reason: 'Active leave edited by HR: days returned',
              idempotencyKey: `${key}:return`,
            },
            manager,
          );
        }
      }

      Object.assign(request, columns);
      request.calculation_version = revision;
      request.expected_return_date =
        await this.leaveDurationCalculatorService.nextScheduledDay(
          companyId,
          request.employee_id,
          plan.fields.end_date,
          manager,
        );
      if (this.leaveStatutoryService)
        request.pay_breakdown =
          await this.leaveStatutoryService.sickPayBreakdown(
            companyId,
            plan.employee,
            request.leave_type_id,
            request,
            manager,
          );
      this.stampConfirmations(request, plan, dto, actor);
      await manager.getRepository(LeaveRequest).save(request);
      await this.rebuildAttendance(
        manager,
        companyId,
        request.employee_id,
        plan.window,
      );

      await this.leaveAuditService.log(
        {
          company_id: companyId,
          leave_request_id: request.id,
          action: 'leave_request.hr_updated',
          entity_name: 'leave_request',
          entity_id: request.id,
          actor,
          payload: {
            change_reason: dto.change_reason.trim(),
            old_values: before,
            new_values: this.auditValues(request),
            balance: await this.balanceAudit(manager, plan),
            ...this.confirmationAudit(plan, dto),
            ...this.ownLeaveAudit(plan.ownLeave, dto.change_reason),
          },
        },
        manager,
      );
      return { plan, request };
    });

    this.notify(companyId, result.request, 'updated', actor, {
      reason: dto.change_reason.trim(),
    });
    if (result.plan.ownLeave)
      await this.notifyReviewers(
        companyId,
        result.request,
        'updated',
        actor,
        dto.change_reason,
      );
    await this.leaveActingAssignmentService?.syncAfterCommit(leaveRequestId);
    return this.leaveService.findOneLeaveRequest(
      companyId,
      leaveRequestId,
      actor,
    );
  }

  // ----------------------------------------------------------------- cancel

  /**
   * Cancels active leave (days returned, attendance rebuilt from the kept
   * clock-ins) or discards a draft.
   */
  async cancel(
    companyId: number,
    leaveRequestId: number,
    dto: CancelHrLeaveRecordDto,
    actor: AuthenticatedUser,
  ) {
    const cancelled = await this.dataSource.transaction(async (manager) => {
      const request = await this.findRequestOrFail(
        manager,
        companyId,
        leaveRequestId,
        true,
      );
      if (
        ![LeaveStatusEnum.APPROVED, LeaveStatusEnum.DRAFT].includes(
          request.status,
        )
      ) {
        throw new BadRequestException(
          'Only active or draft leave can be cancelled here. Use the approval screen for requests waiting for approval.',
        );
      }
      await this.assertNoReturnOrExtension(manager, companyId, request);
      const employee = await this.employeeFor(
        manager,
        companyId,
        request.employee_id,
        actor,
      );
      const before = this.auditValues(request);
      const ownLeave = this.leaveService.isOwnLeaveRequest(employee, actor);
      const wasActive = request.status === LeaveStatusEnum.APPROVED;
      let balance: Array<Record<string, unknown>> = [];

      if (wasActive) {
        await this.lockEmployee(manager, companyId, request.employee_id);
        await this.leaveService.assertLeaveRevisionOpen(
          manager,
          companyId,
          request.employee_id,
          request.start_date,
          request.end_date,
        );
        const yearOf = await this.leaveService.balanceYearMapper(
          companyId,
          employee,
          request.leave_type_id,
          manager,
          request,
        );
        const balances = await this.balancesForYears(
          manager,
          companyId,
          employee,
          request.leave_type_id,
          this.yearsOf(request, yearOf),
        );
        const availableBefore = balances.map((row) => ({
          id: row.id,
          leave_year: row.fiscal_year,
          available_before: round2(this.ledger.calculateAvailableDays(row)),
        }));
        // Same key as the regular cancel, so the two paths can never both
        // refund this leave.
        await this.ledger.reverseApprovedLeaveByYear(
          balances,
          {
            companyId,
            employeeId: employee.id,
            leaveTypeId: request.leave_type_id,
            leaveYear: this.leaveBalanceService.getFiscalYearFromDate(
              request.start_date,
            ),
            effectiveDate: leaveBusinessDate(),
            days: this.leaveBalanceService.toNumber(request.total_days),
            leaveRequestId: request.id,
            createdByCompanyUserId: actor.companyMembershipId ?? null,
            reason: 'Active leave cancelled by HR: days returned',
            metadata: {
              leave_request_status: LeaveStatusEnum.CANCELLED,
              calculation_snapshot: this.leaveService.preserveBalanceYears(
                request.calculation_snapshot,
                yearOf,
              ),
            },
            idempotencyKey: `leave-request:${request.id}:cycle:${request.approval_cycle}:cancel-approved`,
            onClosedYear: this.leaveService.closedYearRefundHandler(
              manager,
              companyId,
              employee,
              request.leave_type_id,
              request.id,
              actor,
            ),
          },
          manager,
        );
        balance = availableBefore;
      }

      await this.leaveWorkflowService.closeAllPendingApprovals(
        request.id,
        'Skipped after leave cancellation',
        manager,
      );
      request.status = LeaveStatusEnum.CANCELLED;
      request.closure_disposition = 'cancelled';
      request.routing_required = false;
      request.cancelled_at = new Date();
      request.rejection_reason = dto.reason.trim();
      await manager.getRepository(LeaveRequest).save(request);

      if (wasActive) {
        await this.rebuildAttendance(manager, companyId, request.employee_id, {
          from: request.start_date,
          to: request.end_date,
        });
        const after = await manager.getRepository(LeaveBalance).find({
          where: { id: In(balance.map((row) => row.id as number)) },
        });
        balance = balance.map((row) => {
          const current = after.find((item) => item.id === row.id);
          return {
            ...row,
            available_after: current
              ? round2(this.ledger.calculateAvailableDays(current))
              : null,
          };
        });
      }

      await this.leaveAuditService.log(
        {
          company_id: companyId,
          leave_request_id: request.id,
          action: 'leave_request.hr_cancelled',
          entity_name: 'leave_request',
          entity_id: request.id,
          actor,
          payload: {
            reason: dto.reason.trim(),
            was_active: wasActive,
            old_values: before,
            new_values: this.auditValues(request),
            balance,
            ...this.ownLeaveAudit(ownLeave, dto.reason),
          },
        },
        manager,
      );
      return { request, wasActive, ownLeave };
    });

    if (cancelled.wasActive) {
      this.notify(companyId, cancelled.request, 'cancelled', actor, {
        reason: dto.reason.trim(),
      });
      if (cancelled.ownLeave)
        await this.notifyReviewers(
          companyId,
          cancelled.request,
          'cancelled',
          actor,
          dto.reason,
        );
      await this.leaveActingAssignmentService?.syncAfterCommit(leaveRequestId);
    }
    return { message: 'Leave cancelled successfully' };
  }

  // --------------------------------------------------------------- planning

  /**
   * Works out the leave as it will be saved, its balance effect per leave
   * type and year, and every warning. Runs inside the caller's transaction;
   * balances are refreshed from the requests as they stand (the request
   * itself still in its old state), so "available before" is current.
   */
  private async plan(
    manager: EntityManager,
    companyId: number,
    actor: AuthenticatedUser,
    employeeId: number,
    existing: LeaveRequest | null,
    changes: HrLeaveFieldsDto,
  ): Promise<Plan> {
    const employee = await this.employeeFor(
      manager,
      companyId,
      employeeId,
      actor,
    );
    const fields = this.mergeFields(existing, changes);
    this.leaveService.assertEmployeeCanRequestLeave(
      employee,
      fields.start_date,
      fields.end_date,
    );
    if (fields.end_date < fields.start_date) {
      throw new BadRequestException('end_date cannot be before start_date');
    }
    const leaveType = await this.leaveService.findLeaveTypeOrFail(
      companyId,
      fields.leave_type_id,
      manager,
    );
    if (leaveType.status !== LeaveRecordStatusEnum.ACTIVE) {
      throw new BadRequestException('Leave type is inactive');
    }
    if (!isEmployeeEligibleForLeaveType(employee, leaveType)) {
      throw new BadRequestException(
        `Leave type is restricted to ${leaveType.gender_restriction}`,
      );
    }

    const policyContext = await this.leaveService.resolvePolicyContext(
      companyId,
      employee,
      fields.leave_type_id,
      manager,
    );
    if (
      policyContext.policy &&
      !policyContext.policy.allow_during_probation &&
      [
        EmployeeConfirmationStatusEnum.PROBATION,
        EmployeeConfirmationStatusEnum.PROBATION_EXTENDED,
      ].includes(employee.confirmation_status)
    ) {
      throw new BadRequestException(
        'Leave is not allowed during probation under the applicable leave policy.',
      );
    }

    // Days follow the policy's day counting (calendar or working days).
    const calculation = await this.leaveService.calculateLeaveDuration({
      companyId,
      leaveTypeId: fields.leave_type_id,
      employee,
      policy: policyContext.policy,
      accrual: policyContext.accrual,
      durationType: fields.duration_type,
      startDate: fields.start_date,
      endDate: fields.end_date,
      halfDaySession: fields.half_day_session,
      startTime: fields.start_time,
      endTime: fields.end_time,
    });
    const totalDays = calculation.totalDays;
    if (totalDays <= 0) {
      throw new BadRequestException(
        'Selected period results in zero leave days after holidays/weekends',
      );
    }
    if (
      policyContext.maxConsecutiveDays &&
      totalDays > policyContext.maxConsecutiveDays
    ) {
      throw new BadRequestException(
        `Leave exceeds maximum consecutive days (${policyContext.maxConsecutiveDays})`,
      );
    }
    if (
      policyContext.maxPerRequestDays &&
      totalDays > policyContext.maxPerRequestDays
    ) {
      throw new BadRequestException(
        `Leave exceeds maximum days per request (${policyContext.maxPerRequestDays})`,
      );
    }

    const holdsDays =
      !!existing &&
      (existing.status === LeaveStatusEnum.APPROVED ||
        PENDING_STATUSES.includes(existing.status));
    const oldStart = existing ? String(existing.start_date).slice(0, 10) : '';
    const oldEnd = existing ? String(existing.end_date).slice(0, 10) : '';
    const window = {
      from:
        holdsDays && oldStart < fields.start_date
          ? oldStart
          : fields.start_date,
      to: holdsDays && oldEnd > fields.end_date ? oldEnd : fields.end_date,
    };

    const { impacts, balances } = await this.balanceImpacts(
      manager,
      companyId,
      employee,
      holdsDays ? existing : null,
      fields,
      calculation,
      totalDays,
    );

    let lockedPeriodMessage: string | null = null;
    try {
      await this.leaveService.assertLeaveRevisionOpen(
        manager,
        companyId,
        employee.id,
        window.from,
        window.to,
      );
    } catch (error) {
      if (!(error instanceof ConflictException)) throw error;
      lockedPeriodMessage = error.message;
    }

    return {
      employee,
      ownLeave: this.leaveService.isOwnLeaveRequest(employee, actor),
      leaveType,
      policyContext,
      fields,
      calculation,
      totalDays,
      impacts,
      balances,
      requiresBalanceOverride: impacts.some(
        (impact) => impact.change_days > 0 && impact.available_after < 0,
      ),
      clockInDates: await this.clockInDates(
        manager,
        companyId,
        employee.id,
        fields.start_date,
        fields.end_date,
      ),
      adjustmentDates: await this.adjustmentDates(
        manager,
        companyId,
        employee.id,
        fields.start_date,
        fields.end_date,
      ),
      window,
      overlap: await this.findOverlap(
        manager,
        companyId,
        employee.id,
        fields.start_date,
        fields.end_date,
        existing?.id,
      ),
      lockedPeriodMessage,
    };
  }

  private mergeFields(
    existing: LeaveRequest | null,
    changes: HrLeaveFieldsDto,
  ): LeaveFields {
    const pick = <T>(value: T | undefined, fallback: T): T =>
      value === undefined ? fallback : value;
    const durationType = pick(
      changes.duration_type,
      existing?.duration_type ?? LeaveDurationTypeEnum.FULL_DAY,
    );
    const leaveTypeId = changes.leave_type_id ?? existing?.leave_type_id;
    const startDate = changes.start_date ?? existing?.start_date;
    const endDate = changes.end_date ?? existing?.end_date;
    if (!leaveTypeId || !startDate || !endDate) {
      throw new BadRequestException(
        'leave_type_id, start_date and end_date are required',
      );
    }
    return {
      leave_type_id: leaveTypeId,
      duration_type: durationType,
      start_date: normalizeDateInput(startDate, 'start_date'),
      end_date: normalizeDateInput(endDate, 'end_date'),
      half_day_session:
        durationType === LeaveDurationTypeEnum.HALF_DAY
          ? pick(changes.half_day_session, existing?.half_day_session ?? null)
          : null,
      start_time:
        durationType === LeaveDurationTypeEnum.SHORT_LEAVE
          ? pick(changes.start_time, existing?.start_time ?? null)
          : null,
      end_time:
        durationType === LeaveDurationTypeEnum.SHORT_LEAVE
          ? pick(changes.end_time, existing?.end_time ?? null)
          : null,
      event_date: pick(changes.event_date, existing?.event_date ?? null)
        ? String(pick(changes.event_date, existing?.event_date)).slice(0, 10)
        : null,
    };
  }

  /**
   * Per leave type and leave year: what the request holds now (old), what
   * it will hold (new) and the balance either side.
   */
  private async balanceImpacts(
    manager: EntityManager,
    companyId: number,
    employee: Employee,
    holding: LeaveRequest | null,
    fields: LeaveFields,
    calculation: Calculation,
    totalDays: number,
  ) {
    const leaveTypeId = fields.leave_type_id;
    const parts: Array<{
      leaveTypeId: number;
      snapshot: Record<string, unknown> | null;
      days: number;
      years: string[];
      fallbackYear: string;
      sign: 'old' | 'new';
    }> = [];
    if (holding) {
      const yearOf = await this.leaveService.balanceYearMapper(
        companyId,
        employee,
        holding.leave_type_id,
        manager,
        holding,
      );
      parts.push({
        leaveTypeId: holding.leave_type_id,
        snapshot: this.leaveService.preserveBalanceYears(
          holding.calculation_snapshot,
          yearOf,
        ),
        days: this.leaveBalanceService.toNumber(holding.total_days),
        years: this.yearsOf(holding, yearOf),
        fallbackYear: yearOf(String(holding.start_date).slice(0, 10)),
        sign: 'old',
      });
    }
    const newSnapshot = calculation.snapshot as Record<string, unknown>;
    const newYearOf = await this.leaveService.balanceYearMapper(
      companyId,
      employee,
      leaveTypeId,
      manager,
      { calculation_snapshot: newSnapshot } as LeaveRequest,
    );
    const newIncluded = Array.isArray(newSnapshot.included_dates)
      ? (newSnapshot.included_dates as string[])
      : [];
    parts.push({
      leaveTypeId,
      snapshot: newSnapshot,
      days: totalDays,
      years: [
        ...new Set(
          newIncluded.length
            ? newIncluded.map(newYearOf)
            : [newYearOf(fields.start_date)],
        ),
      ].sort(),
      fallbackYear: newYearOf(newIncluded[0] ?? fields.start_date),
      sign: 'new',
    });

    const balances = new Map<string, LeaveBalance>();
    const totals = new Map<string, { before: number; after: number }>();
    for (const part of parts) {
      for (const year of part.years) {
        const key = balanceKey(part.leaveTypeId, year);
        if (!balances.has(key)) {
          const [balance] = await this.balancesForYears(
            manager,
            companyId,
            employee,
            part.leaveTypeId,
            [year],
          );
          // A leave type without a balance (not tracked for this employee)
          // has nothing to deduct, as in the normal submit path.
          if (!balance) continue;
          balances.set(key, balance);
        }
        const days = this.ledger.daysForBalanceYear(
          balances.get(key)!,
          part.days,
          part.fallbackYear,
          { calculation_snapshot: part.snapshot },
        );
        const total = totals.get(key) ?? { before: 0, after: 0 };
        if (part.sign === 'old') total.before += days;
        else total.after += days;
        totals.set(key, total);
      }
    }

    const typeNames = new Map<number, string>();
    for (const type of await manager.getRepository(LeaveType).find({
      where: {
        company_id: companyId,
        id: In([...new Set(parts.map((part) => part.leaveTypeId))]),
      },
      select: ['id', 'name'],
    }))
      typeNames.set(type.id, type.name);

    const impacts: HrLeaveBalanceImpact[] = [...totals.entries()]
      .map(([key, total]) => {
        const balance = balances.get(key)!;
        const availableBefore = this.ledger.calculateAvailableDays(balance);
        const change = round2(total.after - total.before);
        return {
          leave_type_id: balance.leave_type_id,
          leave_type_name: typeNames.get(balance.leave_type_id) ?? '',
          leave_year: balance.fiscal_year,
          closed: !!balance.closed_at,
          available_before: round2(availableBefore),
          days_before: round2(total.before),
          days_after: round2(total.after),
          change_days: change,
          available_after: round2(availableBefore - change),
        };
      })
      .sort(
        (a, b) =>
          a.leave_year.localeCompare(b.leave_year) ||
          a.leave_type_id - b.leave_type_id,
      );
    return { impacts, balances };
  }

  // ------------------------------------------------------------- activation

  private async activateInTransaction(
    manager: EntityManager,
    companyId: number,
    request: LeaveRequest,
    plan: Plan,
    confirmation: HrLeaveConfirmationDto,
    actor: AuthenticatedUser,
    before: Record<string, unknown> | null,
  ) {
    // The shared submit path posts the reserve + deduction, statutory checks
    // and evidence rules. requiresApproval false skips the workflow; the
    // negative-balance decision was already made (and confirmed) above.
    await this.leaveService.submitLeaveRequestRecord(
      companyId,
      request,
      plan.employee,
      {
        ...plan.policyContext,
        requiresApproval: false,
        allowNegativeBalance: true,
      },
      actor,
      manager,
      {
        ledgerReason: 'Leave activated by HR: days deducted',
        skipAttendanceQueue: true,
      },
    );
    request.activated_at = new Date();
    request.activated_by_company_user_id = actor.companyMembershipId ?? null;
    this.stampConfirmations(request, plan, confirmation, actor);
    await manager.getRepository(LeaveRequest).save(request);
    await this.rebuildAttendance(
      manager,
      companyId,
      request.employee_id,
      plan.window,
    );

    await this.leaveAuditService.log(
      {
        company_id: companyId,
        leave_request_id: request.id,
        action: 'leave_request.hr_activated',
        entity_name: 'leave_request',
        entity_id: request.id,
        actor,
        payload: {
          old_values: before,
          new_values: this.auditValues(request),
          balance: await this.balanceAudit(manager, plan),
          ...this.confirmationAudit(plan, confirmation),
          ...this.ownLeaveAudit(plan.ownLeave, confirmation.own_leave_reason),
        },
      },
      manager,
    );
  }

  private async afterActivation(
    companyId: number,
    leaveRequestId: number,
    plan: Plan,
    actor: AuthenticatedUser,
    ownLeaveReason?: string,
  ) {
    const request = await this.dataSource
      .getRepository(LeaveRequest)
      .findOneOrFail({ where: { id: leaveRequestId, company_id: companyId } });
    this.notify(companyId, request, 'activated', actor, {
      leaveTypeName: plan.leaveType.name,
    });
    if (plan.ownLeave)
      await this.notifyReviewers(
        companyId,
        request,
        'activated',
        actor,
        ownLeaveReason,
      );
    await this.leaveActingAssignmentService?.syncAfterCommit(leaveRequestId);
  }

  // ------------------------------------------------------------- validation

  /** Edits and cancellations always carry a reason of their own. */
  private assertOwnLeaveReason(plan: Plan, dto: HrLeaveConfirmationDto) {
    if (
      plan.ownLeave &&
      (dto.own_leave_reason?.trim().length ?? 0) < MIN_REASON_LENGTH
    ) {
      throw new BadRequestException(
        `This is your own leave. Say why you are recording it yourself (at least ${MIN_REASON_LENGTH} characters).`,
      );
    }
  }

  private assertNoOverlap(plan: Plan) {
    if (!plan.overlap) return;
    const pending = plan.overlap.status !== LeaveStatusEnum.APPROVED;
    throw new ConflictException(
      pending
        ? `These dates overlap leave request ${plan.overlap.leave_no}, which is waiting for approval. Open that request and use "Complete & activate" instead.`
        : `These dates overlap active leave ${plan.overlap.leave_no}.`,
    );
  }

  private assertCanActivate(plan: Plan, dto: HrLeaveConfirmationDto) {
    if (plan.lockedPeriodMessage)
      throw new ConflictException(plan.lockedPeriodMessage);
    const closed = plan.impacts.find(
      (impact) => impact.closed && impact.change_days !== 0,
    );
    if (closed) {
      throw new BadRequestException(
        `Leave year ${closed.leave_year} is closed by the year-end rollover; its balance cannot change. Record an adjustment instead.`,
      );
    }
    if (
      dto.expected_total_days !== undefined &&
      round2(dto.expected_total_days) !== round2(plan.totalDays)
    ) {
      throw new ConflictException(
        `The leave now counts ${plan.totalDays} day(s), not ${dto.expected_total_days}. Review the preview again.`,
      );
    }
    if (
      plan.requiresBalanceOverride &&
      (dto.balance_override_reason?.trim().length ?? 0) < MIN_REASON_LENGTH
    ) {
      const detail = plan.impacts
        .filter(
          (impact) => impact.change_days > 0 && impact.available_after < 0,
        )
        .map(
          (impact) =>
            `${impact.leave_type_name} ${impact.leave_year}: ${impact.available_before.toFixed(2)} → ${impact.available_after.toFixed(2)}`,
        )
        .join('; ');
      throw new BadRequestException(
        `This leave takes the balance below zero (${detail}). Confirm and give a reason of at least ${MIN_REASON_LENGTH} characters.`,
      );
    }
    if (plan.clockInDates.length && !dto.confirm_clock_in_conflicts) {
      throw new BadRequestException(
        `The employee has clock-ins on ${plan.clockInDates.join(', ')}. Confirm to record leave on those dates (the clock-ins are kept).`,
      );
    }
  }

  private async assertNoReturnOrExtension(
    manager: EntityManager,
    companyId: number,
    request: LeaveRequest,
  ) {
    if (
      request.actual_return_date ||
      (await manager.getRepository(LeaveRequest).existsBy({
        company_id: companyId,
        extends_request_id: request.id,
        status: Not(In([LeaveStatusEnum.REJECTED, LeaveStatusEnum.CANCELLED])),
      }))
    ) {
      throw new ConflictException(
        'Resolve the linked extension or confirmed return before changing this leave.',
      );
    }
  }

  private async assertFamilyLeaveLimits(
    manager: EntityManager,
    companyId: number,
    plan: Plan,
    request: LeaveRequest,
  ) {
    if (!this.leaveStatutoryService) return;
    const issues = await this.leaveStatutoryService.familyLeaveIssues(
      companyId,
      plan.employee,
      plan.fields.leave_type_id,
      {
        id: request.id,
        start_date: plan.fields.start_date,
        total_days: plan.totalDays,
        event_date: plan.fields.event_date,
      },
      manager,
    );
    if (issues.length) throw new BadRequestException(issues.join(' '));
  }

  // ---------------------------------------------------------------- helpers

  private async employeeFor(
    manager: EntityManager,
    companyId: number,
    employeeId: number,
    actor: AuthenticatedUser,
  ) {
    const employee = await this.leaveService.findEmployeeOrFail(
      companyId,
      employeeId,
      manager,
    );
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);
    if (
      this.leaveService.isOwnLeaveRequest(employee, actor) &&
      !(await this.settings.ownLeaveAllowed(manager, companyId))
    ) {
      throw new ForbiddenException(
        'You cannot record, activate, edit or cancel your own leave here. Apply through self-service so it is approved by someone else.',
      );
    }
    return employee;
  }

  private async findRequestOrFail(
    manager: EntityManager,
    companyId: number,
    leaveRequestId: number,
    lock = false,
  ) {
    const request = await manager.getRepository(LeaveRequest).findOne({
      where: { id: leaveRequestId, company_id: companyId },
      ...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}),
    });
    if (!request) throw new NotFoundException('Leave request not found');
    return request;
  }

  /** Serializes leave changes per employee (same lock as submission). */
  private async lockEmployee(
    manager: EntityManager,
    companyId: number,
    employeeId: number,
  ) {
    await this.leaveService.lockPolicyChanges(manager, companyId, true);
    await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
      `leave-submit:${companyId}:${employeeId}`,
    ]);
  }

  private yearsOf(request: LeaveRequest, yearOf: (date: string) => string) {
    const included = (
      request.calculation_snapshot as { included_dates?: unknown } | null
    )?.included_dates;
    return Array.isArray(included)
      ? [
          ...new Set(
            included
              .filter((date): date is string => typeof date === 'string')
              .map(yearOf),
          ),
        ].sort()
      : [yearOf(String(request.start_date).slice(0, 10))];
  }

  /** Balances refreshed from the requests as they stand, row-locked. */
  private async balancesForYears(
    manager: EntityManager,
    companyId: number,
    employee: Employee,
    leaveTypeId: number,
    years: string[],
  ) {
    const balances: LeaveBalance[] = [];
    for (const year of years)
      balances.push(
        ...(await this.leaveBalanceService.ensureBalancesForEmployeeYear(
          companyId,
          employee,
          year,
          manager,
          leaveTypeId,
          true,
        )),
      );
    return balances;
  }

  private balancesForRequest(plan: Plan, request: LeaveRequest) {
    return [...plan.balances.entries()]
      .filter(([key]) => key.startsWith(`${request.leave_type_id}:`))
      .map(([, balance]) => balance);
  }

  private requireLeaveReason(value: string | null | undefined): string {
    const reason = value?.trim();
    if (!reason) throw new BadRequestException('reason is required');
    return reason;
  }

  private requestColumns(plan: Plan, reason: string) {
    return {
      leave_type_id: plan.fields.leave_type_id,
      start_date: plan.fields.start_date,
      end_date: plan.fields.end_date,
      duration_type: plan.fields.duration_type,
      half_day_session: plan.fields.half_day_session,
      start_time: plan.fields.start_time,
      end_time: plan.fields.end_time,
      requested_minutes: plan.calculation.requestedMinutes,
      total_days: this.leaveBalanceService.toDecimal(plan.totalDays),
      calculation_snapshot: plan.calculation.snapshot,
      calculation_hash: plan.calculation.hash,
      reason,
      event_date: plan.fields.event_date,
    };
  }

  private stampConfirmations(
    request: LeaveRequest,
    plan: Plan,
    dto: HrLeaveConfirmationDto,
    actor: AuthenticatedUser,
  ) {
    if (plan.requiresBalanceOverride) {
      request.balance_override_reason = dto.balance_override_reason!.trim();
      request.balance_override_at = new Date();
      request.balance_override_by_company_user_id =
        actor.companyMembershipId ?? null;
    }
    if (plan.clockInDates.length)
      request.clock_in_conflicts_confirmed_at = new Date();
  }

  private auditValues(request: LeaveRequest): Record<string, unknown> {
    return {
      status: request.status,
      leave_type_id: request.leave_type_id,
      start_date: request.start_date,
      end_date: request.end_date,
      duration_type: request.duration_type,
      half_day_session: request.half_day_session,
      start_time: request.start_time,
      end_time: request.end_time,
      total_days: request.total_days,
      reason: request.reason,
    };
  }

  private confirmationAudit(plan: Plan, dto: HrLeaveConfirmationDto) {
    return {
      balance_override_reason: plan.requiresBalanceOverride
        ? dto.balance_override_reason!.trim()
        : null,
      clock_in_dates_confirmed: plan.clockInDates,
      manual_attendance_adjustment_dates: plan.adjustmentDates,
    };
  }

  private ownLeaveAudit(ownLeave: boolean, reason?: string) {
    return ownLeave
      ? { self_recorded: true, self_record_reason: reason?.trim() ?? null }
      : {};
  }

  /** Balance before (from the plan) and after (as saved) per type/year. */
  private async balanceAudit(manager: EntityManager, plan: Plan) {
    const rows = await manager.getRepository(LeaveBalance).find({
      where: {
        id: In([...plan.balances.values()].map((balance) => balance.id)),
      },
    });
    return plan.impacts.map((impact) => {
      const row = rows.find(
        (item) =>
          item.leave_type_id === impact.leave_type_id &&
          item.fiscal_year === impact.leave_year,
      );
      return {
        ...impact,
        available_after_saved: row
          ? round2(this.ledger.calculateAvailableDays(row))
          : null,
      };
    });
  }

  private async saveAttachment(
    manager: EntityManager,
    request: LeaveRequest,
    file: Base64FileDto,
    actor: AuthenticatedUser,
  ) {
    const stored = await this.filesService.savePrivateBase64File(file, {
      directorySegments: [
        'documents',
        'leave',
        `company-${request.company_id}`,
      ],
      fileNamePrefix: `leave-${request.id}`,
      allowedMimeTypes: [...HR_PRIVATE_DOCUMENT_MIME_TYPES],
      maxFileSizeBytes: HR_PRIVATE_DOCUMENT_MAX_BYTES,
      validateFileSignature: true,
    });
    const repository = manager.getRepository(LeaveDocument);
    const document = await repository.save(
      repository.create({
        leave_request_id: request.id,
        file_url: stored.publicPath,
        file_name: stored.originalFileName,
        file_type: stored.mimeType,
        uploaded_by_company_user_id: actor.companyMembershipId!,
      }),
    );
    request.evidence_received_at = document.uploaded_at ?? new Date();
    await manager
      .getRepository(LeaveRequest)
      .update(
        { id: request.id },
        { evidence_received_at: request.evidence_received_at },
      );
    await this.leaveAuditService.log(
      {
        company_id: request.company_id,
        leave_request_id: request.id,
        action: 'leave_request.document_added',
        entity_name: 'leave_document',
        entity_id: document.id,
        actor,
        payload: {
          file_name: document.file_name,
          file_type: document.file_type,
        },
      },
      manager,
    );
  }

  /**
   * Rebuilds attendance inside the leave transaction: dates up to today,
   * plus any later date that already has a summary. Clock-ins are never
   * deleted; on cancel the day is recalculated from them, which restores
   * the status it had before the leave.
   */
  private async rebuildAttendance(
    manager: EntityManager,
    companyId: number,
    employeeId: number,
    window: { from: string; to: string },
  ) {
    const today = leaveBusinessDate();
    const from = String(window.from).slice(0, 10);
    const to = String(window.to).slice(0, 10);
    const dates = buildDateOnlyRange(from, to < today ? to : today);
    if (to > today) {
      const later = await manager.query<Array<{ date: string }>>(
        `SELECT to_char(attendance_date, 'YYYY-MM-DD') AS date
           FROM attendance_daily_summaries
          WHERE company_id = $1 AND employee_id = $2
            AND attendance_date > $3 AND attendance_date BETWEEN $4 AND $5`,
        [companyId, employeeId, today, from, to],
      );
      dates.push(...later.map((row) => row.date));
    }
    if (!dates.length) return;
    await this.attendanceDailySummaryService
      .inTransaction(manager)
      .rebuildSummariesForEmployeeDates({
        companyId,
        employeeDates: dates.map((attendanceDate) => ({
          employeeId,
          attendanceDate,
        })),
        refreshLeaveBalances: true,
      });
  }

  private async clockInDates(
    manager: EntityManager,
    companyId: number,
    employeeId: number,
    from: string,
    to: string,
  ) {
    const rows = await manager.query<Array<{ date: string }>>(
      `SELECT DISTINCT to_char(d, 'YYYY-MM-DD') AS date FROM (
         SELECT attendance_date AS d FROM attendance_processed_events
          WHERE company_id = $1 AND employee_id = $2 AND is_valid = true
            AND attendance_date BETWEEN $3 AND $4
         UNION
         SELECT attendance_date FROM attendance_mobile_punches
          WHERE company_id = $1 AND employee_id = $2
            AND validation_status IN ('APPROVED', 'OVERRIDE_APPROVED')
            AND attendance_date BETWEEN $3 AND $4
         UNION
         SELECT attendance_date FROM attendance_daily_summaries
          WHERE company_id = $1 AND employee_id = $2
            AND check_in_at IS NOT NULL
            AND attendance_date BETWEEN $3 AND $4
       ) dates ORDER BY 1`,
      [companyId, employeeId, from, to],
    );
    return rows.map((row) => row.date);
  }

  /** Manual attendance corrections keep precedence over leave (D4). */
  private async adjustmentDates(
    manager: EntityManager,
    companyId: number,
    employeeId: number,
    from: string,
    to: string,
  ) {
    const rows = await manager.query<Array<{ date: string }>>(
      `SELECT DISTINCT to_char(attendance_date, 'YYYY-MM-DD') AS date
         FROM attendance_daily_summary_adjustments
        WHERE company_id = $1 AND employee_id = $2 AND is_active = true
          AND attendance_date BETWEEN $3 AND $4
        ORDER BY 1`,
      [companyId, employeeId, from, to],
    );
    return rows.map((row) => row.date);
  }

  private async findOverlap(
    manager: EntityManager,
    companyId: number,
    employeeId: number,
    from: string,
    to: string,
    ignoreId?: number,
  ) {
    const query = manager
      .getRepository(LeaveRequest)
      .createQueryBuilder('request')
      .select(['request.id', 'request.leave_no', 'request.status'])
      .where('request.company_id = :companyId', { companyId })
      .andWhere('request.employee_id = :employeeId', { employeeId })
      .andWhere('request.status IN (:...statuses)', {
        statuses: BLOCKING_STATUSES,
      })
      .andWhere('request.start_date <= :to', { to })
      .andWhere('request.end_date >= :from', { from })
      .orderBy('request.start_date', 'ASC');
    if (ignoreId) query.andWhere('request.id != :ignoreId', { ignoreId });
    const found = await query.getOne();
    return found ? { leave_no: found.leave_no, status: found.status } : null;
  }

  private presentPlan(plan: Plan, existing: LeaveRequest | null) {
    const snapshot = plan.calculation.snapshot as Record<string, unknown>;
    const closedChange = plan.impacts.some(
      (impact) => impact.closed && impact.change_days !== 0,
    );
    return {
      leave_request_id: existing?.id ?? null,
      current_status: existing?.status ?? null,
      employee_id: plan.employee.id,
      own_leave: plan.ownLeave,
      leave_type_id: plan.fields.leave_type_id,
      leave_type_name: plan.leaveType.name,
      start_date: plan.fields.start_date,
      end_date: plan.fields.end_date,
      duration_type: plan.fields.duration_type,
      total_days: plan.totalDays,
      day_counting_method: snapshot.day_counting_method ?? null,
      included_dates: snapshot.included_dates ?? [],
      excluded_dates: snapshot.excluded_dates ?? [],
      balance_impact: plan.impacts,
      requires_balance_override: plan.requiresBalanceOverride,
      clock_in_dates: plan.clockInDates,
      manual_adjustment_dates: plan.adjustmentDates,
      overlap: plan.overlap,
      locked_period: plan.lockedPeriodMessage,
      closed_leave_year: closedChange,
      can_save_draft: !plan.overlap,
      can_activate: !plan.overlap && !plan.lockedPeriodMessage && !closedChange,
    };
  }

  private notify(
    companyId: number,
    request: LeaveRequest,
    stage: 'activated' | 'updated' | 'cancelled',
    actor: AuthenticatedUser,
    extra: { reason?: string; leaveTypeName?: string },
  ) {
    const days = Number(request.total_days).toLocaleString('en-US', {
      maximumFractionDigits: 2,
    });
    const period = `${String(request.start_date).slice(0, 10)} to ${String(request.end_date).slice(0, 10)}`;
    const text = {
      activated: [
        'Leave recorded by HR',
        `HR recorded leave ${request.leave_no} for you from ${period} (${days} day(s)). It is active and has been deducted from your balance.`,
      ],
      updated: [
        'Your leave was changed by HR',
        `HR changed leave ${request.leave_no}: it now runs from ${period} (${days} day(s)). Reason: ${extra.reason ?? '-'}`,
      ],
      cancelled: [
        'Your leave was cancelled by HR',
        `HR cancelled leave ${request.leave_no} (${period}). The days were returned to your balance. Reason: ${extra.reason ?? '-'}`,
      ],
    }[stage];
    emitLeaveLifecycle(this.eventEmitter, {
      companyId,
      eventKey: `leave.hr_record.${stage}`,
      title: text[0],
      message: text[1],
      employeeId: request.employee_id,
      notifyHr: false,
      senderCompanyUserId: actor.companyMembershipId ?? null,
      entityType: 'LEAVE_REQUEST',
      entityId: request.id,
      actionUrl: '/dashboard/me/leave',
      dedupeKey: `leave-hr-record:${request.id}:${stage}:${request.calculation_version}:${request.version}`,
      priority: 'medium',
      metadata: { leave_request_id: request.id, leave_no: request.leave_no },
    });
  }

  /**
   * HR changed their own leave without approval: tell the company
   * administrators. Runs after the commit, so a failure is only logged.
   */
  private async notifyReviewers(
    companyId: number,
    request: LeaveRequest,
    stage: 'activated' | 'updated' | 'cancelled',
    actor: AuthenticatedUser,
    reason?: string,
  ) {
    try {
      const recipients = (await this.settings.reviewers(companyId))
        .map((reviewer) => reviewer.id)
        .filter((id) => id !== actor.companyMembershipId);
      if (!recipients.length) {
        this.logger.warn(
          `Nobody to notify: HR changed their own leave ${request.id} in company ${companyId}`,
        );
        return;
      }
      const employee = await this.dataSource
        .getRepository(Employee)
        .findOneOrFail({
          where: { id: request.employee_id, company_id: companyId },
          select: { id: true, first_name: true, last_name: true },
        });
      const name = `${employee.first_name} ${employee.last_name}`.trim();
      const action = {
        activated: 'recorded',
        updated: 'changed',
        cancelled: 'cancelled',
      }[stage];
      const period = `${String(request.start_date).slice(0, 10)} to ${String(request.end_date).slice(0, 10)}`;
      emitLeaveLifecycle(this.eventEmitter, {
        companyId,
        eventKey: 'leave.hr_record.self_recorded',
        title: `HR ${action} their own leave`,
        message: `${name} ${action} their own leave ${request.leave_no} (${period}, ${Number(request.total_days)} day(s)) without approval. Reason: ${reason?.trim() || '-'}`,
        recipientCompanyUserIds: recipients,
        senderCompanyUserId: actor.companyMembershipId ?? null,
        entityType: 'LEAVE_REQUEST',
        entityId: request.id,
        actionUrl: '/dashboard/leave-management/requests',
        dedupeKey: `leave-hr-record-own:${request.id}:${stage}:${request.calculation_version}:${request.version}`,
        priority: 'high',
        metadata: { leave_request_id: request.id, leave_no: request.leave_no },
      });
    } catch (error) {
      this.logger.error(
        `Could not notify administrators about own leave ${request.id}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /** Runs read work that may write (balance refresh) and rolls it back. */
  private async inRolledBackTransaction<T>(
    work: (manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    const runner = this.dataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    try {
      return await work(runner.manager);
    } finally {
      await runner.rollbackTransaction();
      await runner.release();
    }
  }
}
