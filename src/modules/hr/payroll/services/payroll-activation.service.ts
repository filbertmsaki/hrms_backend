import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import {
  DataSource,
  EntityManager,
  In,
  IsNull,
  LessThan,
  LessThanOrEqual,
  MoreThan,
  MoreThanOrEqual,
  Not,
} from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import {
  ActionItemsService,
  UpsertActionItemInput,
} from '../../action-inbox/action-items.service';
import { ActionItemTypeEnum } from '../../action-inbox/enums/action-item-type.enum';
import { NotificationOrchestratorService } from '../../../notifications/notification-orchestrator.service';
import { NotificationChannelEnum } from '../../../notifications/enums/notification-channel.enum';
import {
  EmployeeCompensationVersion,
  EmployeeCompensationVersionStatusEnum,
} from '../../employee-movements/entities/employee-compensation-version.entity';
import { Employee } from '../../employees/entities/employee.entity';
import { EmploymentStatusEnum } from '../../employees/enums/employment-status.enum';
import { HrAccessService } from '../../shared/hr-access.service';
import {
  ACTIVATION_STATUSES,
  ActivationEnrollmentQueryDto,
  EndEnrollmentDto,
  ValidateAllEnrollmentsDto,
} from '../dto/activation.dto';
import { EmployeePayrollEnrollment } from '../entities/employee-payroll-enrollment.entities';
import { EmployeePayrollProfile } from '../entities/employee-payroll-profile.entity';
import {
  PayrollCalendar,
  PayrollPeriod,
} from '../entities/payroll-calendar.entities';
import { PayrollSettings } from '../entities/payroll-settings.entity';
import {
  EmployeePayrollEnrollmentStatusEnum as Status,
  PayrollCalendarStatusEnum,
  PayrollPeriodStatusEnum,
} from '../payroll.enums';
import {
  EnrollmentValidation,
  failedErrors,
  toValidationSummary,
} from './enrollment-validation';
import {
  EnrollmentReadinessService,
  SetupReadinessCache,
} from './enrollment-readiness.service';
import {
  EmployeePayrollEnrollmentService,
  toEnrollmentEmployee,
} from './employee-payroll-enrollment.service';
import { PayrollAuditService } from './payroll-audit.service';
import { periodPayableDates } from './payroll-proration';
import { loadPayrollExitDates } from './payroll-exit-dates';
import {
  lockPayrollLifecycle,
  STARTED_PAYROLL_PERIODS,
} from './payroll-change-window';
import {
  assertExpectedVersion,
  cleanText,
  dayBefore,
  payrollBusinessDate,
} from './payroll-setup.helpers';
import { PayrollSetupStatusService } from './payroll-setup-status.service';
import { periodSettings } from './payroll-period-settings';

type EnrollmentRow = EmployeePayrollEnrollment & {
  employee: Employee;
  calendar: PayrollCalendar | null;
  compensationVersion: EmployeeCompensationVersion | null;
};

type Validated = {
  row: EnrollmentRow;
  validation: EnrollmentValidation;
  onHold: boolean;
};

const ENROLLMENT = 'EMPLOYEE_PAYROLL_ENROLLMENT';
const AWAITING_ACTIVATION = [Status.APPROVED, Status.SCHEDULED];

/**
 * Payroll → Activation (phase 3): validates approved enrollments against the
 * company configuration, activates, holds and ends them, and opens payroll
 * periods once the company and every active employee are ready.
 * Contract: docs/payroll-enrollment-activation.md.
 */
@Injectable()
export class PayrollActivationService {
  private readonly logger = new Logger(PayrollActivationService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly hrAccessService: HrAccessService,
    private readonly auditService: PayrollAuditService,
    private readonly setupStatus: PayrollSetupStatusService,
    private readonly enrollmentReadiness: EnrollmentReadinessService,
    private readonly enrollments: EmployeePayrollEnrollmentService,
    private readonly actions: ActionItemsService,
    private readonly notifications: NotificationOrchestratorService,
  ) {}

  /* ---------- Enrollments ---------- */

  async listEnrollments(
    actor: AuthenticatedUser,
    query: ActivationEnrollmentQueryDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employeeIds =
      await this.hrAccessService.getAccessibleEmployeeIds(actor);
    if (employeeIds?.length === 0) return [];
    const manager = this.dataSource.manager;
    const qb = this.rowsQuery(manager, companyId).andWhere(
      'enrollment.status IN (:...statuses)',
      { statuses: query.status ? [query.status] : [...ACTIVATION_STATUSES] },
    );
    if (employeeIds)
      qb.andWhere('enrollment.employeeId IN (:...employeeIds)', {
        employeeIds,
      });
    const search = query.search?.trim();
    if (search)
      qb.andWhere(
        `strpos(lower(concat_ws(' ', employee.first_name, employee.last_name, employee.employee_no)), lower(:search)) > 0`,
        { search },
      );
    qb.orderBy('employee.first_name', 'ASC')
      .addOrderBy('employee.last_name', 'ASC')
      .addOrderBy('enrollment.id', 'ASC');
    const rows = (await qb.getMany()) as EnrollmentRow[];
    const summaries = await this.enrollments.toSummaries(companyId, rows);
    return query.ready === undefined
      ? summaries
      : summaries.filter(
          (row) => (row.validation?.ready ?? false) === query.ready,
        );
  }

