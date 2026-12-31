import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, MoreThan, Repository } from 'typeorm';
import {
  employeeBranchPayrollJurisdiction,
  usesBranchPayrollJurisdiction,
} from './payroll-paye-jurisdiction';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import {
  activeRoleAssignmentSql,
  narrowActorToPermissions,
} from '../../../../common/utils/access-grants.util';
import {
  hasPermission,
  permissionNotBlockedSql,
} from '../../../../common/utils/permission.util';
import { CompanyUser } from '../../../companies/entities/company-user.entity';
import { CompaniesService } from '../../../companies/companies.service';
import { authorizeCompanyAction } from '../../../../common/authorization/company-action-authorization';
import { NotificationCategoryEnum } from '../../../notifications/enums/notification-category.enum';
import { NotificationPriorityEnum } from '../../../notifications/enums/notification-priority.enum';
import { NotificationTypeEnum } from '../../../notifications/enums/notification-type.enum';
import { NotificationsService } from '../../../notifications/notifications.service';
import { DefaultAvatarsService } from '../../default-avatars/default-avatars.service';
import { PayrollAdjustmentJobsService } from './payroll-adjustment-jobs.service';
import {
  EmployeeCompensationVersion,
  EmployeeCompensationVersionStatusEnum,
  SalaryComponentOverride,
} from '../../employee-movements/entities/employee-compensation-version.entity';
import {
  employeePayrollNumber,
  resolveEmployeePayrollData,
} from '../../employees/employee-payroll-source';
import { EmployeeBankAccount } from '../../employees/entities/employee-bank-account.entity';
import { Employee } from '../../employees/entities/employee.entity';
import { EmploymentStatusEnum } from '../../employees/enums/employment-status.enum';
import { HrAccessService } from '../../shared/hr-access.service';
import {
  AssignEmployeeSalaryDto,
  PayrollProfileQueryDto,
  SalaryComponentOverrideDto,
  SalaryProposalDto,
  SalaryGradeOptionsDto,
  UpsertEmployeePayrollProfileDto,
} from '../dto/employee-salary.dto';
import { EmployeePayrollProfile } from '../entities/employee-payroll-profile.entity';
import {
  EmployeePayrollEnrollmentStatusEnum,
  PayrollRecordStatusEnum,
  SalaryStructureStatusEnum,
  StatutoryApplicabilityEnum,
  StatutorySchemeTypeEnum,
} from '../payroll.enums';
import { EmployeePayrollEnrollment } from '../entities/employee-payroll-enrollment.entities';
import { PayrollSettings } from '../entities/payroll-settings.entity';
import { PayrollAuditLog } from '../entities/payroll-audit-log.entity';
import { PayrollAuditService } from './payroll-audit.service';
import { PayrollMoney } from './payroll-money.util';
import {
  assertPayrollGradeSalary,
  loadEmployeeGradeContext,
  loadGradeCatalog,
} from './payroll-grade-timeline';
import {
  replacesPlaceholder,
  resolveEmployeePayrollComponents,
} from './employee-payroll-components.service';
import {
  buildSalaryBreakdown,
  fitSalaryOverridesToStructure,
  normalizeSalaryOverrideInputs,
} from './salary-breakdown';
import { loadApprovedPayeReliefs } from './paye-approved-inputs';
import { earningsRounding } from './payroll-period-settings';
import {
  assertStructureEligibility,
  loadSalaryStructureEmploymentTypes,
  ResolvedSalaryStructure,
  SalaryStructureResolver,
} from './salary-structures.service';
import { StatutoryConfigurationService } from './statutory-configuration.service';
import {
  loadStudentLoanLimits,
  studentLoanMembershipIds,
} from './payroll-student-loan-statements';
import { payrollSelfApprovalAllowed } from './payroll-self-approval';
import {
  assertExpectedVersion,
  payrollBusinessDate,
} from './payroll-setup.helpers';
import { countPayrollEmployerHeadcount } from './payroll-employer-headcount';
import {
  assertSalaryChangeWindow,
  lockPayrollLifecycle,
} from './payroll-change-window';

function clean(value: string | undefined | null) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function normalizeStructureCode(code: string) {
  const normalized = code.trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9_.-]*$/.test(normalized)) {
    throw new BadRequestException(
      'Salary structure code may only contain letters, numbers, ".", "_" and "-".',
    );
  }
  return normalized;
}

/** Statuses of a compensation version that payroll still pays from. */
const PAYABLE_COMPENSATION_STATUSES = [
  EmployeeCompensationVersionStatusEnum.ACTIVE,
  EmployeeCompensationVersionStatusEnum.SCHEDULED,
];

@Injectable()
export class EmployeePayrollProfileService {
  constructor(
    private readonly hrAccessService: HrAccessService,
    private readonly auditService: PayrollAuditService,
    @InjectRepository(EmployeePayrollProfile)
    private readonly repository: Repository<EmployeePayrollProfile>,
    @InjectRepository(Employee)
    private readonly employeeRepository: Repository<Employee>,
    @InjectRepository(EmployeeBankAccount)
    private readonly bankRepository: Repository<EmployeeBankAccount>,
  ) {}

