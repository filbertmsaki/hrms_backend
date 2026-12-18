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
  employeeBranchPayrollJurisdiction,
  usesBranchPayrollJurisdiction,
} from './payroll-paye-jurisdiction';
import {
  DataSource,
  EntityManager,
  In,
  LessThanOrEqual,
  MoreThanOrEqual,
  QueryFailedError,
  Repository,
  SelectQueryBuilder,
} from 'typeorm';
import { maskAccountNumber } from '../../../../common/crypto/field-encryption';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import { hasPermission } from '../../../../common/utils/permission.util';
import { CompaniesService } from '../../../companies/companies.service';
import { CompanyUser } from '../../../companies/entities/company-user.entity';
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
import { Employee } from '../../employees/entities/employee.entity';
import {
  employeePayrollNumber,
  resolveEmployeePayrollAssignment,
  resolveEmployeePayrollData,
  selectEmployeePayrollBank,
} from '../../employees/employee-payroll-source';
import { EmploymentStatusEnum } from '../../employees/enums/employment-status.enum';
import { HrAccessService } from '../../shared/hr-access.service';
import {
  BulkCreateEnrollmentsDto,
  EnrollmentListQueryDto,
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
import {
  PayrollCalendar,
  PayrollPeriod,
} from '../entities/payroll-calendar.entities';
import {
  EnrollmentInputs,
  PayrollEnrollmentInputs,
} from '../entities/payroll-enrollment-inputs.entity';
import { PayrollSettings } from '../entities/payroll-settings.entity';
import {
  loadEmployeeGradeContext,
  loadGradeCatalog,
} from './payroll-grade-timeline';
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
  approvalBlockReason,
  approvalProblems,
  allowsOwnEnrollmentApproval,
  buildApprovalSteps,
  currentRoundDecisions,
  eligibleEnrollmentApprovers,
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
import { loadActiveApprovalMembers } from './payroll-setup-status.service';
import {
  assertExpectedVersion,
  isoDay,
  payrollBusinessDate,
} from './payroll-setup.helpers';
import {
  buildSalaryBreakdown,
  fitSalaryOverridesToStructure,
} from './salary-breakdown';
import { loadApprovedPayeReliefs } from './paye-approved-inputs';
import { earningsRounding } from './payroll-period-settings';
import {
  SalaryStructureResolver,
  loadSalaryStructureEmploymentTypes,
  structureEligibilityProblem,
} from './salary-structures.service';
import { StatutoryConfigurationService } from './statutory-configuration.service';
import {
  loadStudentLoanLimits,
  studentLoanMembershipIds,
} from './payroll-student-loan-statements';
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
  | 'costCenterOverride'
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
      compensationOptions: enrollmentSalaryOptions(salaries, date).map(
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
    const previewPeriod =
      asOf !== undefined &&
      (row.status === Status.ACTIVE || row.status === Status.ENDED);
    const parsedDate = asOf && new Date(`${asOf}T00:00:00Z`);
    if (
      asOf !== undefined &&
      (typeof asOf !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(asOf) ||
        !parsedDate ||
        !Number.isFinite(parsedDate.getTime()) ||
        parsedDate.toISOString().slice(0, 10) !== asOf ||
        !coversDate(row.effectiveFrom, row.effectiveTo, asOf) ||
        (!previewPeriod && asOf !== row.effectiveFrom))
    ) {
      throw new BadRequestException(
        'Choose a date covered by this enrollment.',
      );
    }
    let previewDate = asOf;
    if (previewPeriod && asOf) {
      const manager = this.dataSource.manager;
      const [period, employee] = await Promise.all([
        manager.getRepository(PayrollPeriod).findOneBy({
          companyId,
          calendarId: row.calendarId,
          startDate: LessThanOrEqual(asOf),
          endDate: MoreThanOrEqual(asOf),
        }),
        manager
          .getRepository(Employee)
          .findOneByOrFail({ company_id: companyId, id: row.employeeId }),
      ]);
      if (!period)
        throw new BadRequestException(
          'Choose a date in a pay period on this employee’s calendar.',
        );
      row.employee = employee;
      previewDate = [period.endDate, row.effectiveTo, employee.exit_date]
        .filter((date): date is string => Boolean(date))
        .sort()[0];
      if (previewDate < period.startDate)
        throw new BadRequestException(
          'This enrollment has no payable dates in the selected period.',
        );
    }
    const { validation } = await this.readiness.evaluate(
      actor,
      this.dataSource.manager,
      row,
      previewDate,
      { previewPeriod },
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
    const companyUserId = actor.companyMembershipId ?? null;
    if (!companyUserId) return [];
    const manager = this.dataSource.manager;
    const levels = await this.loadLevels(manager, companyId);
    const rows = await this.summaryQuery(companyId)
      .andWhere('enrollment.status = :status', {
        status: Status.PENDING_APPROVAL,
      })
      .orderBy('enrollment.submittedAt', 'ASC')
      .addOrderBy('enrollment.id', 'ASC')
      .getMany();
    if (!rows.length) return [];
    const pending = rows.flatMap((row) => {
      const level = (row.approvalLevels ?? levels).find(
        (item) => item.levelOrder === row.currentLevelOrder,
      );
      return level ? [{ row, level }] : [];
    });
    const [decisions, activeMembers, allowSelfApproval] = await Promise.all([
      manager.getRepository(EmployeePayrollEnrollmentApproval).find({
        where: { companyId, enrollmentId: In(rows.map((row) => row.id)) },
        order: { decidedAt: 'ASC', id: 'ASC' },
      }),
      loadActiveApprovalMembers(
        manager,
        companyId,
        pending.map(({ level }) => level),
      ),
      payrollSelfApprovalAllowed(manager, companyId),
    ]);
    const mine = pending
      .filter(
        ({ row, level }) =>
          approvalBlockReason({
            enrollment: row,
            level,
            decisions: decisions.filter((item) => item.enrollmentId === row.id),
            companyUserId,
            activeApprovers: activeMembers.get(level),
            allowSelfApproval,
            beneficiaryCompanyUserId: row.employee.company_user_id,
          }) === null,
      )
      .map(({ row }) => row);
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

  async createAutomaticDraft(actor: AuthenticatedUser, dto: SaveEnrollmentDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    if (!dto.employee_id || !dto.effective_from)
      throw new BadRequestException(
        'Automatic enrollment needs an employee and an effective date.',
      );
    await this.assertEmployeeInScope(actor, dto.employee_id);
    return this.createOne(actor, companyId, dto, true);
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
      const { validation, fingerprint, contractWarning } =
        await this.readiness.evaluate(actor, manager, enrollment);
      if (!validation.ready)
        throw new BadRequestException({
          message:
            'Resolve the blocking payroll readiness checks before submitting.',
          validation,
        });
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
      const [settings, beneficiaryCompanyUserId, activeMembers] =
        await Promise.all([
          manager.getRepository(PayrollSettings).findOneBy({ companyId }),
          this.beneficiaryCompanyUserId(
            manager,
            companyId,
            enrollment.employeeId,
          ),
          loadActiveApprovalMembers(manager, companyId, levels),
        ]);
      const allowSelfApproval = settings?.allowSelfApproval === true;
      const candidates = eligibleEnrollmentApprovers(activeMembers, {
        enrollment,
        beneficiaryCompanyUserId,
        allowSelfApproval,
      });
      const availability = approvalProblems(candidates, allowSelfApproval);
      if (
        availability.length &&
        !hasPermission(actor.permissions, 'payroll:workflow-override')
      )
        throw new BadRequestException(
          `The enrollment needs eligible approvers. ${availability.join(' ')}`,
        );
      enrollment.approvalFingerprint = fingerprint;
      enrollment.approvalLevels = levels;
      enrollment.validationSummary = toValidationSummary(validation);
      const repository = manager.getRepository(EmployeePayrollEnrollment);
      if (!levels.length) {
        if (
          beneficiaryCompanyUserId !== null &&
          beneficiaryCompanyUserId === actor.companyMembershipId
        )
          throw new ForbiddenException(
            'A different person must submit your payroll enrollment when submission automatically approves it.',
          );
        enrollment.status = this.approvedStatus(enrollment.effectiveFrom);
        enrollment.uatOwnApprovalCompanyUserId = null;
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
      return { saved, notifyLevel: first, recipients: candidates.get(first) };
    });
    if (result.notifyLevel)
      void this.notifyApprovers(
        companyId,
        actor,
        result.saved,
        result.notifyLevel,
        result.recipients,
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

  async approve(
    actor: AuthenticatedUser,
    id: number,
    note?: string | null,
    overrideVersion?: number,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const overriding = overrideVersion !== undefined;
    if (overriding) {
      if (!hasPermission(actor.permissions, 'payroll:workflow-override'))
        throw new ForbiddenException(
          'Payroll workflow override permission is required.',
        );
      if (!note?.trim() || note.trim().length > 2000)
        throw new BadRequestException(
          'Enter a reason for the override (up to 2000 characters).',
        );
      note = note.trim();
      await this.assertEnrollmentInScope(actor, companyId, id);
    }
    const decision = overriding
      ? EnrollmentApprovalDecisionEnum.OVERRIDDEN
      : EnrollmentApprovalDecisionEnum.APPROVED;
    const result = await this.dataSource.transaction(async (manager) => {
      const {
        enrollment,
        level,
        levels,
        decisions,
        allowSelfApproval,
        beneficiaryCompanyUserId,
      } = await this.lockForDecision(manager, companyId, actor, id, decision);
      if (overriding)
        assertExpectedVersion(enrollment, overrideVersion, 'The enrollment');
      const { validation, fingerprint, contractWarning, matchesApproval } =
        await this.readiness.evaluate(actor, manager, enrollment);
      if (!validation.ready || !matchesApproval(enrollment.approvalFingerprint))
        throw new ConflictException({
          message:
            'Payroll inputs changed after submission. Return or withdraw the enrollment and submit it for fresh approvals.',
          validation,
        });
      const remaining = await loadActiveApprovalMembers(
        manager,
        companyId,
        levels.filter((item) => item.levelOrder > level.levelOrder),
      );
      const candidates = eligibleEnrollmentApprovers(remaining, {
        enrollment,
        beneficiaryCompanyUserId,
        allowSelfApproval,
        previousApprovers: new Set([
          actor.companyMembershipId ?? null,
          ...currentRoundDecisions(decisions, enrollment.submittedAt).map(
            (item) => item.decidedByCompanyUserId,
          ),
        ]),
      });
      const availability = approvalProblems(candidates, allowSelfApproval);
      if (availability.length && !overriding)
        throw new ConflictException(
          `This decision would leave a later stage without an eligible approver. ${availability.join(' ')}`,
        );
      const before = { ...enrollment };
      await this.recordDecision(
        manager,
        actor,
        enrollment,
        level,
        decision,
        note ?? null,
      );
      const next = nextLevel(levels, level.levelOrder);
      if (next) {
        enrollment.currentLevelOrder = next.levelOrder;
      } else {
        enrollment.status = this.approvedStatus(enrollment.effectiveFrom);
        enrollment.uatOwnApprovalCompanyUserId = null;
        enrollment.currentLevelOrder = null;
        enrollment.approvedAt = new Date();
      }
      enrollment.updatedByCompanyUserId = actor.companyMembershipId ?? null;
      enrollment.approvalFingerprint = fingerprint;
      enrollment.validationSummary = toValidationSummary(validation);
      const saved = await manager
        .getRepository(EmployeePayrollEnrollment)
        .save(enrollment);
      await this.audit(
        manager,
        actor,
        saved,
        overriding ? 'stage_overridden' : 'approved',
        before,
        {
          level_order: level.levelOrder,
          level_name: level.name,
          note: note ?? null,
          final: !next,
          ...(overriding && {
            assignment: level,
            submission_fingerprint: fingerprint,
          }),
          ...(actor.companyMembershipId === beneficiaryCompanyUserId && {
            uat_own_enrollment_approval_exception_used: true,
          }),
          ...(contractWarning && { contract_warning: contractWarning }),
        },
      );
      return {
        saved,
        next,
        recipients: next ? candidates.get(next) : undefined,
      };
    });
    if (result.next)
      void this.notifyApprovers(
        companyId,
        actor,
        result.saved,
        result.next,
        result.recipients,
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
    const decision = returned
      ? EnrollmentApprovalDecisionEnum.RETURNED
      : EnrollmentApprovalDecisionEnum.REJECTED;
    const saved = await this.dataSource.transaction(async (manager) => {
      const { enrollment, level } = await this.lockForDecision(
        manager,
        companyId,
        actor,
        id,
        decision,
      );
      const before = { ...enrollment };
      await this.recordDecision(
        manager,
        actor,
        enrollment,
        level,
        decision,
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
      row.uatOwnApprovalCompanyUserId = null;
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
    const [levels, decisions, allowSelfApproval, currency, contractWarnings] =
      await Promise.all([
        enrollment.approvalLevels ?? this.loadLevels(manager, companyId),
        manager.getRepository(EmployeePayrollEnrollmentApproval).find({
          where: { companyId, enrollmentId: enrollment.id },
          order: { decidedAt: 'ASC', id: 'ASC' },
        }),
        payrollSelfApprovalAllowed(manager, companyId),
        this.companyCurrency(companyId),
        enrollmentContractWarnings(manager, companyId, [enrollment]),
      ]);
    const level =
      levels.find((item) => item.levelOrder === enrollment.currentLevelOrder) ??
      null;
    const [source, assignment, liveProfile, staged, activeMembers] =
      await Promise.all([
        resolveEmployeePayrollData(
          manager,
          enrollment.employee,
          enrollment.effectiveFrom,
        ),
        resolveEmployeePayrollAssignment(
          manager,
          enrollment.employee,
          enrollment.effectiveFrom,
        ),
        manager
          .getRepository(EmployeePayrollProfile)
          .findOneBy({ companyId, employeeId: enrollment.employeeId }),
        manager
          .getRepository(PayrollEnrollmentInputs)
          .findOneBy({ enrollmentId: enrollment.id }),
        loadActiveApprovalMembers(manager, companyId, level ? [level] : []),
      ]);
    const { tax, taxId, memberships } = source;
    const bank =
      enrollment.paymentMethod === BANK_TRANSFER
        ? selectEmployeePayrollBank(
            source.accounts,
            enrollment.compensationVersion?.currency ?? currency,
          )
        : null;
    const bankAccount = bank
      ? await manager
          .getRepository(EmployeeBankAccount)
          .findOneBy({ id: bank.id, employee_id: enrollment.employeeId })
      : null;
    const payrollNumber = employeePayrollNumber(enrollment.employee);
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
    const canApprove =
      approvalBlockReason({
        enrollment,
        level,
        decisions,
        companyUserId: actor.companyMembershipId ?? null,
        activeApprovers: level ? activeMembers.get(level) : undefined,
        allowSelfApproval,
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
    const effectiveGrade = (
      await loadEmployeeGradeContext(
        manager,
        enrollment.employee,
        await loadGradeCatalog(manager, companyId),
      )
    ).on(enrollment.effectiveFrom, undefined, enrollment.gradeCode).grade;
    return {
      ...toEnrollmentSummary(
        enrollment,
        levels,
        currency,
        liveProfile,
        contractWarnings.get(id) ?? null,
      ),
      gradeCode: effectiveGrade?.code ?? null,
      gradeBand: effectiveGrade && {
        minimumAmount: effectiveGrade.minimumAmount,
        maximumAmount: effectiveGrade.maximumAmount,
        currency: effectiveGrade.currency,
        versionNumber: effectiveGrade.versionNumber,
      },
      salaryStepNumber:
        enrollment.compensationVersion?.salaryStepNumber ?? null,
      paymentMethod: enrollment.paymentMethod,
      costCenter: enrollment.costCenterOverride
        ? enrollment.costCenter
        : assignment.costCenter,
      costCenterOverride: enrollment.costCenterOverride,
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
      profile: {
        id: liveProfile?.id ?? null,
        payrollNumber,
        taxpayerIdentificationNumber: maskAccountNumber(
          taxId?.identification_number,
        ),
        taxResidencyCode: tax?.taxResidencyCode ?? null,
        employmentTaxCategory: tax?.employmentTaxCategory ?? null,
        payrollHold: liveProfile?.payrollHold ?? false,
        payrollHoldReason: liveProfile?.payrollHoldReason ?? null,
      },
      memberships: memberships.map((item) => ({
        id: item.id,
        schemeCode: item.schemeCode,
        schemeName:
          schemes.find((scheme) => scheme.code === item.schemeCode)?.name ??
          null,
        membershipNumber: maskAccountNumber(item.membershipNumber),
        effectiveFrom: item.effectiveFrom,
        effectiveTo: item.effectiveTo,
        verificationReference: item.verifiedAt
          ? item.verificationReference
          : null,
        exceptionReference: item.verifiedAt ? item.exceptionReference : null,
      })),
      salary: {
        compensationVersionId: enrollment.compensationVersionId,
        baseSalary: enrollment.compensationVersion?.baseSalary ?? null,
        breakdown: await this.salaryBreakdown(
          enrollment,
          tax ?? null,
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
      canOverride: Boolean(
        enrollment.status === Status.PENDING_APPROVAL &&
        level &&
        actor.companyMembershipId &&
        actor.companyMembershipId !== enrollment.employee.company_user_id &&
        hasPermission(actor.permissions, 'payroll:workflow-override'),
      ),
      canReject:
        canApprove &&
        actor.companyMembershipId !== enrollment.employee.company_user_id,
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
    automatic = false,
  ) {
    try {
      return await this.dataSource.transaction(async (manager) => {
        if (automatic) {
          const settings = await manager
            .getRepository(PayrollSettings)
            .findOne({
              where: { companyId },
              lock: { mode: 'pessimistic_read' },
            });
          if (
            !settings?.automaticEmployeeEnrollment ||
            settings.automaticEnrollmentPreparerId !== actor.companyMembershipId
          )
            throw new ConflictException(
              'Automatic payroll enrollment is inactive.',
            );
        }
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
        if (
          automatic &&
          (await repository.existsBy({ companyId, employeeId: employee.id }))
        )
          throw new ConflictException(
            'Automatic enrollment only prepares first-time payroll enrollment.',
          );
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
        await this.audit(manager, actor, saved, 'created', null, {
          ...related,
          ...(automatic && { automatic: true }),
        });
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
        !(
          coversDate(
            compensation.effectiveFrom,
            compensation.effectiveTo,
            effectiveFrom,
          ) ||
          (compensation.effectiveFrom > effectiveFrom &&
            compensation.effectiveFrom.slice(0, 7) ===
              effectiveFrom.slice(0, 7))
        )
      )
        throw new BadRequestException(
          'Choose an approved salary effective on the payroll start date or later in the same period.',
        );
      if (compensation.effectiveFrom > effectiveFrom) {
        const approvedOptions = enrollmentSalaryOptions(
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
        if (!approvedOptions.some((option) => option.id === compensation?.id))
          throw new BadRequestException(
            'Choose the first approved salary applicable to the payroll period.',
          );
      }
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
      const options = enrollmentSalaryOptions(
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
      compensation = options[0] ?? null;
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

    const assignment = await resolveEmployeePayrollAssignment(
      manager,
      employee,
      effectiveFrom,
    );
    const resolved = salaryStructureCode
      ? await this.structureResolver.resolve(
          companyId,
          salaryStructureCode,
          effectiveFrom,
          manager,
        )
      : null;
    if (resolved) {
      const employmentTypes = resolved.structure.eligibleEmploymentType
        ? await loadSalaryStructureEmploymentTypes(manager, employee)
        : null;
      const problem = structureEligibilityProblem(
        resolved.structure,
        employmentTypes?.on(effectiveFrom) ?? employee.employment_type,
        assignment.position?.id ?? null,
        employmentTypes?.matches(
          effectiveFrom,
          resolved.structure.eligibleEmploymentType,
        ),
      );
      if (problem) throw new BadRequestException(problem);
    }
    const gradeCode =
      (
        await loadEmployeeGradeContext(
          manager,
          employee,
          await loadGradeCatalog(manager, companyId),
        )
      ).on(effectiveFrom, resolved?.structure.salaryGradeId).grade?.code ??
      null;

    const paymentMethod =
      dto.payment_method ??
      existing?.paymentMethod ??
      (
        await manager
          .getRepository(PayrollSettings)
          .findOne({ where: { companyId }, select: { paymentMethod: true } })
      )?.paymentMethod ??
      PayrollPaymentMethodEnum.BANK_TRANSFER;

    const costCenterOverride =
      dto.cost_center !== undefined
        ? !!dto.cost_center
        : (existing?.costCenterOverride ?? false);
    const costCenter = costCenterOverride
      ? (dto.cost_center ?? existing?.costCenter ?? null)
      : null;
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
      bankAccountId: null,
      costCenterOverride,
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
      payrollGroup:
        dto.payroll_group === undefined
          ? (prior?.payrollGroup ?? employee.employment_type ?? null)
          : dto.payroll_group,
      expenseAllocations: prior?.expenseAllocations ?? [],
      deductions: prior?.deductions ?? [],
    };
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
      staged_deductions: inputs.deductions.map((item) => item.componentCode),
    };
  }

  async applyApprovedInputs(
    manager: EntityManager,
    enrollment: EmployeePayrollEnrollment,
    actor?: AuthenticatedUser,
  ) {
    const { companyId, employeeId } = enrollment;
    const employee = await manager
      .getRepository(Employee)
      .findOneByOrFail({ id: employeeId, company_id: companyId });
    await this.saveProfile(manager, actor, companyId, employee, enrollment);
  }

  /**
   * Publishes the payroll settings for the activated assignment.
   */
  private async saveProfile(
    manager: EntityManager,
    actor: AuthenticatedUser | undefined,
    companyId: number,
    employee: Employee,
    enrollment: EmployeePayrollEnrollment,
  ): Promise<'created' | 'updated'> {
    const repository = manager.getRepository(EmployeePayrollProfile);
    const existing = await repository.findOne({
      where: { companyId, employeeId: employee.id },
      lock: { mode: 'pessimistic_write' },
    });
    const before = existing ? profileAuditValues(existing) : null;
    const calendar = await manager
      .getRepository(PayrollCalendar)
      .findOneByOrFail({ companyId, id: enrollment.calendarId });
    const profile =
      existing ??
      repository.create({
        companyId,
        employeeId: employee.id,
        paymentMethod: enrollment.paymentMethod,
        currency: await this.companyCurrency(companyId, manager),
        payFrequency: calendar.frequency,
        payrollEnabled: false,
        payrollHold: false,
        payrollHoldReason: null,
        effectiveFrom: enrollment.effectiveFrom,
        effectiveTo: null,
        createdByCompanyUserId: actor?.companyMembershipId ?? null,
      });
    profile.updatedByCompanyUserId = actor?.companyMembershipId ?? null;
    profile.payrollEnabled = true;
    profile.paymentMethod = enrollment.paymentMethod;
    profile.payFrequency = calendar.frequency;
    profile.effectiveFrom = enrollment.effectiveFrom;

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

  /* ---------- Internals: approval ---------- */

  private async lockForDecision(
    manager: EntityManager,
    companyId: number,
    actor: AuthenticatedUser,
    id: number,
    decision = EnrollmentApprovalDecisionEnum.APPROVED,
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
    const [
      decisions,
      allowSelfApproval,
      beneficiaryCompanyUserId,
      activeMembers,
    ] = await Promise.all([
      manager.getRepository(EmployeePayrollEnrollmentApproval).find({
        where: { companyId, enrollmentId: enrollment.id },
      }),
      payrollSelfApprovalAllowed(manager, companyId),
      this.beneficiaryCompanyUserId(manager, companyId, enrollment.employeeId),
      loadActiveApprovalMembers(manager, companyId, [level]),
    ]);
    const reason =
      decision === EnrollmentApprovalDecisionEnum.OVERRIDDEN
        ? !actor.companyMembershipId ||
          actor.companyMembershipId === beneficiaryCompanyUserId
          ? 'You cannot override your own payroll enrollment.'
          : null
        : approvalBlockReason({
            enrollment,
            level,
            decisions,
            companyUserId: actor.companyMembershipId ?? null,
            activeApprovers: activeMembers.get(level),
            allowSelfApproval,
            beneficiaryCompanyUserId,
            decision,
          });
    if (reason) throw new ForbiddenException(reason);
    return {
      enrollment,
      level,
      levels,
      decisions,
      allowSelfApproval,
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

  /** Matches the current level or decided a level of this enrollment. */
  private async isApproverOf(
    companyId: number,
    actor: AuthenticatedUser,
    enrollmentId: number,
  ) {
    const manager = this.dataSource.manager;
    const companyUserId = actor.companyMembershipId;
    if (!companyUserId) return false;
    const row = await manager.getRepository(EmployeePayrollEnrollment).findOne({
      where: { companyId, id: enrollmentId },
      relations: { employee: true },
      select: {
        id: true,
        status: true,
        currentLevelOrder: true,
        approvalLevels: true,
        uatOwnApprovalCompanyUserId: true,
        employee: { id: true, company_user_id: true },
      },
    });
    if (!row) return false;
    const beneficiaryCompanyUserId = row.employee.company_user_id;
    if (row.status === Status.PENDING_APPROVAL) {
      const levels =
        row.approvalLevels ?? (await this.loadLevels(manager, companyId));
      const level = levels.find(
        (item) => item.levelOrder === row.currentLevelOrder,
      );
      if (level) {
        const activeMembers = await loadActiveApprovalMembers(
          manager,
          companyId,
          [level],
        );
        if (activeMembers.get(level)?.has(companyUserId)) {
          return (
            beneficiaryCompanyUserId !== companyUserId ||
            allowsOwnEnrollmentApproval(level, companyUserId, {
              enrollment: row,
              beneficiaryCompanyUserId,
              allowSelfApproval: await payrollSelfApprovalAllowed(
                manager,
                companyId,
              ),
            })
          );
        }
      }
    }
    if (beneficiaryCompanyUserId === companyUserId) return false;
    return manager.getRepository(EmployeePayrollEnrollmentApproval).existsBy({
      companyId,
      enrollmentId,
      decidedByCompanyUserId: companyUserId,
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
    profile: { taxResidencyCode: string; employmentTaxCategory: string } | null,
    memberships: Pick<
      EmployeeStatutoryMembership,
      | 'id'
      | 'schemeCode'
      | 'effectiveFrom'
      | 'effectiveTo'
      | 'verifiedAt'
      | 'membershipNumber'
      | 'verificationReference'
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
    const effectiveMemberships = memberships.filter(
      (item) =>
        item.effectiveFrom <= onDate &&
        (!item.effectiveTo || item.effectiveTo >= onDate),
    );
    const membershipCodes = effectiveMemberships.map((item) => item.schemeCode);
    const [branchPayroll, settings, activeEmployees] = await Promise.all([
      employeeBranchPayrollJurisdiction(
        this.dataSource.manager,
        enrollment.employee,
        onDate,
      ),
      this.dataSource.getRepository(PayrollSettings).findOne({
        where: { companyId },
        select: {
          id: true,
          employerSector: true,
          jurisdictionCode: true,
          decimalPrecision: true,
          roundingMode: true,
        },
      }),
      countPayrollEmployerHeadcount(this.dataSource.manager, companyId, onDate),
    ]);
    const companyJurisdiction = settings?.jurisdictionCode ?? 'TZ_MAINLAND';
    const payeJurisdiction = branchPayroll.jurisdiction ?? companyJurisdiction;
    const effectiveSchemes = await this.statutoryService.effectiveSchemeInputs(
      companyId,
      onDate,
      this.dataSource.manager,
      {
        companyJurisdiction,
        branchJurisdiction: payeJurisdiction,
      },
    );
    const schemeInputs = branchPayroll.problem
      ? effectiveSchemes.filter(
          ({ schemeType }) => !usesBranchPayrollJurisdiction(schemeType),
        )
      : effectiveSchemes;
    const loanBeneficiary = membershipCodes.some(
      (code) =>
        code === 'HESLB' ||
        schemes.find((scheme) => scheme.code === code)?.schemeType ===
          StatutorySchemeTypeEnum.STUDENT_LOAN,
    );
    const studentLoanLimits = await loadStudentLoanLimits(
      this.dataSource.manager,
      companyId,
      enrollment.employeeId,
      studentLoanMembershipIds(effectiveMemberships, schemeInputs),
      onDate,
    );
    const payeReliefs = await loadApprovedPayeReliefs(this.dataSource.manager, {
      companyId,
      employeeId: enrollment.employeeId,
      jurisdiction: branchPayroll.problem ? undefined : payeJurisdiction,
      date: onDate,
      currency: compensation.currency,
      residency: profile?.taxResidencyCode,
      employmentCategory: profile?.employmentTaxCategory,
    });
    const breakdown = buildSalaryBreakdown({
      earningRounding: earningsRounding(settings),
      lines: resolved.lines,
      baseSalary: compensation.baseSalary,
      overrides: fitSalaryOverridesToStructure(
        compensation.componentOverrides,
        resolved.components,
      ),
      statutorySchemes: schemeInputs,
      statutoryContext: {
        memberships: membershipCodes,
        pensionMemberships: effectiveMemberships,
        pensionJurisdiction: branchPayroll.problem
          ? undefined
          : payeJurisdiction,
        loanBeneficiary,
        studentLoanLimits,
        taxResidencyCode: profile?.taxResidencyCode ?? null,
        employmentTaxCategory: profile?.employmentTaxCategory ?? null,
        payeJurisdiction,
        payeReliefs,
        employmentType: enrollment.employee?.employment_type ?? null,
        employerHeadcount: activeEmployees,
        employerSector: settings?.employerSector ?? null,
      },
    });
    return {
      basic_salary: compensation.baseSalary,
      as_of: onDate,
      ...breakdown,
      warnings: branchPayroll.problem
        ? [...breakdown.warnings, branchPayroll.problem]
        : breakdown.warnings,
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
    recipients: ReadonlySet<number> | undefined,
  ) {
    try {
      if (!recipients?.size) return;
      const name = await this.employeeName(enrollment.employeeId);
      for (const receiver of recipients) {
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
    exitDate: employee.exit_date,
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

function enrollmentSalaryOptions(
  rows: EmployeeCompensationVersion[],
  date: string,
) {
  const current = rows.filter((item) =>
    coversDate(item.effectiveFrom, item.effectiveTo, date),
  );
  if (current.length) return current;
  const later = rows.filter(
    (item) =>
      item.effectiveFrom > date &&
      item.effectiveFrom.slice(0, 7) === date.slice(0, 7),
  );
  // Salary lists are ordered by effective date descending, then by id descending.
  const firstDate = later.at(-1)?.effectiveFrom;
  return later.filter((item) => item.effectiveFrom === firstDate);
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
    payroll_enabled: profile.payrollEnabled,
  };
}