  /** `EnrollmentDetail` of one enrollment, for Payroll → Activation. */
  async get(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const row = await this.findRow(this.dataSource.manager, companyId, id);
    await this.assertAccessible(actor, row.employeeId);
    return this.detail(actor, id);
  }

  async validate(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const manager = this.dataSource.manager;
    const row = await this.findRow(manager, companyId, id);
    await this.assertAccessible(actor, row.employeeId);
    if (row.status === Status.ENDED)
      throw new BadRequestException('An ended enrollment is not validated.');
    const { validation } = await this.enrollmentReadiness.evaluate(
      actor,
      manager,
      row,
    );
    await this.storeValidation(manager, row.id, validation);
    await this.auditService.log({
      actor,
      companyId,
      action: 'payroll.activation.validated',
      entityType: ENROLLMENT,
      entityId: row.id,
      summary: validationAuditSummary(validation),
    });
    return validation;
  }

  async validateAll(actor: AuthenticatedUser, dto: ValidateAllEnrollmentsDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const statuses = dto.status ? [dto.status] : [...ACTIVATION_STATUSES];
    const manager = this.dataSource.manager;
    const employeeIds =
      await this.hrAccessService.getAccessibleEmployeeIds(actor);
    const qb = this.rowsQuery(manager, companyId).andWhere(
      'enrollment.status IN (:...statuses)',
      { statuses },
    );
    if (employeeIds)
      qb.andWhere('enrollment.employeeId IN (:...employeeIds)', {
        employeeIds: employeeIds.length ? employeeIds : [0],
      });
    const rows = (await qb.getMany()) as EnrollmentRow[];
    const results = await this.validateRows(actor, manager, rows);
    const ready = results.filter((item) => item.validation.ready).length;
    await this.dataSource.transaction(async (tx) => {
      for (const item of results)
        await this.storeValidation(tx, item.row.id, item.validation);
      await this.auditService.log(
        {
          actor,
          companyId,
          action: 'payroll.activation.validated_all',
          entityType: ENROLLMENT,
          entityId: 'all',
          summary: {
            statuses,
            validated: results.length,
            ready,
            not_ready: results.length - ready,
          },
        },
        tx,
      );
    });
    return {
      validated: results.length,
      ready,
      notReady: results.length - ready,
    };
  }

  async activate(
    actor: AuthenticatedUser,
    id: number,
    expectedVersion?: number,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const outcome = await this.activateDue(
      companyId,
      id,
      new Date(),
      actor,
      expectedVersion,
    );
    if (!outcome.activated) {
      throw new BadRequestException({
        message: outcome.reason ?? 'The enrollment cannot be activated.',
        failedChecks:
          outcome.validation?.checks.filter(
            (check) => !check.passed && check.severity === 'ERROR',
          ) ?? [],
      });
    }
    return this.detail(actor, id);
  }

  @Cron(CronExpression.EVERY_MINUTE, {
    name: 'payroll-enrollment-effective-dates',
    waitForCompletion: true,
  })
  async runScheduledTransitions() {
    await this.applyScheduledTransitions();
  }

  async applyScheduledTransitions(now = new Date()) {
    const today = payrollBusinessDate(now);
    const salaries = this.dataSource.getRepository(EmployeeCompensationVersion);
    await salaries.update(
      {
        status: In([
          EmployeeCompensationVersionStatusEnum.ACTIVE,
          EmployeeCompensationVersionStatusEnum.SCHEDULED,
        ]),
        effectiveTo: LessThan(today),
      },
      { status: EmployeeCompensationVersionStatusEnum.SUPERSEDED },
    );
    await salaries.update(
      {
        status: EmployeeCompensationVersionStatusEnum.SCHEDULED,
        effectiveFrom: LessThanOrEqual(today),
      },
      { status: EmployeeCompensationVersionStatusEnum.ACTIVE },
    );
    const repository = this.dataSource.getRepository(EmployeePayrollEnrollment);
    let lastId = 0;
    for (;;) {
      const rows = await repository.find({
        where: [
          {
            id: MoreThan(lastId),
            status: In(AWAITING_ACTIVATION),
            effectiveFrom: LessThanOrEqual(today),
            approvalFingerprint: Not(IsNull()),
          },
          {
            id: MoreThan(lastId),
            status: Status.ACTIVE,
            effectiveTo: LessThan(today),
          },
        ],
        select: { id: true, companyId: true, status: true },
        order: { id: 'ASC' },
        take: 50,
      });
      if (!rows.length) return;
      for (const row of rows) {
        lastId = row.id;
        try {
          if (row.status === Status.ACTIVE) {
            await this.dataSource.transaction(async (manager) => {
              await this.lockCompanyLifecycle(manager, row.companyId);
              const enrollment = await this.lockEnrollment(
                manager,
                row.companyId,
                row.id,
              );
              if (
                enrollment.status === Status.ACTIVE &&
                enrollment.effectiveTo &&
                enrollment.effectiveTo < today
              )
                await this.finishEnrollment(manager, enrollment, now);
            });
          } else {
            await this.activateDue(row.companyId, row.id, now);
          }
        } catch (error) {
          this.logger.error(
            `Payroll enrollment ${row.id} could not apply its effective date (${error instanceof Error ? error.name : 'unknown error'}).`,
          );
        }
      }
    }
  }