  async employeeOptions(actor: AuthenticatedUser, search: string) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employeeIds =
      await this.hrAccessService.getAccessibleEmployeeIds(actor);
    if (employeeIds?.length === 0) return [];
    const query = this.employeeRepository
      .createQueryBuilder('employee')
      .select([
        'employee.id',
        'employee.employee_no',
        'employee.first_name',
        'employee.last_name',
      ])
      .where('employee.company_id = :companyId', { companyId })
      .andWhere(
        `strpos(lower(concat_ws(' ', employee.first_name, employee.last_name, employee.employee_no)), lower(:search)) > 0`,
        {
          search: search.trim().slice(0, 120),
        },
      );
    if (employeeIds)
      query.andWhere('employee.id IN (:...employeeIds)', { employeeIds });
    const rows = await query
      .orderBy('employee.first_name', 'ASC')
      .addOrderBy('employee.id', 'ASC')
      .take(50)
      .getMany();
    return rows.map(({ id, employee_no, first_name, last_name }) => ({
      id,
      employee_no,
      first_name,
      last_name,
    }));
  }

  async bankAccountOptions(actor: AuthenticatedUser, employeeId: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employeeIds =
      await this.hrAccessService.getAccessibleEmployeeIds(actor);
    if (employeeIds !== null && !employeeIds.includes(employeeId))
      throw new NotFoundException('Employee not found.');
    const rows = await this.bankRepository.find({
      where: { employee_id: employeeId, employee: { company_id: companyId } },
      select: ['id', 'bank_name', 'account_name', 'account_number'],
      order: { id: 'ASC' },
    });
    return rows.map((row) => ({
      id: row.id,
      bank_name: row.bank_name,
      account_name: row.account_name,
      account_number: row.toJSON().account_number,
    }));
  }

  async upsert(actor: AuthenticatedUser, dto: UpsertEmployeePayrollProfileDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employee = await this.employeeRepository.findOne({
      where: { id: dto.employee_id, company_id: companyId },
    });
    if (!employee) throw new NotFoundException('Employee not found.');
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);

    const existing = await this.repository.findOne({
      where: { companyId, employeeId: dto.employee_id },
    });
    if (
      dto.expected_version !== undefined &&
      dto.expected_version !== (existing?.version ?? 0)
    )
      throw new ConflictException(
        'The payroll profile changed. Reload before saving.',
      );
    const beforeValues = existing ? { ...existing } : null;
    const profile =
      existing ??
      this.repository.create({
        companyId,
        employeeId: dto.employee_id,
        createdByCompanyUserId: actor.companyMembershipId ?? null,
      });

    profile.paymentMethod = dto.payment_method?.trim() ?? 'BANK_TRANSFER';
    profile.currency = (dto.currency ?? 'TZS').trim().toUpperCase();
    profile.payFrequency =
      dto.pay_frequency?.trim() ?? existing?.payFrequency ?? 'MONTHLY';
    // Enrollment activation owns payroll eligibility. A saved profile alone
    // does not put an employee on payroll.
    profile.payrollEnabled = existing?.payrollEnabled ?? false;
    profile.payrollHold = dto.payroll_hold ?? existing?.payrollHold ?? false;
    profile.payrollHoldReason =
      dto.payroll_hold_reason === undefined
        ? (existing?.payrollHoldReason ?? null)
        : clean(dto.payroll_hold_reason);
    profile.effectiveFrom = dto.effective_from;
    profile.effectiveTo = dto.effective_to ?? null;
    profile.updatedByCompanyUserId = actor.companyMembershipId ?? null;

    const saved = await this.repository.manager.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      const repository = manager.getRepository(EmployeePayrollProfile);
      const current = await repository.findOne({
        where: { companyId, employeeId: employee.id },
        lock: { mode: 'pessimistic_write' },
      });
      if (
        (current?.version ?? 0) !==
        (dto.expected_version ?? existing?.version ?? 0)
      )
        throw new ConflictException(
          'The payroll profile changed. Reload before saving.',
        );
      if (
        (profile.payrollHold !== (current?.payrollHold ?? false) ||
          profile.payrollHoldReason !== (current?.payrollHoldReason ?? null)) &&
        (await manager.getRepository(EmployeePayrollEnrollment).existsBy({
          companyId,
          employeeId: employee.id,
          status: In([
            EmployeePayrollEnrollmentStatusEnum.APPROVED,
            EmployeePayrollEnrollmentStatusEnum.SCHEDULED,
            EmployeePayrollEnrollmentStatusEnum.ACTIVE,
          ]),
        }))
      )
        throw new ConflictException(
          'Use Payroll Activation to change the hold on an approved enrollment.',
        );
      const next = await repository.save(profile);
      await this.auditService.log(
        {
          actor,
          action: existing
            ? 'payroll.profile.updated'
            : 'payroll.profile.created',
          entityType: 'EMPLOYEE_PAYROLL_PROFILE',
          entityId: next.id,
          summary: { employee_id: next.employeeId },
          beforeValues,
          afterValues: { ...next },
        },
        manager,
      );
      return next;
    });
    return { ...saved, payrollNumber: employeePayrollNumber(employee) };
  }

  async list(actor: AuthenticatedUser, query: PayrollProfileQueryDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employeeIds =
      await this.hrAccessService.getAccessibleEmployeeIds(actor);
    if (employeeIds?.length === 0) return [];
    const qb = this.repository
      .createQueryBuilder('profile')
      .where('profile.companyId = :companyId', { companyId })
      .orderBy('profile.id', 'DESC');
    if (employeeIds)
      qb.andWhere('profile.employeeId IN (:...employeeIds)', { employeeIds });
    if (query.employee_id) {
      qb.andWhere('profile.employeeId = :employeeId', {
        employeeId: query.employee_id,
      });
    }
    const profiles = await qb.getMany();
    if (!profiles.length) return [];
    const employees = await this.employeeRepository.find({
      where: {
        id: In(profiles.map((item) => item.employeeId)),
        company_id: companyId,
      },
      select: ['id', 'employee_no', 'payroll_external_number'],
    });
    const numbers = new Map(
      employees.map((item) => [item.id, employeePayrollNumber(item)]),
    );
    return profiles.map((profile) => ({
      ...profile,
      payrollNumber: numbers.get(profile.employeeId) ?? null,
    }));
  }
}

@Injectable()
export class EmployeeSalaryService {
  private readonly logger = new Logger(EmployeeSalaryService.name);

  constructor(
    private readonly hrAccessService: HrAccessService,
    private readonly auditService: PayrollAuditService,
    private readonly structureResolver: SalaryStructureResolver,
    private readonly statutoryService: StatutoryConfigurationService,
    @InjectRepository(Employee)
    private readonly employeeRepository: Repository<Employee>,
    @InjectRepository(EmployeePayrollProfile)
    private readonly profileRepository: Repository<EmployeePayrollProfile>,
    @InjectRepository(EmployeeCompensationVersion)
    private readonly compensationRepository: Repository<EmployeeCompensationVersion>,
    @InjectRepository(CompanyUser)
    private readonly companyUserRepository: Repository<CompanyUser>,
    private readonly companies: CompaniesService,
    private readonly notificationsService: NotificationsService,
    private readonly defaultAvatarsService: DefaultAvatarsService,
    @Optional() private readonly adjustmentJobs?: PayrollAdjustmentJobsService,
  ) {}

