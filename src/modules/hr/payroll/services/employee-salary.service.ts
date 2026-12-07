import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, MoreThan, Repository } from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { activeRoleAssignmentSql } from '../../../../common/utils/access-grants.util';
import { CompanyUser } from '../../../companies/entities/company-user.entity';
import { CompanyUserPermission } from '../../../companies/entities/company-user-permission.entity';
import { NotificationCategoryEnum } from '../../../notifications/enums/notification-category.enum';
import { NotificationPriorityEnum } from '../../../notifications/enums/notification-priority.enum';
import { NotificationTypeEnum } from '../../../notifications/enums/notification-type.enum';
import { NotificationsService } from '../../../notifications/notifications.service';
import { Permission } from '../../../permissions/entities/permission.entity';
import { DefaultAvatarsService } from '../../default-avatars/default-avatars.service';
import {
  EmployeeCompensationVersion,
  EmployeeCompensationVersionStatusEnum,
  SalaryComponentOverride,
} from '../../employee-movements/entities/employee-compensation-version.entity';
import { EmployeeBankAccount } from '../../employees/entities/employee-bank-account.entity';
import { EmployeeIdentification } from '../../employees/entities/employee-identification.entity';
import { Employee } from '../../employees/entities/employee.entity';
import { EmploymentStatusEnum } from '../../employees/enums/employment-status.enum';
import { IdentificationTypeEnum } from '../../employees/enums/identification-type.enum';
import { HrAccessService } from '../../shared/hr-access.service';
import {
  AssignEmployeeSalaryDto,
  PayrollProfileQueryDto,
  SalaryComponentOverrideDto,
  SalaryProposalDto,
  UpsertEmployeePayrollProfileDto,
} from '../dto/employee-salary.dto';
import { EmployeePayrollProfile } from '../entities/employee-payroll-profile.entity';
import {
  EmployeePayrollEnrollmentStatusEnum,
  SalaryStructureStatusEnum,
  StatutoryApplicabilityEnum,
  StatutorySchemeTypeEnum,
} from '../payroll.enums';
import {
  EmployeePayrollEnrollment,
  EmployeeStatutoryMembership,
} from '../entities/employee-payroll-enrollment.entities';
import { PayrollSettings } from '../entities/payroll-settings.entity';
import { PayrollAuditLog } from '../entities/payroll-audit-log.entity';
import { PayrollAuditService } from './payroll-audit.service';
import { PayrollMoney } from './payroll-money.util';
import {
  replacesPlaceholder,
  resolveEmployeePayrollComponents,
} from './employee-payroll-components.service';
import {
  buildSalaryBreakdown,
  fitSalaryOverridesToStructure,
  normalizeSalaryOverrideInputs,
} from './salary-breakdown';
import {
  ResolvedSalaryStructure,
  SalaryStructureResolver,
} from './salary-structures.service';
import { StatutoryConfigurationService } from './statutory-configuration.service';
import { payrollSelfApprovalAllowed } from './payroll-self-approval';
import { payrollBusinessDate } from './payroll-setup.helpers';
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
    if (dto.preserve_existing_identifiers && existing)
      dto = {
        ...dto,
        taxpayer_identification_number:
          dto.taxpayer_identification_number ??
          existing.taxpayerIdentificationNumber ??
          undefined,
        social_security_number:
          dto.social_security_number ??
          existing.socialSecurityNumber ??
          undefined,
        health_insurance_number:
          dto.health_insurance_number ??
          existing.healthInsuranceNumber ??
          undefined,
      };

    const tin = clean(dto.taxpayer_identification_number);
    if (tin) {
      const normalizedTin = tin.replace(/[^0-9]/g, '');
      if (normalizedTin.length !== 9 || !/^[0-9\s-]+$/.test(tin)) {
        throw new BadRequestException('TIN must contain 9 digits');
      }
      const duplicateProfile = await this.repository
        .createQueryBuilder('profile')
        .where('profile.companyId = :companyId', { companyId })
        .andWhere('profile.employeeId <> :employeeId', {
          employeeId: employee.id,
        })
        .andWhere(
          "regexp_replace(profile.taxpayerIdentificationNumber, '[^0-9]', '', 'g') = :tin",
          { tin: normalizedTin },
        )
        .getOne();
      if (duplicateProfile)
        throw new ConflictException(
          'TIN belongs to another employee in this company',
        );
      const duplicateId = await this.repository.manager
        .getRepository(EmployeeIdentification)
        .createQueryBuilder('identification')
        .innerJoin(
          Employee,
          'employee',
          'employee.id = identification.employee_id',
        )
        .where('employee.company_id = :companyId', { companyId })
        .andWhere('identification.employee_id <> :employeeId', {
          employeeId: employee.id,
        })
        .andWhere('identification.identification_type = :type', {
          type: IdentificationTypeEnum.TAX_ID,
        })
        .andWhere(
          "identification.identification_number NOT LIKE '[ARCHIVED_IDENTIFICATION]%' ",
        )
        .andWhere(
          "regexp_replace(identification.identification_number, '[^0-9]', '', 'g') = :tin",
          { tin: normalizedTin },
        )
        .getOne();
      if (duplicateId)
        throw new ConflictException(
          'TIN belongs to another employee in this company',
        );
    }

    if (dto.primary_bank_account_id) {
      const bank = await this.bankRepository.findOne({
        where: {
          id: dto.primary_bank_account_id,
          employee_id: dto.employee_id,
        },
      });
      if (!bank)
        throw new BadRequestException('Primary bank account not found.');
    }

    const beforeValues = existing ? this.mask({ ...existing }) : null;
    const profile =
      existing ??
      this.repository.create({
        companyId,
        employeeId: dto.employee_id,
        createdByCompanyUserId: actor.companyMembershipId ?? null,
      });

    profile.payrollNumber = dto.payroll_number.trim();
    profile.taxpayerIdentificationNumber = clean(
      dto.taxpayer_identification_number,
    );
    profile.socialSecuritySchemeCode = clean(dto.social_security_scheme_code);
    profile.socialSecurityNumber = clean(dto.social_security_number);
    profile.healthInsuranceSchemeCode = clean(dto.health_insurance_scheme_code);
    profile.healthInsuranceNumber = clean(dto.health_insurance_number);
    profile.taxResidencyCode = dto.tax_residency_code?.trim() ?? 'RESIDENT';
    profile.employmentTaxCategory =
      dto.employment_tax_category?.trim() ?? 'PRIMARY_EMPLOYMENT';
    profile.paymentMethod = dto.payment_method?.trim() ?? 'BANK_TRANSFER';
    profile.primaryBankAccountId = dto.primary_bank_account_id ?? null;
    profile.currency = (dto.currency ?? 'TZS').trim().toUpperCase();
    profile.payFrequency = dto.pay_frequency?.trim() ?? 'MONTHLY';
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
          afterValues: this.mask(next),
        },
        manager,
      );
      return next;
    });
    return this.mask(saved);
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
    return (await qb.getMany()).map((item) => this.mask(item));
  }

  private mask(profile: EmployeePayrollProfile) {
    const maskValue = (value: string | null) =>
      value
        ? `${'*'.repeat(Math.max(value.length - 4, 0))}${value.slice(-4)}`
        : null;
    return {
      ...profile,
      taxpayerIdentificationNumber: maskValue(
        profile.taxpayerIdentificationNumber,
      ),
      socialSecurityNumber: maskValue(profile.socialSecurityNumber),
      healthInsuranceNumber: maskValue(profile.healthInsuranceNumber),
    };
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
    @InjectRepository(CompanyUserPermission)
    private readonly companyUserPermissionRepository: Repository<CompanyUserPermission>,
    @InjectRepository(Permission)
    private readonly permissionRepository: Repository<Permission>,
    private readonly notificationsService: NotificationsService,
    private readonly defaultAvatarsService: DefaultAvatarsService,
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
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const members = await this.companyUserRepository
      .createQueryBuilder('companyUser')
      .leftJoinAndSelect('companyUser.user', 'user')
      .leftJoinAndSelect('companyUser.employee', 'employee')
      .where('companyUser.company_id = :companyId', { companyId })
      .andWhere('companyUser.status = :membershipStatus', {
        membershipStatus: 'active',
      })
      .andWhere('user.status = :userStatus', { userStatus: 'active' })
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
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const permission = await this.permissionRepository.findOneBy({
      name: 'payroll:salary-approve',
    });
    if (!permission) {
      throw new NotFoundException('Salary approval permission not found.');
    }
    const uniqueIds = Array.from(new Set(companyUserIds));
    const members = await this.companyUserRepository.find({
      where: { id: In(uniqueIds), company_id: companyId, status: 'active' },
      relations: { user: true },
    });
    if (members.length !== uniqueIds.length) {
      throw new BadRequestException(
        'Select active users from the current company only.',
      );
    }
    const existing = await this.companyUserPermissionRepository.find({
      where: {
        company_user_id: In(uniqueIds),
        permission_id: permission.id,
      },
    });
    const assigned = new Set(existing.map((row) => row.company_user_id));
    const additions = uniqueIds
      .filter((id) => !assigned.has(id))
      .map((companyUserId) =>
        this.companyUserPermissionRepository.create({
          company_user_id: companyUserId,
          permission_id: permission.id,
        }),
      );
    if (additions.length) {
      await this.companyUserPermissionRepository.save(additions);
    }
    return Promise.all(
      members.map((member) => this.resolvedApproverIdentity(companyId, member)),
    );
  }

  async removeEligibleApprover(
    actor: AuthenticatedUser,
    companyUserId: number,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const permission = await this.permissionRepository.findOneBy({
      name: 'payroll:salary-approve',
    });
    if (!permission) {
      throw new NotFoundException('Salary approval permission not found.');
    }

    const membership = await this.companyUserRepository.findOneBy({
      id: companyUserId,
      company_id: companyId,
      status: 'active',
    });
    if (!membership) {
      throw new NotFoundException('Salary approver not found.');
    }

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
      .andWhere('rolePermission.id = :permissionId', {
        permissionId: permission.id,
      })
      .getExists();
    if (inheritedPermission) {
      throw new BadRequestException(
        'This user inherits salary approval from a role. Update the role to remove it.',
      );
    }

    const result = await this.companyUserPermissionRepository.delete({
      company_user_id: companyUserId,
      permission_id: permission.id,
    });
    if (!result.affected) {
      throw new NotFoundException(
        'Direct salary approval assignment not found.',
      );
    }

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
            grade: resolved.structure.salaryGrade
              ? {
                  code: resolved.structure.salaryGrade.code,
                  name: resolved.structure.salaryGrade.name,
                  minimum: resolved.structure.salaryGrade.minimumAmount,
                  midpoint: resolved.structure.salaryGrade.midpointAmount,
                  maximum: resolved.structure.salaryGrade.maximumAmount,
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
    const approver = await this.findEligibleApprover(
      companyId,
      dto.assigned_approver_company_user_id,
    );
    if (approver.id === actor.companyMembershipId) {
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
        const version = await repository.save(
          repository.create({
            companyId,
            employeeId: employee.id,
            movementId: null,
            baseSalary: PayrollMoney.add(dto.base_salary),
            currency,
            salaryStructureCode: code,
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
            assignedApproverCompanyUserId: approver.id,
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
        return version;
      },
    );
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
    if (
      !resolved ||
      resolved.structure.status !== SalaryStructureStatusEnum.ACTIVE
    )
      throw new BadRequestException(
        'Choose an approved salary structure effective on this date.',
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

  async approveInitialSalary(actor: AuthenticatedUser, employeeId: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employee = await this.findEmployee(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);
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
        await this.assertInitialApprover(manager, actor, pending, 'approve');
        await assertSalaryChangeWindow(
          manager,
          companyId,
          employeeId,
          pending.effectiveFrom,
        );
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
        const usedOwnSalaryException = actor.employeeId === pending.employeeId;
        pending.uatOwnSalaryApprovalException = false;
        const version = await repository.save(pending);
        await this.auditService.log(
          {
            actor,
            action: 'payroll.employee_salary.approved',
            entityType: 'EMPLOYEE_COMPENSATION_VERSION',
            entityId: version.id,
            summary: {
              employee_id: employeeId,
              status: version.status,
              ...(usedOwnSalaryException
                ? { uat_own_salary_approval_exception_used: true }
                : {}),
            },
          },
          manager,
        );
        return version;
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
    const scope = { companyId, employeeId };
    const [
      profile,
      enrolled,
      membershipsOnFile,
      employee,
      settings,
      statutorySchemes,
      employerHeadcount,
      individual,
    ] = await Promise.all([
      manager.getRepository(EmployeePayrollProfile).findOneBy(scope),
      manager.getRepository(EmployeePayrollEnrollment).existsBy({
        ...scope,
        status: EmployeePayrollEnrollmentStatusEnum.ACTIVE,
      }),
      manager.getRepository(EmployeeStatutoryMembership).findBy(scope),
      manager
        .getRepository(Employee)
        .findOneByOrFail({ id: employeeId, company_id: companyId }),
      manager.getRepository(PayrollSettings).findOneBy({ companyId }),
      this.statutoryService.effectiveSchemeInputs(companyId, onDate, manager),
      countPayrollEmployerHeadcount(manager, companyId, onDate),
      resolveEmployeePayrollComponents(manager, companyId, employeeId, onDate),
    ]);
    const memberships =
      enrolled || membershipsOnFile.length
        ? membershipsOnFile
            .filter(
              (entry) =>
                entry.effectiveFrom <= onDate &&
                (!entry.effectiveTo || entry.effectiveTo >= onDate),
            )
            .map((entry) => entry.schemeCode)
        : [
            profile?.socialSecuritySchemeCode,
            profile?.healthInsuranceSchemeCode,
          ].filter((code): code is string => Boolean(code));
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
        loanBeneficiary: statutorySchemes.some(
          (scheme) =>
            memberships.includes(scheme.schemeCode) &&
            (scheme.schemeType === StatutorySchemeTypeEnum.STUDENT_LOAN ||
              scheme.applicability ===
                StatutoryApplicabilityEnum.LOAN_BENEFICIARIES),
        ),
        taxResidencyCode: profile?.taxResidencyCode ?? null,
        employmentType: employee.employment_type,
        employerHeadcount,
        employerSector: settings?.employerSector,
      },
    });
    return {
      ...breakdown,
      warnings: [...breakdown.warnings, ...individual.problems],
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