  private async activateDue(
    companyId: number,
    id: number,
    now: Date,
    actor?: AuthenticatedUser,
    expectedVersion?: number,
  ): Promise<{
    activated: boolean;
    reason?: string;
    validation?: EnrollmentValidation;
  }> {
    return this.dataSource.transaction(async (manager) => {
      await this.lockCompanyLifecycle(manager, companyId);
      const enrollment = await this.lockEnrollment(manager, companyId, id);
      assertExpectedVersion(enrollment, expectedVersion, 'The enrollment');
      if (actor) await this.assertAccessible(actor, enrollment.employeeId);
      if (enrollment.status === Status.ACTIVE) return { activated: true };
      if (!AWAITING_ACTIVATION.includes(enrollment.status))
        return {
          activated: false,
          reason: 'Only an approved enrollment can be activated.',
        };
      if (!enrollment.approvalFingerprint)
        return {
          activated: false,
          reason: 'This approval predates automatic activation.',
        };
      if (enrollment.effectiveFrom > payrollBusinessDate(now))
        return {
          activated: false,
          reason: `This enrollment starts on ${enrollment.effectiveFrom}.`,
        };
      const row = await this.findRow(manager, companyId, id);
      const { validation, matchesApproval, contractWarning } =
        await this.enrollmentReadiness.evaluate(
          actor,
          manager,
          row,
          enrollment.effectiveFrom,
          { allowHold: false },
        );
      const repository = manager.getRepository(EmployeePayrollEnrollment);
      const previous = await repository.findOne({
        where: {
          companyId,
          employeeId: enrollment.employeeId,
          status: Status.ACTIVE,
        },
        lock: { mode: 'pessimistic_write' },
      });
      let reason: string | null = null;
      if (!validation.ready)
        reason = `The enrollment is not ready to activate: ${failedErrors(validation).join(' ')}`;
      else if (!matchesApproval(enrollment.approvalFingerprint))
        reason =
          'Payroll information changed after approval. Submit the enrollment for approval again.';
      else if (previous && previous.effectiveFrom >= enrollment.effectiveFrom)
        reason = `The employee’s current enrollment starts on ${previous.effectiveFrom}; the new one must start after that.`;
      else if (
        await this.hasStartedPeriod(
          manager,
          companyId,
          [
            ...new Set([
              enrollment.calendarId,
              ...(previous ? [previous.calendarId] : []),
            ]),
          ],
          enrollment.effectiveFrom,
          Boolean(previous),
        )
      )
        reason = previous
          ? 'This replacement affects a payroll period that has already opened.'
          : 'This start date affects a locked or closed payroll period.';
      if (reason) {
        await this.storeValidation(manager, id, validation, {
          at: now,
          reason,
        });
        return { validation, activated: false, reason };
      }

      await this.enrollments.applyApprovedInputs(manager, enrollment, actor);
      if (previous) {
        const before = { ...previous };
        const lastPayableDate = dayBefore(enrollment.effectiveFrom);
        previous.status = Status.ENDED;
        if (!previous.effectiveTo || previous.effectiveTo > lastPayableDate)
          previous.effectiveTo = lastPayableDate;
        previous.endedAt = now;
        previous.endReason = `Replaced by enrollment #${enrollment.id}.`;
        previous.updatedByCompanyUserId = actor?.companyMembershipId ?? null;
        await repository.save(previous);
        await this.auditService.log(
          {
            actor,
            companyId,
            action: 'payroll.activation.ended',
            entityType: ENROLLMENT,
            entityId: previous.id,
            summary: {
              replaced_by_enrollment_id: enrollment.id,
              effective_to: previous.effectiveTo,
              source: actor ? 'MANUAL' : 'SCHEDULED',
            },
            beforeValues: before,
            afterValues: { ...previous },
          },
          manager,
        );
      }

      const profile = await manager
        .getRepository(EmployeePayrollProfile)
        .findOne({
          where: { companyId, employeeId: enrollment.employeeId },
          lock: { mode: 'pessimistic_write' },
        });
      if (profile) {
        if (!profile.payrollEnabled) {
          profile.payrollEnabled = true;
          profile.updatedByCompanyUserId = actor?.companyMembershipId ?? null;
          await manager.getRepository(EmployeePayrollProfile).save(profile);
        }
      }

      const before = { ...enrollment };
      enrollment.status = Status.ACTIVE;
      enrollment.activatedAt = now;
      enrollment.activatedByCompanyUserId = actor?.companyMembershipId ?? null;
      enrollment.updatedByCompanyUserId = actor?.companyMembershipId ?? null;
      enrollment.activationLastAttemptAt = now;
      enrollment.activationBlockedReason = null;
      enrollment.validationSummary = toValidationSummary(validation);
      const saved = await repository.save(enrollment);
      await this.auditService.log(
        {
          actor,
          companyId,
          action: 'payroll.activation.activated',
          entityType: ENROLLMENT,
          entityId: saved.id,
          summary: {
            employee_id: saved.employeeId,
            effective_from: saved.effectiveFrom,
            ended_enrollment_id: previous?.id ?? null,
            warnings: validation.warningCount,
            activated_at: now,
            submitted_by_company_user_id: saved.submittedByCompanyUserId,
            ...(contractWarning && { contract_warning: contractWarning }),
            source: actor ? 'MANUAL' : 'SCHEDULED',
          },
          beforeValues: { ...before, validationSummary: undefined },
          afterValues: { ...saved, validationSummary: undefined },
        },
        manager,
      );
      if (contractWarning)
        await this.enrollments.notifyContractWarning(
          manager,
          saved,
          contractWarning,
          row.employee,
          actor,
        );
      return { validation, activated: true };
    });
  }

