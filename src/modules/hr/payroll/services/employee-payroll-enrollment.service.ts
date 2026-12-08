import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  EntityManager,
  In,
  QueryFailedError,
  Repository,
  SelectQueryBuilder,
} from 'typeorm';
import {
  looksMasked,
  maskAccountNumber,
} from '../../../../common/crypto/field-encryption';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { taxIdentificationDigits } from '../../../../common/utils/tax-identification.util';
import {
  activeRoleAssignmentSql,
  narrowActorToPermissions,
} from '../../../../common/utils/access-grants.util';
import { hasPermission } from '../../../../common/utils/permission.util';
import { CompaniesService } from '../../../companies/companies.service';
import { CompanyUser } from '../../../companies/entities/company-user.entity';
import { CompanyUserRole } from '../../../companies/entities/company-user-role.entity';
import { NotificationCategoryEnum } from '../../../notifications/enums/notification-category.enum';
import { NotificationPriorityEnum } from '../../../notifications/enums/notification-priority.enum';
import { NotificationTypeEnum } from '../../../notifications/enums/notification-type.enum';
import { NotificationsService } from '../../../notifications/notifications.service';
import { CostCenter } from '../../cost-centers/entities/cost-center.entity';
import {
  EmployeeCompensationVersion,
  EmployeeCompensationVersionStatusEnum,
} from '../../employee-movements/entities/employee-compensation-version.entity';
import { EmployeeBankAccount } from '../../employees/entities/employee-bank-account.entity';
import { EmployeeIdentification } from '../../employees/entities/employee-identification.entity';
import { Employee } from '../../employees/entities/employee.entity';
import { EmploymentStatusEnum } from '../../employees/enums/employment-status.enum';
import { IdentificationTypeEnum } from '../../employees/enums/identification-type.enum';
import { Position } from '../../positions/entities/position.entity';
import { HrAccessService } from '../../shared/hr-access.service';
import {
  BulkCreateEnrollmentsDto,
  EnrollmentListQueryDto,
  EnrollmentProfileDto,
  SaveEnrollmentDto,
} from '../dto/enrollment.dto';
import {
  EmployeePayrollEnrollment,
  EmployeePayrollEnrollmentApproval,
  EmployeeStatutoryMembership,
} from '../entities/employee-payroll-enrollment.entities';
import { EmployeePayrollProfile } from '../entities/employee-payroll-profile.entity';
import {
  PayrollApprovalLevel,
  PayrollApprovalWorkflow,
} from '../entities/payroll-approval.entities';
import { PayrollCalendar } from '../entities/payroll-calendar.entities';
import {
  EnrollmentInputMembership,
  EnrollmentInputs,
  PayrollEnrollmentInputs,
} from '../entities/payroll-enrollment-inputs.entity';
import { PayrollSettings } from '../entities/payroll-settings.entity';
import { SalaryGrade } from '../entities/salary-grade.entity';
import { SalaryStructure } from '../entities/salary-structure.entities';
import { StatutoryScheme } from '../entities/statutory.entities';
import {
  EmployeePayrollEnrollmentStatusEnum,
  EnrollmentApprovalDecisionEnum,
  PayrollApprovalWorkflowTypeEnum,
  PayrollApproverTypeEnum,
  PayrollCalendarStatusEnum,
  PayrollPaymentMethodEnum,
  StatutorySchemeTypeEnum,
} from '../payroll.enums';
import {
  ApprovalActor,
  actorMatchesLevel,
  approvalBlockReason,
  buildApprovalSteps,
  currentRoundDecisions,
  excludedApprovalMembers,
  nextLevel,
  orderedLevels,
} from './enrollment-approval';
import { PayrollAuditService } from './payroll-audit.service';
import {
  coversDate,
  EnrollmentReadinessService,
} from './enrollment-readiness.service';
import { toValidationSummary } from './enrollment-validation';
import {
  enrollmentContractWarnings,
  PayrollContractWarning,
  refreshStoredContractCheck,
} from './payroll-contract-warning';
import { PayrollMoney } from './payroll-money.util';
import { countPayrollEmployerHeadcount } from './payroll-employer-headcount';
import { approvalProblems } from './payroll-setup-status.service';
import {
  assertExpectedVersion,
  dayBefore,
  isoDay,
  payrollBusinessDate,
} from './payroll-setup.helpers';
import {
  buildSalaryBreakdown,
  fitSalaryOverridesToStructure,
} from './salary-breakdown';
import { SalaryStructureResolver } from './salary-structures.service';
import { StatutoryConfigurationService } from './statutory-configuration.service';
import { payrollSelfApprovalAllowed } from './payroll-self-approval';

const READ = 'payroll:profiles-read';
const WRITE = 'payroll:profiles';

const Status = EmployeePayrollEnrollmentStatusEnum;

/** Payment methods are stored as plain strings. */
const BANK_TRANSFER: string = PayrollPaymentMethodEnum.BANK_TRANSFER;

/** Statuses HR may edit. */
const EDITABLE = [Status.DRAFT, Status.REJECTED, Status.RETURNED];

/** At most one enrollment per employee in these statuses (partial unique index). */
const IN_PROGRESS = [
  Status.DRAFT,
  Status.PENDING_APPROVAL,
  Status.APPROVED,
  Status.REJECTED,
  Status.RETURNED,
  Status.SCHEDULED,
];

/** Compensation statuses that count as an approved salary. */
const APPROVED_COMPENSATION = [
  EmployeeCompensationVersionStatusEnum.ACTIVE,
  EmployeeCompensationVersionStatusEnum.SCHEDULED,
];

/** Employment statuses that can be enrolled. */
const ENROLLABLE_EMPLOYMENT = [
  EmploymentStatusEnum.ACTIVE,
  EmploymentStatusEnum.ONBOARDING,
];

const UNIQUE_MESSAGES: Record<string, string> = {
  UQ_employee_payroll_enrollment_in_progress:
    'This employee already has an enrollment in progress.',
  UQ_employee_payroll_enrollment_active:
    'This employee already has an active enrollment.',
  UQ_employee_payroll_number:
    'This payroll number is already used by another employee.',
  UQ_employee_payroll_profile: 'This employee already has a payroll profile.',
  UQ_employee_statutory_membership:
    'A membership of this scheme already starts on that date for this employee.',
};

/** Payroll hold of an employee's payroll profile, for summaries. */
export type EnrollmentHold = {
  payrollHold: boolean;
  payrollHoldReason: string | null;
};

type LevelWithLabel = Pick<
  PayrollApprovalLevel,
  'levelOrder' | 'name' | 'approverType' | 'roleId' | 'companyUserId'
> & {
  approverLabel: string;
};

type SaveValues = Pick<
  EmployeePayrollEnrollment,
  | 'calendarId'
  | 'effectiveFrom'
  | 'salaryStructureCode'
  | 'compensationVersionId'
  | 'gradeCode'
  | 'paymentMethod'
  | 'bankAccountId'
  | 'costCenter'
  | 'notes'
>;

function fullName(employee: Pick<Employee, 'first_name' | 'last_name'>) {
  return [employee.first_name, employee.last_name].filter(Boolean).join(' ');
}

function personName(member: CompanyUser | undefined | null) {
  if (!member?.user) return null;
  return (
    [member.user.first_name, member.user.last_name].filter(Boolean).join(' ') ||
    member.user.email ||
    null
  );
}

/** Maps a unique-index violation to a readable 409; rethrows anything else. */
function rethrowUniqueViolation(error: unknown): never {
  if (error instanceof QueryFailedError) {
    const driverError = (
      error as QueryFailedError & {
        driverError?: { code?: string; constraint?: string };
      }
    ).driverError;
    if (driverError?.code === '23505')
      throw new ConflictException(
        UNIQUE_MESSAGES[driverError.constraint ?? ''] ??
          'This change conflicts with an existing record.',
      );
  }
  throw error;
}

/**
 * Payroll → Enrollment (phase 2). HR prepares one enrollment per employee —
 * calendar, salary structure, approved salary, payment details, payroll
 * profile and statutory memberships — and sends it through the
 * EMPLOYEE_ENROLLMENT approval workflow. Validation and activation are phase 3.
 */
@Injectable()
export class EmployeePayrollEnrollmentService {
  private readonly logger = new Logger(EmployeePayrollEnrollmentService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly hrAccessService: HrAccessService,
    private readonly auditService: PayrollAuditService,
    private readonly structureResolver: SalaryStructureResolver,
    private readonly statutoryService: StatutoryConfigurationService,
    private readonly notificationsService: NotificationsService,
    private readonly companiesService: CompaniesService,
    private readonly readiness: EnrollmentReadinessService,
    @InjectRepository(EmployeePayrollEnrollment)
    private readonly repository: Repository<EmployeePayrollEnrollment>,
  ) {}

  /* ---------- Reads ---------- */

  async forEmployee(actor: AuthenticatedUser, employeeId: number) {
    const { active, pending } = await this.employeeEnrollmentWorkspace(
      actor,
      employeeId,
    );
    return pending ?? active;
  }

  async employeeEnrollmentWorkspace(
    actor: AuthenticatedUser,
    employeeId: number,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    await this.assertEmployeeInScope(actor, employeeId);
    const rows = await this.summaryQuery(companyId)
      .andWhere('enrollment.employeeId = :employeeId', { employeeId })
      .andWhere('enrollment.status IN (:...statuses)', {
        statuses: [...IN_PROGRESS, Status.ACTIVE, Status.ENDED],
      })
      .orderBy('enrollment.id', 'DESC')
      .getMany();
    const ended = rows.find((row) => row.status === Status.ENDED);
    const summaries = await this.toSummaries(
      companyId,
      rows.filter((row) => row.status !== Status.ENDED || row.id === ended?.id),
    );
    return {
      active: summaries.find((row) => row.status === Status.ACTIVE) ?? null,
      pending:
        summaries.find(
          (row) => row.status !== Status.ACTIVE && row.status !== Status.ENDED,
        ) ?? null,
      ended: summaries.find((row) => row.status === Status.ENDED) ?? null,
    };
  }

  async employeeEnrollmentHistory(
    actor: AuthenticatedUser,
    employeeId: number,
    page: number,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    await this.assertEmployeeInScope(actor, employeeId);
    const pageSize = 20;
    const [rows, total] = await this.summaryQuery(companyId)
      .andWhere('enrollment.employeeId = :employeeId', { employeeId })
      .orderBy('enrollment.id', 'DESC')
      .skip((page - 1) * pageSize)
      .take(pageSize)
      .getManyAndCount();
    return {
      entries: await this.toSummaries(companyId, rows),
      pageSize,
      total,
    };
  }

  async employeeOptions(
    actor: AuthenticatedUser,
    employeeId: number,
    date: string,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    await this.assertEmployeeInScope(actor, employeeId);
    const [employee, salaries, banks] = await Promise.all([
      this.dataSource.getRepository(Employee).findOne({
        where: { company_id: companyId, id: employeeId },
        relations: {
          primary_department: true,
          primary_position: true,
          primary_branch: true,
          company: true,
        },
      }),
      this.dataSource.getRepository(EmployeeCompensationVersion).find({
        where: { companyId, employeeId, status: In(APPROVED_COMPENSATION) },
        order: { effectiveFrom: 'DESC', id: 'DESC' },
      }),
      this.dataSource.getRepository(EmployeeBankAccount).find({
        where: { employee_id: employeeId },
        order: { is_primary: 'DESC', id: 'ASC' },
      }),
    ]);
    if (!employee) throw new NotFoundException('Employee not found.');
    return {
      employee: toEnrollmentEmployee(employee),
      compensationOptions: salaries
        .filter((item) =>
          coversDate(item.effectiveFrom, item.effectiveTo, date),
        )
        .map(
          ({
            id,
            baseSalary,
            currency,
            effectiveFrom,
            effectiveTo,
            salaryStructureCode,
          }) => ({
            id,
            baseSalary,
            currency,
            effectiveFrom,
            effectiveTo,
            salaryStructureCode,
          }),
        ),
      bankAccounts: banks
        .filter(
          (item) =>
            item.verification_status !== 'ARCHIVED' &&
            coversDate(item.effective_from, item.effective_to, date),
        )
        .map((item) => ({
          id: item.id,
          bankName: item.bank_name,
          accountName: item.account_name,
          accountNumberMasked: maskAccountNumber(item.account_number) ?? '',
          verificationStatus: item.verification_status,
          accountCurrency: item.account_currency,
        })),
    };
  }

