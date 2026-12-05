import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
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
  UpsertEmployeePayrollProfileDto,
} from '../dto/employee-salary.dto';
import { EmployeePayrollProfile } from '../entities/employee-payroll-profile.entity';
import { SalaryStructureStatusEnum } from '../payroll.enums';
import { PayrollAuditService } from './payroll-audit.service';
import { PayrollMoney } from './payroll-money.util';
import {
  buildSalaryBreakdown,
  normalizeSalaryOverrideInputs,
} from './salary-breakdown';
import {
  ResolvedSalaryStructure,
  SalaryStructureResolver,
} from './salary-structures.service';
import { StatutoryConfigurationService } from './statutory-configuration.service';
import { payrollSelfApprovalAllowed } from './payroll-self-approval';

function clean(value: string | undefined | null) {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function dateString(date: Date) {
  return date.toISOString().slice(0, 10);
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
    profile.payrollHold = dto.payroll_hold ?? false;
    profile.payrollHoldReason = clean(dto.payroll_hold_reason);
    profile.effectiveFrom = dto.effective_from;
    profile.effectiveTo = dto.effective_to ?? null;
    profile.updatedByCompanyUserId = actor.companyMembershipId ?? null;

    const saved =
      dto.expected_version === undefined
        ? await this.repository.save(profile)
        : await this.repository.manager.transaction(async (manager) => {
            await manager.getRepository(Employee).findOneOrFail({
              where: { id: employee.id, company_id: companyId },
              lock: { mode: 'pessimistic_write' },
            });
            const repository = manager.getRepository(EmployeePayrollProfile);
            const current = await repository.findOne({
              where: { companyId, employeeId: employee.id },
              lock: { mode: 'pessimistic_write' },
            });
            if ((current?.version ?? 0) !== dto.expected_version)
              throw new ConflictException(
                'The payroll profile changed. Reload before saving.',
              );
            return repository.save(profile);
          });
    await this.auditService.log({
      actor,
      action: existing ? 'payroll.profile.updated' : 'payroll.profile.created',
      entityType: 'EMPLOYEE_PAYROLL_PROFILE',
      entityId: saved.id,
      summary: { employee_id: saved.employeeId },
      beforeValues,
      afterValues: this.mask(saved),
    });
    return this.mask(saved);
  }

  async list(actor: AuthenticatedUser, query: PayrollProfileQueryDto) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const qb = this.repository
      .createQueryBuilder('profile')
      .where('profile.companyId = :companyId', { companyId })
      .orderBy('profile.id', 'DESC');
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
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employee = await this.findEmployee(companyId, employeeId);
    await this.hrAccessService.assertCanAccessEmployee(actor, employee);
    const onDate = asOf ?? dateString(new Date());
    const history = await this.compensationRepository.find({
      where: { companyId, employeeId },
      order: { effectiveFrom: 'DESC', id: 'DESC' },
    });
    const current =
      history.find(
        (item) =>
          PAYABLE_COMPENSATION_STATUSES.includes(item.status) &&
          item.effectiveFrom <= onDate &&
          (!item.effectiveTo || item.effectiveTo >= onDate),
      ) ??
      history.find((item) =>
        PAYABLE_COMPENSATION_STATUSES.includes(item.status),
      ) ??
      history.find(
        (item) =>
          item.status ===
          EmployeeCompensationVersionStatusEnum.PENDING_APPROVAL,
      ) ??
      null;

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

    const people = await this.approvalPeople(history);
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
      compensation: current
        ? { ...current, approval: this.approvalDetails(current, people) }
        : null,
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
          }
        : null,
      breakdown: current
        ? await this.buildBreakdown(current, resolved, onDate)
        : null,
      warnings,
      history: history.map((item) => ({
        ...item,
        approval: this.approvalDetails(item, people),
      })),
    };
  }

  async assignInitialSalary(
    actor: AuthenticatedUser,
    employeeId: number,
    dto: AssignEmployeeSalaryDto,
  ) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    const employee = await this.findEmployee(companyId, employeeId);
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
        return repository.save(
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
      },
    );
    await this.auditService.log({
      actor,
      action: 'payroll.employee_salary.assigned',
      entityType: 'EMPLOYEE_COMPENSATION_VERSION',
      entityId: saved.id,
      summary: {
        employee_id: employee.id,
        salary_structure_code: code,
        base_salary: saved.baseSalary,
        effective_from: saved.effectiveFrom,
      },
      beforeValues: null,
      afterValues: {
        employee_id: employee.id,
        status: saved.status,
        base_salary: saved.baseSalary,
        currency: saved.currency,
        effective_from: saved.effectiveFrom,
      },
    });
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

  async approveInitialSalary(actor: AuthenticatedUser, employeeId: number) {
    const companyId = this.hrAccessService.ensureActorCompanyId(actor);
    await this.findEmployee(companyId, employeeId);
    const saved = await this.compensationRepository.manager.transaction(
      async (manager) => {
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
        if (
          !actor.companyMembershipId ||
          actor.employeeId === employeeId ||
          (pending.createdByCompanyUserId === actor.companyMembershipId &&
            !(await payrollSelfApprovalAllowed(manager, companyId)))
        ) {
          throw new ForbiddenException(
            'Starting salary requires a different approver.',
          );
        }
        if (
          pending.assignedApproverCompanyUserId &&
          pending.assignedApproverCompanyUserId !== actor.companyMembershipId
        ) {
          throw new ForbiddenException(
            'This starting salary is assigned to another approver.',
          );
        }
        pending.status = EmployeeCompensationVersionStatusEnum.ACTIVE;
        pending.approvedByCompanyUserId = actor.companyMembershipId;
        pending.payrollSyncStatus = 'READY';
        return repository.save(pending);
      },
    );
    await this.auditService.log({
      actor,
      action: 'payroll.employee_salary.approved',
      entityType: 'EMPLOYEE_COMPENSATION_VERSION',
      entityId: saved.id,
      summary: { employee_id: employeeId },
      beforeValues: {
        status: EmployeeCompensationVersionStatusEnum.PENDING_APPROVAL,
      },
      afterValues: {
        status: saved.status,
        approved_by_company_user_id: saved.approvedByCompanyUserId,
      },
    });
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
      where: { id: In(ids) },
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
  private async buildBreakdown(
    compensation: EmployeeCompensationVersion,
    resolved: ResolvedSalaryStructure | null,
    onDate: string,
  ) {
    if (!resolved) return null;
    const profile = await this.profileRepository.findOneBy({
      companyId: compensation.companyId,
      employeeId: compensation.employeeId,
    });
    const memberships = [
      profile?.socialSecuritySchemeCode,
      profile?.healthInsuranceSchemeCode,
    ]
      .map((code) => code?.trim().toUpperCase())
      .filter((code): code is string => Boolean(code));
    return buildSalaryBreakdown({
      lines: resolved.lines,
      baseSalary: compensation.baseSalary,
      overrides: compensation.componentOverrides,
      statutorySchemes: await this.statutoryService.effectiveSchemeInputs(
        compensation.companyId,
        onDate,
      ),
      statutoryContext: {
        memberships,
        loanBeneficiary: false,
        taxResidencyCode: profile?.taxResidencyCode ?? null,
      },
    });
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