  async hold(
    actor: AuthenticatedUser,
    id: number,
    reason: string,
    reviewOn?: string,
    releaseOn?: string,
  ) {
    const today = payrollBusinessDate();
    if (
      (reviewOn && reviewOn < today) ||
      (releaseOn && releaseOn < today) ||
      (reviewOn && releaseOn && releaseOn < reviewOn)
    )
      throw new BadRequestException(
        'Review and expected release dates must be current and in chronological order.',
      );
    return this.setHold(actor, id, cleanText(reason), reviewOn, releaseOn);
  }

  async release(actor: AuthenticatedUser, id: number) {
    return this.setHold(actor, id, null);
  }

  async end(actor: AuthenticatedUser, id: number, dto: EndEnrollmentDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    await this.dataSource.transaction(async (manager) => {
      await this.lockCompanyLifecycle(manager, companyId);
      const enrollment = await this.lockEnrollment(manager, companyId, id);
      assertExpectedVersion(enrollment, dto.expected_version, 'The enrollment');
      await this.assertAccessible(actor, enrollment.employeeId);
      if (enrollment.status !== Status.ACTIVE)
        throw new BadRequestException(
          'Only an active enrollment can be ended.',
        );
      if (dto.effective_to < enrollment.effectiveFrom)
        throw new BadRequestException(
          `The end date must be on or after ${enrollment.effectiveFrom}, when the enrollment starts.`,
        );
      const existingEnd = enrollment.effectiveTo;
      const firstAffectedDate = dayAfter(
        existingEnd && existingEnd < dto.effective_to
          ? existingEnd
          : dto.effective_to,
      );
      if (
        existingEnd !== dto.effective_to &&
        (await this.hasStartedPeriod(
          manager,
          companyId,
          [enrollment.calendarId],
          firstAffectedDate,
        ))
      )
        throw new ConflictException(
          'This end date affects a payroll period that has already opened.',
        );

      const before = { ...enrollment };
      const now = new Date();
      enrollment.effectiveTo = dto.effective_to;
      enrollment.endReason = cleanText(dto.reason);
      enrollment.updatedByCompanyUserId = actor.companyMembershipId ?? null;
      if (dto.effective_to < payrollBusinessDate(now)) {
        await this.finishEnrollment(manager, enrollment, now, actor, before);
        return;
      }
      const saved = await manager
        .getRepository(EmployeePayrollEnrollment)
        .save(enrollment);
      await this.auditService.log(
        {
          actor,
          companyId,
          action: 'payroll.activation.end_scheduled',
          entityType: ENROLLMENT,
          entityId: saved.id,
          summary: {
            effective_to: saved.effectiveTo,
            reason: saved.endReason,
          },
          beforeValues: { ...before, validationSummary: undefined },
          afterValues: { ...saved, validationSummary: undefined },
        },
        manager,
      );
    });
    return this.detail(actor, id);
  }

  private async finishEnrollment(
    manager: EntityManager,
    enrollment: EmployeePayrollEnrollment,
    now: Date,
    actor?: AuthenticatedUser,
    before = { ...enrollment },
  ) {
    enrollment.status = Status.ENDED;
    enrollment.endedAt = now;
    enrollment.updatedByCompanyUserId = actor?.companyMembershipId ?? null;
    const saved = await manager
      .getRepository(EmployeePayrollEnrollment)
      .save(enrollment);
    const profile = await manager
      .getRepository(EmployeePayrollProfile)
      .findOne({
        where: {
          companyId: enrollment.companyId,
          employeeId: enrollment.employeeId,
        },
        lock: { mode: 'pessimistic_write' },
      });
    if (profile?.payrollEnabled) {
      profile.payrollEnabled = false;
      profile.updatedByCompanyUserId = actor?.companyMembershipId ?? null;
      await manager.getRepository(EmployeePayrollProfile).save(profile);
    }
    await this.auditService.log(
      {
        actor,
        companyId: saved.companyId,
        action: 'payroll.activation.ended',
        entityType: ENROLLMENT,
        entityId: saved.id,
        summary: {
          effective_to: saved.effectiveTo,
          reason: saved.endReason,
          source: actor ? 'MANUAL' : 'SCHEDULED',
        },
        beforeValues: { ...before, validationSummary: undefined },
        afterValues: { ...saved, validationSummary: undefined },
      },
      manager,
    );
  }

  /* ---------- Periods ---------- */

  async listPeriods(actor: AuthenticatedUser, calendarId?: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const calendars = this.dataSource.getRepository(PayrollCalendar);
    const calendar = calendarId
      ? await calendars.findOneBy({ id: calendarId, companyId })
      : ((await calendars.findOneBy({
          companyId,
          isDefault: true,
          status: PayrollCalendarStatusEnum.ACTIVE,
        })) ??
        (await calendars.findOne({
          where: { companyId, status: PayrollCalendarStatusEnum.ACTIVE },
          order: { startDate: 'ASC', id: 'ASC' },
        })));
    if (calendarId && !calendar)
      throw new NotFoundException('Payroll calendar not found.');
    if (!calendar) return [];
    const [periods, settings] = await Promise.all([
      this.dataSource.getRepository(PayrollPeriod).find({
        where: { companyId, calendarId: calendar.id },
        order: { sequence: 'ASC' },
      }),
      this.dataSource.getRepository(PayrollSettings).findOneBy({ companyId }),
    ]);
    return periods.map((period) => ({
      ...toPeriodSummary(period),
      ...periodSettings(period, settings),
    }));
  }