  async preview(actor: AuthenticatedUser, id: number, asOf?: string) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const row = await this.repository.findOneBy({ id, companyId });
    if (!row) throw new NotFoundException('Enrollment not found.');
    const scoped =
      hasPermission(actor.permissions, READ) ||
      hasPermission(actor.permissions, WRITE) ||
      hasPermission(actor.permissions, 'payroll:activate')
        ? await this.hrAccessService.getAccessibleEmployeeIds(
            narrowActorToPermissions(actor, [READ, WRITE, 'payroll:activate']),
          )
        : [];
    if (
      scoped !== null &&
      !scoped.includes(row.employeeId) &&
      !(await this.isApproverOf(companyId, actor, id))
    )
      throw new ForbiddenException(
        'You do not have permission to preview this enrollment.',
      );
    if (
      asOf !== undefined &&
      (typeof asOf !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(asOf) ||
        !coversDate(row.effectiveFrom, row.effectiveTo, asOf) ||
        (row.status !== Status.ACTIVE && asOf !== row.effectiveFrom))
    ) {
      throw new BadRequestException(
        'Choose a date covered by this enrollment.',
      );
    }
    const { validation } = await this.readiness.evaluate(
      actor,
      this.dataSource.manager,
      row,
      asOf,
    );
    return validation;
  }

  async list(actor: AuthenticatedUser, query: EnrollmentListQueryDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employeeIds =
      await this.hrAccessService.getAccessibleEmployeeIds(actor);
    if (employeeIds?.length === 0) return { items: [], total: 0 };
    const page = query.page ?? 1;
    const limit = query.limit ?? 25;
    const qb = this.summaryQuery(companyId)
      .orderBy('enrollment.updatedAt', 'DESC')
      .addOrderBy('enrollment.id', 'DESC')
      .skip((page - 1) * limit)
      .take(limit);
    if (query.status)
      qb.andWhere('enrollment.status = :status', { status: query.status });
    if (query.search?.trim()) applyEmployeeSearch(qb, query.search);
    if (employeeIds)
      qb.andWhere('enrollment.employeeId IN (:...employeeIds)', {
        employeeIds,
      });
    const [rows, total] = await qb.getManyAndCount();
    return {
      items: await this.toSummaries(companyId, rows),
      total,
    };
  }

  /** Active or onboarding employees with no enrollment in progress. */
  async candidates(actor: AuthenticatedUser, search?: string) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employeeIds =
      await this.hrAccessService.getAccessibleEmployeeIds(actor);
    if (employeeIds?.length === 0) return [];
    const qb = this.dataSource
      .getRepository(Employee)
      .createQueryBuilder('employee')
      .leftJoinAndSelect('employee.primary_department', 'department')
      .leftJoinAndSelect('employee.primary_position', 'position')
      .where('employee.company_id = :companyId', { companyId })
      .andWhere('employee.employment_status IN (:...employmentStatuses)', {
        employmentStatuses: ENROLLABLE_EMPLOYMENT,
      })
      .andWhere(
        `NOT EXISTS (SELECT 1 FROM "employee_payroll_enrollments" "open_enrollment" WHERE "open_enrollment"."company_id" = :companyId AND "open_enrollment"."employee_id" = "employee"."id" AND "open_enrollment"."status" IN (:...inProgress))`,
        { inProgress: IN_PROGRESS },
      )
      .orderBy('employee.first_name', 'ASC')
      .addOrderBy('employee.last_name', 'ASC')
      .addOrderBy('employee.id', 'ASC')
      .take(200);
    if (search?.trim()) applyEmployeeSearch(qb, search);
    if (employeeIds)
      qb.andWhere('employee.id IN (:...employeeIds)', { employeeIds });
    const employees = await qb.getMany();
    if (!employees.length) return [];
    const ids = employees.map((employee) => employee.id);
    const [profiles, compensations, active] = await Promise.all([
      this.dataSource.getRepository(EmployeePayrollProfile).find({
        where: { companyId, employeeId: In(ids) },
        select: { id: true, employeeId: true },
      }),
      this.dataSource.getRepository(EmployeeCompensationVersion).find({
        where: {
          companyId,
          employeeId: In(ids),
          status: In(APPROVED_COMPENSATION),
        },
        order: { effectiveFrom: 'DESC', id: 'DESC' },
      }),
      this.repository.find({
        where: { companyId, employeeId: In(ids), status: Status.ACTIVE },
        select: { id: true, employeeId: true },
      }),
    ]);
    const today = isoDay(new Date());
    const withProfile = new Set(profiles.map((item) => item.employeeId));
    const activeByEmployee = new Map(
      active.map((item) => [item.employeeId, item.id]),
    );
    return employees.map((employee) => {
      const salary = pickCompensation(
        compensations.filter((item) => item.employeeId === employee.id),
        today,
      );
      return {
        employee: toEnrollmentEmployee(employee),
        hasPayrollProfile: withProfile.has(employee.id),
        approvedSalary: salary
          ? {
              compensationVersionId: salary.id,
              baseSalary: salary.baseSalary,
              currency: salary.currency,
              salaryStructureCode: salary.salaryStructureCode,
              effectiveFrom: salary.effectiveFrom,
            }
          : null,
        activeEnrollmentId: activeByEmployee.get(employee.id) ?? null,
      };
    });
  }

  /** Pending enrollments whose current level the actor may decide. */
  async myApprovals(actor: AuthenticatedUser) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const levels = await this.loadLevels(this.dataSource.manager, companyId);
    const approver = await this.approvalActor(
      this.dataSource.manager,
      companyId,
      actor,
    );
    if (!approver.companyUserId) return [];
    const rows = await this.summaryQuery(companyId)
      .andWhere('enrollment.status = :status', {
        status: Status.PENDING_APPROVAL,
      })
      .orderBy('enrollment.submittedAt', 'ASC')
      .addOrderBy('enrollment.id', 'ASC')
      .getMany();
    if (!rows.length) return [];
    const decisions = await this.dataSource
      .getRepository(EmployeePayrollEnrollmentApproval)
      .find({
        where: { companyId, enrollmentId: In(rows.map((row) => row.id)) },
        order: { decidedAt: 'ASC', id: 'ASC' },
      });
    const mine = rows.filter(
      (row) =>
        approvalBlockReason({
          enrollment: row,
          level:
            (row.approvalLevels ?? levels).find(
              (level) => level.levelOrder === row.currentLevelOrder,
            ) ?? null,
          decisions: decisions.filter((item) => item.enrollmentId === row.id),
          actor: approver,
          beneficiaryCompanyUserId: row.employee.company_user_id,
        }) === null,
    );
    return this.toSummaries(companyId, mine, levels);
  }

  /**
   * Enrollment detail. Readable with payroll:profiles-read (or
   * payroll:profiles), or by an approver of the enrollment's workflow.
   */
  async get(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const enrollment = await this.repository.findOne({
      where: { id, companyId },
      select: { id: true, employeeId: true },
    });
    if (!enrollment) throw new NotFoundException('Enrollment not found.');
    const canRead =
      hasPermission(actor.permissions, READ) ||
      hasPermission(actor.permissions, WRITE);
    if (canRead) {
      const employeeIds = await this.hrAccessService.getAccessibleEmployeeIds(
        narrowActorToPermissions(actor, [READ, WRITE]),
      );
      if (employeeIds === null || employeeIds.includes(enrollment.employeeId))
        return this.buildDetail(actor, id);
    }
    if (!(await this.isApproverOf(companyId, actor, id)))
      throw new ForbiddenException(
        'You do not have permission to view this enrollment.',
      );
    return this.buildDetail(actor, id);
  }

  /* ---------- Preparation ---------- */

  async create(actor: AuthenticatedUser, dto: SaveEnrollmentDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    if (!dto.employee_id)
      throw new BadRequestException('Choose the employee to enroll.');
    if (!dto.effective_from)
      throw new BadRequestException('The effective date is required.');
    await this.assertEmployeeInScope(actor, dto.employee_id);
    const saved = await this.createOne(actor, companyId, dto);
    return this.buildDetail(actor, saved.id);
  }

  /** Creates DRAFT enrollments with defaults; skips employees that can't be enrolled. */
  async bulkCreate(actor: AuthenticatedUser, dto: BulkCreateEnrollmentsDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employeeIds =
      await this.hrAccessService.getAccessibleEmployeeIds(actor);
    const createdIds: number[] = [];
    const skipped: { employee_id: number; reason: string }[] = [];
    for (const employeeId of dto.employee_ids) {
      if (employeeIds !== null && !employeeIds.includes(employeeId)) {
        skipped.push({
          employee_id: employeeId,
          reason: 'Employee not found.',
        });
        continue;
      }
      try {
        const saved = await this.createOne(actor, companyId, {
          employee_id: employeeId,
          effective_from: dto.effective_from,
          calendar_id: dto.calendar_id,
        });
        createdIds.push(saved.id);
      } catch (error) {
        if (!(error instanceof HttpException)) throw error;
        skipped.push({ employee_id: employeeId, reason: error.message });
      }
    }
    const rows = createdIds.length
      ? await this.summaryQuery(companyId)
          .andWhere('enrollment.id IN (:...createdIds)', { createdIds })
          .orderBy('employee.first_name', 'ASC')
          .addOrderBy('enrollment.id', 'ASC')
          .getMany()
      : [];
    return {
      created: await this.toSummaries(companyId, rows),
      skipped,
    };
  }

  async update(actor: AuthenticatedUser, id: number, dto: SaveEnrollmentDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    await this.assertEnrollmentInScope(actor, companyId, id);
    try {
      await this.dataSource.transaction(async (manager) => {
        const enrollment = await this.lock(manager, companyId, id);
        assertExpectedVersion(
          enrollment,
          dto.expected_version,
          'The enrollment',
        );
        if (!EDITABLE.includes(enrollment.status))
          throw new BadRequestException(
            'Only a draft, returned or rejected enrollment can be edited.',
          );
        if (
          dto.employee_id !== undefined &&
          dto.employee_id !== enrollment.employeeId
        )
          throw new BadRequestException(
            'The employee of an enrollment cannot change.',
          );
        const employee = await manager.getRepository(Employee).findOneByOrFail({
          id: enrollment.employeeId,
          company_id: companyId,
        });
        const before = { ...enrollment };
        const values = await this.prepare(
          manager,
          companyId,
          employee,
          enrollment,
          dto,
        );
        Object.assign(enrollment, values, {
          status: Status.DRAFT,
          rejectionReason: null,
          currentLevelOrder: null,
          submittedAt: null,
          submittedByCompanyUserId: null,
          validationSummary: null,
          approvalFingerprint: null,
          approvalLevels: null,
          updatedByCompanyUserId: actor.companyMembershipId ?? null,
        });
        const saved = await manager
          .getRepository(EmployeePayrollEnrollment)
          .save(enrollment);
        const related = await this.stageInputs(
          manager,
          companyId,
          employee,
          saved,
          dto,
        );
        await this.audit(manager, actor, saved, 'updated', before, {
          reopened: before.status === Status.REJECTED,
          ...related,
        });
      });
    } catch (error) {
      rethrowUniqueViolation(error);
    }
    return this.buildDetail(actor, id);
  }

  async remove(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    await this.assertEnrollmentInScope(actor, companyId, id);
    await this.dataSource.transaction(async (manager) => {
      const enrollment = await this.lock(manager, companyId, id);
      if (enrollment.status !== Status.DRAFT)
        throw new BadRequestException(
          'Only a draft enrollment can be deleted.',
        );
      await manager
        .getRepository(EmployeePayrollEnrollment)
        .delete({ id: enrollment.id, companyId });
      await this.audit(manager, actor, enrollment, 'deleted', {
        ...enrollment,
      });
    });
    return { deleted: true };
  }

  /* ---------- Approval ---------- */

  async submit(actor: AuthenticatedUser, id: number, expectedVersion?: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    await this.assertEnrollmentInScope(actor, companyId, id);
    const result = await this.dataSource.transaction(async (manager) => {
      const enrollment = await this.lock(manager, companyId, id);
      assertExpectedVersion(enrollment, expectedVersion, 'The enrollment');
      if (enrollment.status !== Status.DRAFT)
        throw new BadRequestException(
          'Only a draft enrollment can be submitted.',
        );
      if (
        !(await manager
          .getRepository(PayrollEnrollmentInputs)
          .existsBy({ enrollmentId: enrollment.id }))
      ) {
        const employee = await manager.getRepository(Employee).findOneByOrFail({
          company_id: companyId,
          id: enrollment.employeeId,
        });
        await this.stageInputs(manager, companyId, employee, enrollment, {});
      }
      const {
        validation,
        fingerprint,
        contractWarning,
        inputsWithVerifiedTin,
      } = await this.readiness.evaluate(actor, manager, enrollment);
      if (!validation.ready)
        throw new BadRequestException({
          message:
            'Resolve the blocking payroll readiness checks before submitting.',
          validation,
        });
      if (inputsWithVerifiedTin) {
        await this.checkedTin(
          manager,
          companyId,
          enrollment.employeeId,
          inputsWithVerifiedTin.profile.taxpayerIdentificationNumber,
        );
        await manager
          .getRepository(PayrollEnrollmentInputs)
          .update(
            { enrollmentId: enrollment.id },
            { payload: inputsWithVerifiedTin },
          );
      }
      const before = { ...enrollment };
      // Database time, so decisions of this submission (stamped by the
      // database) are never older than the submission itself.
      const [{ now }] = await manager.query<{ now: Date }[]>(
        'SELECT now() AS "now"',
      );
      enrollment.submittedAt = new Date(now);
      enrollment.submittedByCompanyUserId = actor.companyMembershipId ?? null;
      enrollment.updatedByCompanyUserId = actor.companyMembershipId ?? null;
      enrollment.rejectionReason = null;
      const levels = await this.loadLevels(manager, companyId);
      const [settings, beneficiaryCompanyUserId] = await Promise.all([
        manager.getRepository(PayrollSettings).findOneBy({ companyId }),
        this.beneficiaryCompanyUserId(
          manager,
          companyId,
          enrollment.employeeId,
        ),
      ]);
      const allowSelfApproval = settings?.allowSelfApproval === true;
      const excluded = excludedApprovalMembers(
        beneficiaryCompanyUserId,
        allowSelfApproval,
        [
          enrollment.createdByCompanyUserId,
          enrollment.submittedByCompanyUserId,
        ],
      );
      const availability = await approvalProblems(manager, companyId, levels, {
        allowSelfApproval,
        excluded,
      });
      if (availability.length)
        throw new BadRequestException(
          `The enrollment needs eligible approvers. ${availability.join(' ')}`,
        );
      enrollment.approvalFingerprint = fingerprint;
      enrollment.approvalLevels = levels;
      enrollment.validationSummary = toValidationSummary(validation);
      const repository = manager.getRepository(EmployeePayrollEnrollment);
      if (!levels.length) {
        if (settings?.payrollApprovalRequired !== false)
          throw new BadRequestException(
            'Configure the required enrollment approval workflow.',
          );
        if (
          beneficiaryCompanyUserId !== null &&
          beneficiaryCompanyUserId === actor.companyMembershipId
        )
          throw new ForbiddenException(
            'A different person must submit your payroll enrollment when submission automatically approves it.',
          );
        enrollment.status = this.approvedStatus(enrollment.effectiveFrom);
        enrollment.approvedAt = enrollment.submittedAt;
        enrollment.currentLevelOrder = null;
        const saved = await repository.save(enrollment);
        await manager.getRepository(EmployeePayrollEnrollmentApproval).save(
          manager.getRepository(EmployeePayrollEnrollmentApproval).create({
            companyId,
            enrollmentId: saved.id,
            levelOrder: null,
            levelName: null,
            decision: EnrollmentApprovalDecisionEnum.AUTO_APPROVED,
            decidedByCompanyUserId: actor.companyMembershipId ?? null,
            note: 'No active enrollment approval workflow; approved on submission.',
          }),
        );
        await this.audit(manager, actor, saved, 'auto_approved', before, {
          ...(contractWarning && { contract_warning: contractWarning }),
        });
        return { saved, notifyLevel: null };
      }
      const first = orderedLevels(levels)[0];
      enrollment.status = Status.PENDING_APPROVAL;
      enrollment.currentLevelOrder = first.levelOrder;
      enrollment.approvedAt = null;
      const saved = await repository.save(enrollment);
      await this.audit(manager, actor, saved, 'submitted', before, {
        level_order: first.levelOrder,
        level_name: first.name,
        simulated_period_id: validation.firstPeriod?.id ?? null,
        simulated_gross: validation.preview?.grossPay ?? null,
        simulated_net: validation.preview?.netPay ?? null,
        simulated_employer_cost: validation.preview?.employerCost ?? null,
        ...(contractWarning && { contract_warning: contractWarning }),
      });
      return { saved, notifyLevel: first, excluded };
    });
    if (result.notifyLevel)
      void this.notifyApprovers(
        companyId,
        actor,
        result.saved,
        result.notifyLevel,
        result.excluded,
      );
    return this.buildDetail(actor, id);
  }

  /** Returns a pending enrollment to draft. */
  async withdraw(
    actor: AuthenticatedUser,
    id: number,
    expectedVersion?: number,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    await this.assertEnrollmentInScope(actor, companyId, id);
    await this.dataSource.transaction(async (manager) => {
      const enrollment = await this.lock(manager, companyId, id);
      assertExpectedVersion(enrollment, expectedVersion, 'The enrollment');
      if (
        ![Status.PENDING_APPROVAL, Status.SCHEDULED, Status.APPROVED].includes(
          enrollment.status,
        )
      )
        throw new BadRequestException(
          'Only a submitted enrollment awaiting activation can be withdrawn.',
        );
      const before = { ...enrollment };
      enrollment.status = Status.DRAFT;
      enrollment.currentLevelOrder = null;
      enrollment.submittedAt = null;
      enrollment.submittedByCompanyUserId = null;
      enrollment.approvalFingerprint = null;
      enrollment.approvalLevels = null;
      enrollment.approvedAt = null;
      enrollment.activationBlockedReason = null;
      enrollment.updatedByCompanyUserId = actor.companyMembershipId ?? null;
      const saved = await manager
        .getRepository(EmployeePayrollEnrollment)
        .save(enrollment);
      await this.audit(manager, actor, saved, 'withdrawn', before);
    });
    return this.buildDetail(actor, id);
  }

  async approve(actor: AuthenticatedUser, id: number, note?: string | null) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const result = await this.dataSource.transaction(async (manager) => {
      const {
        enrollment,
        level,
        levels,
        decisions,
        approver,
        beneficiaryCompanyUserId,
      } = await this.lockForDecision(manager, companyId, actor, id);
      const { validation, fingerprint, contractWarning, matchesApproval } =
        await this.readiness.evaluate(actor, manager, enrollment);
      if (!validation.ready || !matchesApproval(enrollment.approvalFingerprint))
        throw new ConflictException({
          message:
            'Payroll inputs changed after submission. Return or withdraw the enrollment and submit it for fresh approvals.',
          validation,
        });
      const allowSelfApproval = approver.allowSelfApproval === true;
      const excluded = excludedApprovalMembers(
        beneficiaryCompanyUserId,
        allowSelfApproval,
        [
          enrollment.createdByCompanyUserId,
          enrollment.submittedByCompanyUserId,
          approver.companyUserId,
          ...currentRoundDecisions(decisions, enrollment.submittedAt).map(
            (item) => item.decidedByCompanyUserId,
          ),
        ],
      );
      const availability = await approvalProblems(
        manager,
        companyId,
        levels.filter((item) => item.levelOrder > level.levelOrder),
        { allowSelfApproval, excluded },
      );
      if (availability.length)
        throw new ConflictException(
          `This decision would leave a later stage without an eligible approver. ${availability.join(' ')}`,
        );
      const before = { ...enrollment };
      await this.recordDecision(
        manager,
        actor,
        enrollment,
        level,
        EnrollmentApprovalDecisionEnum.APPROVED,
        note ?? null,
      );
      const next = nextLevel(levels, level.levelOrder);
      if (next) {
        enrollment.currentLevelOrder = next.levelOrder;
      } else {
        enrollment.status = this.approvedStatus(enrollment.effectiveFrom);
        enrollment.currentLevelOrder = null;
        enrollment.approvedAt = new Date();
      }
      enrollment.updatedByCompanyUserId = actor.companyMembershipId ?? null;
      enrollment.approvalFingerprint = fingerprint;
      enrollment.validationSummary = toValidationSummary(validation);
      const saved = await manager
        .getRepository(EmployeePayrollEnrollment)
        .save(enrollment);
      await this.audit(manager, actor, saved, 'approved', before, {
        level_order: level.levelOrder,
        level_name: level.name,
        note: note ?? null,
        final: !next,
        ...(contractWarning && { contract_warning: contractWarning }),
      });
      return { saved, next, excluded };
    });
    if (result.next)
      void this.notifyApprovers(
        companyId,
        actor,
        result.saved,
        result.next,
        result.excluded,
      );
    else
      void this.notifyPreparer(
        companyId,
        actor,
        result.saved,
        'Payroll enrollment approved',
        'is approved for automatic activation on its effective date.',
      );
    return this.buildDetail(actor, id);
  }

  async reject(
    actor: AuthenticatedUser,
    id: number,
    reason: string,
    returned = false,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const cleanReason = reason?.trim();
    if (!cleanReason)
      throw new BadRequestException('A reason is required to reject.');
    const saved = await this.dataSource.transaction(async (manager) => {
      const { enrollment, level } = await this.lockForDecision(
        manager,
        companyId,
        actor,
        id,
      );
      const before = { ...enrollment };
      await this.recordDecision(
        manager,
        actor,
        enrollment,
        level,
        returned
          ? EnrollmentApprovalDecisionEnum.RETURNED
          : EnrollmentApprovalDecisionEnum.REJECTED,
        cleanReason,
      );
      enrollment.status = returned ? Status.RETURNED : Status.REJECTED;
      enrollment.rejectionReason = cleanReason;
      enrollment.currentLevelOrder = null;
      enrollment.updatedByCompanyUserId = actor.companyMembershipId ?? null;
      const result = await manager
        .getRepository(EmployeePayrollEnrollment)
        .save(enrollment);
      await this.audit(
        manager,
        actor,
        result,
        returned ? 'returned' : 'rejected',
        before,
        {
          level_order: level.levelOrder,
          level_name: level.name,
          reason: cleanReason,
        },
      );
      return result;
    });
    void this.notifyPreparer(
      companyId,
      actor,
      saved,
      returned
        ? 'Payroll enrollment returned for correction'
        : 'Payroll enrollment rejected',
      returned
        ? `was returned for correction: ${cleanReason}`
        : `was rejected: ${cleanReason}`,
    );
    return this.buildDetail(actor, id);
  }

  async cancel(actor: AuthenticatedUser, id: number, reason: string) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    await this.assertEnrollmentInScope(actor, companyId, id);
    await this.dataSource.transaction(async (manager) => {
      const row = await this.lock(manager, companyId, id);
      if (!IN_PROGRESS.includes(row.status))
        throw new BadRequestException(
          'Only an enrollment awaiting activation can be cancelled.',
        );
      const before = { ...row };
      row.status = Status.CANCELLED;
      row.currentLevelOrder = null;
      row.endReason = reason;
      row.updatedByCompanyUserId = actor.companyMembershipId ?? null;
      await manager.getRepository(EmployeePayrollEnrollment).save(row);
      await this.audit(manager, actor, row, 'cancelled', before, { reason });
    });
    return this.buildDetail(actor, id);
  }

  private approvedStatus(effectiveFrom: string) {
    return effectiveFrom > payrollBusinessDate()
      ? Status.SCHEDULED
      : Status.APPROVED;
  }

  /* ---------- Response builders (also used by phase 3) ---------- */

  /** Enrollments with the relations a summary needs. */
  summaryQuery(
    companyId: number,
    manager?: EntityManager,
  ): SelectQueryBuilder<EmployeePayrollEnrollment> {
    return (
      manager?.getRepository(EmployeePayrollEnrollment) ?? this.repository
    )
      .createQueryBuilder('enrollment')
      .innerJoinAndSelect('enrollment.employee', 'employee')
      .leftJoinAndSelect('employee.primary_department', 'department')
      .leftJoinAndSelect('employee.primary_position', 'position')
      .leftJoinAndSelect('employee.primary_branch', 'branch')
      .innerJoinAndSelect('employee.company', 'company')
      .innerJoinAndSelect('enrollment.calendar', 'calendar')
      .leftJoinAndSelect('enrollment.compensationVersion', 'compensation')
      .where('enrollment.companyId = :companyId', { companyId });
  }

  /** `EnrollmentSummary[]` for rows loaded with `summaryQuery`. */
  async toSummaries(
    companyId: number,
    rows: EmployeePayrollEnrollment[],
    levels?: LevelWithLabel[],
  ) {
    if (!rows.length) return [];
    const [workflowLevels, currency, profiles, contractWarnings] =
      await Promise.all([
        levels ?? this.loadLevels(this.dataSource.manager, companyId),
        this.companyCurrency(companyId),
        this.dataSource.getRepository(EmployeePayrollProfile).find({
          where: {
            companyId,
            employeeId: In([...new Set(rows.map((row) => row.employeeId))]),
          },
          select: {
            id: true,
            employeeId: true,
            payrollHold: true,
            payrollHoldReason: true,
          },
        }),
        enrollmentContractWarnings(this.dataSource.manager, companyId, rows),
      ]);
    const holds = new Map(
      profiles.map((profile) => [profile.employeeId, profile]),
    );
    return rows.map((row) =>
      toEnrollmentSummary(
        row,
        row.approvalLevels ?? workflowLevels,
        currency,
        holds.get(row.employeeId) ?? null,
        contractWarnings.get(row.id) ?? null,
      ),
    );
  }

  /** `EnrollmentDetail` without the read check (callers check access). */
  async buildDetail(actor: AuthenticatedUser, id: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const enrollment = await this.summaryQuery(companyId)
      .andWhere('enrollment.id = :id', { id })
      .getOne();
    if (!enrollment) throw new NotFoundException('Enrollment not found.');
    const manager = this.dataSource.manager;
    const [levels, decisions, approver, currency, contractWarnings] =
      await Promise.all([
        enrollment.approvalLevels ?? this.loadLevels(manager, companyId),
        manager.getRepository(EmployeePayrollEnrollmentApproval).find({
          where: { companyId, enrollmentId: enrollment.id },
          order: { decidedAt: 'ASC', id: 'ASC' },
        }),
        this.approvalActor(manager, companyId, actor),
        this.companyCurrency(companyId),
        enrollmentContractWarnings(manager, companyId, [enrollment]),
      ]);
    const [bankAccount, liveProfile, liveMemberships, staged] =
      await Promise.all([
        enrollment.bankAccountId
          ? manager.getRepository(EmployeeBankAccount).findOneBy({
              id: enrollment.bankAccountId,
              employee_id: enrollment.employeeId,
            })
          : null,
        manager.getRepository(EmployeePayrollProfile).findOneBy({
          companyId,
          employeeId: enrollment.employeeId,
        }),
        manager
          .getRepository(EmployeeStatutoryMembership)
          .createQueryBuilder('membership')
          .where('membership.companyId = :companyId', { companyId })
          .andWhere('membership.employeeId = :employeeId', {
            employeeId: enrollment.employeeId,
          })
          .andWhere(
            '(membership.effectiveTo IS NULL OR membership.effectiveTo >= :onDate)',
            { onDate: enrollment.effectiveFrom },
          )
          .orderBy('membership.schemeCode', 'ASC')
          .addOrderBy('membership.effectiveFrom', 'ASC')
          .getMany(),
        manager
          .getRepository(PayrollEnrollmentInputs)
          .findOneBy({ enrollmentId: enrollment.id }),
      ]);
    const profile = staged
      ? {
          ...staged.payload.profile,
          id: liveProfile?.id ?? null,
          payrollHold: liveProfile?.payrollHold ?? false,
          payrollHoldReason: liveProfile?.payrollHoldReason ?? null,
        }
      : liveProfile;
    const memberships = staged
      ? staged.payload.memberships.map((item, index) => ({
          ...item,
          id: -(index + 1),
        }))
      : liveMemberships.map((item) => ({
          ...item,
          verificationReference: null,
          exceptionReference: null,
        }));
    const schemes = memberships.length
      ? await manager.getRepository(StatutoryScheme).find({
          where: {
            companyId,
            code: In(memberships.map((item) => item.schemeCode)),
          },
        })
      : [];
    const people = await this.peopleNames(
      decisions
        .map((item) => item.decidedByCompanyUserId)
        .filter((value): value is number => typeof value === 'number'),
    );
    const level =
      levels.find((item) => item.levelOrder === enrollment.currentLevelOrder) ??
      null;
    const canApprove =
      approvalBlockReason({
        enrollment,
        level,
        decisions,
        actor: approver,
        beneficiaryCompanyUserId: enrollment.employee.company_user_id,
      }) === null;
    const steps = buildApprovalSteps({ enrollment, levels, decisions }).map(
      (step) => ({
        levelOrder: step.levelOrder,
        name: step.name,
        approverLabel: step.approverLabel,
        state: step.state,
        decision: step.decision
          ? {
              decision: step.decision.decision,
              decidedByName: step.decision.decidedByCompanyUserId
                ? (people.get(step.decision.decidedByCompanyUserId) ?? null)
                : null,
              note: step.decision.note,
              decidedAt: step.decision.decidedAt,
            }
          : null,
      }),
    );
    return {
      ...toEnrollmentSummary(
        enrollment,
        levels,
        currency,
        profile,
        contractWarnings.get(id) ?? null,
      ),
      gradeCode: enrollment.gradeCode,
      paymentMethod: enrollment.paymentMethod,
      costCenter: enrollment.costCenter,
      payrollGroup: staged?.payload.payrollGroup ?? null,
      expenseAllocations: staged?.payload.expenseAllocations ?? [],
      deductions: staged?.payload.deductions ?? [],
      notes: enrollment.notes,
      rejectionReason: enrollment.rejectionReason,
      endReason: enrollment.endReason,
      bankAccount: bankAccount
        ? {
            id: bankAccount.id,
            bankName: bankAccount.bank_name,
            accountName: bankAccount.account_name,
            accountNumberMasked:
              maskAccountNumber(bankAccount.account_number) ?? '',
            isPrimary: bankAccount.is_primary,
            verificationStatus: bankAccount.verification_status,
            accountCurrency: bankAccount.account_currency,
          }
        : null,
      profile: profile
        ? {
            id: profile.id,
            payrollNumber: profile.payrollNumber,
            taxpayerIdentificationNumber: maskAccountNumber(
              profile.taxpayerIdentificationNumber,
            ),
            taxResidencyCode: profile.taxResidencyCode,
            employmentTaxCategory: profile.employmentTaxCategory,
            payrollHold: profile.payrollHold,
            payrollHoldReason: profile.payrollHoldReason,
          }
        : null,
      memberships: memberships.map((item) => ({
        id: item.id,
        schemeCode: item.schemeCode,
        schemeName:
          schemes.find((scheme) => scheme.code === item.schemeCode)?.name ??
          null,
        membershipNumber: maskAccountNumber(item.membershipNumber),
        effectiveFrom: item.effectiveFrom,
        effectiveTo: item.effectiveTo,
        verificationReference: item.verificationReference,
        exceptionReference: item.exceptionReference,
      })),
      salary: {
        compensationVersionId: enrollment.compensationVersionId,
        baseSalary: enrollment.compensationVersion?.baseSalary ?? null,
        breakdown: await this.salaryBreakdown(
          enrollment,
          profile,
          memberships,
          schemes,
        ),
      },
      approvals: steps,
      history: decisions.map((item) => ({
        decision: item.decision,
        levelName: item.levelName,
        decidedByName: item.decidedByCompanyUserId
          ? (people.get(item.decidedByCompanyUserId) ?? null)
          : null,
        note: item.note,
        decidedAt: item.decidedAt,
      })),
      canApprove,
      canEdit:
        EDITABLE.includes(enrollment.status) &&
        hasPermission(actor.permissions, WRITE),
      validationSummary: refreshStoredContractCheck(
        enrollment.validationSummary,
        contractWarnings.get(id) ?? null,
      ),
    };
  }

  /* ---------- Internals: saving ---------- */

  private async createOne(
    actor: AuthenticatedUser,
    companyId: number,
    dto: SaveEnrollmentDto,
  ) {
    try {
      return await this.dataSource.transaction(async (manager) => {
        const employee = await manager.getRepository(Employee).findOne({
          where: { id: dto.employee_id!, company_id: companyId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!employee) throw new NotFoundException('Employee not found.');
        if (!ENROLLABLE_EMPLOYMENT.includes(employee.employment_status))
          throw new BadRequestException(
            `Only active or onboarding employees can be enrolled (${fullName(employee)} is ${employee.employment_status}).`,
          );
        const repository = manager.getRepository(EmployeePayrollEnrollment);
        const open = await repository.findOne({
          where: {
            companyId,
            employeeId: employee.id,
            status: In(IN_PROGRESS),
          },
        });
        if (open)
          throw new ConflictException(
            `${fullName(employee)} already has an enrollment in progress (${open.status.toLowerCase().replace('_', ' ')}).`,
          );
        const values = await this.prepare(
          manager,
          companyId,
          employee,
          null,
          dto,
        );
        const saved = await repository.save(
          repository.create({
            ...values,
            companyId,
            employeeId: employee.id,
            status: Status.DRAFT,
            currentLevelOrder: null,
            createdByCompanyUserId: actor.companyMembershipId ?? null,
            updatedByCompanyUserId: actor.companyMembershipId ?? null,
          }),
        );
        const related = await this.stageInputs(
          manager,
          companyId,
          employee,
          saved,
          dto,
        );
        await this.audit(manager, actor, saved, 'created', null, related);
        return saved;
      });
    } catch (error) {
      rethrowUniqueViolation(error);
    }
  }

  /** Resolves the enrollment's own fields: given values, else kept, else defaults. */
  private async prepare(
    manager: EntityManager,
    companyId: number,
    employee: Employee,
    existing: EmployeePayrollEnrollment | null,
    dto: SaveEnrollmentDto,
  ): Promise<SaveValues> {
    const effectiveFrom = dto.effective_from ?? existing?.effectiveFrom;
    if (!effectiveFrom)
      throw new BadRequestException('The effective date is required.');

    const calendarId =
      dto.calendar_id !== undefined
        ? await this.checkedCalendar(manager, companyId, dto.calendar_id)
        : (existing?.calendarId ??
          (await this.defaultCalendar(manager, companyId)));

    let compensation: EmployeeCompensationVersion | null = null;
    if (dto.compensation_version_id) {
      compensation = await manager
        .getRepository(EmployeeCompensationVersion)
        .findOneBy({
          id: dto.compensation_version_id,
          companyId,
          employeeId: employee.id,
        });
      if (!compensation)
        throw new BadRequestException(
          'The selected salary does not belong to this employee.',
        );
      if (
        !APPROVED_COMPENSATION.includes(compensation.status) ||
        !coversDate(
          compensation.effectiveFrom,
          compensation.effectiveTo,
          effectiveFrom,
        )
      )
        throw new BadRequestException(
          'Choose an approved salary that covers the payroll start date.',
        );
    } else if (dto.compensation_version_id === null) {
      compensation = null;
    } else if (
      existing &&
      existing.effectiveFrom === effectiveFrom &&
      existing.compensationVersionId
    ) {
      compensation = existing.compensationVersionId
        ? await manager.getRepository(EmployeeCompensationVersion).findOneBy({
            id: existing.compensationVersionId,
            companyId,
            employeeId: employee.id,
          })
        : null;
    } else {
      compensation = pickCompensation(
        await manager.getRepository(EmployeeCompensationVersion).find({
          where: {
            companyId,
            employeeId: employee.id,
            status: In(APPROVED_COMPENSATION),
          },
          order: { effectiveFrom: 'DESC', id: 'DESC' },
        }),
        effectiveFrom,
      );
    }

    const approvedStructureCode = compensation?.salaryStructureCode
      ?.trim()
      .toUpperCase();
    if (
      dto.salary_structure_code &&
      approvedStructureCode &&
      dto.salary_structure_code !== approvedStructureCode
    ) {
      throw new BadRequestException(
        'Change the salary structure through a salary revision before updating enrollment.',
      );
    }
    const salaryStructureCode =
      approvedStructureCode ??
      dto.salary_structure_code ??
      (dto.compensation_version_id
        ? null
        : existing?.salaryStructureCode || null) ??
      '';
    if (
      salaryStructureCode &&
      salaryStructureCode !== existing?.salaryStructureCode &&
      !(await manager
        .getRepository(SalaryStructure)
        .existsBy({ companyId, code: salaryStructureCode }))
    )
      throw new BadRequestException(
        `Salary structure ${salaryStructureCode} does not exist.`,
      );

    let gradeCode: string | null;
    if (dto.grade_code !== undefined) {
      gradeCode = dto.grade_code;
      if (
        gradeCode &&
        !(await manager
          .getRepository(SalaryGrade)
          .existsBy({ companyId, code: gradeCode }))
      )
        throw new BadRequestException(
          `Salary grade ${gradeCode} does not exist.`,
        );
    } else if (
      existing &&
      existing.salaryStructureCode === salaryStructureCode
    ) {
      gradeCode = existing.gradeCode;
    } else {
      const position = employee.primary_position_id
        ? await manager.getRepository(Position).findOne({
            where: { id: employee.primary_position_id, company_id: companyId },
            relations: { payroll_salary_grade: true },
          })
        : null;
      gradeCode =
        position?.payroll_salary_grade?.code ??
        (await this.structureGradeCode(
          manager,
          companyId,
          salaryStructureCode,
          effectiveFrom,
        ));
    }

    const paymentMethod =
      dto.payment_method ??
      existing?.paymentMethod ??
      (
        await manager
          .getRepository(PayrollSettings)
          .findOne({ where: { companyId }, select: { paymentMethod: true } })
      )?.paymentMethod ??
      PayrollPaymentMethodEnum.BANK_TRANSFER;

    let bankAccountId: number | null;
    if (dto.bank_account_id !== undefined) {
      bankAccountId = dto.bank_account_id;
      if (
        bankAccountId &&
        !(await manager
          .getRepository(EmployeeBankAccount)
          .existsBy({ id: bankAccountId, employee_id: employee.id }))
      )
        throw new BadRequestException(
          'The selected bank account does not belong to this employee.',
        );
    } else if (existing) {
      bankAccountId = existing.bankAccountId;
    } else {
      bankAccountId =
        paymentMethod === BANK_TRANSFER
          ? await this.defaultBankAccount(
              manager,
              companyId,
              employee.id,
              effectiveFrom,
            )
          : null;
    }

    let costCenter: string | null;
    if (dto.cost_center !== undefined) costCenter = dto.cost_center ?? null;
    else if (existing) costCenter = existing.costCenter;
    else {
      const centers = manager.getRepository(CostCenter);
      const assigned = employee.cost_center_id
        ? await centers.findOneBy({
            id: employee.cost_center_id,
            company_id: companyId,
            status: 'active',
          })
        : null;
      const departmental = employee.primary_department_id
        ? await centers.find({
            where: {
              company_id: companyId,
              department_id: employee.primary_department_id,
              status: 'active',
            },
            order: { code: 'ASC' },
          })
        : [];
      const scoped = departmental.filter(
        (item) =>
          item.branch_id === employee.primary_branch_id ||
          item.branch_id === null,
      );
      costCenter =
        assigned?.code ?? (scoped.length === 1 ? scoped[0].code : null);
    }
    if (
      costCenter &&
      !(await manager.getRepository(CostCenter).existsBy({
        company_id: companyId,
        code: costCenter,
        status: 'active',
      }))
    )
      throw new BadRequestException('Select an active company cost centre.');

    return {
      calendarId,
      effectiveFrom,
      salaryStructureCode,
      compensationVersionId: compensation?.id ?? null,
      gradeCode,
      paymentMethod,
      bankAccountId,
      costCenter: costCenter?.slice(0, 60) ?? null,
      notes:
        dto.notes !== undefined
          ? (dto.notes ?? null)
          : (existing?.notes ?? null),
    };
  }

  /** Store proposed inputs separately from the employee's current payroll data. */
  private async stageInputs(
    manager: EntityManager,
    companyId: number,
    employee: Employee,
    enrollment: EmployeePayrollEnrollment,
    dto: SaveEnrollmentDto,
  ) {
    const repository = manager.getRepository(PayrollEnrollmentInputs);
    const staged = await repository.findOneBy({ enrollmentId: enrollment.id });
    const live = await manager
      .getRepository(EmployeePayrollProfile)
      .findOneBy({ companyId, employeeId: employee.id });
    const active = staged
      ? null
      : await manager.getRepository(EmployeePayrollEnrollment).findOneBy({
          companyId,
          employeeId: employee.id,
          status: Status.ACTIVE,
        });
    const inherited = active
      ? await repository.findOneBy({ enrollmentId: active.id })
      : null;
    const prior = staged?.payload ?? inherited?.payload;
    const inputs: EnrollmentInputs = {
      profile: {
        payrollNumber:
          dto.profile?.payroll_number?.trim() ??
          prior?.profile.payrollNumber ??
          live?.payrollNumber ??
          employee.employee_no,
        taxpayerIdentificationNumber:
          staged && prior
            ? prior.profile.taxpayerIdentificationNumber
            : (live?.taxpayerIdentificationNumber ?? null),
        taxResidencyCode:
          dto.profile?.tax_residency_code ??
          prior?.profile.taxResidencyCode ??
          live?.taxResidencyCode ??
          'RESIDENT',
        employmentTaxCategory:
          dto.profile?.employment_tax_category ??
          prior?.profile.employmentTaxCategory ??
          live?.employmentTaxCategory ??
          'PRIMARY_EMPLOYMENT',
      },
      memberships:
        prior?.memberships ??
        (
          await manager.getRepository(EmployeeStatutoryMembership).findBy({
            companyId,
            employeeId: employee.id,
          })
        )
          .filter((item) =>
            coversDate(
              item.effectiveFrom,
              item.effectiveTo,
              enrollment.effectiveFrom,
            ),
          )
          .map((item) => ({
            schemeCode: item.schemeCode,
            membershipNumber: item.membershipNumber,
            effectiveFrom: item.effectiveFrom,
            effectiveTo: item.effectiveTo,
            verificationReference: null,
            exceptionReference: null,
          })),
      payrollGroup:
        dto.payroll_group === undefined
          ? (prior?.payrollGroup ?? employee.employment_type ?? null)
          : dto.payroll_group,
      expenseAllocations: prior?.expenseAllocations ?? [],
      deductions: prior?.deductions ?? [],
    };
    const candidateTin = dto.profile?.taxpayer_identification_number;
    if (candidateTin !== undefined && !looksMasked(candidateTin))
      inputs.profile.taxpayerIdentificationNumber = await this.checkedTin(
        manager,
        companyId,
        employee.id,
        candidateTin,
      );
    else if (!staged && !inputs.profile.taxpayerIdentificationNumber) {
      const ids = await manager.getRepository(EmployeeIdentification).find({
        where: {
          employee_id: employee.id,
          identification_type: IdentificationTypeEnum.TAX_ID,
          is_verified: true,
        },
        order: { is_primary: 'DESC', id: 'DESC' },
      });
      inputs.profile.taxpayerIdentificationNumber =
        ids.find(
          (item) =>
            taxIdentificationDigits(item.identification_number) &&
            coversDate(
              item.issue_date,
              item.expiry_date,
              enrollment.effectiveFrom,
            ),
        )?.identification_number ?? null;
    }
    if (dto.memberships) {
      const codes = dto.memberships.map((item) => item.scheme_code);
      if (new Set(codes).size !== codes.length)
        throw new BadRequestException('List each statutory scheme once.');
      const known = codes.length
        ? await manager
            .getRepository(StatutoryScheme)
            .countBy({ companyId, code: In(codes) })
        : 0;
      if (known !== codes.length)
        throw new BadRequestException(
          'Select statutory schemes from company setup.',
        );
      inputs.memberships = dto.memberships.map((item) => {
        const existing = inputs.memberships.find(
          (old) => old.schemeCode === item.scheme_code,
        );
        const number =
          item.membership_number === undefined ||
          looksMasked(item.membership_number)
            ? (existing?.membershipNumber ?? null)
            : item.membership_number;
        const effectiveFrom =
          item.effective_from ??
          existing?.effectiveFrom ??
          enrollment.effectiveFrom;
        const effectiveTo =
          item.effective_to === undefined
            ? (existing?.effectiveTo ?? null)
            : item.effective_to;
        if (effectiveTo && effectiveTo < effectiveFrom)
          throw new BadRequestException(
            `${item.scheme_code} membership ends before it starts.`,
          );
        return {
          schemeCode: item.scheme_code,
          membershipNumber: number,
          effectiveFrom,
          effectiveTo,
          verificationReference:
            item.verification_reference === undefined
              ? number === existing?.membershipNumber
                ? (existing?.verificationReference ?? null)
                : null
              : item.verification_reference,
          exceptionReference:
            item.exception_reference === undefined
              ? (existing?.exceptionReference ?? null)
              : item.exception_reference,
        };
      });
    }
    if (dto.expense_allocations) {
      const allocations = dto.expense_allocations;
      const centers = allocations.map((item) => item.cost_center);
      if (centers.length) {
        const count = await manager.getRepository(CostCenter).countBy({
          company_id: companyId,
          status: 'active',
          code: In(centers),
        });
        if (
          count !== centers.length ||
          allocations.some(
            (item) => PayrollMoney.toCents(item.percentage) <= 0n,
          ) ||
          PayrollMoney.add(...allocations.map((item) => item.percentage)) !==
            '100.00'
        )
          throw new BadRequestException(
            'Expense allocations must use distinct active cost centres and add up to 100%.',
          );
      }
      inputs.expenseAllocations = allocations.map((item) => ({
        costCenter: item.cost_center,
        percentage: PayrollMoney.add(item.percentage),
      }));
    }
    if (dto.deductions) {
      inputs.deductions = dto.deductions.map((item) => {
        if (
          PayrollMoney.toCents(item.amount) <= 0n ||
          (item.maximum_amount &&
            PayrollMoney.toCents(item.maximum_amount) <= 0n) ||
          (item.effective_to && item.effective_to < item.effective_from)
        )
          throw new BadRequestException(
            `Check the amounts and effective dates for ${item.component_code}.`,
          );
        return {
          componentCode: item.component_code,
          amount: PayrollMoney.add(item.amount),
          authorizationReference: item.authorization_reference,
          effectiveFrom: item.effective_from,
          effectiveTo: item.effective_to ?? null,
          maximumAmount: item.maximum_amount
            ? PayrollMoney.add(item.maximum_amount)
            : null,
        };
      });
      for (const [index, item] of inputs.deductions.entries())
        if (
          inputs.deductions
            .slice(index + 1)
            .some(
              (other) =>
                other.componentCode === item.componentCode &&
                (!item.effectiveTo ||
                  other.effectiveFrom <= item.effectiveTo) &&
                (!other.effectiveTo || item.effectiveFrom <= other.effectiveTo),
            )
        )
          throw new BadRequestException(
            `${item.componentCode} deductions have overlapping dates.`,
          );
    }
    await repository.save(
      repository.create({ enrollmentId: enrollment.id, payload: inputs }),
    );
    return {
      staged_membership_schemes: inputs.memberships.map(
        (item) => item.schemeCode,
      ),
      staged_deductions: inputs.deductions.map((item) => item.componentCode),
    };
  }

  async applyApprovedInputs(
    manager: EntityManager,
    enrollment: EmployeePayrollEnrollment,
    actor?: AuthenticatedUser,
  ) {
    const { companyId, employeeId } = enrollment;
    const staged = await manager
      .getRepository(PayrollEnrollmentInputs)
      .findOneBy({ enrollmentId: enrollment.id });
    if (!staged) return;
    const employee = await manager
      .getRepository(Employee)
      .findOneByOrFail({ id: employeeId, company_id: companyId });
    const { profile, memberships } = staged.payload;
    await this.saveProfile(manager, actor, companyId, employee, enrollment, {
      payroll_number: profile.payrollNumber,
      taxpayer_identification_number: profile.taxpayerIdentificationNumber,
      tax_residency_code: profile.taxResidencyCode,
      employment_tax_category: profile.employmentTaxCategory,
    });
    await this.replaceMemberships(
      manager,
      actor,
      companyId,
      employeeId,
      enrollment.effectiveFrom,
      memberships,
    );
  }

  /**
   * Creates the payroll profile when the employee has none (payroll number =
   * employee number, payroll not yet enabled: phase 3 enables it on
   * activation) and applies the given profile fields.
   */
  private async saveProfile(
    manager: EntityManager,
    actor: AuthenticatedUser | undefined,
    companyId: number,
    employee: Employee,
    enrollment: EmployeePayrollEnrollment,
    input: EnrollmentProfileDto | undefined,
  ): Promise<'created' | 'updated' | null> {
    const repository = manager.getRepository(EmployeePayrollProfile);
    const existing = await repository.findOne({
      where: { companyId, employeeId: employee.id },
      lock: { mode: 'pessimistic_write' },
    });
    if (existing && !input) return null;
    const before = existing ? profileAuditValues(existing) : null;
    const profile =
      existing ??
      repository.create({
        companyId,
        employeeId: employee.id,
        payrollNumber: employee.employee_no,
        taxpayerIdentificationNumber: null,
        taxResidencyCode: 'RESIDENT',
        employmentTaxCategory: 'PRIMARY_EMPLOYMENT',
        paymentMethod: enrollment.paymentMethod,
        primaryBankAccountId: enrollment.bankAccountId,
        currency: await this.companyCurrency(companyId, manager),
        payFrequency: 'MONTHLY',
        payrollEnabled: false,
        payrollHold: false,
        payrollHoldReason: null,
        effectiveFrom: enrollment.effectiveFrom,
        effectiveTo: null,
        createdByCompanyUserId: actor?.companyMembershipId ?? null,
      });
    if (input?.payroll_number !== undefined)
      profile.payrollNumber = input.payroll_number;
    if (!profile.payrollNumber?.trim())
      profile.payrollNumber = employee.employee_no;
    profile.payrollNumber = profile.payrollNumber.trim();
    if (
      input?.taxpayer_identification_number !== undefined &&
      !looksMasked(input.taxpayer_identification_number)
    )
      profile.taxpayerIdentificationNumber = await this.checkedTin(
        manager,
        companyId,
        employee.id,
        input.taxpayer_identification_number,
      );
    if (input?.tax_residency_code)
      profile.taxResidencyCode = input.tax_residency_code;
    if (input?.employment_tax_category)
      profile.employmentTaxCategory = input.employment_tax_category;
    profile.updatedByCompanyUserId = actor?.companyMembershipId ?? null;
    profile.payrollEnabled = true;
    profile.paymentMethod = enrollment.paymentMethod;
    profile.primaryBankAccountId = enrollment.bankAccountId;
    profile.effectiveFrom = enrollment.effectiveFrom;

    const taken = await repository
      .createQueryBuilder('profile')
      .where('profile.companyId = :companyId', { companyId })
      .andWhere('profile.employeeId <> :employeeId', {
        employeeId: employee.id,
      })
      .andWhere('lower(trim(profile.payrollNumber)) = lower(:payrollNumber)', {
        payrollNumber: profile.payrollNumber,
      })
      .getExists();
    if (taken)
      throw new ConflictException(
        `Payroll number ${profile.payrollNumber} is already used by another employee.`,
      );
    const saved = await repository.save(profile);
    await this.auditService.log(
      {
        actor,
        companyId,
        action: existing
          ? 'payroll.enrollment.profile_updated'
          : 'payroll.enrollment.profile_created',
        entityType: 'EMPLOYEE_PAYROLL_PROFILE',
        entityId: saved.id,
        summary: { employee_id: employee.id, enrollment_id: enrollment.id },
        beforeValues: before,
        afterValues: profileAuditValues(saved),
      },
      manager,
    );
    return existing ? 'updated' : 'created';
  }

  /** TIN rules of the payroll profile: 9 digits, unique in the company. */
  private async checkedTin(
    manager: EntityManager,
    companyId: number,
    employeeId: number,
    value: string | null | undefined,
  ) {
    const tin = value?.trim();
    if (!tin) return null;
    const digits = taxIdentificationDigits(tin);
    if (!digits) throw new BadRequestException('TIN must contain 9 digits.');
    const onProfile = await manager
      .getRepository(EmployeePayrollProfile)
      .createQueryBuilder('profile')
      .where('profile.companyId = :companyId', { companyId })
      .andWhere('profile.employeeId <> :employeeId', { employeeId })
      .andWhere(
        "regexp_replace(profile.taxpayerIdentificationNumber, '[^0-9]', '', 'g') = :tin",
        { tin: digits },
      )
      .getExists();
    const onIdentification =
      !onProfile &&
      (await manager
        .getRepository(EmployeeIdentification)
        .createQueryBuilder('identification')
        .innerJoin(
          Employee,
          'employee',
          'employee.id = identification.employee_id',
        )
        .where('employee.company_id = :companyId', { companyId })
        .andWhere('identification.employee_id <> :employeeId', { employeeId })
        .andWhere('identification.identification_type = :type', {
          type: IdentificationTypeEnum.TAX_ID,
        })
        .andWhere(
          "identification.identification_number NOT LIKE '[ARCHIVED_IDENTIFICATION]%'",
        )
        .andWhere(
          "regexp_replace(identification.identification_number, '[^0-9]', '', 'g') = :tin",
          { tin: digits },
        )
        .getExists());
    if (onProfile || onIdentification)
      throw new ConflictException(
        'TIN belongs to another employee in this company.',
      );
    return tin;
  }

  /** Publish membership changes on their effective dates, retaining ended rows. */
  private async replaceMemberships(
    manager: EntityManager,
    actor: AuthenticatedUser | undefined,
    companyId: number,
    employeeId: number,
    effectiveFrom: string,
    items: EnrollmentInputMembership[],
  ) {
    const repository = manager.getRepository(EmployeeStatutoryMembership);
    const existing = await repository.find({
      where: { companyId, employeeId },
      lock: { mode: 'pessimistic_write' },
    });
    const old = existing.filter(
      (item) => !item.effectiveTo || item.effectiveTo >= effectiveFrom,
    );
    const before = old.map(membershipAuditValues);
    const next = items
      .filter((item) => !item.effectiveTo || item.effectiveTo >= effectiveFrom)
      .map((item) => ({
        ...item,
        effectiveFrom:
          item.effectiveFrom < effectiveFrom
            ? effectiveFrom
            : item.effectiveFrom,
      }));
    const actorId = actor?.companyMembershipId ?? null;
    for (const record of old) {
      const keepAtDate = next.some(
        (item) =>
          item.schemeCode === record.schemeCode &&
          item.effectiveFrom === record.effectiveFrom,
      );
      if (keepAtDate) continue;
      if (record.effectiveFrom >= effectiveFrom) {
        await repository.delete({ id: record.id });
      } else {
        record.effectiveTo = dayBefore(effectiveFrom);
        record.updatedByCompanyUserId = actorId;
        await repository.save(record);
      }
    }
    const after: ReturnType<typeof membershipAuditValues>[] = [];
    for (const item of next) {
      const same = old.find(
        (record) =>
          record.schemeCode === item.schemeCode &&
          record.effectiveFrom === item.effectiveFrom,
      );
      const row =
        same ??
        repository.create({
          companyId,
          employeeId,
          schemeCode: item.schemeCode,
          effectiveFrom: item.effectiveFrom,
        });
      row.effectiveTo = item.effectiveTo;
      row.membershipNumber = item.membershipNumber;
      row.updatedByCompanyUserId = actorId;
      after.push(membershipAuditValues(await repository.save(row)));
    }
    await this.auditService.log(
      {
        actor,
        companyId,
        action: 'payroll.enrollment.memberships_replaced',
        entityType: 'EMPLOYEE_STATUTORY_MEMBERSHIP',
        entityId: employeeId,
        summary: {
          employee_id: employeeId,
          scheme_codes: next.map((item) => item.schemeCode),
        },
        beforeValues: { memberships: before },
        afterValues: { memberships: after },
      },
      manager,
    );
  }

  /* ---------- Internals: approval ---------- */

  private async lockForDecision(
    manager: EntityManager,
    companyId: number,
    actor: AuthenticatedUser,
    id: number,
  ) {
    const enrollment = await this.lock(manager, companyId, id);
    if (enrollment.status !== Status.PENDING_APPROVAL)
      throw new BadRequestException(
        'Only an enrollment pending approval can be approved or rejected.',
      );
    const levels =
      enrollment.approvalLevels ?? (await this.loadLevels(manager, companyId));
    const level =
      levels.find((item) => item.levelOrder === enrollment.currentLevelOrder) ??
      null;
    if (!level)
      throw new ConflictException(
        'The approval workflow changed after this enrollment was submitted. Withdraw it and submit it again.',
      );
    const decisions = await manager
      .getRepository(EmployeePayrollEnrollmentApproval)
      .find({ where: { companyId, enrollmentId: enrollment.id } });
    const [approver, beneficiaryCompanyUserId] = await Promise.all([
      this.approvalActor(manager, companyId, actor),
      this.beneficiaryCompanyUserId(manager, companyId, enrollment.employeeId),
    ]);
    const reason = approvalBlockReason({
      enrollment,
      level,
      decisions,
      actor: approver,
      beneficiaryCompanyUserId,
    });
    if (reason) throw new ForbiddenException(reason);
    return {
      enrollment,
      level,
      levels,
      decisions,
      approver,
      beneficiaryCompanyUserId,
    };
  }

  private recordDecision(
    manager: EntityManager,
    actor: AuthenticatedUser,
    enrollment: EmployeePayrollEnrollment,
    level: LevelWithLabel,
    decision: EnrollmentApprovalDecisionEnum,
    note: string | null,
  ) {
    const repository = manager.getRepository(EmployeePayrollEnrollmentApproval);
    return repository.save(
      repository.create({
        companyId: enrollment.companyId,
        enrollmentId: enrollment.id,
        levelOrder: level.levelOrder,
        levelName: level.name,
        decision,
        decidedByCompanyUserId: actor.companyMembershipId ?? null,
        note,
      }),
    );
  }

  /**
   * Levels of the company's EMPLOYEE_ENROLLMENT workflow in order, with a
   * display label (role display name or user name). Empty when the workflow
   * is missing or inactive: enrollments are then approved on submission.
   */
  private async loadLevels(
    manager: EntityManager,
    companyId: number,
  ): Promise<LevelWithLabel[]> {
    const workflow = await manager
      .getRepository(PayrollApprovalWorkflow)
      .findOne({
        where: {
          companyId,
          workflowType: PayrollApprovalWorkflowTypeEnum.EMPLOYEE_ENROLLMENT,
        },
        relations: { levels: { role: true, companyUser: { user: true } } },
      });
    if (!workflow?.isActive) return [];
    return orderedLevels(workflow.levels ?? []).map((level) => ({
      levelOrder: level.levelOrder,
      name: level.name,
      approverType: level.approverType,
      roleId: level.roleId,
      companyUserId: level.companyUserId,
      approverLabel:
        level.approverType === PayrollApproverTypeEnum.ROLE
          ? (level.role?.display_name ?? level.role?.name ?? '')
          : (personName(level.companyUser) ?? ''),
    }));
  }

  /** The actor's membership and the roles of its active role assignments. */
  private async approvalActor(
    manager: EntityManager,
    companyId: number,
    actor: AuthenticatedUser,
  ): Promise<ApprovalActor> {
    const companyUserId = actor.companyMembershipId ?? null;
    if (!companyUserId) return { companyUserId: null, roleIds: [] };
    const allowSelfApproval = await payrollSelfApprovalAllowed(
      manager,
      companyId,
    );
    const assignments = await manager
      .getRepository(CompanyUserRole)
      .createQueryBuilder('assignment')
      .innerJoin('assignment.company_user', 'member')
      .where('assignment.company_user_id = :companyUserId', { companyUserId })
      .andWhere('member.company_id = :companyId', { companyId })
      .andWhere('member.status = :memberStatus', { memberStatus: 'active' })
      .andWhere(activeRoleAssignmentSql('assignment'))
      .select(['assignment.id', 'assignment.role_id'])
      .getMany();
    return {
      companyUserId,
      roleIds: assignments.map((item) => item.role_id),
      allowSelfApproval,
    };
  }

  /** Matches any level of the workflow, or decided a level of this enrollment. */
  private async isApproverOf(
    companyId: number,
    actor: AuthenticatedUser,
    enrollmentId: number,
  ) {
    const manager = this.dataSource.manager;
    const approver = await this.approvalActor(manager, companyId, actor);
    if (!approver.companyUserId) return false;
    const row = await manager.getRepository(EmployeePayrollEnrollment).findOne({
      where: { companyId, id: enrollmentId },
      relations: { employee: true },
      select: {
        id: true,
        status: true,
        currentLevelOrder: true,
        approvalLevels: true,
        employee: { id: true, company_user_id: true },
      },
    });
    if (!row || row.employee.company_user_id === approver.companyUserId)
      return false;
    if (row?.status === Status.PENDING_APPROVAL) {
      const levels =
        row.approvalLevels ?? (await this.loadLevels(manager, companyId));
      if (
        levels.some(
          (level) =>
            level.levelOrder === row.currentLevelOrder &&
            actorMatchesLevel(level, approver),
        )
      )
        return true;
    }
    return manager.getRepository(EmployeePayrollEnrollmentApproval).existsBy({
      companyId,
      enrollmentId,
      decidedByCompanyUserId: approver.companyUserId,
    });
  }

  /* ---------- Internals: lookups ---------- */

  private async beneficiaryCompanyUserId(
    manager: EntityManager,
    companyId: number,
    employeeId: number,
  ) {
    const employee = await manager.getRepository(Employee).findOne({
      where: { id: employeeId, company_id: companyId },
      select: { id: true, company_user_id: true },
    });
    return employee?.company_user_id ?? null;
  }

  private async lock(manager: EntityManager, companyId: number, id: number) {
    const enrollment = await manager
      .getRepository(EmployeePayrollEnrollment)
      .findOne({
        where: { id, companyId },
        lock: { mode: 'pessimistic_write' },
      });
    if (!enrollment) throw new NotFoundException('Enrollment not found.');
    return enrollment;
  }

  private async assertEmployeeInScope(
    actor: AuthenticatedUser,
    employeeId: number,
  ) {
    const employeeIds =
      await this.hrAccessService.getAccessibleEmployeeIds(actor);
    if (employeeIds !== null && !employeeIds.includes(employeeId))
      throw new NotFoundException('Employee not found.');
  }

  private async assertEnrollmentInScope(
    actor: AuthenticatedUser,
    companyId: number,
    id: number,
  ) {
    const enrollment = await this.repository.findOne({
      where: { id, companyId },
      select: { id: true, employeeId: true },
    });
    if (!enrollment) throw new NotFoundException('Enrollment not found.');
    const employeeIds =
      await this.hrAccessService.getAccessibleEmployeeIds(actor);
    if (employeeIds !== null && !employeeIds.includes(enrollment.employeeId))
      throw new NotFoundException('Enrollment not found.');
  }

  private async checkedCalendar(
    manager: EntityManager,
    companyId: number,
    calendarId: number,
  ) {
    const calendar = await manager
      .getRepository(PayrollCalendar)
      .findOneBy({ id: calendarId, companyId });
    if (!calendar) throw new BadRequestException('Payroll calendar not found.');
    if (calendar.status === PayrollCalendarStatusEnum.CLOSED)
      throw new BadRequestException(
        `Payroll calendar ${calendar.name} is closed.`,
      );
    return calendar.id;
  }

  /** The default ACTIVE calendar, or the only ACTIVE one. */
  private async defaultCalendar(manager: EntityManager, companyId: number) {
    const calendars = await manager.getRepository(PayrollCalendar).find({
      where: { companyId, status: PayrollCalendarStatusEnum.ACTIVE },
      order: { id: 'ASC' },
    });
    const calendar =
      calendars.find((item) => item.isDefault) ??
      (calendars.length === 1 ? calendars[0] : null);
    if (!calendar)
      throw new BadRequestException(
        'Choose a payroll calendar: the company has no default active calendar.',
      );
    return calendar.id;
  }

  private async structureGradeCode(
    manager: EntityManager,
    companyId: number,
    code: string,
    onDate: string,
  ) {
    const resolved = await this.structureResolver.resolve(
      companyId,
      code,
      onDate,
      manager,
    );
    if (!resolved?.structure.salaryGradeId) return null;
    return (
      (
        await manager.getRepository(SalaryGrade).findOne({
          where: { id: resolved.structure.salaryGradeId, companyId },
          select: { id: true, code: true },
        })
      )?.code ?? null
    );
  }

  /** Profile's primary account, else the employee's primary, else the only one. */
  private async defaultBankAccount(
    manager: EntityManager,
    companyId: number,
    employeeId: number,
    date: string,
  ) {
    const profile = await manager
      .getRepository(EmployeePayrollProfile)
      .findOne({
        where: { companyId, employeeId },
        select: { id: true, primaryBankAccountId: true },
      });
    const accounts = (
      await manager.getRepository(EmployeeBankAccount).find({
        where: { employee_id: employeeId, verification_status: 'VERIFIED' },
        select: {
          id: true,
          is_primary: true,
          effective_from: true,
          effective_to: true,
        },
        order: { id: 'ASC' },
      })
    ).filter((item) =>
      coversDate(item.effective_from, item.effective_to, date),
    );
    return (
      accounts.find((item) => item.id === profile?.primaryBankAccountId)?.id ??
      accounts.find((item) => item.is_primary)?.id ??
      (accounts.length === 1 ? accounts[0].id : null)
    );
  }

  private async companyCurrency(companyId: number, manager?: EntityManager) {
    return (
      (
        await (manager ?? this.dataSource.manager)
          .getRepository(PayrollSettings)
          .findOne({
            where: { companyId },
            select: { id: true, currency: true },
          })
      )?.currency ?? 'TZS'
    );
  }

  private async peopleNames(ids: number[]) {
    const unique = [...new Set(ids)];
    if (!unique.length) return new Map<number, string | null>();
    const members = await this.dataSource.getRepository(CompanyUser).find({
      where: { id: In(unique) },
      relations: { user: true },
    });
    return new Map(members.map((member) => [member.id, personName(member)]));
  }

  /** Same shape as the structure preview, for this employee's salary. */
  private async salaryBreakdown(
    enrollment: EmployeePayrollEnrollment,
    profile: Pick<EmployeePayrollProfile, 'taxResidencyCode'> | null,
    memberships: Pick<
      EmployeeStatutoryMembership,
      'schemeCode' | 'effectiveFrom' | 'effectiveTo'
    >[],
    schemes: StatutoryScheme[],
  ) {
    const compensation = enrollment.compensationVersion;
    if (!compensation) return null;
    const { companyId, effectiveFrom: onDate } = enrollment;
    const resolved = await this.structureResolver.resolve(
      companyId,
      enrollment.salaryStructureCode,
      onDate,
    );
    if (!resolved) return null;
    const membershipCodes = memberships
      .filter(
        (item) =>
          item.effectiveFrom <= onDate &&
          (!item.effectiveTo || item.effectiveTo >= onDate),
      )
      .map((item) => item.schemeCode);
    const [schemeInputs, settings, activeEmployees] = await Promise.all([
      this.statutoryService.effectiveSchemeInputs(companyId, onDate),
      this.dataSource.getRepository(PayrollSettings).findOne({
        where: { companyId },
        select: { id: true, employerSector: true },
      }),
      countPayrollEmployerHeadcount(this.dataSource.manager, companyId, onDate),
    ]);
    const loanBeneficiary = membershipCodes.some(
      (code) =>
        code === 'HESLB' ||
        schemes.find((scheme) => scheme.code === code)?.schemeType ===
          StatutorySchemeTypeEnum.STUDENT_LOAN,
    );
    return {
      basic_salary: compensation.baseSalary,
      as_of: onDate,
      ...buildSalaryBreakdown({
        lines: resolved.lines,
        baseSalary: compensation.baseSalary,
        overrides: fitSalaryOverridesToStructure(
          compensation.componentOverrides,
          resolved.components,
        ),
        statutorySchemes: schemeInputs,
        statutoryContext: {
          memberships: membershipCodes,
          loanBeneficiary,
          taxResidencyCode: profile?.taxResidencyCode ?? null,
          employmentType: enrollment.employee?.employment_type ?? null,
          employerHeadcount: activeEmployees,
          employerSector: settings?.employerSector ?? null,
        },
      }),
    };
  }

  /* ---------- Internals: audit and notifications ---------- */

  async notifyContractWarning(
    manager: EntityManager,
    enrollment: EmployeePayrollEnrollment,
    warning: PayrollContractWarning,
    employee: Employee,
    actor?: AuthenticatedUser,
  ) {
    const permission = 'employment_contracts:manage';
    const members =
      await this.companiesService.listActiveMembershipsWithPermission(
        enrollment.companyId,
        permission,
        manager,
      );
    for (const member of members) {
      const recipient: AuthenticatedUser = {
        id: member.userId,
        email: member.email,
        scope: 'company',
        userType: 'COMPANY_USER',
        companyId: enrollment.companyId,
        companyMembershipId: member.membershipId,
        employeeId: member.employeeId ?? undefined,
        roles: member.roles,
        grants: member.grants,
        permissions: member.permissions,
      };
      const accessible = await this.hrAccessService.getAccessibleEmployeeIds(
        narrowActorToPermissions(recipient, [permission]),
      );
      if (accessible !== null && !accessible.includes(employee.id)) continue;
      const actionUrl = hasPermission(member.permissions, 'employees:read')
        ? warning.fixHref
        : warning.contractId
          ? `/dashboard/employees/contracts/${warning.contractId}`
          : `/dashboard/employees/contracts/new?employee_id=${employee.id}`;
      await this.notificationsService.createAndPush(
        {
          company_id: enrollment.companyId,
          sender_company_user_id: actor?.companyMembershipId ?? null,
          receiver_company_user_id: member.membershipId,
          type: NotificationTypeEnum.PAYROLL_CONTRACT_WARNING,
          category: NotificationCategoryEnum.HR,
          title: warning.title,
          message: `Payroll enrollment for ${fullName(employee)}. ${warning.message} Payroll dates ${warning.periodStart} to ${warning.periodEnd}.`,
          related_module: 'payroll',
          entity_type: 'EMPLOYEE_PAYROLL_ENROLLMENT',
          entity_id: enrollment.id,
          action_url: actionUrl,
          dedupe_key: `payroll:contract-warning:${enrollment.id}`,
          metadata: {
            employee_id: employee.id,
            contract_status: warning.status,
            period_start: warning.periodStart,
            period_end: warning.periodEnd,
          },
        },
        manager,
      );
    }
  }

  private audit(
    manager: EntityManager,
    actor: AuthenticatedUser,
    enrollment: EmployeePayrollEnrollment,
    action: string,
    before: Record<string, unknown> | null,
    summary?: Record<string, unknown>,
  ) {
    return this.auditService.log(
      {
        actor,
        companyId: enrollment.companyId,
        action: `payroll.enrollment.${action}`,
        entityType: 'EMPLOYEE_PAYROLL_ENROLLMENT',
        entityId: enrollment.id,
        summary: {
          employee_id: enrollment.employeeId,
          status: enrollment.status,
          effective_from: enrollment.effectiveFrom,
          salary_structure_code: enrollment.salaryStructureCode,
          ...summary,
        },
        beforeValues: before ? stripRelations(before) : null,
        afterValues: stripRelations({ ...enrollment }),
      },
      manager,
    );
  }

  /** In-app notice to the people eligible for this approval level. */
  private async notifyApprovers(
    companyId: number,
    actor: AuthenticatedUser,
    enrollment: EmployeePayrollEnrollment,
    level: LevelWithLabel,
    excluded: ReadonlySet<number | null>,
  ) {
    try {
      let recipients: number[] = [];
      if (level.approverType === PayrollApproverTypeEnum.USER) {
        if (level.companyUserId) recipients = [level.companyUserId];
      } else if (level.roleId) {
        const assignments = await this.dataSource
          .getRepository(CompanyUserRole)
          .createQueryBuilder('assignment')
          .innerJoin('assignment.company_user', 'member')
          .where('assignment.role_id = :roleId', { roleId: level.roleId })
          .andWhere('member.company_id = :companyId', { companyId })
          .andWhere('member.status = :memberStatus', { memberStatus: 'active' })
          .andWhere(activeRoleAssignmentSql('assignment'))
          .select(['assignment.id', 'assignment.company_user_id'])
          .getMany();
        recipients = assignments.map((item) => item.company_user_id);
      }
      const name = await this.employeeName(enrollment.employeeId);
      for (const receiver of new Set(recipients)) {
        if (excluded.has(receiver)) continue;
        await this.notificationsService.createAndPush({
          company_id: companyId,
          sender_company_user_id: actor.companyMembershipId ?? null,
          receiver_company_user_id: receiver,
          type: NotificationTypeEnum.GENERAL,
          category: NotificationCategoryEnum.HR,
          priority: NotificationPriorityEnum.HIGH,
          title: 'Payroll enrollment approval required',
          message: `${name}'s payroll enrollment is waiting for your approval (${level.name}).`,
          related_module: 'payroll',
          entity_type: 'EMPLOYEE_PAYROLL_ENROLLMENT',
          entity_id: enrollment.id,
          action_url: `/dashboard/payroll/approvals/${enrollment.id}`,
          dedupe_key: `payroll-enrollment:approval:${enrollment.id}:${level.levelOrder}:${enrollment.version}:${receiver}`,
          metadata: {
            employee_id: enrollment.employeeId,
            level_order: level.levelOrder,
          },
        });
      }
    } catch (error) {
      this.logger.warn(
        `Enrollment approval notification failed for enrollment ${enrollment.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** In-app notice to whoever submitted (or created) the enrollment. */
  private async notifyPreparer(
    companyId: number,
    actor: AuthenticatedUser,
    enrollment: EmployeePayrollEnrollment,
    title: string,
    outcome: string,
  ) {
    const receiver =
      enrollment.submittedByCompanyUserId ?? enrollment.createdByCompanyUserId;
    if (!receiver || receiver === actor.companyMembershipId) return;
    try {
      const name = await this.employeeName(enrollment.employeeId);
      await this.notificationsService.createAndPush({
        company_id: companyId,
        sender_company_user_id: actor.companyMembershipId ?? null,
        receiver_company_user_id: receiver,
        type: NotificationTypeEnum.GENERAL,
        category: NotificationCategoryEnum.HR,
        priority: NotificationPriorityEnum.MEDIUM,
        title,
        message: `${name}'s payroll enrollment ${outcome}`,
        related_module: 'payroll',
        entity_type: 'EMPLOYEE_PAYROLL_ENROLLMENT',
        entity_id: enrollment.id,
        action_url: '/dashboard/payroll/enrollment',
        dedupe_key: `payroll-enrollment:${enrollment.status.toLowerCase()}:${enrollment.id}:${enrollment.version}:${receiver}`,
        metadata: { employee_id: enrollment.employeeId },
      });
    } catch (error) {
      this.logger.warn(
        `Enrollment outcome notification failed for enrollment ${enrollment.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async employeeName(employeeId: number) {
    const employee = await this.dataSource.getRepository(Employee).findOne({
      where: { id: employeeId },
      select: { id: true, first_name: true, last_name: true },
    });
    return employee ? fullName(employee) : 'An employee';
  }
}

/* ---------- Pure mapping helpers ---------- */

/** `EnrollmentEmployee` of an employee loaded with department and position. */
export function toEnrollmentEmployee(employee: Employee) {
  return {
    id: employee.id,
    employeeNumber: employee.employee_no ?? null,
    fullName: fullName(employee),
    departmentName: employee.primary_department?.name ?? null,
    positionTitle: employee.primary_position?.name ?? null,
    employmentStatus: employee.employment_status,
    hireDate: employee.hire_date,
    branchName: employee.primary_branch?.name ?? null,
    employmentType: employee.employment_type,
    companyName: employee.company?.name ?? null,
  };
}

/**
 * `EnrollmentSummary` of a row loaded with `summaryQuery` (employee with
 * department and position, calendar, compensation version). `levels` are the
 * workflow levels (for the current level's name); `hold` is the employee's
 * payroll profile, if any.
 */
export function toEnrollmentSummary(
  row: EmployeePayrollEnrollment,
  levels: { levelOrder: number; name: string }[],
  fallbackCurrency: string,
  hold: EnrollmentHold | null,
  contractWarning: PayrollContractWarning | null,
) {
  const validation = refreshStoredContractCheck(
    row.validationSummary,
    contractWarning,
  );
  return {
    id: row.id,
    status: row.status,
    version: row.version,
    employee: toEnrollmentEmployee(row.employee),
    calendarId: row.calendarId,
    calendarName: row.calendar?.name ?? '',
    calendarFrequency: row.calendar?.frequency ?? null,
    salaryStructureCode: row.salaryStructureCode,
    baseSalary: row.compensationVersion?.baseSalary ?? null,
    currency: row.compensationVersion?.currency ?? fallbackCurrency,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    contractWarning,
    currentLevelOrder: row.currentLevelOrder,
    currentLevelName:
      row.status === Status.PENDING_APPROVAL
        ? (levels.find((level) => level.levelOrder === row.currentLevelOrder)
            ?.name ?? null)
        : null,
    validation: validation
      ? {
          ready: validation.ready,
          errorCount: validation.errorCount,
          warningCount: validation.warningCount,
          checkedAt: validation.checkedAt,
        }
      : null,
    onHold: hold?.payrollHold ?? false,
    payrollHoldReason: hold?.payrollHold
      ? (hold.payrollHoldReason ?? null)
      : null,
    createdByCompanyUserId: row.createdByCompanyUserId,
    submittedByCompanyUserId: row.submittedByCompanyUserId,
    submittedAt: row.submittedAt,
    approvedAt: row.approvedAt,
    activatedAt: row.activatedAt,
    activationBlockedReason: row.activationBlockedReason,
    activationLastAttemptAt: row.activationLastAttemptAt,
    updatedAt: row.updatedAt,
  };
}

/** Approved salary effective on the date. */
function pickCompensation(
  rows: EmployeeCompensationVersion[],
  onDate: string,
): EmployeeCompensationVersion | null {
  const approved = rows.filter((item) =>
    APPROVED_COMPENSATION.includes(item.status),
  );
  return (
    approved.find(
      (item) =>
        item.effectiveFrom <= onDate &&
        (!item.effectiveTo || item.effectiveTo >= onDate),
    ) ?? null
  );
}

function applyEmployeeSearch<T extends object>(
  qb: SelectQueryBuilder<T>,
  search: string,
) {
  qb.andWhere(
    `strpos(lower(concat_ws(' ', employee.first_name, employee.last_name, employee.employee_no)), lower(:search)) > 0`,
    { search: search.trim().slice(0, 120) },
  );
}

function stripRelations(values: Record<string, unknown>) {
  const result = { ...values };
  delete result.employee;
  delete result.calendar;
  delete result.compensationVersion;
  delete result.bankAccount;
  delete result.approvals;
  return result;
}

function profileAuditValues(profile: EmployeePayrollProfile) {
  return {
    id: profile.id,
    employee_id: profile.employeeId,
    payroll_number: profile.payrollNumber,
    taxpayer_identification_number: maskAccountNumber(
      profile.taxpayerIdentificationNumber,
    ),
    tax_residency_code: profile.taxResidencyCode,
    employment_tax_category: profile.employmentTaxCategory,
    payroll_enabled: profile.payrollEnabled,
  };
}

function membershipAuditValues(row: EmployeeStatutoryMembership) {
  return {
    id: row.id,
    scheme_code: row.schemeCode,
    membership_number: maskAccountNumber(row.membershipNumber),
    effective_from: row.effectiveFrom,
    effective_to: row.effectiveTo,
  };
}
