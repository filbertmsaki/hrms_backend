import {
  BadRequestException,
  ForbiddenException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { hashPassword } from '../../common/utils/hash.util';
import { normalizeTanzaniaOrUgandaPhone } from '../../common/utils/tanzania-phone.util';
import { Role } from '../roles/entities/role.entity';
import { PaginationDto, SortDirection } from '../../common/dto/pagination.dto';
import { User } from '../users/entities/user.entity';
import { Permission } from '../permissions/entities/permission.entity';
import {
  EntityManager,
  In,
  IsNull,
  Not,
  QueryFailedError,
  Repository,
} from 'typeorm';
import { AuthSession } from '../auth/entities/auth-session.entity';
import { EmployeeInvitation } from '../hr/employee-invitations/entities/employee-invitation.entity';
import { EmployeeInvitationStatus } from '../hr/employee-invitations/enums/employee-invitation.enum';
import { AttendanceDevice } from '../access-control/attendance-devices/entities/attendance-device.entity';
import { AttendanceDeviceStatusEnum } from '../access-control/attendance-devices/enums/attendance-device-status.enum';
import { AttendancePolicy } from '../hr/attendance/policies/entities/attendance-policy.entity';
import { Timetable } from '../hr/attendance/timetable/timetables/entities/timetable.entity';
import { TimetableStatusEnum } from '../hr/attendance/timetable/timetables/enums/timetable-status.enum';
import { Branch } from '../hr/branches/entities/branch.entity';
import { Department } from '../hr/departments/entities/department.entity';
import { Employee } from '../hr/employees/entities/employee.entity';
import { Company } from './entities/company.entity';
import { CompanyUser } from './entities/company-user.entity';
import { CompanyUserRole } from './entities/company-user-role.entity';
import {
  EditCompanyUserRolesDto,
  RoleAssignmentScopeDto,
} from './dtos/assign-company-user-role.dto';
import {
  hasRoleAssignmentScope,
  mergeRoleAssignmentScope,
  normalizeRoleAssignmentScope,
  roleAssignmentScopesById,
  roleAssignmentScopeSnapshot,
  type RoleAssignmentScopeValues,
} from './role-assignment-scope';
import {
  evaluateRoleConflicts,
  getRoleAssignmentWarnings,
} from './role-conflicts';
import { CompanyUserPermission } from './entities/company-user-permission.entity';
import { CompanyUserPermissionDeny } from './entities/company-user-permission-deny.entity';
import { initializeCompany } from './company-initialization';
import { allocateUserNumber } from '../users/user-number';
import { AddCompanyUserDto } from './dtos/add-company-user.dto';
import { AssignCompanyUserPermissionDto } from './dtos/assign-company-user-permission.dto';
import { UpdateCompanyDto } from './dtos/update-company.dto';
import type { CompanySignInBrandingDto } from './dtos/company-sign-in-branding.dto';
import { publicCompanySignInBrand } from './company-issuer';
import { CreateCompanyDto } from './dtos/create-company.dto';
import { UpdateCompanyModulesDto } from './dtos/update-company-modules.dto';
import {
  assertCompanyScopedPermissionAssignment,
  assertCompanyScopedRoleAssignment,
  assertCanDelegatePermissions,
  assertCanDelegateCompanyReach,
  hasCompanyAdminDelegation,
} from '../../common/utils/permission-scope.util';
import { hasPermission } from '../../common/utils/permission.util';
import { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import { AuditRequestContext } from '../../common/interfaces/audit-request-context.interface';
import {
  CompanyMembershipContext,
  CompanySummary,
} from './interfaces/company-membership-context.interface';
import { DefaultAvatarsService } from '../hr/default-avatars/default-avatars.service';
import { SecurityEventsService } from '../security/security-events.service';
import { SecurityEventType } from '../security/enums/security-event-type.enum';
import { SecurityEventOutcome } from '../security/enums/security-event-outcome.enum';
import { COMPANY_ROLE_SEEDS } from '../roles/company-role-catalog';
import {
  activeRoleAssignmentSql,
  DATA_SCOPE_PREFIX,
  roleDelegatedPermissions,
  isAssignmentActive,
} from '../../common/utils/access-grants.util';
import {
  activeCompanyRoleAssignments,
  companyMembershipAccess,
} from './company-membership-access';
import { provisionRoleCatalog } from '../roles/provision-role-catalog';
import {
  assertCompanyAccessEditor,
  assertCompanyAdministrationPreserved,
  assertReplacementAdministrator,
  lockCompanyAccess,
  workingCompanyAdministratorIds,
} from './company-administrator-protection';
import {
  authorizeCompanyAction,
  companyPermissionDecision,
} from '../../common/authorization/company-action-authorization';
import {
  CompanyModules,
  mergeCompanyMetadata,
  normalizeCompanyMetadata,
  resolveCompanyModules,
} from '../../common/utils/company-modules.util';

@Injectable()
export class CompaniesService {
  constructor(
    @InjectRepository(Company)
    private readonly companyRepository: Repository<Company>,

    @InjectRepository(CompanyUser)
    private readonly companyUserRepository: Repository<CompanyUser>,

    @InjectRepository(CompanyUserRole)
    private readonly companyUserRoleRepository: Repository<CompanyUserRole>,

    @InjectRepository(CompanyUserPermission)
    private readonly companyUserPermissionRepository: Repository<CompanyUserPermission>,

    @InjectRepository(User)
    private readonly userRepository: Repository<User>,

    @InjectRepository(Role)
    private readonly roleRepository: Repository<Role>,

    @InjectRepository(Permission)
    private readonly permissionRepository: Repository<Permission>,

    @InjectRepository(Branch)
    private readonly branchRepository: Repository<Branch>,

    @InjectRepository(Department)
    private readonly departmentRepository: Repository<Department>,

    @InjectRepository(Employee)
    private readonly employeeRepository: Repository<Employee>,

    @InjectRepository(AttendancePolicy)
    private readonly attendancePolicyRepository: Repository<AttendancePolicy>,
    private readonly defaultAvatarsService: DefaultAvatarsService,

    @InjectRepository(Timetable)
    private readonly timetableRepository: Repository<Timetable>,

    @InjectRepository(AttendanceDevice)
    private readonly attendanceDeviceRepository: Repository<AttendanceDevice>,
    private readonly securityEventsService: SecurityEventsService,
  ) {}

  private getCompanyRepository(manager?: EntityManager): Repository<Company> {
    return manager?.getRepository(Company) ?? this.companyRepository;
  }

  private getCompanyUserRepository(
    manager?: EntityManager,
  ): Repository<CompanyUser> {
    return manager?.getRepository(CompanyUser) ?? this.companyUserRepository;
  }

  private getCompanyUserRoleRepository(
    manager?: EntityManager,
  ): Repository<CompanyUserRole> {
    return (
      manager?.getRepository(CompanyUserRole) ?? this.companyUserRoleRepository
    );
  }

  private getRoleRepository(manager?: EntityManager): Repository<Role> {
    return manager?.getRepository(Role) ?? this.roleRepository;
  }

  private getPermissionRepository(
    manager?: EntityManager,
  ): Repository<Permission> {
    return manager?.getRepository(Permission) ?? this.permissionRepository;
  }

  private buildCompanyModules(
    metadata: Record<string, unknown> | null | undefined,
  ): CompanyModules {
    return resolveCompanyModules(metadata);
  }

  private assertValidTimezoneMetadata(
    metadata: Record<string, unknown> | null | undefined,
  ): void {
    const timezone = metadata?.timezone;
    if (timezone === undefined || timezone === null) return;
    if (typeof timezone !== 'string' || !timezone.trim()) {
      throw new BadRequestException(
        'Company timezone must be a valid IANA timezone identifier.',
      );
    }
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(
        new Date(),
      );
    } catch {
      throw new BadRequestException(
        'Company timezone must be a valid IANA timezone identifier.',
      );
    }
  }

  private buildNormalizedCompanyMetadata(
    metadata: Record<string, unknown> | null | undefined,
  ): Record<string, unknown> {
    return normalizeCompanyMetadata(metadata);
  }

  private buildCompanyResponse(
    company: Company,
    options?: {
      activeUsersCount?: number;
    },
  ) {
    const metadata = this.buildNormalizedCompanyMetadata(company.metadata);
    delete metadata.bank_directory_initialized;
    const modules = this.buildCompanyModules(metadata);

    return {
      id: company.id,
      company_name: company.name,
      company_slug: company.slug,
      name: company.name,
      slug: company.slug,
      status: company.status,
      metadata,
      modules,
      ...(options?.activeUsersCount !== undefined
        ? { active_users_count: options.activeUsersCount }
        : {}),
      created_at: company.created_at,
      updated_at: company.updated_at,
    };
  }

  private mergeCompanyMetadataForWrite(
    currentMetadata: Record<string, unknown> | null | undefined,
    incomingMetadata: Record<string, unknown> | null | undefined,
  ): Record<string, unknown> {
    const updates = { ...incomingMetadata };
    delete updates.bank_directory_initialized;
    return mergeCompanyMetadata(currentMetadata, updates);
  }

  private async ensureDefaultCompanyRoles(
    companyId: number,
    roleNames: string[],
    manager?: EntityManager,
  ): Promise<void> {
    const normalizedRoleNames = Array.from(
      new Set(
        roleNames
          .map((roleName) => roleName.trim())
          .filter((roleName) => roleName.length > 0),
      ),
    );

    if (!normalizedRoleNames.length) {
      return;
    }

    const requestedSeeds = COMPANY_ROLE_SEEDS.filter((seed) =>
      normalizedRoleNames.includes(seed.name),
    );

    if (!requestedSeeds.length) {
      return;
    }

    await provisionRoleCatalog(
      this.getRoleRepository(manager),
      this.getPermissionRepository(manager),
      requestedSeeds,
      companyId,
    );
  }

  private async findRoleByNameForCompany(
    name: string,
    companyId: number,
    manager?: EntityManager,
  ): Promise<Role | null> {
    const roleRepository = this.getRoleRepository(manager);

    return roleRepository
      .createQueryBuilder('role')
      .where('role.name = :name', { name })
      .andWhere('role.company_id = :companyId', {
        companyId,
      })
      .getOne();
  }

  private async resolveRolesByIdsForCompany(
    roleIds: number[],
    companyId: number,
    manager?: EntityManager,
  ): Promise<Role[]> {
    const uniqueRoleIds = Array.from(new Set(roleIds));

    if (!uniqueRoleIds.length) {
      return [];
    }

    const roleRepository = this.getRoleRepository(manager);
    const roles = await roleRepository.find({
      where: uniqueRoleIds.map((id) => ({ id })),
      relations: { permissions: true },
    });

    if (
      roles.length !== uniqueRoleIds.length ||
      roles.some((role) => role.company_id !== companyId)
    ) {
      throw new NotFoundException('One or more requested roles were not found');
    }

    const byId = new Map(roles.map((role) => [role.id, role]));
    return uniqueRoleIds.map((roleId) => byId.get(roleId)!);
  }

  private async resolveRolesByNamesForCompany(
    roleNames: string[],
    companyId: number,
    manager?: EntityManager,
  ): Promise<Role[]> {
    const uniqueRoleNames = Array.from(new Set(roleNames));
    await this.ensureDefaultCompanyRoles(companyId, uniqueRoleNames, manager);
    const roles: Role[] = [];

    for (const roleName of uniqueRoleNames) {
      const role = await this.findRoleByNameForCompany(
        roleName,
        companyId,
        manager,
      );

      if (!role) {
        throw new NotFoundException(
          `Role "${roleName}" was not found for this company`,
        );
      }

      roles.push(role);
    }

    return roles;
  }

  private getUserRepository(manager?: EntityManager): Repository<User> {
    return manager?.getRepository(User) ?? this.userRepository;
  }

  private async revokeAllUserSessions(
    userId: number,
    manager: EntityManager,
  ): Promise<void> {
    await this.getUserRepository(manager)
      .createQueryBuilder()
      .update(User)
      .set({
        auth_token_invalid_before: new Date(),
        auth_token_version: () => '"auth_token_version" + 1',
      })
      .where('id = :userId', {
        userId,
      })
      .execute();
  }

  private slugify(value: string): string {
    return value
      .trim()
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 120);
  }

  private buildSlugCandidate(baseSlug: string, suffix: number): string {
    if (suffix === 0) {
      return baseSlug;
    }

    const suffixText = `-${suffix}`;
    const maxBaseLength = Math.max(1, 120 - suffixText.length);
    const trimmedBase = baseSlug.slice(0, maxBaseLength).replace(/-+$/g, '');
    const safeBase = trimmedBase || 'company';

    return `${safeBase}${suffixText}`;
  }

  private async generateUniqueCompanySlug(
    name: string,
    manager?: EntityManager,
  ): Promise<string> {
    const companyRepository = this.getCompanyRepository(manager);
    const baseSlug = this.slugify(name);

    if (!baseSlug) {
      throw new BadRequestException('Company slug could not be generated');
    }

    let suffix = 0;
    while (true) {
      const candidateSlug = this.buildSlugCandidate(baseSlug, suffix);
      const existing = await companyRepository.findOne({
        where: { slug: candidateSlug },
        select: ['id'],
      });

      if (!existing) {
        return candidateSlug;
      }

      suffix += 1;
    }
  }

  private async ensureUniqueProvidedCompanySlug(
    requestedSlug: string,
    manager?: EntityManager,
  ): Promise<string> {
    const companyRepository = this.getCompanyRepository(manager);
    const normalizedSlug = this.slugify(requestedSlug);

    if (!normalizedSlug) {
      throw new BadRequestException('Company slug could not be generated');
    }

    const existing = await companyRepository.findOne({
      where: { slug: normalizedSlug },
      select: ['id'],
    });

    if (existing) {
      throw new ConflictException('Company slug already exists');
    }

    return normalizedSlug;
  }

  private isDuplicateEntryError(error: unknown): boolean {
    if (!(error instanceof QueryFailedError)) {
      return false;
    }

    const driverError = (
      error as QueryFailedError & {
        driverError?: { code?: string | number };
      }
    ).driverError;

    return (
      driverError?.code === 'ER_DUP_ENTRY' ||
      String(driverError?.code ?? '') === '1062'
    );
  }

  private getMembershipPermissions(membership: CompanyUser): string[] {
    return companyMembershipAccess(membership).permissions;
  }

  private activeRoleAssignments(membership: CompanyUser) {
    return activeCompanyRoleAssignments(membership);
  }

  private mapMembershipSummary(membership: CompanyUser): CompanySummary {
    const modules = this.buildCompanyModules(membership.company.metadata);
    const { roles, permissions, grants } = companyMembershipAccess(membership);

    return {
      companyId: membership.company_id,
      companyName: membership.company.name,
      companySlug: membership.company.slug,
      membershipId: membership.id,
      employeeId: membership.employee?.id ?? null,
      employeeNo: membership.employee?.employee_no ?? null,
      isDefault: membership.is_default,
      modules,
      roles,
      permissions,
      grants,
      systemRoles: this.activeRoleAssignments(membership)
        .filter(({ role }) => role.is_system_generated)
        .map(({ role }) => role.name),
    };
  }

  async createCompany(
    name: string,
    requestedSlug?: string,
    metadata?: Record<string, unknown> | null,
    manager?: EntityManager,
    organizationId?: number,
  ): Promise<Company> {
    if (!manager) {
      return this.companyRepository.manager.transaction((transaction) =>
        this.createCompany(
          name,
          requestedSlug,
          metadata,
          transaction,
          organizationId,
        ),
      );
    }
    this.assertValidTimezoneMetadata(metadata);
    const companyRepository = this.getCompanyRepository(manager);
    const normalizedName = name.trim();
    const normalizedMetadata = this.buildNormalizedCompanyMetadata(metadata);
    delete normalizedMetadata.bank_directory_initialized;

    if (requestedSlug?.trim() || organizationId !== undefined) {
      const uniqueSlug = requestedSlug?.trim()
        ? await this.ensureUniqueProvidedCompanySlug(requestedSlug, manager)
        : await this.generateUniqueCompanySlug(normalizedName, manager);
      const company = companyRepository.create({
        name: normalizedName,
        slug: uniqueSlug,
        status: 'active',
        organization_id: organizationId ?? null,
        metadata: normalizedMetadata,
      });

      const saved = await companyRepository.save(company);
      await this.initializeNewCompany(manager, saved);
      return saved;
    }

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const uniqueSlug = await this.generateUniqueCompanySlug(
        normalizedName,
        manager,
      );
      const company = companyRepository.create({
        name: normalizedName,
        slug: uniqueSlug,
        status: 'active',
        organization_id: organizationId ?? null,
        metadata: normalizedMetadata,
      });

      try {
        const saved = await companyRepository.save(company);
        await this.initializeNewCompany(manager, saved);
        return saved;
      } catch (error) {
        if (this.isDuplicateEntryError(error)) {
          continue;
        }
        throw error;
      }
    }

    throw new ConflictException('Unable to generate a unique company slug');
  }

  /**
   * Every new company gets its own copy of the default configuration: roles,
   * bank list, activity categories, avatars and reports ready to use, and
   * leave, attendance, payroll, probation, workflow and statutory settings as
   * inactive drafts for HR to review and activate.
   */
  private async initializeNewCompany(
    manager: EntityManager,
    company: Company,
  ): Promise<void> {
    await initializeCompany(
      manager,
      { id: company.id, name: company.name },
      { mode: 'draft', jurisdiction: 'TZ-MAINLAND' },
    );
  }

  async createCompanyWithAdministrator(
    createCompanyDto: CreateCompanyDto,
    manager?: EntityManager,
    organizationId?: number,
  ) {
    if (!manager) {
      return this.companyRepository.manager.transaction((transaction) =>
        this.provisionCompany(createCompanyDto, transaction, organizationId),
      );
    }
    return this.provisionCompany(createCompanyDto, manager, organizationId);
  }

  private async provisionCompany(
    createCompanyDto: CreateCompanyDto,
    manager: EntityManager,
    organizationId?: number,
  ) {
    const {
      company_name,
      company_slug,
      admin_first_name,
      admin_last_name,
      admin_email,
      admin_phone,
      admin_password,
      metadata,
    } = createCompanyDto;

    const userRepository = this.getUserRepository(manager);
    const normalizedAdminPhone = normalizeTanzaniaOrUgandaPhone(admin_phone);

    if (!normalizedAdminPhone) {
      throw new BadRequestException(
        'Administrator phone number must be a valid Tanzanian (+255) or Ugandan (+256) number',
      );
    }

    const existingUser = organizationId
      ? await userRepository
          .createQueryBuilder('account')
          .where('lower(account.email) = :email OR account.phone = :phone', {
            email: admin_email.toLowerCase(),
            phone: normalizedAdminPhone,
          })
          .getOne()
      : await userRepository.findOne({
          where: [{ email: admin_email }, { phone: normalizedAdminPhone }],
        });

    if (existingUser) {
      throw new ConflictException(
        organizationId
          ? 'Choose unused sign-in details for the first company administrator'
          : existingUser.email === admin_email
            ? 'Administrator email already exists'
            : 'Administrator phone number already exists',
      );
    }

    const company = await this.createCompany(
      company_name,
      company_slug,
      metadata,
      manager,
      organizationId,
    );
    const hashedPassword = await hashPassword(admin_password);
    const userNo = await allocateUserNumber(manager);

    const administrator = await userRepository.save(
      userRepository.create({
        user_no: userNo,
        first_name: admin_first_name,
        last_name: admin_last_name,
        phone: normalizedAdminPhone,
        email: admin_email,
        password: hashedPassword,
        status: 'active',
        user_type: 'COMPANY_USER',
        is_email_verified: true,
      }),
    );

    const companyContext = await this.addUserToCompany(
      administrator.id,
      company.id,
      {
        isDefault: true,
        roleNames: ['COMPANY_ADMIN'],
      },
      manager,
    );

    return {
      message: 'Company and first administrator created successfully',
      data: {
        company: this.buildCompanyResponse(company),
        administrator: {
          id: administrator.id,
          user_no: administrator.user_no,
          first_name: administrator.first_name,
          last_name: administrator.last_name,
          phone: administrator.phone,
          email: administrator.email,
          status: administrator.status,
          user_type: administrator.user_type,
          roles: companyContext.roles,
          permissions: companyContext.permissions,
        },
      },
    };
  }

  async findActiveCompanyBySlug(
    slug: string,
    manager?: EntityManager,
  ): Promise<Company | null> {
    const companyRepository = this.getCompanyRepository(manager);

    return companyRepository.findOne({
      where: {
        slug: slug.trim().toLowerCase(),
        status: 'active',
      },
    });
  }

  async findAllCompanies() {
    const companies = await this.companyRepository.find({
      where: { status: Not('deleted') },
      order: {
        name: 'ASC',
      },
    });

    const activeUsersByCompany = new Map<number, number>();
    const activeMemberships = await this.companyUserRepository
      .createQueryBuilder('membership')
      .select('membership.company_id', 'company_id')
      .addSelect('COUNT(membership.id)', 'active_users_count')
      .where('membership.status = :status', { status: 'active' })
      .groupBy('membership.company_id')
      .getRawMany<{
        company_id: string;
        active_users_count: string;
      }>();

    activeMemberships.forEach((item) => {
      activeUsersByCompany.set(
        Number(item.company_id),
        Number(item.active_users_count ?? 0),
      );
    });

    return companies.map((company) =>
      this.buildCompanyResponse(company, {
        activeUsersCount: activeUsersByCompany.get(company.id) ?? 0,
      }),
    );
  }

  listActiveCompanyChoices(userId: number) {
    return this.companyUserRepository
      .createQueryBuilder('membership')
      .innerJoin('membership.company', 'company')
      .select('company.id', 'id')
      .addSelect('company.name', 'name')
      .where('membership.user_id = :userId', { userId })
      .andWhere('membership.status = :status AND company.status = :status', {
        status: 'active',
      })
      .orderBy('company.name', 'ASC')
      .addOrderBy('company.id', 'ASC')
      .getRawMany<{ id: number; name: string }>();
  }

  async listUserCompanies(
    userId: number,
    manager?: EntityManager,
    companyIds?: number[],
  ): Promise<CompanySummary[]> {
    const companyUserRepository = this.getCompanyUserRepository(manager);

    const memberships = await companyUserRepository.find({
      where: {
        user_id: userId,
        status: 'active',
        ...(companyIds
          ? { company_id: In(companyIds), user: { status: 'active' } }
          : {}),
      },
      relations: {
        company: true,
        employee: true,
        role_assignments: {
          role: {
            permissions: true,
          },
        },
        permission_assignments: {
          permission: true,
        },
        permission_denies: { permission: true },
      },
      order: {
        is_default: 'DESC',
        company: {
          name: 'ASC',
          id: 'ASC',
        },
      },
    });

    return memberships
      .filter((membership) => membership.company?.status === 'active')
      .map((membership) => this.mapMembershipSummary(membership));
  }

  async getMembershipContext(
    userId: number,
    companyId: number,
    manager?: EntityManager,
  ): Promise<CompanyMembershipContext> {
    const companyUserRepository = this.getCompanyUserRepository(manager);

    const membership = await companyUserRepository.findOne({
      where: {
        user_id: userId,
        company_id: companyId,
        status: 'active',
        user: { status: 'active' },
      },
      relations: {
        company: true,
        employee: true,
        role_assignments: {
          role: {
            permissions: true,
          },
        },
        permission_assignments: {
          permission: true,
        },
        permission_denies: { permission: true },
      },
    });

    if (!membership || membership.company.status !== 'active') {
      throw new NotFoundException('Active company membership not found');
    }

    return {
      ...this.mapMembershipSummary(membership),
      status: membership.status,
    };
  }

  async listActiveMembershipsWithPermission(
    companyId: number,
    permission: string,
    manager?: EntityManager,
  ) {
    const memberships = await this.getCompanyUserRepository(manager)
      .createQueryBuilder('membership')
      .setFindOptions({
        where: {
          company_id: companyId,
          status: 'active',
          user: { status: 'active' },
          company: { status: 'active' },
        },
        relations: {
          company: true,
          user: true,
          employee: true,
          role_assignments: { role: { permissions: true } },
          permission_assignments: { permission: true },
          permission_denies: { permission: true },
        },
      })
      .andWhere(
        `(EXISTS (
        SELECT 1 FROM company_user_permissions direct
        JOIN permissions grant_permission ON grant_permission.id = direct.permission_id
        WHERE direct.company_user_id = membership.id AND grant_permission.name = :permission
          AND ${activeRoleAssignmentSql('direct')}
      ) OR EXISTS (
        SELECT 1 FROM company_user_roles assignment
        JOIN roles role ON role.id = assignment.role_id AND role.company_id = :companyId
        JOIN permission_role role_permission ON role_permission."rolesId" = role.id
        JOIN permissions grant_permission ON grant_permission.id = role_permission."permissionsId"
        WHERE assignment.company_user_id = membership.id AND grant_permission.name = :permission
          AND ${activeRoleAssignmentSql('assignment')}
      ))`,
        { permission, companyId },
      )
      .getMany();
    return memberships.flatMap((membership) => {
      const context = this.mapMembershipSummary(membership);
      return hasPermission(context.permissions, permission)
        ? [
            {
              ...context,
              userId: membership.user_id,
              email: membership.user.email,
              firstName: membership.user.first_name,
              lastName: membership.user.last_name,
            },
          ]
        : [];
    });
  }

  async setActiveMembership(
    userId: number,
    companyId: number,
    manager?: EntityManager,
  ): Promise<CompanyMembershipContext> {
    const companyUserRepository = this.getCompanyUserRepository(manager);
    const membership = await this.getMembershipContext(
      userId,
      companyId,
      manager,
    );

    await companyUserRepository.update(
      { id: membership.membershipId, status: 'active' },
      { last_accessed_at: new Date() },
    );

    return this.getMembershipContext(userId, companyId, manager);
  }

  async setPreferredCompany(
    actor: AuthenticatedUser,
    companyId: number,
    context: AuditRequestContext,
  ) {
    return this.companyUserRepository.manager.transaction(async (manager) => {
      await manager.getRepository(User).findOneOrFail({
        where: { id: actor.id, status: 'active' },
        select: { id: true },
        lock: { mode: 'pessimistic_write' },
      });
      const membership = await this.getMembershipContext(
        actor.id,
        companyId,
        manager,
      );
      const repository = manager.getRepository(CompanyUser);
      const previous = await repository.find({
        where: { user_id: actor.id, is_default: true },
        select: { company_id: true },
        order: { company_id: 'ASC' },
      });
      if (previous.length === 1 && previous[0].company_id === companyId) {
        return { company_id: companyId };
      }
      await repository.update(
        { user_id: actor.id, is_default: true },
        { is_default: false },
      );
      const result = await repository.update(
        { id: membership.membershipId, status: 'active' },
        { is_default: true },
      );
      if (!result.affected)
        throw new NotFoundException('Active company membership not found');
      await this.securityEventsService.log(
        {
          eventType: SecurityEventType.COMPANY_PREFERENCE_CHANGED,
          outcome: SecurityEventOutcome.SUCCESS,
          actor,
          companyId,
          oldValues: {
            is_default: previous.some((item) => item.company_id === companyId),
          },
          newValues: { is_default: true },
          context,
        },
        manager,
      );
      return { company_id: companyId };
    });
  }

  async addUserToCompany(
    userId: number,
    companyId: number,
    options?: {
      isDefault?: boolean;
      roleIds?: number[];
      roleNames?: string[];
      roleScopes?: Record<number, RoleAssignmentScopeDto>;
      actor?: AuthenticatedUser;
      context?: AuditRequestContext;
    },
    manager?: EntityManager,
  ): Promise<CompanyMembershipContext> {
    if (!manager) {
      return this.companyUserRepository.manager.transaction((tx) =>
        this.addUserToCompany(userId, companyId, options, tx),
      );
    }
    const companyRepository = this.getCompanyRepository(manager);
    const companyUserRepository = this.getCompanyUserRepository(manager);
    const companyUserRoleRepository =
      this.getCompanyUserRoleRepository(manager);
    const userRepository = this.getUserRepository(manager);

    const company = await companyRepository.findOne({
      where: { id: companyId, status: 'active' },
    });

    if (!company) {
      throw new NotFoundException('Company not found');
    }

    const datedAssignments = Object.values(options?.roleScopes ?? {}).some(
      (scope) => scope.valid_from !== undefined || scope.valid_to !== undefined,
    );
    if (datedAssignments) await lockCompanyAccess(manager, companyId);
    const administrators = datedAssignments
      ? await workingCompanyAdministratorIds(manager, companyId)
      : [];

    const user = await userRepository.findOne({
      where: { id: userId },
      select: ['id', 'user_type'],
      lock: { mode: 'pessimistic_write' },
    });

    if (!user) {
      throw new NotFoundException('User not found');
    }

    if (user.user_type === 'OWNER') {
      throw new BadRequestException(
        'OWNER users cannot be assigned to any company',
      );
    }

    const existingMembership = await companyUserRepository.findOne({
      where: { company_id: companyId, user_id: userId },
    });
    const previousMembership = existingMembership
      ? {
          status: existingMembership.status,
          is_default: existingMembership.is_default,
        }
      : null;

    let membership = existingMembership;
    if (!membership) {
      const hasOtherMemberships =
        (await companyUserRepository.count({
          where: { user_id: userId, status: 'active' },
        })) > 0;

      membership = companyUserRepository.create({
        company_id: companyId,
        user_id: userId,
        status: 'active',
        is_default: options?.isDefault ?? !hasOtherMemberships,
      });
      membership = await companyUserRepository.save(membership);
    } else if (membership.status !== 'active') {
      membership.status = 'active';
      membership.is_default = options?.isDefault ?? membership.is_default;
      membership = await companyUserRepository.save(membership);
    }

    if (membership.is_default) {
      await companyUserRepository.update(
        { user_id: userId },
        { is_default: false },
      );
      membership.is_default = true;
      membership = await companyUserRepository.save(membership);
    }

    const roleIds = new Set<number>();

    options?.roleIds?.forEach((roleId) => {
      if (roleId) {
        roleIds.add(roleId);
      }
    });

    if (options?.roleNames?.length) {
      const namedRoles = await this.resolveRolesByNamesForCompany(
        options.roleNames,
        companyId,
        manager,
      );
      namedRoles.forEach((role) => roleIds.add(role.id));
    }

    if (!roleIds.size) {
      await this.ensureDefaultCompanyRoles(companyId, ['EMPLOYEE'], manager);
      const viewerRole = await this.findRoleByNameForCompany(
        'EMPLOYEE',
        companyId,
        manager,
      );

      if (!viewerRole) {
        throw new NotFoundException('Default employee role not found');
      }

      roleIds.add(viewerRole.id);
    }

    const requestedRoles = await this.resolveRolesByIdsForCompany(
      Array.from(roleIds),
      companyId,
      manager,
    );
    if (
      options?.actor &&
      (options.roleIds?.length || options.roleNames?.length)
    ) {
      for (const role of requestedRoles)
        assertCanDelegatePermissions(
          options.actor,
          roleDelegatedPermissions(role),
          companyId,
        );
    }

    const existingAssignments = new Map<number, CompanyUserRole>();
    for (const roleId of roleIds) {
      const existingAssignment = await companyUserRoleRepository.findOne({
        where: {
          company_user_id: membership.id,
          role_id: roleId,
        },
      });
      if (existingAssignment)
        existingAssignments.set(roleId, existingAssignment);
    }
    const normalizedScopes = new Map<number, RoleAssignmentScopeValues>();
    for (const roleId of roleIds) {
      const scope = options?.roleScopes?.[roleId];
      if (!hasRoleAssignmentScope(scope)) continue;
      const existing = existingAssignments.get(roleId);
      normalizedScopes.set(
        roleId,
        await normalizeRoleAssignmentScope(
          manager,
          companyId,
          mergeRoleAssignmentScope(existing, scope),
          options?.actor,
        ),
      );
    }

    if (
      options?.actor &&
      (options.roleIds?.length || options.roleNames?.length)
    ) {
      for (const role of requestedRoles) {
        const scope =
          normalizedScopes.get(role.id) ?? existingAssignments.get(role.id);
        assertCanDelegateCompanyReach(
          options.actor,
          role.permissions ?? [],
          companyId,
          scope?.scope_type ?? role.default_scope_type,
          scope?.scope_ids,
        );
      }
    }

    const conflictWarnings = await getRoleAssignmentWarnings(
      companyUserRoleRepository.manager,
      membership.id,
      requestedRoles.map((role) => {
        const window =
          normalizedScopes.get(role.id) ?? existingAssignments.get(role.id);
        return {
          roleId: role.id,
          name: role.name,
          displayName: role.display_name,
          permissions: (role.permissions ?? []).map((p) => p.name),
          validFrom: window?.valid_from ?? null,
          validTo: window?.valid_to ?? null,
        };
      }),
    );

    for (const roleId of roleIds) {
      const existing = existingAssignments.get(roleId);
      const previous = existing ? roleAssignmentScopeSnapshot(existing) : null;
      const next = normalizedScopes.get(roleId) ?? previous;
      if (existing && normalizedScopes.has(roleId)) {
        Object.assign(existing, normalizedScopes.get(roleId));
        if (options?.actor) existing.assigned_by_user_id = options.actor.id;
        await companyUserRoleRepository.save(existing);
      } else if (!existing) {
        const scope = normalizedScopes.get(roleId);
        await companyUserRoleRepository.save(
          companyUserRoleRepository.create({
            company_user_id: membership.id,
            role_id: roleId,
            ...(scope ?? {}),
            ...(scope && options?.actor
              ? { assigned_by_user_id: options.actor.id }
              : {}),
          }),
        );
      }
      if (!existing || JSON.stringify(previous) !== JSON.stringify(next)) {
        await this.securityEventsService.log(
          {
            eventType: SecurityEventType.ROLE_ASSIGNED,
            outcome: SecurityEventOutcome.SUCCESS,
            actor: options?.actor,
            companyId,
            targetUserId: userId,
            targetCompanyUserId: membership.id,
            roleId,
            reason:
              next?.reason ||
              'Company role assigned during membership provisioning',
            oldValues: previous ? { role_id: roleId, ...previous } : null,
            newValues: {
              role_id: roleId,
              ...roleAssignmentScopeSnapshot(next ?? {}),
            },
            context: options?.context,
          },
          manager,
        );
      }
    }

    if (datedAssignments)
      await assertCompanyAdministrationPreserved(
        manager,
        companyId,
        administrators,
      );
    const membershipContext = await this.getMembershipContext(
      userId,
      companyId,
      manager,
    );

    if (
      !previousMembership ||
      previousMembership.status !== membership.status ||
      previousMembership.is_default !== membership.is_default
    ) {
      await this.securityEventsService.log(
        {
          eventType: SecurityEventType.COMPANY_MEMBERSHIP_ADDED,
          outcome: SecurityEventOutcome.SUCCESS,
          actor: options?.actor,
          companyId,
          targetUserId: userId,
          targetCompanyUserId: membership.id,
          reason: 'Company membership provisioned',
          oldValues: previousMembership,
          newValues: {
            status: membership.status,
            is_default: membership.is_default,
            roles: membershipContext.roles,
            ...(conflictWarnings.length
              ? { segregation_warnings: conflictWarnings }
              : {}),
          },
          context: options?.context,
        },
        manager,
      );
    }

    return { ...membershipContext, segregation_warnings: conflictWarnings };
  }

  async listRoleAssignments(companyId: number, userId: number) {
    const membership = await this.companyUserRepository.findOneBy({
      company_id: companyId,
      user_id: userId,
      status: 'active',
    });
    if (!membership)
      throw new NotFoundException('User is not a member of this company');
    const assignments = await this.companyUserRoleRepository.findBy({
      company_user_id: membership.id,
    });
    return assignments.map((assignment) => ({
      role_id: assignment.role_id,
      ...roleAssignmentScopeSnapshot(assignment),
    }));
  }

  async previewNewRoleAssignments(
    companyId: number,
    dto: EditCompanyUserRolesDto,
    actor: AuthenticatedUser,
  ) {
    const manager = this.companyUserRepository.manager;
    const byId = new Map(
      dto.assignments.map(({ role_id, ...scope }) => [role_id, scope]),
    );
    const roles = await this.resolveRolesByIdsForCompany(
      [...byId.keys()],
      companyId,
      manager,
    );
    const proposed = await Promise.all(
      roles.map(async (role) => {
        assertCanDelegatePermissions(
          actor,
          roleDelegatedPermissions(role),
          companyId,
        );
        const scope = await normalizeRoleAssignmentScope(
          manager,
          companyId,
          byId.get(role.id) ?? {},
          actor,
        );
        return {
          roleId: role.id,
          name: role.name,
          displayName: role.display_name,
          permissions: (role.permissions ?? []).map(
            (permission) => permission.name,
          ),
          validFrom: scope.valid_from,
          validTo: scope.valid_to,
        };
      }),
    );
    return { conflicts: evaluateRoleConflicts(proposed) };
  }

  async assignRole(
    companyId: number,
    userId: number,
    roleId: number,
    actor?: AuthenticatedUser,
    context?: AuditRequestContext,
    scope?: RoleAssignmentScopeDto,
  ): Promise<CompanyMembershipContext> {
    return this.companyUserRepository.manager.transaction(async (manager) => {
      const { conflicts } = await this.applyRoleChanges(
        manager,
        companyId,
        userId,
        { assignments: [{ ...scope, role_id: roleId }] },
        actor,
        context,
      );
      return {
        ...(await this.getMembershipContext(userId, companyId, manager)),
        segregation_warnings: conflicts,
      };
    });
  }

  async editRoleAssignments(
    companyId: number,
    userId: number,
    dto: EditCompanyUserRolesDto,
    actor: AuthenticatedUser,
    context?: AuditRequestContext,
    manager?: EntityManager,
  ) {
    const edit = (transaction: EntityManager) =>
      this.applyRoleChanges(
        transaction,
        companyId,
        userId,
        dto,
        actor,
        context,
      );
    return manager
      ? edit(manager)
      : this.companyUserRepository.manager.transaction(edit);
  }

  private async activeCompanyAccessEditor(
    manager: EntityManager,
    actor: AuthenticatedUser,
    companyId: number,
    userId: number,
  ) {
    const membership = await this.getMembershipContext(
      actor.id,
      companyId,
      manager,
    );
    const current = {
      ...actor,
      roles: membership.roles,
      permissions: membership.permissions,
      grants: membership.grants,
    };
    assertCompanyAccessEditor(current, companyId, userId);
    return current;
  }

  private async applyRoleChanges(
    manager: EntityManager,
    companyId: number,
    userId: number,
    dto: EditCompanyUserRolesDto,
    actor?: AuthenticatedUser,
    context?: AuditRequestContext,
  ) {
    if (actor?.scope === 'company') {
      assertCompanyAccessEditor(actor, companyId, userId);
    }
    if (!dto.preview) {
      await lockCompanyAccess(manager, companyId);
      if (actor?.scope === 'company') {
        actor = await this.activeCompanyAccessEditor(
          manager,
          actor,
          companyId,
          userId,
        );
      }
    }
    const membership = await manager.findOne(CompanyUser, {
      where: { company_id: companyId, user_id: userId, status: 'active' },
      ...(dto.preview ? {} : { lock: { mode: 'pessimistic_write' as const } }),
    });
    if (!membership)
      throw new NotFoundException('User is not a member of this company');

    const changes = new Map(
      dto.assignments.map(({ role_id, ...scope }) => [role_id, scope]),
    );
    const removed = new Set(dto.remove_role_ids ?? []);
    if (
      changes.size !== dto.assignments.length ||
      [...changes.keys()].some((id) => removed.has(id))
    ) {
      throw new BadRequestException(
        'A role can be changed or removed only once.',
      );
    }
    const roles = await this.resolveRolesByIdsForCompany(
      [...changes.keys()],
      companyId,
      manager,
    );
    const repository = manager.getRepository(CompanyUserRole);
    const current = await repository.find({
      where: { company_user_id: membership.id },
      relations: { role: { permissions: true } },
    });
    const existing = new Map(
      current.map((assignment) => [assignment.role_id, assignment]),
    );
    const proposed = await Promise.all(
      roles.map(async (role) => {
        assertCompanyScopedRoleAssignment(role);
        assertCanDelegatePermissions(
          actor,
          roleDelegatedPermissions(role),
          companyId,
        );
        const assignment = existing.get(role.id);
        const scope = changes.get(role.id);
        const window = hasRoleAssignmentScope(scope)
          ? await normalizeRoleAssignmentScope(
              manager,
              companyId,
              mergeRoleAssignmentScope(assignment, scope),
              actor,
            )
          : roleAssignmentScopeSnapshot(assignment ?? {});
        assertCanDelegateCompanyReach(
          actor,
          role.permissions ?? [],
          companyId,
          window.scope_type ?? role.default_scope_type,
          window.scope_ids,
        );
        return { role, assignment, window };
      }),
    );
    const removals = current.filter((item) => removed.has(item.role_id));
    for (const assignment of removals) {
      assertCanDelegateCompanyReach(
        actor,
        roleDelegatedPermissions(assignment.role),
        companyId,
        assignment.scope_type ?? assignment.role.default_scope_type,
        assignment.scope_ids,
      );
    }
    const conflicts = await getRoleAssignmentWarnings(
      manager,
      membership.id,
      proposed.map(({ role, window }) => ({
        roleId: role.id,
        name: role.name,
        displayName: role.display_name,
        permissions: (role.permissions ?? []).map(
          (permission) => permission.name,
        ),
        validFrom: window.valid_from,
        validTo: window.valid_to,
      })),
      removed,
    );
    const permissions = await manager.find(CompanyUserPermission, {
      where: { company_user_id: membership.id },
      relations: { permission: true },
    });
    const denies = await manager.find(CompanyUserPermissionDeny, {
      where: { company_user_id: membership.id },
      relations: { permission: true },
    });
    const before = companyMembershipAccess({
      ...membership,
      role_assignments: current,
      permission_assignments: permissions,
      permission_denies: denies,
    });
    const after = companyMembershipAccess({
      ...membership,
      role_assignments: [
        ...current.filter(
          (item) => !changes.has(item.role_id) && !removed.has(item.role_id),
        ),
        ...proposed.map(({ role, assignment, window }) =>
          repository.create({
            ...assignment,
            ...window,
            role,
            role_id: role.id,
          }),
        ),
      ],
      permission_assignments: permissions,
      permission_denies: denies,
    });
    const difference = (left: string[], right: string[]) =>
      left
        .filter(
          (name) =>
            !name.startsWith(DATA_SCOPE_PREFIX) && !right.includes(name),
        )
        .sort();
    const result = {
      conflicts,
      gained: difference(after.permissions, before.permissions),
      lost: difference(before.permissions, after.permissions),
    };
    if (dto.preview) return result;

    const administrators = await workingCompanyAdministratorIds(
      manager,
      companyId,
    );
    for (const assignment of removals) {
      await repository.delete(assignment.id);
      if (actor)
        await this.securityEventsService.log(
          {
            eventType: SecurityEventType.ROLE_REVOKED,
            outcome: SecurityEventOutcome.SUCCESS,
            actor,
            companyId,
            targetUserId: userId,
            targetCompanyUserId: membership.id,
            roleId: assignment.role_id,
            reason: dto.reason?.trim() || 'Company role removed',
            oldValues: {
              role_id: assignment.role_id,
              role_name: assignment.role.name,
              ...roleAssignmentScopeSnapshot(assignment),
            },
            context,
          },
          manager,
        );
    }
    for (const { role, assignment, window } of proposed) {
      const previous = assignment && roleAssignmentScopeSnapshot(assignment);
      if (previous && JSON.stringify(previous) === JSON.stringify(window))
        continue;
      await repository.save(
        repository.create({
          ...(assignment ? { id: assignment.id } : {}),
          company_user_id: membership.id,
          role_id: role.id,
          ...window,
          assigned_by_user_id:
            actor?.id ?? assignment?.assigned_by_user_id ?? null,
        }),
      );
      if (actor)
        await this.securityEventsService.log(
          {
            eventType: SecurityEventType.ROLE_ASSIGNED,
            outcome: SecurityEventOutcome.SUCCESS,
            actor,
            companyId,
            targetUserId: userId,
            targetCompanyUserId: membership.id,
            roleId: role.id,
            reason:
              dto.reason?.trim() ||
              window.reason ||
              'Company role assigned or updated',
            context,
            ...(previous
              ? { oldValues: { role_id: role.id, ...previous } }
              : {}),
            newValues: {
              role_id: role.id,
              role_name: role.name,
              ...window,
              segregation_warnings: conflicts,
            },
          },
          manager,
        );
    }
    await assertCompanyAdministrationPreserved(
      manager,
      companyId,
      administrators,
    );
    return result;
  }

  async revokeRole(
    companyId: number,
    userId: number,
    roleId: number,
    actor?: AuthenticatedUser,
    context?: AuditRequestContext,
  ): Promise<CompanyMembershipContext> {
    assertCompanyAccessEditor(actor, companyId, userId);
    return this.companyUserRepository.manager.transaction(async (manager) => {
      await this.applyRoleChanges(
        manager,
        companyId,
        userId,
        { assignments: [], remove_role_ids: [roleId] },
        actor,
        context,
      );
      return this.getMembershipContext(userId, companyId, manager);
    });
  }

  async touchMembership(membershipId: number): Promise<void> {
    await this.companyUserRepository.update(membershipId, {
      last_accessed_at: new Date(),
    });
  }

  async removeUserFromCompany(
    companyId: number,
    userId: number,
    actor: AuthenticatedUser,
    context?: AuditRequestContext,
    manager?: EntityManager,
  ): Promise<{ message: string }> {
    assertCompanyAccessEditor(actor, companyId, userId);
    if (!manager) {
      return this.companyUserRepository.manager.transaction((transaction) =>
        this.removeUserFromCompany(
          companyId,
          userId,
          actor,
          context,
          transaction,
        ),
      );
    }
    await lockCompanyAccess(manager, companyId);
    actor = await this.activeCompanyAccessEditor(
      manager,
      actor,
      companyId,
      userId,
    );
    const repository = manager.getRepository(CompanyUser);
    const membership = await repository.findOne({
      where: {
        company_id: companyId,
        user_id: userId,
        status: 'active',
      },
      relations: {
        role_assignments: { role: { permissions: true } },
        permission_assignments: { permission: true },
        permission_denies: { permission: true },
      },
    });

    if (!membership) {
      throw new NotFoundException('User is not a member of this company');
    }

    await assertReplacementAdministrator(manager, companyId, membership.id);
    this.assertCanDelegateMembershipAccess(actor, membership);
    const activeMembershipCount = await repository.count({
      where: { company_id: companyId, status: 'active' },
    });

    if (activeMembershipCount <= 1) {
      throw new BadRequestException(
        'Cannot remove the last active user from the company',
      );
    }

    const oldValues = {
      status: membership.status,
      is_default: membership.is_default,
    };
    membership.status = 'inactive';
    membership.is_default = false;
    await repository.save(membership);
    await this.revokeAllUserSessions(userId, manager);
    await this.securityEventsService.log(
      {
        eventType: SecurityEventType.COMPANY_MEMBERSHIP_REMOVED,
        outcome: SecurityEventOutcome.SUCCESS,
        actor,
        companyId,
        targetUserId: userId,
        targetCompanyUserId: membership.id,
        oldValues,
        reason: 'Company access deactivated',
        newValues: {
          status: 'inactive',
          is_default: false,
        },
        context,
      },
      manager,
    );

    return { message: 'User removed from company successfully' };
  }

  private assertCanDelegateMembershipAccess(
    actor: AuthenticatedUser,
    membership: CompanyUser,
  ) {
    for (const assignment of activeCompanyRoleAssignments(membership)) {
      assertCanDelegateCompanyReach(
        actor,
        roleDelegatedPermissions(assignment.role),
        membership.company_id,
        assignment.scope_type ?? assignment.role.default_scope_type,
        assignment.scope_ids,
      );
    }
    for (const assignment of membership.permission_assignments ?? []) {
      if (!assignment.permission || !isAssignmentActive(assignment)) continue;
      assertCanDelegateCompanyReach(
        actor,
        [assignment.permission],
        membership.company_id,
        assignment.scope_type,
        assignment.scope_ids,
      );
    }
  }

  async canDeactivateCompanyMembership(
    actor: AuthenticatedUser,
    companyId: number,
    userId: number,
  ): Promise<boolean> {
    try {
      assertCompanyAccessEditor(actor, companyId, userId);
      const membership = await this.companyUserRepository.findOne({
        where: { company_id: companyId, user_id: userId, status: 'active' },
        relations: {
          role_assignments: { role: { permissions: true } },
          permission_assignments: { permission: true },
          permission_denies: { permission: true },
        },
      });
      if (!membership) return false;
      this.assertCanDelegateMembershipAccess(actor, membership);
      return true;
    } catch (error) {
      if (error instanceof ForbiddenException) return false;
      throw error;
    }
  }

  async findCompanyUserContext(
    companyId: number,
    userId: number,
  ): Promise<CompanyMembershipContext> {
    return this.getMembershipContext(userId, companyId);
  }

  async findCurrentCompany(userId: number, companyId: number) {
    await this.getMembershipContext(userId, companyId);
    return this.findOneCompany(companyId);
  }

  private async findManagedCompany(companyId: number, manager?: EntityManager) {
    const company = await this.getCompanyRepository(manager).findOne({
      where: { id: companyId, status: Not('deleted') },
      ...(manager && { lock: { mode: 'pessimistic_write' as const } }),
    });

    if (!company) {
      throw new NotFoundException('Company not found');
    }
    return company;
  }

  async findOneCompany(companyId: number) {
    const company = await this.findManagedCompany(companyId);
    const activeUsersCount = await this.companyUserRepository.count({
      where: { company_id: company.id, status: 'active' },
    });

    return {
      data: this.buildCompanyResponse(company, {
        activeUsersCount,
      }),
    };
  }

  private changeCompany(companyId: number, change: (company: Company) => void) {
    return this.companyRepository.manager.transaction(async (manager) => {
      const company = await this.findManagedCompany(companyId, manager);
      change(company);
      return manager.save(company);
    });
  }

  async updateCompany(companyId: number, dto: UpdateCompanyDto) {
    const saved = await this.changeCompany(companyId, (company) => {
      const requestedName = dto.company_name ?? dto.name;

      if (requestedName !== undefined) {
        const name = requestedName.trim();

        if (!name) {
          throw new BadRequestException('Company name cannot be empty');
        }

        company.name = name;
      }

      if (dto.metadata !== undefined) {
        this.assertValidTimezoneMetadata(dto.metadata);
        company.metadata = this.mergeCompanyMetadataForWrite(
          company.metadata,
          dto.metadata,
        );
      }
    });

    return {
      message: 'Company updated successfully',
      data: this.buildCompanyResponse(saved),
    };
  }

  async getSignInBranding(companyId: number) {
    return this.companyRepository.manager.transaction(
      'REPEATABLE READ',
      async (manager) => {
        const company = await manager.findOne(Company, {
          where: { id: companyId, status: Not('deleted') },
        });
        if (!company) throw new NotFoundException('Company not found');
        return this.signInBranding(
          company,
          await this.signInBrandingVersion(manager, companyId),
        );
      },
    );
  }

  private async signInBrandingVersion(manager: EntityManager, id: number) {
    const [row] = await manager.query<{ version: string }[]>(
      'SELECT EXTRACT(EPOCH FROM updated_at)::text AS version FROM companies WHERE id = $1',
      [id],
    );
    return row.version;
  }

  private signInBranding(company: Company, version: string) {
    const settings = company.metadata?.sign_in_branding as
      | Partial<CompanySignInBrandingDto>
      | undefined;
    return {
      version,
      enabled: settings?.enabled === true,
      logo_url: typeof settings?.logo_url === 'string' ? settings.logo_url : '',
      support_email:
        typeof settings?.support_email === 'string'
          ? settings.support_email
          : '',
    };
  }

  async updateSignInBranding(
    companyId: number,
    dto: CompanySignInBrandingDto,
    actor: AuthenticatedUser,
    context: AuditRequestContext,
  ) {
    return this.companyRepository.manager.transaction(async (manager) => {
      const company = await this.findManagedCompany(companyId, manager);
      const current = this.signInBranding(
        company,
        await this.signInBrandingVersion(manager, companyId),
      );
      if (current.version !== dto.version) {
        throw new ConflictException(
          'Company settings have changed. Reload them before saving.',
        );
      }
      const settings = {
        enabled: dto.enabled,
        logo_url: dto.logo_url,
        support_email: dto.support_email,
      };
      const changedFields = (
        Object.keys(settings) as (keyof typeof settings)[]
      ).filter((field) => settings[field] !== current[field]);
      if (!changedFields.length) return current;
      if (
        dto.logo_url &&
        changedFields.includes('logo_url') &&
        (!/^\/uploads\/(?:[\w-]+\/)*[\w.-]+\.(?:png|jpe?g|webp)$/i.test(
          dto.logo_url,
        ) ||
          dto.logo_url.includes('..'))
      ) {
        throw new BadRequestException(
          'Use a public PNG, JPEG, or WebP path under /uploads/.',
        );
      }
      const candidate = publicCompanySignInBrand(company.name, {
        sign_in_branding: { ...settings, enabled: true },
      });
      if (dto.support_email && !candidate?.supportEmail) {
        throw new BadRequestException('Enter a valid public support email.');
      }
      await manager.query(
        `UPDATE companies SET updated_at=clock_timestamp(),
           metadata=((CASE WHEN jsonb_typeof(metadata::jsonb)='object' THEN metadata::jsonb ELSE '{}'::jsonb END)
             || jsonb_build_object('sign_in_branding', $2::jsonb))::json
           WHERE id=$1`,
        [companyId, JSON.stringify(settings)],
      );
      await this.securityEventsService.log(
        {
          eventType: SecurityEventType.COMPANY_SIGN_IN_BRANDING_UPDATED,
          outcome: SecurityEventOutcome.SUCCESS,
          actor,
          companyId,
          resourceType: 'company',
          resourceId: companyId,
          oldValues: { enabled: current.enabled },
          newValues: { enabled: settings.enabled },
          metadata: { changedFields, reason: dto.reason },
          context,
        },
        manager,
      );
      return {
        ...settings,
        version: await this.signInBrandingVersion(manager, companyId),
      };
    });
  }

  async findCompanyModules(companyId: number) {
    const company = await this.findManagedCompany(companyId);

    return {
      data: this.buildCompanyModules(company.metadata),
    };
  }

  async updateCompanyModules(
    companyId: number,
    dto: UpdateCompanyModulesDto,
    actor: AuthenticatedUser,
    context?: AuditRequestContext,
  ) {
    const saved = await this.companyRepository.manager.transaction(
      async (manager) => {
        const company = await this.findManagedCompany(companyId, manager);
        const previous = resolveCompanyModules(company.metadata);
        company.metadata = this.mergeCompanyMetadataForWrite(company.metadata, {
          modules: dto,
        });
        const value = await manager.save(company);
        await this.securityEventsService.log(
          {
            eventType: SecurityEventType.COMPANY_MODULES_UPDATED,
            outcome: SecurityEventOutcome.SUCCESS,
            companyId,
            actor,
            resourceType: 'company',
            resourceId: companyId,
            oldValues: previous,
            newValues: resolveCompanyModules(value.metadata),
            context,
          },
          manager,
        );
        return value;
      },
    );

    return {
      message: 'Company modules updated successfully',
      data: this.buildCompanyResponse(saved),
    };
  }

  async activateCompany(companyId: number) {
    return this.changeCompanyStatus(companyId, 'active');
  }

  async suspendCompany(companyId: number) {
    return this.changeCompanyStatus(companyId, 'suspended');
  }

  async deleteCompany(
    companyId: number,
    actor: AuthenticatedUser,
    context: AuditRequestContext,
  ) {
    return this.companyRepository.manager.transaction(async (manager) => {
      const company = await this.findManagedCompany(companyId, manager);
      const previousStatus = company.status;
      company.status = 'deleted';
      await manager.save(company);
      await manager.update(
        EmployeeInvitation,
        { companyId, status: EmployeeInvitationStatus.PENDING },
        { status: EmployeeInvitationStatus.CANCELLED },
      );
      await manager.update(
        AuthSession,
        { company_id: companyId, revoked_at: IsNull() },
        {
          revoked_at: new Date(),
          revocation_reason: 'company_deleted',
        },
      );
      await this.securityEventsService.log(
        {
          eventType: SecurityEventType.COMPANY_DELETED,
          outcome: SecurityEventOutcome.SUCCESS,
          actor,
          companyId,
          resourceType: 'company',
          resourceId: company.id,
          oldValues: { status: previousStatus },
          newValues: { status: company.status },
          context,
        },
        manager,
      );
      return { message: 'Company deleted successfully' };
    });
  }

  async addExistingUserToCurrentCompany(
    companyId: number,
    dto: AddCompanyUserDto,
    actor?: AuthenticatedUser,
    context?: AuditRequestContext,
  ) {
    const existingMembership = await this.companyUserRepository.findOne({
      where: { company_id: companyId, user_id: dto.user_id, status: 'active' },
    });

    if (existingMembership) {
      throw new ConflictException('User is already active in this company');
    }

    return this.addUserToCompany(dto.user_id, companyId, {
      isDefault: dto.is_default,
      roleIds: dto.role_ids,
      roleNames: dto.role_names,
      roleScopes: roleAssignmentScopesById(dto.role_scopes, dto.role_ids ?? []),
      actor,
      context,
    });
  }

  async assignPermission(
    companyId: number,
    userId: number,
    dto: AssignCompanyUserPermissionDto,
    actor?: AuthenticatedUser,
    context?: AuditRequestContext,
  ) {
    return this.changeDirectPermission(
      companyId,
      userId,
      dto.permission_id,
      dto,
      actor,
      context,
    );
  }

  async revokePermission(
    companyId: number,
    userId: number,
    permissionId: number,
    actor?: AuthenticatedUser,
    context?: AuditRequestContext,
  ) {
    return this.changeDirectPermission(
      companyId,
      userId,
      permissionId,
      null,
      actor,
      context,
    );
  }

  private async changeDirectPermission(
    companyId: number,
    userId: number,
    permissionId: number,
    assignment: RoleAssignmentScopeDto | null,
    actor?: AuthenticatedUser,
    context?: AuditRequestContext,
  ) {
    const decision = companyPermissionDecision(
      actor,
      [['company_users:update']],
      'company',
    );
    if (companyId !== decision.companyId || actor?.id === userId) {
      throw new ForbiddenException(
        'A different user in the active company is required',
      );
    }
    const permission = await this.permissionRepository.findOne({
      where: { id: permissionId },
    });
    if (!permission) throw new NotFoundException('Permission not found');
    assertCompanyScopedPermissionAssignment(permission);

    if (permission.name === 'payroll:salary-approve') {
      if (assignment && hasRoleAssignmentScope(assignment)) {
        throw new BadRequestException(
          'Use salary approver management for this permission',
        );
      }
      const membership = await this.companyUserRepository.findOneBy({
        company_id: companyId,
        user_id: userId,
        status: 'active',
      });
      if (!membership)
        throw new NotFoundException('User is not a member of this company');
      await this.changeSalaryApproverGrants(
        actor,
        [membership.id],
        assignment !== null,
        context,
      );
      return this.getMembershipContext(userId, companyId);
    }
    if (assignment && permission.name.startsWith(DATA_SCOPE_PREFIX)) {
      throw new BadRequestException('Set reach on the permission assignment');
    }
    if (!hasCompanyAdminDelegation(actor, companyId)) {
      const delegableBy = [permission.name];
      if (permission.name === 'hr_notifications:receive')
        delegableBy.push('notifications:settings-update');
      if (permission.name === 'privacy_requests:manage')
        delegableBy.push('privacy_requests:assign-access');
      if (permission.name.startsWith(DATA_SCOPE_PREFIX))
        delegableBy[0] = 'company_users:update';
      companyPermissionDecision(actor, [delegableBy], 'company');
    }

    await this.companyUserPermissionRepository.manager.transaction(
      async (manager) => {
        await lockCompanyAccess(manager, companyId);
        const administrators = await workingCompanyAdministratorIds(
          manager,
          companyId,
        );
        const membership = await manager.getRepository(CompanyUser).findOne({
          where: { company_id: companyId, user_id: userId, status: 'active' },
          lock: { mode: 'pessimistic_write' },
        });
        if (!membership)
          throw new NotFoundException('User is not a member of this company');
        const repository = manager.getRepository(CompanyUserPermission);
        const criteria = {
          company_user_id: membership.id,
          permission_id: permissionId,
        };
        const current = await repository.findOneBy(criteria);
        const snapshot = (values: RoleAssignmentScopeValues) => ({
          permission_id: permissionId,
          permission_name: permission.name,
          ...roleAssignmentScopeSnapshot(values),
        });
        let next: RoleAssignmentScopeValues | null = null;
        if (assignment) {
          if (current?.scope_type && !hasRoleAssignmentScope(assignment))
            return;
          const requested = mergeRoleAssignmentScope(current, assignment);
          next = await normalizeRoleAssignmentScope(
            manager,
            companyId,
            {
              ...requested,
              scope_type: requested.scope_type ?? 'company',
            },
            actor,
          );
          await repository.save(
            repository.create({
              ...current,
              ...criteria,
              ...next,
              assigned_by_user_id: actor?.id,
            }),
          );
        } else {
          if (!current) return;
          await repository.remove(current);
        }
        await assertCompanyAdministrationPreserved(
          manager,
          companyId,
          administrators,
        );
        await this.securityEventsService.log(
          {
            eventType: assignment
              ? SecurityEventType.DIRECT_PERMISSION_ASSIGNED
              : SecurityEventType.DIRECT_PERMISSION_REVOKED,
            outcome: SecurityEventOutcome.SUCCESS,
            actor,
            companyId,
            targetUserId: userId,
            targetCompanyUserId: membership.id,
            permissionId,
            oldValues: current ? snapshot(current) : undefined,
            newValues: next ? snapshot(next) : undefined,
            reason:
              next?.reason ??
              (assignment
                ? 'Direct permission assigned or updated'
                : 'Direct permission removed'),
            context,
          },
          manager,
        );
      },
    );

    return this.getMembershipContext(userId, companyId);
  }

  async changeSalaryApproverGrants(
    actor: AuthenticatedUser | undefined,
    membershipIds: number[],
    assign: boolean,
    context?: AuditRequestContext,
  ): Promise<void> {
    const { companyId } = authorizeCompanyAction(
      actor,
      'payroll.salary-approver.manage',
    );
    const ids = [...new Set(membershipIds)];
    if (!ids.length) return;

    await this.companyUserRepository.manager.transaction(async (manager) => {
      await lockCompanyAccess(manager, companyId);
      const permission = await manager.getRepository(Permission).findOneBy({
        name: 'payroll:salary-approve',
      });
      if (!permission)
        throw new NotFoundException('Salary approval permission not found');
      assertCompanyScopedPermissionAssignment(permission);

      const members = await manager
        .getRepository(CompanyUser)
        .createQueryBuilder('membership')
        .innerJoin('membership.user', 'account')
        .where('membership.company_id = :companyId', { companyId })
        .andWhere('membership.id IN (:...ids)', { ids })
        .andWhere('membership.status = :status AND account.status = :status', {
          status: 'active',
        })
        .orderBy('membership.id', 'ASC')
        .setLock('pessimistic_write', undefined, ['membership'])
        .getMany();
      if (members.length !== ids.length)
        throw new NotFoundException(
          'Select active members of the current company',
        );

      const grants = manager.getRepository(CompanyUserPermission);
      for (const member of members) {
        const key = {
          company_user_id: member.id,
          permission_id: permission.id,
        };
        const existing = await grants.findOneBy(key);
        if (actor!.id === member.user_id)
          throw new ForbiddenException(
            'You cannot change your own salary approval access',
          );
        if (assign) {
          if (
            existing?.scope_type === 'company' &&
            isAssignmentActive(existing)
          )
            continue;
          await grants.save(
            grants.create({
              ...existing,
              ...key,
              scope_type: 'company',
              scope_ids: null,
              valid_from: null,
              valid_to: null,
              assigned_by_user_id: actor!.id,
              reason: 'Salary approver assignment',
            }),
          );
        } else {
          if (!existing) continue;
          await grants.delete(key);
        }
        const values = {
          permission_id: permission.id,
          permission_name: permission.name,
          scope_type: assign ? 'company' : existing?.scope_type,
        };
        await this.securityEventsService.log(
          {
            eventType: assign
              ? SecurityEventType.DIRECT_PERMISSION_ASSIGNED
              : SecurityEventType.DIRECT_PERMISSION_REVOKED,
            outcome: SecurityEventOutcome.SUCCESS,
            actor,
            companyId,
            targetUserId: member.user_id,
            targetCompanyUserId: member.id,
            permissionId: permission.id,
            reason: assign
              ? 'Salary approver assignment'
              : 'Salary approver access removed',
            oldValues: existing
              ? {
                  ...values,
                  scope_type: existing.scope_type,
                  valid_from: existing.valid_from,
                  valid_to: existing.valid_to,
                }
              : null,
            newValues: assign ? values : null,
            context,
          },
          manager,
        );
      }
    });
  }

  async getCurrentCompanyOnboardingStatus(companyId: number) {
    const company = await this.findManagedCompany(companyId);

    const [
      activeUsersCount,
      branchesCount,
      departmentsCount,
      employeesCount,
      activeAttendancePolicyCount,
      defaultTimetableCount,
      attendanceDevicesCount,
    ] = await Promise.all([
      this.companyUserRepository.count({
        where: { company_id: companyId, status: 'active' },
      }),
      this.branchRepository.count({
        where: { company_id: companyId, status: 'active' },
      }),
      this.departmentRepository.count({
        where: { company_id: companyId, status: 'active' },
      }),
      this.employeeRepository
        .createQueryBuilder('employee')
        .innerJoin('employee.company_user', 'companyUser')
        .where('companyUser.company_id = :companyId', { companyId })
        .getCount(),
      this.attendancePolicyRepository.count({
        where: { company_id: companyId, is_active: true },
      }),
      this.timetableRepository.count({
        where: {
          companyId,
          isDefault: true,
          status: TimetableStatusEnum.ACTIVE,
        },
      }),
      this.attendanceDeviceRepository.count({
        where: { companyId, status: AttendanceDeviceStatusEnum.ACTIVE },
      }),
    ]);

    const checks = [
      {
        code: 'COMPANY_CREATED',
        label: 'Company profile created',
        complete: true,
        count: 1,
        required: true,
      },
      {
        code: 'ADMIN_USER_CONFIGURED',
        label: 'At least one active company user exists',
        complete: activeUsersCount > 0,
        count: activeUsersCount,
        required: true,
      },
      {
        code: 'BRANCH_CONFIGURED',
        label: 'At least one active branch exists',
        complete: branchesCount > 0,
        count: branchesCount,
        required: true,
      },
      {
        code: 'DEPARTMENT_CONFIGURED',
        label: 'At least one active department exists',
        complete: departmentsCount > 0,
        count: departmentsCount,
        required: true,
      },
      {
        code: 'EMPLOYEE_CONFIGURED',
        label: 'At least one employee exists',
        complete: employeesCount > 0,
        count: employeesCount,
        required: true,
      },
      {
        code: 'ACTIVE_ATTENDANCE_POLICY_CONFIGURED',
        label: 'Active attendance policy configured',
        complete: activeAttendancePolicyCount > 0,
        count: activeAttendancePolicyCount,
        required: true,
      },
      {
        code: 'DEFAULT_TIMETABLE_CONFIGURED',
        label: 'Default active timetable configured',
        complete: defaultTimetableCount > 0,
        count: defaultTimetableCount,
        required: true,
      },
      {
        code: 'ATTENDANCE_DEVICE_CONFIGURED',
        label: 'At least one active attendance device configured',
        complete: attendanceDevicesCount > 0,
        count: attendanceDevicesCount,
        required: false,
      },
    ];

    const requiredChecks = checks.filter((item) => item.required);
    const completedRequiredChecks = requiredChecks.filter(
      (item) => item.complete,
    );
    const missing = checks
      .filter((item) => item.required && !item.complete)
      .map((item) => item.label);
    const warnings = checks
      .filter((item) => !item.required && !item.complete)
      .map((item) => item.label);
    const completionPercentage = Math.round(
      (completedRequiredChecks.length / requiredChecks.length) * 100,
    );

    return {
      company: {
        id: company.id,
        name: company.name,
        slug: company.slug,
        status: company.status,
      },
      is_complete: missing.length === 0,
      completion_percentage: completionPercentage,
      counts: {
        active_users: activeUsersCount,
        branches: branchesCount,
        departments: departmentsCount,
        employees: employeesCount,
        active_attendance_policies: activeAttendancePolicyCount,
        default_timetables: defaultTimetableCount,
        active_attendance_devices: attendanceDevicesCount,
      },
      missing,
      warnings,
      checks,
      next_steps: this.buildCompanyOnboardingNextSteps(checks),
    };
  }

  private async changeCompanyStatus(companyId: number, status: string) {
    const saved = await this.changeCompany(companyId, (company) => {
      company.status = status;
    });

    return {
      message: `Company ${status} successfully`,
      data: this.buildCompanyResponse(saved),
    };
  }

  private buildCompanyOnboardingNextSteps(
    checks: Array<{
      code: string;
      label: string;
      complete: boolean;
      required: boolean;
    }>,
  ) {
    const actions: Record<string, string> = {
      ADMIN_USER_CONFIGURED: 'Add at least one active company user.',
      BRANCH_CONFIGURED: 'Create at least one branch.',
      DEPARTMENT_CONFIGURED: 'Create at least one department.',
      EMPLOYEE_CONFIGURED: 'Register employees.',
      ACTIVE_ATTENDANCE_POLICY_CONFIGURED:
        'Create and activate an attendance policy.',
      DEFAULT_TIMETABLE_CONFIGURED: 'Create one active default work schedule.',
      ATTENDANCE_DEVICE_CONFIGURED:
        'Add attendance devices if biometric/device attendance is required.',
    };

    return checks
      .filter((item) => !item.complete)
      .map((item) => ({
        code: item.code,
        label: item.label,
        required: item.required,
        action: actions[item.code] ?? 'Complete this setup item.',
      }));
  }

  async findCompanyUsersPaginated(
    companyId: number,
    query: PaginationDto,
    options: { excludeOwners?: boolean } = {},
  ) {
    const {
      page = 1,
      limit = 20,
      sortBy = 'created_at',
      sortOrder = SortDirection.DESC,
      search,
    } = query;

    const qb = this.companyUserRepository
      .createQueryBuilder('membership')
      .innerJoinAndSelect('membership.user', 'user')
      .innerJoinAndSelect('membership.company', 'company')
      .leftJoinAndSelect('membership.employee', 'employee')
      .leftJoinAndSelect('membership.role_assignments', 'roleAssignments')
      .leftJoinAndSelect('roleAssignments.role', 'roles')
      .leftJoinAndSelect('roles.permissions', 'rolePermissions')
      .leftJoinAndSelect(
        'membership.permission_assignments',
        'permissionAssignments',
      )
      .leftJoinAndSelect('permissionAssignments.permission', 'permissions')
      .leftJoinAndSelect('membership.permission_denies', 'deny')
      .leftJoinAndSelect('deny.permission', 'deniedPermission')
      .where('membership.company_id = :companyId', { companyId })
      .andWhere('membership.status = :status', { status: 'active' });

    if (options.excludeOwners) {
      // Platform owner accounts can hold company memberships; company admins
      // should only see the company's own users.
      qb.andWhere("user.user_type <> 'OWNER'");
    }

    if (search?.trim()) {
      const term = `%${search.trim()}%`;
      qb.andWhere(
        '(user.first_name LIKE :term OR ' +
          'user.last_name LIKE :term OR ' +
          'user.email LIKE :term OR ' +
          'user.phone LIKE :term OR ' +
          'user.user_no LIKE :term)',
        { term },
      );
    }

    const allowedSortFields = [
      'id',
      'user_no',
      'first_name',
      'last_name',
      'email',
      'phone',
      'status',
      'created_at',
      'updated_at',
    ];

    const safeSortBy = allowedSortFields.includes(sortBy)
      ? sortBy
      : 'created_at';
    const direction = sortOrder === SortDirection.ASC ? 'ASC' : 'DESC';

    qb.orderBy(`user.${safeSortBy}`, direction);

    const skip = (page - 1) * limit;
    const [items, total] = await qb.skip(skip).take(limit).getManyAndCount();

    const data = await Promise.all(
      items.map(async (membership) => {
        const resolvedAvatar =
          await this.defaultAvatarsService.resolveEmployeeProfileAvatar(
            companyId,
            membership.employee,
          );

        return {
          id: membership.user.id,
          company_user_id: membership.id,
          user_no: membership.user.user_no,
          first_name: membership.user.first_name,
          last_name: membership.user.last_name,
          phone: membership.user.phone,
          email: membership.user.email,
          profile_photo_url: resolvedAvatar.profile_photo_url,
          uploaded_profile_photo_url: resolvedAvatar.uploaded_profile_photo_url,
          profile_photo_source: resolvedAvatar.profile_photo_source,
          default_avatar_id: resolvedAvatar.default_avatar_id,
          status: membership.user.status,
          is_email_verified: membership.user.is_email_verified,
          is_two_factor_enabled: membership.user.is_two_factor_enabled,
          last_login_at: membership.user.last_login_at,
          last_login_ip: membership.user.last_login_ip,
          created_at: membership.user.created_at,
          updated_at: membership.user.updated_at,
          roles:
            membership.role_assignments?.map((assignment) => ({
              id: assignment.role.id,
              name: assignment.role.name,
              display_name: assignment.role.display_name,
              permissions:
                assignment.role.permissions?.map((permission) => ({
                  id: permission.id,
                  name: permission.name,
                  display_name: permission.display_name,
                })) ?? [],
            })) ?? [],
          direct_permissions:
            membership.permission_assignments?.map((assignment) => ({
              id: assignment.permission.id,
              name: assignment.permission.name,
              display_name: assignment.permission.display_name,
            })) ?? [],
          permission_names: this.getMembershipPermissions(membership),
        };
      }),
    );

    return {
      data,
      meta: {
        totalItems: total,
        itemCount: items.length,
        itemsPerPage: limit,
        totalPages: Math.ceil(total / limit),
        currentPage: page,
        hasNextPage: page * limit < total,
        hasPreviousPage: page > 1,
      },
    };
  }
}