  async readiness(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const period = await this.dataSource
      .getRepository(PayrollPeriod)
      .findOneBy({ id, companyId });
    if (!period) throw new NotFoundException('Payroll period not found.');
    const { readiness } = await this.computeReadiness(
      actor,
      companyId,
      period,
      this.dataSource.manager,
    );
    return readiness;
  }

  async openPeriod(
    actor: AuthenticatedUser,
    id: number,
    expectedVersion?: number,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    return this.dataSource.transaction(async (manager) => {
      await this.lockCompanyLifecycle(manager, companyId);
      const repository = manager.getRepository(PayrollPeriod);
      const period = await repository.findOne({
        where: { id, companyId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!period) throw new NotFoundException('Payroll period not found.');
      assertExpectedVersion(period, expectedVersion, 'The period');
      const { readiness, validated } = await this.computeReadiness(
        actor,
        companyId,
        period,
        manager,
      );
      if (!readiness.ready)
        throw new BadRequestException({
          message: `The period cannot be opened: ${readiness.blockingIssues.join(' ')}`,
          blockingIssues: readiness.blockingIssues,
        });
      for (const item of validated)
        await this.storeValidation(manager, item.row.id, item.validation);
      period.status = PayrollPeriodStatusEnum.OPEN;
      period.openedAt = new Date();
      period.openedByCompanyUserId = actor.companyMembershipId ?? null;
      period.readinessSnapshot = {
        checked_at: new Date().toISOString(),
        setup: readiness.setup,
        totals: readiness.totals,
        employees: readiness.employees.map((item) => ({
          enrollment_id: item.enrollmentId,
          employee_id: item.employee.id,
          status: item.status,
          ready: item.ready,
          error_count: item.errorCount,
          warning_count: item.warningCount,
          on_hold: item.onHold,
        })),
        not_enrolled_employee_ids: readiness.notEnrolled.map((item) => item.id),
      };
      const saved = await repository.save(period);
      await this.auditService.log(
        {
          actor,
          companyId,
          action: 'payroll.activation.period_opened',
          entityType: 'PAYROLL_PERIOD',
          entityId: saved.id,
          summary: {
            calendar_id: saved.calendarId,
            code: saved.code,
            name: saved.name,
            totals: readiness.totals,
          },
          beforeValues: { status: PayrollPeriodStatusEnum.SCHEDULED },
          afterValues: {
            status: saved.status,
            opened_at: saved.openedAt,
            opened_by_company_user_id: saved.openedByCompanyUserId,
          },
        },
        manager,
      );
      return { ...readiness, ...toPeriodSummary(saved) };
    });
  }

  /* ---------- Internals ---------- */

  private async setHold(
    actor: AuthenticatedUser,
    id: number,
    reason: string | null,
    reviewOn?: string,
    releaseOn?: string,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const holding = reason !== null;
    await this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const enrollment = await this.lockEnrollment(manager, companyId, id);
      await this.assertAccessible(actor, enrollment.employeeId);
      if (!ACTIVATION_STATUSES.some((status) => status === enrollment.status))
        throw new BadRequestException(
          'Only approved, scheduled, or active enrollments can be held or released.',
        );
      const repository = manager.getRepository(EmployeePayrollProfile);
      const profile = await repository.findOne({
        where: { companyId, employeeId: enrollment.employeeId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!profile)
        throw new BadRequestException('The employee has no payroll profile.');
      if (!holding && !profile.payrollHold)
        throw new BadRequestException('Payroll is not on hold.');
      const before = {
        payrollHold: profile.payrollHold,
        payrollHoldReason: profile.payrollHoldReason,
      };
      profile.payrollHold = holding;
      profile.payrollHoldReason = reason;
      profile.updatedByCompanyUserId = actor.companyMembershipId ?? null;
      const savedProfile = await repository.save(profile);
      const source = {
        companyId,
        sourceModule: 'payroll',
        sourceEntityType: 'PAYROLL_HOLD_REVIEW',
        sourceEntityId: profile.id,
      };
      const actions: UpsertActionItemInput[] = [];
      if (holding && actor.companyMembershipId) {
        const forReview = {
          ...source,
          assigneeCompanyUserId: actor.companyMembershipId,
          assigneeEmployeeId: actor.employeeId,
          actionType: ActionItemTypeEnum.TASK,
          metadata: { workflow_permission: 'payroll:activate' },
          actionUrl: `/dashboard/payroll/activation?tab=employees&enrollment=${enrollment.id}`,
        };
        actions.push({
          ...forReview,
          sourceKey: `payroll:hold:${profile.id}:review`,
          title: 'Review payroll hold',
          dueAt: reviewOn ? new Date(`${reviewOn}T09:00:00+03:00`) : null,
        });
        if (releaseOn)
          actions.push({
            ...forReview,
            sourceKey: `payroll:hold:${profile.id}:release`,
            title: 'Review expected payroll release',
            dueAt: new Date(`${releaseOn}T09:00:00+03:00`),
          });
      }
      await this.actions.syncWorkflowActions(manager, source, actions);
      if (before.payrollHold !== holding) {
        const employee = await manager.findOneBy(Employee, {
          company_id: companyId,
          id: enrollment.employeeId,
        });
        if (
          employee?.company_user_id &&
          employee.employment_status === EmploymentStatusEnum.ACTIVE
        ) {
          await this.notifications.create(
            {
              company_id: companyId,
              receiver_company_user_id: employee.company_user_id,
              sender_company_user_id: actor.companyMembershipId,
              event_key: holding
                ? 'hr.payroll.hold_applied'
                : 'hr.payroll.hold_released',
              related_module: 'payroll',
              entity_type: ENROLLMENT,
              entity_id: enrollment.id,
              title: holding ? 'Payroll hold applied' : 'Payroll hold released',
              message:
                'Contact Payroll through HRMS if you have questions about this change.',
              action_url: '/dashboard/me/finance',
              channels: [NotificationChannelEnum.IN_APP],
              dedupe_key: `payroll-hold-state:${profile.id}:${savedProfile.version}`,
            },
            manager,
          );
        }
      }
      await this.auditService.log(
        {
          actor,
          companyId,
          action: holding
            ? 'payroll.activation.held'
            : 'payroll.activation.released',
          entityType: ENROLLMENT,
          entityId: enrollment.id,
          summary: {
            employee_id: enrollment.employeeId,
            payroll_profile_id: profile.id,
            reason,
            review_on: reviewOn ?? null,
            expected_release_on: releaseOn ?? null,
          },
          beforeValues: before,
          afterValues: {
            payrollHold: profile.payrollHold,
            payrollHoldReason: profile.payrollHoldReason,
          },
        },
        manager,
      );
    });
    // The stored result includes PAYROLL_HOLD, so refresh it.
    const manager = this.dataSource.manager;
    const row = await this.findRow(manager, companyId, id);
    const { validation } = await this.enrollmentReadiness.evaluate(
      actor,
      manager,
      row,
    );
    await this.storeValidation(manager, id, validation);
    return this.detail(actor, id);
  }

  private async computeReadiness(
    actor: AuthenticatedUser,
    companyId: number,
    period: PayrollPeriod,
    manager: EntityManager,
  ) {
    const [setup, calendar, calendarPeriods, settings] = await Promise.all([
      this.setupStatus.statusForCompany(
        companyId,
        period.startDate,
        period.calendarId,
        manager,
      ),
      manager
        .getRepository(PayrollCalendar)
        .findOneBy({ companyId, id: period.calendarId }),
      manager.getRepository(PayrollPeriod).find({
        where: { companyId, calendarId: period.calendarId },
        order: { sequence: 'ASC' },
      }),
      manager.getRepository(PayrollSettings).findOneBy({ companyId }),
    ]);
    const schedule = periodSettings(period, settings);
    const rows = (await this.rowsQuery(manager, companyId)
      .andWhere('enrollment.calendarId = :calendarId', {
        calendarId: period.calendarId,
      })
      .andWhere('enrollment.effectiveFrom <= :end', { end: period.endDate })
      .andWhere(
        'enrollment.status IN (:...statuses) AND (enrollment.effectiveTo IS NULL OR enrollment.effectiveTo >= :start)',
        {
          statuses: [...AWAITING_ACTIVATION, Status.ACTIVE, Status.ENDED],
          start: period.startDate,
        },
      )
      .orderBy('employee.first_name', 'ASC')
      .addOrderBy('employee.last_name', 'ASC')
      .addOrderBy('enrollment.id', 'ASC')
      .getMany()) as EnrollmentRow[];
    const validated = await this.validateRows(actor, manager, rows, period);
    const onHold = (item: Validated) => item.onHold;
    const active = validated.filter(
      (item) =>
        item.row.status === Status.ACTIVE || item.row.status === Status.ENDED,
    );
    const awaiting = validated.filter((item) =>
      AWAITING_ACTIVATION.includes(item.row.status),
    );

    // Active employees with no ACTIVE enrollment (any calendar) in the period.
    const covered = await manager
      .getRepository(EmployeePayrollEnrollment)
      .createQueryBuilder('enrollment')
      .select('enrollment.employeeId', 'employee_id')
      .where('enrollment.companyId = :companyId', { companyId })
      .andWhere('enrollment.status IN (:...statuses)', {
        statuses: [Status.ACTIVE, Status.ENDED],
      })
      .andWhere('enrollment.effectiveFrom <= :end', { end: period.endDate })
      .andWhere(
        '(enrollment.effectiveTo IS NULL OR enrollment.effectiveTo >= :start)',
        { start: period.startDate },
      )
      .getRawMany<{ employee_id: number }>();
    const coveredIds = new Set(covered.map((item) => Number(item.employee_id)));
    const activeEmployees = await manager.getRepository(Employee).find({
      where: {
        company_id: companyId,
        employment_status: EmploymentStatusEnum.ACTIVE,
      },
      relations: { primary_department: true, primary_position: true },
      order: { first_name: 'ASC', last_name: 'ASC' },
    });
    const notEnrolled = activeEmployees
      .filter((employee) => !coveredIds.has(employee.id))
      .map(toEnrollmentEmployee);

    const blockers = active.filter(
      (item) => !onHold(item) && !item.validation.ready,
    );
    const earlierScheduled = calendarPeriods.find(
      (item) =>
        item.sequence < period.sequence &&
        (!settings?.openingPeriodStart ||
          item.startDate >= settings.openingPeriodStart) &&
        item.status === PayrollPeriodStatusEnum.SCHEDULED,
    );
    const otherOpen = calendarPeriods.find(
      (item) =>
        item.id !== period.id && item.status === PayrollPeriodStatusEnum.OPEN,
    );
    const blockingIssues: string[] = [];
    if (schedule.beforeOpeningPeriod)
      blockingIssues.push(
        `This period is before the configured first live payroll period (${settings?.openingPeriodStart}).`,
      );
    const incompleteSteps = setup.steps
      .filter((step) => !step.complete)
      .map((step) => step.title);
    if (!setup.complete)
      blockingIssues.push(
        `Payroll setup is incomplete: ${incompleteSteps.join(', ')}.`,
      );
    if (!calendar || calendar.status !== PayrollCalendarStatusEnum.ACTIVE)
      blockingIssues.push(
        `Calendar ${calendar?.name ?? period.calendarId} is not active.`,
      );
    if (period.status !== PayrollPeriodStatusEnum.SCHEDULED)
      blockingIssues.push(
        `${period.name} is ${period.status.toLowerCase()}; only a scheduled period can be opened.`,
      );
    if (earlierScheduled)
      blockingIssues.push(
        `${earlierScheduled.name} is still scheduled; periods open in order.`,
      );
    if (otherOpen) blockingIssues.push(`${otherOpen.name} is already open.`);
    const awaitingAtOpen = awaiting.filter(
      ({ row }) =>
        row.effectiveFrom <= period.startDate ||
        row.effectiveFrom <= payrollBusinessDate(),
    );
    if (awaitingAtOpen.length)
      blockingIssues.push(
        `${awaitingAtOpen.length} approved enrollment(s) covering this period still await activation.`,
      );
    if (!active.length)
      blockingIssues.push(
        'No employee has an active enrollment in this period.',
      );
    if (blockers.length)
      blockingIssues.push(
        `${blockers.length} active enrollment(s) fail validation: ${blockers
          .slice(0, 5)
          .map(
            (item) =>
              `${fullName(item.row.employee)} (${failedErrors(item.validation)[0] ?? 'see validation'})`,
          )
          .join('; ')}${blockers.length > 5 ? '; …' : ''}.`,
      );

    const readiness = {
      ...toPeriodSummary(period),
      ...schedule,
      ready: blockingIssues.length === 0,
      blockingIssues,
      setup: {
        complete: setup.complete,
        incompleteSteps,
      },
      totals: {
        activeEnrollments: active.length,
        ready: active.filter((item) => item.validation.ready).length,
        withErrors: active.filter((item) => item.validation.errorCount > 0)
          .length,
        withWarnings: active.filter((item) => item.validation.warningCount > 0)
          .length,
        onHold: active.filter(onHold).length,
        awaitingActivation: awaiting.length,
        activeEmployeesNotEnrolled: notEnrolled.length,
      },
      employees: validated.map((item) => ({
        enrollmentId: item.row.id,
        employee: toEnrollmentEmployee(item.row.employee),
        status: item.row.status,
        ready: item.validation.ready,
        errorCount: item.validation.errorCount,
        warningCount: item.validation.warningCount,
        onHold: onHold(item),
        firstError: failedErrors(item.validation)[0] ?? null,
        payeIssues: item.validation.checks
          .filter(
            ({ code, passed }) =>
              !passed &&
              [
                'TIN',
                'TAX_PROFILE',
                'PAYROLL_JURISDICTION',
                'INCOME_TAX_RULE',
              ].includes(code),
          )
          .map(({ code, message, fixHref }) => ({ code, message, fixHref })),
        contractWarning:
          item.validation.checks.find((check) => check.contractWarning)
            ?.contractWarning ?? null,
      })),
      notEnrolled,
    };
    return { readiness, validated };
  }

  private rowsQuery(manager: EntityManager, companyId: number) {
    return manager
      .getRepository(EmployeePayrollEnrollment)
      .createQueryBuilder('enrollment')
      .innerJoinAndSelect('enrollment.employee', 'employee')
      .leftJoinAndSelect('employee.primary_department', 'department')
      .leftJoinAndSelect('employee.primary_position', 'position')
      .leftJoinAndSelect('enrollment.calendar', 'calendar')
      .leftJoinAndSelect('enrollment.compensationVersion', 'compensation')
      .where('enrollment.companyId = :companyId', { companyId });
  }

  private async findRow(
    manager: EntityManager,
    companyId: number,
    id: number,
  ): Promise<EnrollmentRow> {
    const row = await this.rowsQuery(manager, companyId)
      .andWhere('enrollment.id = :id', { id })
      .getOne();
    if (!row) throw new NotFoundException('Enrollment not found.');
    return row;
  }

  private async lockEnrollment(
    manager: EntityManager,
    companyId: number,
    id: number,
  ) {
    const enrollment = await manager
      .getRepository(EmployeePayrollEnrollment)
      .findOne({
        where: { id, companyId },
        lock: { mode: 'pessimistic_write' },
      });
    if (!enrollment) throw new NotFoundException('Enrollment not found.');
    return enrollment;
  }

  /**
   * Saves the result without bumping the enrollment's version or update
   * time: validating is not an edit, and must not make the page's
   * expected_version stale.
   */
  private async storeValidation(
    manager: EntityManager,
    id: number,
    validation: EnrollmentValidation,
    attempt?: { at: Date; reason: string },
  ) {
    await manager
      .createQueryBuilder()
      .update(EmployeePayrollEnrollment)
      .set({
        validationSummary: toValidationSummary(validation),
        ...(attempt
          ? {
              activationLastAttemptAt: attempt.at,
              activationBlockedReason: attempt.reason,
            }
          : {}),
        version: () => '"version"',
        updatedAt: () => '"updated_at"',
      })
      .where('id = :id', { id })
      .execute();
  }

  private async lockCompanyLifecycle(
    manager: EntityManager,
    companyId: number,
  ) {
    await lockPayrollLifecycle(manager, companyId);
  }

  private async hasStartedPeriod(
    manager: EntityManager,
    companyId: number,
    calendarIds: number[],
    firstAffectedDate: string,
    includeOpen = true,
  ) {
    return manager.getRepository(PayrollPeriod).existsBy({
      companyId,
      calendarId: In(calendarIds),
      status: In(
        includeOpen
          ? STARTED_PAYROLL_PERIODS
          : [PayrollPeriodStatusEnum.LOCKED, PayrollPeriodStatusEnum.CLOSED],
      ),
      endDate: MoreThanOrEqual(firstAffectedDate),
    });
  }

  private async validateRows(
    actor: AuthenticatedUser,
    manager: EntityManager,
    rows: EnrollmentRow[],
    period?: PayrollPeriod,
  ): Promise<Validated[]> {
    if (!rows.length) return [];
    const profiles = await manager.getRepository(EmployeePayrollProfile).find({
      where: {
        companyId: rows[0].companyId,
        employeeId: In(rows.map((row) => row.employeeId)),
      },
      select: { employeeId: true, payrollHold: true },
    });
    const held = new Set(
      profiles
        .filter((profile) => profile.payrollHold)
        .map((profile) => profile.employeeId),
    );
    const results: Validated[] = [];
    const setupCache: SetupReadinessCache = new Map();
    const scheduledExits = period
      ? await loadPayrollExitDates(
          manager,
          period.companyId,
          rows.map((row) => row.employeeId),
        )
      : new Map<number, string>();
    for (const row of rows) {
      const window = period
        ? periodPayableDates(
            period,
            row.employee.hire_date,
            row.effectiveFrom,
            row.effectiveTo,
            row.employee.exit_date ??
              scheduledExits.get(row.employeeId) ??
              null,
          )
        : null;
      if (window && window.from > window.to) continue;
      const start = window?.from ?? row.effectiveFrom;
      const end = window?.to;
      const earnedPayrollWindow = Boolean(end && start <= end);
      const { validation } = await this.enrollmentReadiness.evaluate(
        actor,
        manager,
        row,
        start,
        { allowHold: true, setupCache, earnedPayrollWindow },
      );
      let result = validation;
      if (validation.ready && end && end !== start) {
        const { validation: ending } = await this.enrollmentReadiness.evaluate(
          actor,
          manager,
          row,
          end,
          { allowHold: true, setupCache, earnedPayrollWindow },
        );
        if (!ending.ready || ending.warningCount > validation.warningCount) {
          result = ending;
        }
      }
      results.push({
        row,
        validation: result,
        onHold: held.has(row.employeeId),
      });
    }
    return results;
  }

  /**
   * `EnrollmentDetail`, built by the Phase 2 service so masking (TIN,
   * membership and account numbers) and approval steps stay identical.
   */
  private detail(actor: AuthenticatedUser, id: number) {
    return this.enrollments.buildDetail(actor, id);
  }

  /** Same employee scoping as Payroll → Enrollment. */
  private async assertAccessible(actor: AuthenticatedUser, employeeId: number) {
    const employeeIds =
      await this.hrAccessService.getAccessibleEmployeeIds(actor);
    if (employeeIds !== null && !employeeIds.includes(employeeId))
      throw new ForbiddenException('You do not have access to this employee.');
  }
}

/* ---------- Pure mapping helpers ---------- */

function iso(value: Date | string | null | undefined) {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

function dayAfter(date: string) {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString().slice(0, 10);
}

function fullName(employee: Pick<Employee, 'first_name' | 'last_name'>) {
  return [employee.first_name, employee.last_name].filter(Boolean).join(' ');
}

function toPeriodSummary(period: PayrollPeriod) {
  return {
    id: period.id,
    calendarId: period.calendarId,
    sequence: period.sequence,
    name: period.name,
    startDate: period.startDate,
    endDate: period.endDate,
    cutoffDate: period.cutoffDate,
    paymentDate: period.paymentDate,
    status: period.status,
    version: period.version,
    openedAt: iso(period.openedAt),
    automaticCalculationError: period.automaticCalculationError ?? null,
  };
}

function validationAuditSummary(validation: EnrollmentValidation) {
  return {
    ready: validation.ready,
    error_count: validation.errorCount,
    warning_count: validation.warningCount,
    failed: validation.checks
      .filter((check) => !check.passed)
      .map((check) => check.code),
  };
}