  async listEligibleApprovers(actor: AuthenticatedUser) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const members = await this.companyUserRepository
      .createQueryBuilder('companyUser')
      .leftJoinAndSelect('companyUser.user', 'user')
      .leftJoinAndSelect('companyUser.employee', 'employee')
      .leftJoin('companyUser.permission_assignments', 'directAssignment')
      .leftJoin('directAssignment.permission', 'directPermission')
      .leftJoin(
        'companyUser.role_assignments',
        'roleAssignment',
        activeRoleAssignmentSql('roleAssignment'),
      )
      .leftJoin('roleAssignment.role', 'role')
      .leftJoin('role.permissions', 'rolePermission')
      .where('companyUser.company_id = :companyId', { companyId })
      .andWhere('companyUser.status = :status', { status: 'active' })
      .andWhere(permissionNotBlockedSql('companyUser.id', ':permission'))
      .andWhere(
        '(directPermission.name = :permission OR rolePermission.name = :permission)',
        { permission: 'payroll:salary-approve' },
      )
      .distinctOn(['companyUser.id'])
      .orderBy('companyUser.id', 'ASC')
      .addOrderBy('user.first_name', 'ASC')
      .addOrderBy('user.last_name', 'ASC')
      .getMany();

    return Promise.all(
      members.map((member) => this.resolvedApproverIdentity(companyId, member)),
    );
  }

  async listApproverCandidates(actor: AuthenticatedUser) {
    const { companyId } = authorizeCompanyAction(
      actor,
      'payroll.salary-approver.manage',
    );
    const members = await this.companyUserRepository
      .createQueryBuilder('companyUser')
      .leftJoinAndSelect('companyUser.user', 'user')
      .leftJoinAndSelect('companyUser.employee', 'employee')
      .where('companyUser.company_id = :companyId', { companyId })
      .andWhere('companyUser.status = :membershipStatus', {
        membershipStatus: 'active',
      })
      .andWhere('user.status = :userStatus', { userStatus: 'active' })
      .andWhere('companyUser.user_id <> :actorId', { actorId: actor.id })
      .andWhere(
        '(employee.id IS NULL OR employee.employment_status = :employmentStatus)',
        { employmentStatus: EmploymentStatusEnum.ACTIVE },
      )
      .orderBy('user.first_name', 'ASC')
      .addOrderBy('user.last_name', 'ASC')
      .getMany();
    return Promise.all(
      members.map((member) => this.resolvedApproverIdentity(companyId, member)),
    );
  }

  async assignEligibleApprovers(
    actor: AuthenticatedUser,
    companyUserIds: number[],
  ) {
    const { companyId } = authorizeCompanyAction(
      actor,
      'payroll.salary-approver.manage',
    );
    const uniqueIds = Array.from(new Set(companyUserIds));
    await this.companies.changeSalaryApproverGrants(actor, uniqueIds, true);
    const members = await this.companyUserRepository.find({
      where: { id: In(uniqueIds), company_id: companyId, status: 'active' },
      relations: { user: true },
    });
    return Promise.all(
      members.map((member) => this.resolvedApproverIdentity(companyId, member)),
    );
  }

  async removeEligibleApprover(
    actor: AuthenticatedUser,
    companyUserId: number,
  ) {
    const { companyId } = authorizeCompanyAction(
      actor,
      'payroll.salary-approver.manage',
    );

    const inheritedPermission = await this.companyUserRepository
      .createQueryBuilder('companyUser')
      .leftJoin(
        'companyUser.role_assignments',
        'roleAssignment',
        activeRoleAssignmentSql('roleAssignment'),
      )
      .leftJoin('roleAssignment.role', 'role')
      .leftJoin('role.permissions', 'rolePermission')
      .where('companyUser.id = :companyUserId', { companyUserId })
      .andWhere('companyUser.company_id = :companyId', { companyId })
      .andWhere('rolePermission.name = :permission', {
        permission: 'payroll:salary-approve',
      })
      .getExists();
    if (inheritedPermission) {
      throw new BadRequestException(
        'This user inherits salary approval from a role. Update the role to remove it.',
      );
    }

    await this.companies.changeSalaryApproverGrants(
      actor,
      [companyUserId],
      false,
    );

    return { message: 'Salary approver removed successfully.' };
  }

  async listSalaryApprovals(actor: AuthenticatedUser) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employeeIds =
      await this.hrAccessService.getAccessibleEmployeeIds(actor);
    const rows = await this.compensationRepository.find({
      where: {
        companyId,
        ...(employeeIds === null ? {} : { employeeId: In(employeeIds) }),
        status: In([
          EmployeeCompensationVersionStatusEnum.PENDING_APPROVAL,
          EmployeeCompensationVersionStatusEnum.ACTIVE,
        ]),
      },
      relations: { employee: true },
      order: { createdAt: 'DESC', id: 'DESC' },
    });
    const people = await this.approvalPeople(rows);
    return rows.map((row) => ({
      ...row,
      employee: {
        id: row.employee.id,
        employee_no: row.employee.employee_no,
        name: [row.employee.first_name, row.employee.last_name]
          .filter(Boolean)
          .join(' '),
      },
      approval: this.approvalDetails(row, people),
    }));
  }

  async getEmployeeSalary(
    actor: AuthenticatedUser,
    employeeId: number,
    asOf?: string,
    historyPage?: number,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employee = await this.findEmployee(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);
    const onDate = asOf ?? payrollBusinessDate();
    const scope = { companyId, employeeId };
    const order = { effectiveFrom: 'DESC', id: 'DESC' } as const;
    const pageSize = 20;
    const [current, pending, scheduled, [history, total]] = await Promise.all([
      this.getEffectiveSalary(companyId, employeeId, onDate),
      this.compensationRepository.findOne({
        where: {
          ...scope,
          status: EmployeeCompensationVersionStatusEnum.PENDING_APPROVAL,
        },
        order,
      }),
      this.compensationRepository.find({
        where: {
          ...scope,
          status: In(PAYABLE_COMPENSATION_STATUSES),
          effectiveFrom: MoreThan(onDate),
        },
        order: { effectiveFrom: 'ASC', id: 'ASC' },
      }),
      this.compensationRepository.findAndCount({
        where: scope,
        order,
        ...(historyPage
          ? { take: pageSize, skip: (historyPage - 1) * pageSize }
          : {}),
      }),
    ]);

    const warnings: string[] = [];
    let resolved: ResolvedSalaryStructure | null = null;
    if (!current) {
      warnings.push('NO_COMPENSATION');
    } else if (!current.salaryStructureCode) {
      warnings.push('NO_SALARY_STRUCTURE');
    } else {
      resolved = await this.structureResolver.resolve(
        companyId,
        current.salaryStructureCode,
        current.effectiveFrom > onDate ? current.effectiveFrom : onDate,
      );
      if (!resolved) warnings.push('SALARY_STRUCTURE_NOT_EFFECTIVE');
      else if (resolved.structure.currency !== current.currency) {
        warnings.push('CURRENCY_MISMATCH');
      }
    }

    const [people, events] = await Promise.all([
      this.approvalPeople([
        ...history,
        ...scheduled,
        ...(current ? [current] : []),
        ...(pending ? [pending] : []),
      ]),
      history.length
        ? this.compensationRepository.manager
            .getRepository(PayrollAuditLog)
            .find({
              where: {
                companyId,
                entityType: 'EMPLOYEE_COMPENSATION_VERSION',
                entityId: In(history.map((item) => String(item.id))),
              },
              order: { createdAt: 'ASC', id: 'ASC' },
            })
        : Promise.resolve<PayrollAuditLog[]>([]),
    ]);
    const withApproval = (item: EmployeeCompensationVersion) => ({
      ...item,
      approval: this.approvalDetails(item, people),
    });
    const manager = this.compensationRepository.manager;
    const grade = resolved
      ? (
          await loadEmployeeGradeContext(
            manager,
            employee,
            await loadGradeCatalog(manager, companyId),
          )
        ).on(
          current && current.effectiveFrom > onDate
            ? current.effectiveFrom
            : onDate,
          resolved.structure.salaryGradeId,
        ).grade
      : null;
    return {
      employee: {
        id: employee.id,
        employee_no: employee.employee_no,
        name: [employee.first_name, employee.last_name]
          .filter(Boolean)
          .join(' '),
        employment_status: employee.employment_status,
        hire_date: employee.hire_date,
      },
      as_of: onDate,
      compensation: current ? withApproval(current) : null,
      pending_compensation: pending ? withApproval(pending) : null,
      scheduled_compensation: scheduled.map(withApproval),
      salary_structure: resolved
        ? {
            id: resolved.structure.id,
            code: resolved.structure.code,
            name: resolved.structure.name,
            version_number: resolved.structure.versionNumber,
            status: resolved.structure.status,
            currency: resolved.structure.currency,
            effective_from: resolved.structure.effectiveFrom,
            effective_to: resolved.structure.effectiveTo,
            grade: grade
              ? {
                  code: grade.code,
                  name: grade.name,
                  minimum: grade.minimumAmount,
                  midpoint: grade.midpointAmount,
                  maximum: grade.maximumAmount,
                }
              : null,
          }
        : null,
      breakdown: current
        ? await this.buildBreakdown(current, resolved, onDate)
        : null,
      warnings,
      history: history.map((item) => ({
        ...withApproval(item),
        events: events
          .filter((event) => event.entityId === String(item.id))
          .map((event) => ({
            action: event.action.split('.').at(-1),
            at: event.createdAt,
            reason:
              typeof event.summary?.reason === 'string'
                ? event.summary.reason
                : null,
          })),
      })),
      history_total: total,
      history_page_size: historyPage ? pageSize : total,
    };
  }

  async assignInitialSalary(
    actor: AuthenticatedUser,
    employeeId: number,
    dto: AssignEmployeeSalaryDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employee = await this.findEmployee(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);
    if (PayrollMoney.toCents(dto.base_salary) <= 0n) {
      throw new BadRequestException('Base salary must be greater than zero.');
    }
    const code = normalizeStructureCode(dto.salary_structure_code);
    const approver = dto.assigned_approver_company_user_id
      ? await this.findEligibleApprover(
          companyId,
          dto.assigned_approver_company_user_id,
        )
      : null;
    if (!approver) {
      if (!hasPermission(actor.permissions, 'payroll:workflow-manage'))
        throw new BadRequestException(
          'Choose an approver for the starting salary.',
        );
      this.assertOtherEmployeeSalary(actor, employee);
      await this.hrAccessService.assertCanAccessEmployee(
        narrowActorToPermissions(actor, ['payroll:workflow-manage']),
        employee,
      );
    } else if (approver.id === actor.companyMembershipId) {
      const selfApproval = await payrollSelfApprovalAllowed(
        this.compensationRepository.manager,
        companyId,
      );
      if (!selfApproval || actor.employeeId === employee.id)
        throw new BadRequestException(
          'Starting salary must be assigned to a different approver.',
        );
    }

    const saved = await this.compensationRepository.manager.transaction(
      async (manager) => {
        if (!approver) await lockPayrollLifecycle(manager, companyId);
        await manager.getRepository(Employee).findOneOrFail({
          where: { id: employeeId, company_id: companyId },
          lock: { mode: 'pessimistic_write' },
        });
        const repository = manager.getRepository(EmployeeCompensationVersion);
        const existing = await repository
          .createQueryBuilder('compensation')
          .setLock('pessimistic_write')
          .where('compensation.companyId = :companyId', { companyId })
          .andWhere('compensation.employeeId = :employeeId', {
            employeeId: employee.id,
          })
          .andWhere('compensation.status IN (:...statuses)', {
            statuses: [
              ...PAYABLE_COMPENSATION_STATUSES,
              EmployeeCompensationVersionStatusEnum.PENDING_APPROVAL,
            ],
          })
          .getOne();
        if (existing) {
          throw new ConflictException(
            'Employee already has an active compensation. Use a salary revision movement to change salary or structure.',
          );
        }
        const resolved = await this.structureResolver.resolve(
          companyId,
          code,
          dto.effective_from,
          manager,
        );
        if (
          !resolved ||
          resolved.structure.status !== SalaryStructureStatusEnum.ACTIVE
        ) {
          throw new BadRequestException(
            `No active version of salary structure ${code} is effective on ${dto.effective_from}.`,
          );
        }
        await assertStructureEligibility(
          manager,
          resolved.structure,
          employee,
          dto.effective_from,
        );
        const { minimumBasic, maximumBasic } = resolved.structure;
        if (
          (minimumBasic &&
            PayrollMoney.toCents(dto.base_salary) <
              PayrollMoney.toCents(minimumBasic)) ||
          (maximumBasic &&
            PayrollMoney.toCents(dto.base_salary) >
              PayrollMoney.toCents(maximumBasic))
        ) {
          throw new BadRequestException(
            `Base salary must be within ${code}'s range (${minimumBasic ?? '0'} – ${maximumBasic ?? 'no maximum'}).`,
          );
        }
        const currency = (dto.currency ?? resolved.structure.currency)
          .trim()
          .toUpperCase();
        if (currency !== resolved.structure.currency) {
          throw new BadRequestException(
            `Salary currency ${currency} does not match structure currency ${resolved.structure.currency}.`,
          );
        }
        const grade = await assertPayrollGradeSalary(
          manager,
          employee,
          dto.effective_from,
          resolved.structure.salaryGradeId,
          {
            amount: dto.base_salary,
            currency,
            step: dto.salary_step_number,
          },
        );
        const version = await repository.save(
          repository.create({
            companyId,
            employeeId: employee.id,
            movementId: null,
            baseSalary: PayrollMoney.add(dto.base_salary),
            currency,
            salaryStructureCode: code,
            salaryStepNumber: dto.salary_step_number ?? null,
            salaryStepGradeId: dto.salary_step_number ? grade!.id : null,
            salaryStepSince: dto.salary_step_number ? dto.effective_from : null,
            componentOverrides: normalizeSalaryOverrides(
              dto.component_overrides,
              resolved,
            ),
            payFrequency: 'MONTHLY',
            effectiveFrom: dto.effective_from,
            effectiveTo: null,
            status: EmployeeCompensationVersionStatusEnum.PENDING_APPROVAL,
            revisionReference: clean(dto.revision_reference),
            justification:
              clean(dto.justification) ?? 'Initial salary structure assignment',
            approvedByCompanyUserId: null,
            assignedApproverCompanyUserId: approver?.id ?? null,
            createdByCompanyUserId: actor.companyMembershipId ?? null,
            payrollSyncStatus: 'PENDING_APPROVAL',
          }),
        );
        await this.auditService.log(
          {
            actor,
            action: 'payroll.employee_salary.assigned',
            entityType: 'EMPLOYEE_COMPENSATION_VERSION',
            entityId: version.id,
            summary: { employee_id: employeeId, status: version.status },
          },
          manager,
        );
        return approver
          ? version
          : this.finalizeInitialSalary(manager, actor, version, 'direct');
      },
    );
    if (approver)
      void this.notificationsService
        .createAndPush({
          company_id: companyId,
          sender_company_user_id: actor.companyMembershipId ?? null,
          receiver_company_user_id: approver.id,
          type: NotificationTypeEnum.GENERAL,
          category: NotificationCategoryEnum.HR,
          priority: NotificationPriorityEnum.HIGH,
          title: 'Starting salary approval required',
          message: `${[employee.first_name, employee.last_name].filter(Boolean).join(' ')}'s starting salary is ready for your approval.`,
          related_module: 'payroll',
          entity_type: 'EMPLOYEE_COMPENSATION_VERSION',
          entity_id: saved.id,
          action_url: '/dashboard/employees/salary-approvals',
          dedupe_key: `salary:approval-required:${saved.id}:${approver.id}`,
          metadata: { employee_id: employee.id },
        })
        .catch((error: unknown) =>
          this.logger.warn(
            `Salary approval notification failed for compensation ${saved.id}: ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
    return { compensation: saved, status: saved.status };
  }

  async gradeOptions(
    actor: AuthenticatedUser,
    employeeId: number,
    dto: SalaryGradeOptionsDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employee = await this.findEmployee(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);
    const structure = await this.structureResolver.resolve(
      companyId,
      normalizeStructureCode(dto.salary_structure_code),
      dto.effective_from,
    );
    if (!structure) return { grade: null, conflict: false };
    const manager = this.compensationRepository.manager;
    const context = await loadEmployeeGradeContext(
      manager,
      employee,
      await loadGradeCatalog(manager, companyId),
    );
    const { grade, conflict } = context.on(
      dto.effective_from,
      structure.structure.salaryGradeId,
      null,
      {
        positionId: dto.position_id,
        employmentGradeId: dto.employment_grade_id,
      },
    );
    return {
      grade: grade && {
        id: grade.id,
        code: grade.code,
        name: grade.name,
        versionNumber: grade.versionNumber,
        currency: grade.currency,
        steps:
          grade.status === PayrollRecordStatusEnum.ACTIVE ? grade.steps : [],
      },
      conflict,
    };
  }

  async previewProposal(
    actor: AuthenticatedUser,
    employeeId: number,
    dto: SalaryProposalDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employee = await this.findEmployee(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);
    const resolved = await this.structureResolver.resolve(
      companyId,
      normalizeStructureCode(dto.salary_structure_code),
      dto.effective_from,
    );
    if (!resolved)
      throw new BadRequestException(
        'Choose an approved salary structure effective on this date.',
      );
    await assertStructureEligibility(
      this.compensationRepository.manager,
      resolved.structure,
      employee,
      dto.effective_from,
    );
    const { currency, minimumBasic, maximumBasic } = resolved.structure;
    const basic = PayrollMoney.toCents(dto.base_salary);
    if (
      basic <= 0n ||
      (minimumBasic && basic < PayrollMoney.toCents(minimumBasic)) ||
      (maximumBasic && basic > PayrollMoney.toCents(maximumBasic))
    )
      throw new BadRequestException(
        'Enter a positive basic salary within the structure range.',
      );
    const grade = await assertPayrollGradeSalary(
      this.compensationRepository.manager,
      employee,
      dto.effective_from,
      resolved.structure.salaryGradeId,
      { amount: dto.base_salary, currency, step: dto.salary_step_number },
      {
        positionId: dto.position_id,
        employmentGradeId: dto.employment_grade_id,
      },
    );
    const proposal = this.compensationRepository.create({
      companyId,
      employeeId,
      currency,
      baseSalary: dto.base_salary,
      componentOverrides:
        dto.component_overrides === undefined
          ? fitSalaryOverridesToStructure(
              (
                await this.getEffectiveSalary(
                  companyId,
                  employeeId,
                  dto.effective_from,
                )
              )?.componentOverrides ?? null,
              resolved.components,
            )
          : normalizeSalaryOverrides(dto.component_overrides, resolved),
    });
    return {
      currency,
      grade: grade && {
        code: grade.code,
        version: grade.versionNumber,
        steps: grade.steps,
      },
      breakdown: {
        basic_salary: PayrollMoney.add(dto.base_salary),
        as_of: dto.effective_from,
        ...(await this.buildBreakdown(proposal, resolved, dto.effective_from)),
      },
    };
  }

  private getEffectiveSalary(
    companyId: number,
    employeeId: number,
    onDate: string,
  ) {
    return this.compensationRepository
      .createQueryBuilder('salary')
      .where({ companyId, employeeId })
      .andWhere('salary.status IN (:...statuses)', {
        statuses: [
          ...PAYABLE_COMPENSATION_STATUSES,
          EmployeeCompensationVersionStatusEnum.SUPERSEDED,
        ],
      })
      .andWhere(
        'salary.effectiveFrom <= :onDate AND (salary.effectiveTo IS NULL OR salary.effectiveTo >= :onDate)',
        { onDate },
      )
      .orderBy('salary.effectiveFrom', 'DESC')
      .addOrderBy('salary.id', 'DESC')
      .getOne();
  }

  async approveInitialSalary(
    actor: AuthenticatedUser,
    employeeId: number,
    override?: {
      compensationId: number;
      version: number;
      reason: string;
    },
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employee = await this.findEmployee(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);
    const reason = override?.reason.trim();
    if (override) {
      if (!hasPermission(actor.permissions, 'payroll:workflow-override'))
        throw new ForbiddenException(
          'Payroll workflow override permission is required.',
        );
      if (!reason || reason.length > 2000)
        throw new BadRequestException(
          'Enter a reason for the override (up to 2000 characters).',
        );
      this.assertOtherEmployeeSalary(actor, employee);
    }
    const saved = await this.compensationRepository.manager.transaction(
      async (manager) => {
        await lockPayrollLifecycle(manager, companyId);
        const repository = manager.getRepository(EmployeeCompensationVersion);
        const pending = await repository
          .createQueryBuilder('compensation')
          .setLock('pessimistic_write')
          .where('compensation.companyId = :companyId', { companyId })
          .andWhere('compensation.employeeId = :employeeId', { employeeId })
          .andWhere('compensation.status = :status', {
            status: EmployeeCompensationVersionStatusEnum.PENDING_APPROVAL,
          })
          .getOne();
        if (!pending)
          throw new NotFoundException('Pending starting salary not found.');
        if (override) {
          if (pending.id !== override.compensationId)
            throw new ConflictException(
              'The starting salary changed. Reload before continuing.',
            );
          assertExpectedVersion(
            pending,
            override.version,
            'The starting salary',
          );
        } else {
          await this.assertInitialApprover(manager, actor, pending, 'approve');
        }
        return this.finalizeInitialSalary(
          manager,
          actor,
          pending,
          override ? 'override' : 'approval',
          reason,
        );
      },
    );
    if (saved.createdByCompanyUserId) {
      void this.notificationsService
        .createAndPush({
          company_id: companyId,
          sender_company_user_id: actor.companyMembershipId ?? null,
          receiver_company_user_id: saved.createdByCompanyUserId,
          type: NotificationTypeEnum.GENERAL,
          category: NotificationCategoryEnum.HR,
          priority: NotificationPriorityEnum.MEDIUM,
          title: 'Starting salary approved',
          message:
            'The assigned starting salary has been approved and is ready for payroll.',
          related_module: 'payroll',
          entity_type: 'EMPLOYEE_COMPENSATION_VERSION',
          entity_id: saved.id,
          action_url: '/dashboard/employees/salary-approvals',
          dedupe_key: `salary:approved:${saved.id}:${saved.createdByCompanyUserId}`,
          metadata: { employee_id: employeeId },
        })
        .catch((error: unknown) =>
          this.logger.warn(
            `Salary approval confirmation failed for compensation ${saved.id}: ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
    }
    return saved;
  }

  private assertOtherEmployeeSalary(
    actor: AuthenticatedUser,
    employee: Employee,
  ) {
    const memberId = this.hrAccessService.ensureActorMembershipId(actor);
    if (
      actor.employeeId === employee.id ||
      employee.company_user_id === memberId
    )
      throw new ForbiddenException(
        'You cannot approve your own starting salary through HR payroll management.',
      );
  }

  private async finalizeInitialSalary(
    manager: EntityManager,
    actor: AuthenticatedUser,
    pending: EmployeeCompensationVersion,
    mode: 'direct' | 'approval' | 'override',
    reason?: string,
  ) {
    const before = { status: pending.status, version: pending.version };
    await assertSalaryChangeWindow(
      manager,
      pending.companyId,
      pending.employeeId,
      pending.effectiveFrom,
    );
    if (pending.salaryStructureCode) {
      const resolved = await this.structureResolver.resolve(
        pending.companyId,
        pending.salaryStructureCode,
        pending.effectiveFrom,
        manager,
      );
      if (
        !resolved ||
        resolved.structure.status !== SalaryStructureStatusEnum.ACTIVE
      )
        throw new ConflictException(
          'The starting salary structure must be active and effective before approval.',
        );
      const employee = await manager.getRepository(Employee).findOneByOrFail({
        id: pending.employeeId,
        company_id: pending.companyId,
      });
      await assertStructureEligibility(
        manager,
        resolved.structure,
        employee,
        pending.effectiveFrom,
      );
      const grade = await assertPayrollGradeSalary(
        manager,
        employee,
        pending.effectiveFrom,
        resolved.structure.salaryGradeId,
        {
          amount: pending.baseSalary,
          currency: pending.currency,
          step: pending.salaryStepNumber,
        },
      );
      if (pending.salaryStepNumber && grade?.id !== pending.salaryStepGradeId)
        throw new ConflictException(
          'The payroll grade changed. Submit the starting salary again.',
        );
    }
    pending.salarySnapshot = await this.snapshot(manager, pending);
    if (!pending.salarySnapshot)
      throw new ConflictException(
        'The starting salary structure must be effective before approval.',
      );

    pending.status =
      pending.effectiveFrom > payrollBusinessDate()
        ? EmployeeCompensationVersionStatusEnum.SCHEDULED
        : EmployeeCompensationVersionStatusEnum.ACTIVE;
    pending.approvedByCompanyUserId = actor.companyMembershipId ?? null;
    pending.payrollSyncStatus = 'READY';
    pending.uatOwnSalaryApprovalException = false;
    const version = await manager
      .getRepository(EmployeeCompensationVersion)
      .save(pending);
    await this.adjustmentJobs?.enqueueApprovedCompensation(manager, version);
    await this.auditService.log(
      {
        actor,
        entityType: 'EMPLOYEE_COMPENSATION_VERSION',
        entityId: version.id,
        action: `payroll.employee_salary.${mode === 'override' ? 'approval_overridden' : 'approved'}`,
        beforeValues: before,
        summary: {
          employee_id: version.employeeId,
          status: version.status,
          mode,
          assigned_approver_company_user_id:
            version.assignedApproverCompanyUserId,
          ...(reason && { reason }),
          ...(actor.employeeId === pending.employeeId && {
            uat_own_salary_approval_exception_used: true,
          }),
        },
      },
      manager,
    );
    return version;
  }

  async rejectInitialSalary(
    actor: AuthenticatedUser,
    employeeId: number,
    reason: string,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    await this.hrAccessService.assertCanAccessEmployee(
      actor,
      await this.findEmployee(companyId, employeeId),
    );
    const explanation = clean(reason);
    if (!explanation)
      throw new BadRequestException(
        'Enter a reason for rejecting the starting salary.',
      );
    return this.compensationRepository.manager.transaction(async (manager) => {
      const repository = manager.getRepository(EmployeeCompensationVersion);
      const pending = await repository.findOne({
        where: {
          companyId,
          employeeId,
          status: EmployeeCompensationVersionStatusEnum.PENDING_APPROVAL,
        },
        lock: { mode: 'pessimistic_write' },
      });
      if (!pending)
        throw new NotFoundException('Pending starting salary not found.');
      await this.assertInitialApprover(manager, actor, pending, 'reject');
      pending.status = EmployeeCompensationVersionStatusEnum.REJECTED;
      pending.payrollSyncStatus = 'REJECTED';
      pending.uatOwnSalaryApprovalException = false;
      await repository.save(pending);
      await this.auditService.log(
        {
          actor,
          entityType: 'EMPLOYEE_COMPENSATION_VERSION',
          entityId: pending.id,
          action: 'payroll.employee_salary.rejected',
          summary: {
            employee_id: employeeId,
            reason: explanation,
            status: pending.status,
          },
        },
        manager,
      );
      return { id: pending.id, status: pending.status };
    });
  }

  private async assertInitialApprover(
    manager: EntityManager,
    actor: AuthenticatedUser,
    pending: EmployeeCompensationVersion,
    decision: 'approve' | 'reject',
  ) {
    const memberId = actor.companyMembershipId;
    const ownSalary = actor.employeeId === pending.employeeId;
    const allowsOwnApproval =
      decision === 'approve' &&
      process.env.APP_ENV === 'uat' &&
      pending.uatOwnSalaryApprovalException &&
      pending.assignedApproverCompanyUserId === memberId;
    if (
      !memberId ||
      (ownSalary && !allowsOwnApproval) ||
      ((ownSalary || pending.createdByCompanyUserId === memberId) &&
        !(await payrollSelfApprovalAllowed(manager, pending.companyId)))
    )
      throw new ForbiddenException(
        'Starting salary requires a different approver.',
      );
    if (
      pending.assignedApproverCompanyUserId &&
      pending.assignedApproverCompanyUserId !== memberId
    )
      throw new ForbiddenException(
        'This starting salary is assigned to another approver.',
      );
  }

  private async findEligibleApprover(companyId: number, companyUserId: number) {
    const members = await this.companyUserRepository
      .createQueryBuilder('companyUser')
      .leftJoinAndSelect('companyUser.user', 'user')
      .leftJoin('companyUser.permission_assignments', 'directAssignment')
      .leftJoin('directAssignment.permission', 'directPermission')
      .leftJoin(
        'companyUser.role_assignments',
        'roleAssignment',
        activeRoleAssignmentSql('roleAssignment'),
      )
      .leftJoin('roleAssignment.role', 'role')
      .leftJoin('role.permissions', 'rolePermission')
      .where('companyUser.id = :companyUserId', { companyUserId })
      .andWhere('companyUser.company_id = :companyId', { companyId })
      .andWhere('companyUser.status = :status', { status: 'active' })
      .andWhere(permissionNotBlockedSql('companyUser.id', ':permission'))
      .andWhere(
        '(directPermission.name = :permission OR rolePermission.name = :permission)',
        { permission: 'payroll:salary-approve' },
      )
      .distinct(true)
      .getOne();
    if (!members) {
      throw new BadRequestException(
        'Select an active user with permission to approve starting salaries.',
      );
    }
    return members;
  }

  private async approvalPeople(rows: EmployeeCompensationVersion[]) {
    const ids = Array.from(
      new Set(
        rows
          .flatMap((row) => [
            row.createdByCompanyUserId,
            row.assignedApproverCompanyUserId,
            row.approvedByCompanyUserId,
          ])
          .filter((id): id is number => typeof id === 'number' && id > 0),
      ),
    );
    if (!ids.length)
      return new Map<
        number,
        ReturnType<EmployeeSalaryService['approverIdentity']>
      >();
    const members = await this.companyUserRepository.find({
      where: { id: In(ids), company_id: rows[0].companyId },
      relations: { user: true },
    });
    return new Map(
      members.map((member) => [member.id, this.approverIdentity(member)]),
    );
  }

  private approvalDetails(
    row: EmployeeCompensationVersion,
    people: Map<number, ReturnType<EmployeeSalaryService['approverIdentity']>>,
  ) {
    return {
      submitted_by: row.createdByCompanyUserId
        ? (people.get(row.createdByCompanyUserId) ?? null)
        : null,
      assigned_to: row.assignedApproverCompanyUserId
        ? (people.get(row.assignedApproverCompanyUserId) ?? null)
        : null,
      approved_by: row.approvedByCompanyUserId
        ? (people.get(row.approvedByCompanyUserId) ?? null)
        : null,
    };
  }

  private approverIdentity(member: CompanyUser) {
    return {
      company_user_id: member.id,
      name: [member.user?.first_name, member.user?.last_name]
        .filter(Boolean)
        .join(' '),
      email: member.user?.email ?? null,
      profile_photo_url:
        member.employee?.profile_photo_url ?? member.profile_photo_url ?? null,
      profile_image_source:
        member.employee?.profile_image_source ??
        member.profile_image_source ??
        null,
    };
  }

  private async resolvedApproverIdentity(
    companyId: number,
    member: CompanyUser,
  ) {
    const identity = this.approverIdentity(member);
    if (!member.employee) return identity;

    const avatar =
      await this.defaultAvatarsService.resolveEmployeeProfileAvatar(
        companyId,
        member.employee,
      );
    return {
      ...identity,
      profile_photo_url:
        avatar.profile_photo_url || member.profile_photo_url || null,
      profile_image_source: avatar.profile_photo_source,
      selected_default_avatar: avatar.selected_default_avatar,
    };
  }
  async snapshot(manager: EntityManager, version: EmployeeCompensationVersion) {
    if (!version.salaryStructureCode) return null;
    const resolved = await this.structureResolver.resolve(
      version.companyId,
      version.salaryStructureCode,
      version.effectiveFrom,
      manager,
    );
    if (!resolved) return null;
    const breakdown = await this.buildBreakdown(
      version,
      resolved,
      version.effectiveFrom,
      manager,
    );
    return breakdown
      ? {
          structure: {
            id: resolved.structure.id,
            code: resolved.structure.code,
            name: resolved.structure.name,
            version: resolved.structure.versionNumber,
          },
          breakdown,
        }
      : null;
  }

  private async buildBreakdown(
    compensation: EmployeeCompensationVersion,
    resolved: ResolvedSalaryStructure | null,
    onDate: string,
    manager: EntityManager = this.compensationRepository.manager,
  ) {
    if (!resolved) return null;
    const { companyId, employeeId } = compensation;
    const [employee, settings, employerHeadcount, individual] =
      await Promise.all([
        manager
          .getRepository(Employee)
          .findOneByOrFail({ id: employeeId, company_id: companyId }),
        manager.getRepository(PayrollSettings).findOneBy({ companyId }),
        countPayrollEmployerHeadcount(manager, companyId, onDate),
        resolveEmployeePayrollComponents(
          manager,
          companyId,
          employeeId,
          onDate,
        ),
      ]);
    const [payrollData, branchPayroll] = await Promise.all([
      resolveEmployeePayrollData(manager, employee, onDate),
      employeeBranchPayrollJurisdiction(manager, employee, onDate),
    ]);
    const companyJurisdiction = settings?.jurisdictionCode ?? 'TZ_MAINLAND';
    const payeJurisdiction = branchPayroll.jurisdiction ?? companyJurisdiction;
    const effectiveSchemes = await this.statutoryService.effectiveSchemeInputs(
      companyId,
      onDate,
      manager,
      {
        companyJurisdiction,
        branchJurisdiction: payeJurisdiction,
      },
    );
    const statutorySchemes = branchPayroll.problem
      ? effectiveSchemes.filter(
          ({ schemeType }) => !usesBranchPayrollJurisdiction(schemeType),
        )
      : effectiveSchemes;
    const employmentType = resolved.lines.some(
      (line) => line.applicableEmploymentType,
    )
      ? (await loadSalaryStructureEmploymentTypes(manager, employee)).on(onDate)
      : employee.employment_type;
    const memberships = payrollData.memberships.map(
      (entry) => entry.schemeCode,
    );
    const studentLoanLimits = await loadStudentLoanLimits(
      manager,
      companyId,
      employeeId,
      studentLoanMembershipIds(payrollData.memberships, statutorySchemes),
      onDate,
    );
    const payeReliefs = await loadApprovedPayeReliefs(manager, {
      companyId,
      employeeId,
      jurisdiction: branchPayroll.problem ? undefined : payeJurisdiction,
      date: onDate,
      currency: compensation.currency,
      residency: payrollData.tax?.taxResidencyCode,
      employmentCategory: payrollData.tax?.employmentTaxCategory,
    });
    const additions = individual.lines.filter(({ component }) => {
      if (
        !resolved.lines.some(
          (line) =>
            line.component.code === component.code &&
            !replacesPlaceholder(line),
        )
      )
        return true;
      individual.problems.push(
        `${component.code} is already assigned through the salary structure.`,
      );
      return false;
    });
    const addedCodes = new Set(additions.map((line) => line.component.code));
    const breakdown = buildSalaryBreakdown({
      earningRounding: earningsRounding(settings),
      lines: [
        ...resolved.lines.filter(
          (line) =>
            !addedCodes.has(line.component.code) || !replacesPlaceholder(line),
        ),
        ...additions,
      ],
      baseSalary: compensation.baseSalary,
      overrides: compensation.componentOverrides,
      statutorySchemes,
      statutoryContext: {
        memberships,
        pensionMemberships: payrollData.memberships,
        pensionJurisdiction: branchPayroll.problem
          ? undefined
          : payeJurisdiction,
        loanSchemeCodes: memberships,
        studentLoanLimits,
        loanBeneficiary: statutorySchemes.some(
          (scheme) =>
            memberships.includes(scheme.schemeCode) &&
            (scheme.schemeType === StatutorySchemeTypeEnum.STUDENT_LOAN ||
              scheme.applicability ===
                StatutoryApplicabilityEnum.LOAN_BENEFICIARIES),
        ),
        taxResidencyCode: payrollData.tax?.taxResidencyCode ?? null,
        employmentTaxCategory: payrollData.tax?.employmentTaxCategory ?? null,
        payeJurisdiction,
        payeReliefs,
        employmentType,
        employerHeadcount,
        employerSector: settings?.employerSector,
      },
    });
    return {
      ...breakdown,
      warnings: [
        ...breakdown.warnings,
        ...individual.problems,
        ...(branchPayroll.problem ? [branchPayroll.problem] : []),
      ],
    };
  }

  private async findEmployee(companyId: number, employeeId: number) {
    const employee = await this.employeeRepository.findOne({
      where: { id: employeeId, company_id: companyId },
    });
    if (!employee) throw new NotFoundException('Employee not found.');
    return employee;
  }
}

/**
 * Validates employee overrides against the structure's lines and returns them
 * keyed by component code, or null when there are none.
 */
export function normalizeSalaryOverrides(
  overrides: SalaryComponentOverrideDto[] | undefined | null,
  resolved: ResolvedSalaryStructure,
): Record<string, SalaryComponentOverride> | null {
  if (!overrides?.length) return null;
  return normalizeSalaryOverrideInputs(
    overrides,
    resolved.components,
    resolved.structure.code,
  );
}
