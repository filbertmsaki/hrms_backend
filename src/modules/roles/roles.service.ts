import {
  COMPANY_ROLE_SEEDS,
  DEPRECATED_COMPANY_ROLE_NAMES,
} from '../../modules/roles/company-role-catalog';
import { PLATFORM_ROLE_SEEDS } from '../../modules/roles/platform-role-catalog';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { getRoleAssignmentWarnings } from '../companies/role-conflicts';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { PaginationDto, SortDirection } from '../../common/dto/pagination.dto';
import { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import { AuditRequestContext } from '../../common/interfaces/audit-request-context.interface';
import {
  assertCanDelegatePermissions,
  assertCanDelegateCompanyReach,
  assertPermissionsMatchRoleScope,
} from '../../common/utils/permission-scope.util';
import { companyPermissionDecision } from '../../common/authorization/company-action-authorization';
import {
  assertCanManageScopedRbacRecord,
  ensureCompanyScopedActor,
  resolveScopedRbacCompanyId,
} from '../../common/utils/scoped-rbac.util';
import {
  assertCanCreateSystemGeneratedRbacRecord,
  assertCanMutateSystemGeneratedRbacRecord,
  hasOwnerRole,
} from '../../common/utils/system-generated-rbac.util';
import { Company } from '../companies/entities/company.entity';
import { CompanyUser } from '../companies/entities/company-user.entity';
import { CompanyUserRole } from '../companies/entities/company-user-role.entity';
import { CompaniesService } from '../companies/companies.service';
import {
  assertCompanyAdministrationPreserved,
  lockCompanyAccess,
  workingCompanyAdministratorIds,
} from '../companies/company-administrator-protection';
import { Permission } from '../permissions/entities/permission.entity';
import { CreateRoleDto } from './dtos/create-role.dto';
import { UpdateRoleDto } from './dtos/update-role.dto';
import { Role } from './entities/role.entity';
import { RoleAuditActionEnum } from './enums/role-audit-action.enum';
import { RoleAuditService } from './services/role-audit.service';
import { DefaultAvatarsService } from '../hr/default-avatars/default-avatars.service';
import { SecurityEventsService } from '../security/security-events.service';
import { SecurityEventType } from '../security/enums/security-event-type.enum';
import { SecurityEventOutcome } from '../security/enums/security-event-outcome.enum';
import { RoleAssignmentScopeDto } from '../companies/dtos/assign-company-user-role.dto';
import {
  hasRoleAssignmentScope,
  mergeRoleAssignmentScope,
  normalizeRoleAssignmentScope,
  roleAssignmentScopeSnapshot,
} from '../companies/role-assignment-scope';
import {
  activeRoleAssignmentSql,
  DATA_SCOPE_PREFIX,
  isAssignmentActive,
  roleDelegatedPermissions,
} from '../../common/utils/access-grants.util';

function assertNoReachPermissions(permissions: Array<{ name: string }>) {
  if (permissions.some(({ name }) => name.startsWith(DATA_SCOPE_PREFIX)))
    throw new BadRequestException("Set the role's default reach instead");
}

/** Validates that the actor may delegate the requested default reach. */
function resolveDefaultScope(
  value: string | null | undefined,
  companyId: number | null,
  actor: AuthenticatedUser | undefined,
): string | null {
  if (!value) return null;
  if (companyId === null)
    throw new BadRequestException(
      'Only company roles can have a default reach',
    );
  assertCanDelegatePermissions(
    actor,
    [{ name: `${DATA_SCOPE_PREFIX}${value}` }],
    companyId,
  );
  return value;
}

const reservedRoleNames = new Set([
  ...[...COMPANY_ROLE_SEEDS, ...PLATFORM_ROLE_SEEDS].map((role) => role.name),
  ...DEPRECATED_COMPANY_ROLE_NAMES,
]);

function assertCustomRoleName(name: string) {
  if (reservedRoleNames.has(name.trim().toUpperCase()))
    throw new ForbiddenException(
      'This role name is reserved for a system role',
    );
}

@Injectable()
export class RolesService {
  constructor(
    @InjectRepository(Role)
    private readonly rolesRepository: Repository<Role>,
    @InjectRepository(Permission)
    private readonly permissionsRepository: Repository<Permission>,
    @InjectRepository(Company)
    private readonly companyRepository: Repository<Company>,
    @InjectRepository(CompanyUser)
    private readonly companyUserRepository: Repository<CompanyUser>,
    @InjectRepository(CompanyUserRole)
    private readonly companyUserRoleRepository: Repository<CompanyUserRole>,
    private readonly roleAuditService: RoleAuditService,
    private readonly defaultAvatarsService: DefaultAvatarsService,
    private readonly securityEventsService: SecurityEventsService,
    private readonly companiesService: CompaniesService,
  ) {}

  private createBaseQuery() {
    return this.rolesRepository
      .createQueryBuilder('role')
      .leftJoinAndSelect('role.company', 'company')
      .leftJoinAndSelect('role.permissions', 'permission');
  }

  private async assertCompanyExists(companyId: number): Promise<void> {
    const company = await this.companyRepository.findOne({
      where: { id: companyId, status: 'active' },
      select: ['id'],
    });

    if (!company) {
      throw new NotFoundException('Company not found');
    }
  }

  private async findAccessibleRoleOrFail(
    id: number,
    actor?: AuthenticatedUser,
  ): Promise<Role> {
    const query = this.createBaseQuery().where('role.id = :id', { id });

    if (!hasOwnerRole(actor)) {
      const companyActor = ensureCompanyScopedActor(actor);
      query.andWhere('role.company_id = :companyId', {
        companyId: companyActor.companyId,
      });
    }

    const role = await query.getOne();

    if (!role) {
      throw new NotFoundException('Role not found');
    }

    return role;
  }

  private async resolvePermissions(
    permissionIds: number[],
    roleCompanyId: number | null,
  ): Promise<Permission[]> {
    const ids = Array.from(new Set(permissionIds));

    if (!ids.length) {
      return [];
    }

    const query = this.permissionsRepository
      .createQueryBuilder('permission')
      .where('permission.id IN (:...ids)', { ids });

    const permissions = await query.getMany();

    if (permissions.length !== ids.length) {
      throw new NotFoundException('One or more permissions were not found');
    }

    assertPermissionsMatchRoleScope(permissions, {
      company_id: roleCompanyId,
      name: roleCompanyId === null ? 'platform role' : 'company role',
    });

    return permissions;
  }

  private async findCurrentCompanyRoleOrFail(
    id: number,
    actor: AuthenticatedUser,
  ): Promise<{
    role: Role;
    companyId: number;
  }> {
    const companyActor = ensureCompanyScopedActor(actor);

    const role = await this.createBaseQuery()
      .where('role.id = :id', { id })
      .andWhere('role.company_id = :companyId', {
        companyId: companyActor.companyId,
      })
      .getOne();

    if (!role) {
      throw new NotFoundException('Company role not found');
    }

    return {
      role,
      companyId: companyActor.companyId,
    };
  }

  private mapRolePermission(permission: Permission) {
    return {
      id: permission.id,
      name: permission.name,
      display_name: permission.display_name,
      description: permission.description,
      is_system_generated: permission.is_system_generated,
      created_at: permission.created_at,
      updated_at: permission.updated_at,
    };
  }

  private async mapRoleUserAssignment(assignment: CompanyUserRole) {
    const membership = assignment.company_user;
    const user = membership.user;
    const resolvedAvatar =
      await this.defaultAvatarsService.resolveEmployeeProfileAvatar(
        membership.company_id,
        membership.employee,
      );

    return {
      assignment_id: assignment.id,
      company_user_id: membership.id,
      user_id: user.id,
      user_no: user.user_no,
      first_name: user.first_name,
      last_name: user.last_name,
      full_name: `${user.first_name} ${user.last_name}`.trim(),
      email: user.email,
      phone: user.phone,
      profile_photo_url: resolvedAvatar.profile_photo_url,
      uploaded_profile_photo_url: resolvedAvatar.uploaded_profile_photo_url,
      profile_photo_source: resolvedAvatar.profile_photo_source,
      user_status: user.status,
      membership_status: membership.status,
      assigned_at: assignment.created_at,
      ...roleAssignmentScopeSnapshot(assignment),
      is_active: isAssignmentActive(assignment),
    };
  }

  private resolveUpdatedCompanyId(
    actor: AuthenticatedUser | undefined,
    role: Role,
    requestedCompanyId: number | undefined,
  ): number | null {
    if (requestedCompanyId === undefined) {
      return role.company_id;
    }

    if (hasOwnerRole(actor)) {
      return requestedCompanyId;
    }

    const companyActor = ensureCompanyScopedActor(actor);

    if (requestedCompanyId !== companyActor.companyId) {
      throw new ForbiddenException(
        'You can only keep roles in your active company',
      );
    }

    return companyActor.companyId;
  }

  async create(
    createRoleDto: CreateRoleDto,
    actor?: AuthenticatedUser,
    context?: AuditRequestContext,
  ): Promise<Role> {
    assertCanCreateSystemGeneratedRbacRecord(
      actor,
      createRoleDto.is_system_generated,
      'role',
    );

    assertCustomRoleName(createRoleDto.name);
    const companyId = resolveScopedRbacCompanyId(
      actor,
      createRoleDto.company_id,
      'role',
    );

    if (companyId !== null) {
      await this.assertCompanyExists(companyId);
    }

    const permissions = await this.resolvePermissions(
      createRoleDto.permission_ids ?? [],
      companyId,
    );
    assertNoReachPermissions(permissions);
    assertCanDelegatePermissions(actor, permissions, companyId);
    const defaultScope = resolveDefaultScope(
      createRoleDto.default_scope_type,
      companyId,
      actor,
    );
    if (actor?.scope === 'company')
      companyPermissionDecision(actor, [['roles:create']], 'company');
    assertCanDelegateCompanyReach(actor, permissions, companyId, defaultScope);

    const role = this.rolesRepository.create({
      name: createRoleDto.name,
      display_name: createRoleDto.display_name,
      description: createRoleDto.description ?? null,
      company_id: companyId,
      is_system_generated: createRoleDto.is_system_generated ?? false,
      default_scope_type: defaultScope,
      permissions,
    });

    const savedRole = await this.rolesRepository.save(role);

    if (actor) {
      await this.securityEventsService.log({
        eventType: SecurityEventType.ROLE_CREATED,
        outcome: SecurityEventOutcome.SUCCESS,
        actor,
        companyId: savedRole.company_id,
        roleId: savedRole.id,
        resourceType: 'role',
        resourceId: savedRole.id,
        newValues: {
          name: savedRole.name,
          display_name: savedRole.display_name,
          company_id: savedRole.company_id,
          default_scope_type: savedRole.default_scope_type,
          permission_ids:
            savedRole.permissions?.map((permission) => permission.id) ?? [],
        },
        context,
      });
    }

    return savedRole;
  }

  async findAll(
    actor?: AuthenticatedUser,
  ): Promise<Array<Role & { holders_count: number; is_deprecated: boolean }>> {
    const query = this.createBaseQuery().orderBy('role.name', 'ASC');

    if (!hasOwnerRole(actor)) {
      const companyActor = ensureCompanyScopedActor(actor);
      query.where('role.company_id = :companyId', {
        companyId: companyActor.companyId,
      });
    }

    const roles = await query.getMany();
    const counts = roles.length
      ? await this.companyUserRoleRepository
          .createQueryBuilder('assignment')
          .select('assignment.role_id', 'role_id')
          .addSelect('COUNT(*)::int', 'count')
          .where('assignment.role_id IN (:...ids)', {
            ids: roles.map((role) => role.id),
          })
          .andWhere(activeRoleAssignmentSql('assignment'))
          .groupBy('assignment.role_id')
          .getRawMany<{ role_id: number; count: number }>()
      : [];
    const byRole = new Map(
      counts.map((row) => [Number(row.role_id), Number(row.count)]),
    );
    const deprecated = new Set<string>(DEPRECATED_COMPANY_ROLE_NAMES);
    return roles.map((role) =>
      Object.assign(role, {
        holders_count: byRole.get(role.id) ?? 0,
        is_deprecated:
          role.company_id !== null &&
          role.is_system_generated &&
          deprecated.has(role.name),
      }),
    );
  }

  async findOne(id: number, actor?: AuthenticatedUser): Promise<Role> {
    return this.findAccessibleRoleOrFail(id, actor);
  }

  async findOneByName(
    name: string,
    companyId: number | null = null,
  ): Promise<Role> {
    const role = await this.rolesRepository.findOne({
      where: {
        name,
        company_id: companyId === null ? IsNull() : companyId,
      },
      relations: ['company', 'permissions'],
    });

    if (!role) {
      throw new NotFoundException(`Role with name "${name}" not found`);
    }

    return role;
  }

  async listUsersAssignedToRole(
    roleId: number,
    actor: AuthenticatedUser,
    query: PaginationDto,
  ) {
    const { role, companyId } = await this.findCurrentCompanyRoleOrFail(
      roleId,
      actor,
    );

    const {
      page = 1,
      limit = 20,
      sortBy = 'assigned_at',
      sortOrder = SortDirection.DESC,
      search,
    } = query;

    const qb = this.companyUserRoleRepository
      .createQueryBuilder('assignment')
      .innerJoinAndSelect('assignment.company_user', 'membership')
      .innerJoinAndSelect('membership.user', 'user')
      .leftJoinAndSelect('membership.employee', 'employee')
      .where('assignment.role_id = :roleId', { roleId: role.id })
      .andWhere('membership.company_id = :companyId', { companyId })
      .andWhere('membership.status = :status', { status: 'active' });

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

    const sortColumnMap: Record<string, string> = {
      assigned_at: 'assignment.created_at',
      id: 'user.id',
      user_no: 'user.user_no',
      first_name: 'user.first_name',
      last_name: 'user.last_name',
      email: 'user.email',
      phone: 'user.phone',
      user_status: 'user.status',
      membership_status: 'membership.status',
      created_at: 'assignment.created_at',
      updated_at: 'user.updated_at',
    };

    const safeSortColumn = sortColumnMap[sortBy] ?? sortColumnMap.assigned_at;
    const direction = sortOrder === SortDirection.ASC ? 'ASC' : 'DESC';

    qb.orderBy(safeSortColumn, direction).addOrderBy('assignment.id', 'DESC');

    const skip = (page - 1) * limit;
    const [items, total] = await qb.skip(skip).take(limit).getManyAndCount();

    const data = await Promise.all(
      items.map((item) => this.mapRoleUserAssignment(item)),
    );

    return {
      role: {
        id: role.id,
        name: role.name,
        display_name: role.display_name,
        company_id: role.company_id,
      },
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

  async assignUserToRole(
    roleId: number,
    userId: number,
    actor: AuthenticatedUser,
    context?: AuditRequestContext,
    scope?: RoleAssignmentScopeDto,
  ) {
    companyPermissionDecision(actor, [['company_users:update']], 'company');
    if (actor.id === userId)
      throw new ForbiddenException(
        'You cannot change your own role assignments',
      );
    const { role, companyId } = await this.findCurrentCompanyRoleOrFail(
      roleId,
      actor,
    );
    assertCanDelegatePermissions(
      actor,
      roleDelegatedPermissions(role),
      companyId,
    );
    return this.companyUserRoleRepository.manager.transaction(
      async (manager) => {
        await lockCompanyAccess(manager, companyId);
        const assignments = manager.getRepository(CompanyUserRole);
        const membership = await manager.findOne(CompanyUser, {
          where: {
            company_id: companyId,
            user_id: userId,
            status: 'active',
          },
          lock: { mode: 'pessimistic_write' },
        });

        if (!membership) {
          throw new NotFoundException(
            'User is not an active member of this company',
          );
        }

        let assignment = await assignments.findOne({
          where: {
            company_user_id: membership.id,
            role_id: role.id,
          },
          relations: {
            company_user: {
              user: true,
              employee: true,
            },
          },
        });

        const normalizedScope = hasRoleAssignmentScope(scope)
          ? await normalizeRoleAssignmentScope(
              manager,
              companyId,
              mergeRoleAssignmentScope(assignment, scope),
              actor,
            )
          : null;
        const proposedScope = normalizedScope ?? assignment;
        assertCanDelegateCompanyReach(
          actor,
          role.permissions ?? [],
          companyId,
          proposedScope?.scope_type ?? role.default_scope_type,
          proposedScope?.scope_ids,
        );

        const warnings = await getRoleAssignmentWarnings(
          manager,
          membership.id,
          [
            {
              roleId: role.id,
              name: role.name,
              displayName: role.display_name,
              permissions: (role.permissions ?? []).map((p) => p.name),
              validFrom: normalizedScope
                ? normalizedScope.valid_from
                : (assignment?.valid_from ?? null),
              validTo: normalizedScope
                ? normalizedScope.valid_to
                : (assignment?.valid_to ?? null),
            },
          ],
        );

        if (assignment && normalizedScope) {
          const previous = roleAssignmentScopeSnapshot(assignment);
          if (
            JSON.stringify(previous) !==
            JSON.stringify(roleAssignmentScopeSnapshot(normalizedScope))
          ) {
            const administrators = await workingCompanyAdministratorIds(
              manager,
              companyId,
            );
            await assignments.update(assignment.id, {
              ...normalizedScope,
              assigned_by_user_id: actor.id,
            });
            Object.assign(assignment, normalizedScope);
            await assertCompanyAdministrationPreserved(
              manager,
              companyId,
              administrators,
            );
            await this.securityEventsService.log(
              {
                eventType: SecurityEventType.ROLE_ASSIGNED,
                outcome: SecurityEventOutcome.SUCCESS,
                actor,
                companyId,
                targetUserId: userId,
                targetCompanyUserId: membership.id,
                roleId: role.id,
                resourceType: 'company_user_role',
                resourceId: assignment.id,
                oldValues: { role_id: role.id, ...previous },
                newValues: {
                  role_id: role.id,
                  role_name: role.name,
                  ...roleAssignmentScopeSnapshot(normalizedScope),
                },
                context,
              },
              manager,
            );
          }
        }

        if (!assignment) {
          assignment = await assignments.save(
            assignments.create({
              company_user_id: membership.id,
              role_id: role.id,
              ...(normalizedScope ?? {}),
              assigned_by_user_id: actor.id,
            }),
          );

          assignment = await assignments.findOneOrFail({
            where: { id: assignment.id },
            relations: {
              company_user: {
                user: true,
                employee: true,
              },
            },
          });
          if (normalizedScope?.valid_to)
            await assertCompanyAdministrationPreserved(manager, companyId, []);

          await this.securityEventsService.log(
            {
              eventType: SecurityEventType.ROLE_ASSIGNED,
              outcome: SecurityEventOutcome.SUCCESS,
              actor,
              companyId,
              targetUserId: userId,
              targetCompanyUserId: membership.id,
              roleId: role.id,
              resourceType: 'company_user_role',
              resourceId: assignment.id,
              newValues: {
                role_id: role.id,
                role_name: role.name,
                ...roleAssignmentScopeSnapshot(assignment),
              },
              context,
            },
            manager,
          );
        }

        return {
          message: 'User assigned to role successfully',
          role: {
            id: role.id,
            name: role.name,
            display_name: role.display_name,
            company_id: role.company_id,
          },
          assignment: await this.mapRoleUserAssignment(assignment),
          segregation_warnings: warnings,
        };
      },
    );
  }

  async revokeUserFromRole(
    roleId: number,
    userId: number,
    actor: AuthenticatedUser,
    context?: AuditRequestContext,
  ) {
    companyPermissionDecision(actor, [['company_users:update']], 'company');
    if (actor.id === userId)
      throw new ForbiddenException(
        'You cannot change your own role assignments',
      );
    const { role, companyId } = await this.findCurrentCompanyRoleOrFail(
      roleId,
      actor,
    );

    const membership = await this.companyUserRepository.findOne({
      where: {
        company_id: companyId,
        user_id: userId,
        status: 'active',
      },
      relations: {
        user: true,
        employee: true,
      },
    });

    if (!membership) {
      throw new NotFoundException(
        'User is not an active member of this company',
      );
    }

    await this.companiesService.revokeRole(
      companyId,
      userId,
      roleId,
      actor,
      context,
    );

    return {
      message: 'User revoked from role successfully',
      role: {
        id: role.id,
        name: role.name,
        display_name: role.display_name,
        company_id: role.company_id,
      },
      user: {
        id: membership.user.id,
        user_no: membership.user.user_no,
        first_name: membership.user.first_name,
        last_name: membership.user.last_name,
        email: membership.user.email,
        phone: membership.user.phone,
        profile_photo_url: membership.employee?.profile_photo_url ?? null,
      },
    };
  }

  async listRolePermissions(roleId: number, actor: AuthenticatedUser) {
    const { role } = await this.findCurrentCompanyRoleOrFail(roleId, actor);

    return {
      role: {
        id: role.id,
        name: role.name,
        display_name: role.display_name,
        company_id: role.company_id,
        is_system_generated: role.is_system_generated,
      },
      data:
        role.permissions?.map((permission) =>
          this.mapRolePermission(permission),
        ) ?? [],
    };
  }

  async assignPermissionToRole(
    roleId: number,
    permissionId: number,
    actor: AuthenticatedUser,
    context?: AuditRequestContext,
  ) {
    companyPermissionDecision(actor, [['roles:assign-permission']], 'company');
    const { role } = await this.findCurrentCompanyRoleOrFail(roleId, actor);

    assertCanMutateSystemGeneratedRbacRecord(actor, role, 'role');
    assertCanManageScopedRbacRecord(actor, role, 'role');

    const permission = await this.permissionsRepository.findOne({
      where: { id: permissionId },
    });

    if (!permission) {
      throw new NotFoundException('Permission not found');
    }

    assertNoReachPermissions([permission]);
    assertPermissionsMatchRoleScope([permission], role);
    assertCanDelegateCompanyReach(
      actor,
      [permission],
      role.company_id,
      role.default_scope_type ?? 'company',
    );

    await this.rolesRepository.manager.transaction(async (manager) => {
      await lockCompanyAccess(manager, role.company_id!);
      const current = await manager.getRepository(Role).findOneOrFail({
        where: { id: role.id, company_id: role.company_id! },
        relations: { permissions: true },
      });
      if (current.permissions.some((item) => item.id === permission.id)) return;
      await manager
        .createQueryBuilder()
        .relation(Role, 'permissions')
        .of(role.id)
        .add(permission.id);
      await this.roleAuditService.log(
        {
          action: RoleAuditActionEnum.PERMISSION_ASSIGNED,
          role_id: role.id,
          permission_id: permission.id,
          actor,
          description: `Permission "${permission.name}" assigned to role "${role.name}"`,
          new_values: {
            permission_id: permission.id,
            permission_name: permission.name,
          },
        },
        manager,
      );

      await this.securityEventsService.log(
        {
          eventType: SecurityEventType.ROLE_PERMISSION_ASSIGNED,
          outcome: SecurityEventOutcome.SUCCESS,
          actor,
          companyId: role.company_id,
          roleId: role.id,
          permissionId: permission.id,
          newValues: {
            permission_id: permission.id,
            permission_name: permission.name,
          },
          context,
        },
        manager,
      );
    });

    const updated = await this.findAccessibleRoleOrFail(role.id, actor);

    return {
      message: 'Permission assigned to role successfully',
      role: {
        id: updated.id,
        name: updated.name,
        display_name: updated.display_name,
        company_id: updated.company_id,
        is_system_generated: updated.is_system_generated,
      },
      permissions:
        updated.permissions?.map((item) => this.mapRolePermission(item)) ?? [],
    };
  }

  async revokePermissionFromRole(
    roleId: number,
    permissionId: number,
    actor: AuthenticatedUser,
    context?: AuditRequestContext,
  ) {
    companyPermissionDecision(actor, [['roles:revoke-permission']], 'company');
    const { role } = await this.findCurrentCompanyRoleOrFail(roleId, actor);

    assertCanMutateSystemGeneratedRbacRecord(actor, role, 'role');
    assertCanManageScopedRbacRecord(actor, role, 'role');

    const permissionExists = role.permissions?.some(
      (permission) => permission.id === permissionId,
    );

    if (!permissionExists) {
      return {
        message: 'Permission was not assigned to this role',
        role: {
          id: role.id,
          name: role.name,
          display_name: role.display_name,
          company_id: role.company_id,
          is_system_generated: role.is_system_generated,
        },
        permissions:
          role.permissions?.map((item) => this.mapRolePermission(item)) ?? [],
      };
    }

    role.permissions = role.permissions.filter(
      (permission) => permission.id !== permissionId,
    );

    await this.rolesRepository.manager.transaction(async (manager) => {
      const companyId = role.company_id!;
      await lockCompanyAccess(manager, companyId);
      const administrators = await workingCompanyAdministratorIds(
        manager,
        companyId,
      );
      await manager
        .createQueryBuilder()
        .relation(Role, 'permissions')
        .of(role.id)
        .remove(permissionId);
      await assertCompanyAdministrationPreserved(
        manager,
        companyId,
        administrators,
      );
      await this.roleAuditService.log(
        {
          action: RoleAuditActionEnum.PERMISSION_REVOKED,
          role_id: role.id,
          permission_id: permissionId,
          actor,
          description: `Permission id ${permissionId} revoked from role "${role.name}"`,
          old_values: { permission_id: permissionId },
        },
        manager,
      );
      await this.securityEventsService.log(
        {
          eventType: SecurityEventType.ROLE_PERMISSION_REVOKED,
          outcome: SecurityEventOutcome.SUCCESS,
          actor,
          companyId: role.company_id,
          roleId: role.id,
          permissionId,
          oldValues: {
            permission_id: permissionId,
          },
          context,
        },
        manager,
      );
    });

    const updated = await this.findAccessibleRoleOrFail(role.id, actor);

    return {
      message: 'Permission revoked from role successfully',
      role: {
        id: updated.id,
        name: updated.name,
        display_name: updated.display_name,
        company_id: updated.company_id,
        is_system_generated: updated.is_system_generated,
      },
      permissions:
        updated.permissions?.map((item) => this.mapRolePermission(item)) ?? [],
    };
  }

  async update(
    id: number,
    updateRoleDto: UpdateRoleDto,
    actor?: AuthenticatedUser,
    context?: AuditRequestContext,
  ): Promise<Role> {
    if (actor?.scope === 'company')
      companyPermissionDecision(actor, [['roles:update']], 'company');
    const role = await this.findAccessibleRoleOrFail(id, actor);
    const previousValues = {
      name: role.name,
      display_name: role.display_name,
      description: role.description,
      company_id: role.company_id,
      default_scope_type: role.default_scope_type,
      permission_ids:
        role.permissions?.map((permission) => permission.id) ?? [],
    };

    assertCanMutateSystemGeneratedRbacRecord(actor, role, 'role');
    assertCanManageScopedRbacRecord(actor, role, 'role');
    assertCanCreateSystemGeneratedRbacRecord(
      actor,
      updateRoleDto.is_system_generated,
      'role',
    );

    const updatedCompanyId = this.resolveUpdatedCompanyId(
      actor,
      role,
      updateRoleDto.company_id,
    );

    if (updatedCompanyId !== null) {
      await this.assertCompanyExists(updatedCompanyId);
    }

    if (updateRoleDto.permission_ids !== undefined) {
      const previous = new Set(
        role.permissions.map((permission) => permission.id),
      );
      role.permissions = await this.resolvePermissions(
        updateRoleDto.permission_ids,
        updatedCompanyId,
      );
      const added = role.permissions.filter(
        (permission) => !previous.has(permission.id),
      );
      assertNoReachPermissions(added);
      assertCanDelegatePermissions(actor, added, updatedCompanyId);
      assertCanDelegateCompanyReach(
        actor,
        added,
        updatedCompanyId,
        updateRoleDto.default_scope_type ??
          role.default_scope_type ??
          'company',
      );
    }

    if (
      updateRoleDto.default_scope_type !== undefined &&
      (updateRoleDto.default_scope_type ?? null) !== role.default_scope_type
    ) {
      assertCanDelegateCompanyReach(
        actor,
        role.permissions ?? [],
        updatedCompanyId,
        updateRoleDto.default_scope_type,
      );
      role.default_scope_type = resolveDefaultScope(
        updateRoleDto.default_scope_type,
        updatedCompanyId,
        actor,
      );
    }

    if (updateRoleDto.name && updateRoleDto.name !== role.name) {
      if (role.is_system_generated)
        throw new ForbiddenException(
          'The internal name of a system role cannot be changed; edit its display name instead',
        );
      assertCustomRoleName(updateRoleDto.name);
    }
    role.name = updateRoleDto.name ?? role.name;
    role.display_name = updateRoleDto.display_name ?? role.display_name;
    role.description =
      updateRoleDto.description !== undefined
        ? (updateRoleDto.description ?? null)
        : role.description;
    role.company_id = updatedCompanyId;

    if (updateRoleDto.is_system_generated !== undefined) {
      role.is_system_generated = updateRoleDto.is_system_generated;
    }

    return this.rolesRepository.manager.transaction(async (manager) => {
      const companyIds = [
        ...new Set([previousValues.company_id, role.company_id]),
      ]
        .filter((companyId): companyId is number => companyId !== null)
        .sort((left, right) => left - right);
      const administrators = new Map<number, number[]>();
      for (const companyId of companyIds) {
        await lockCompanyAccess(manager, companyId);
        administrators.set(
          companyId,
          await workingCompanyAdministratorIds(manager, companyId),
        );
      }
      const savedRole = await manager.getRepository(Role).save(role);
      for (const [companyId, previous] of administrators)
        await assertCompanyAdministrationPreserved(
          manager,
          companyId,
          previous,
        );

      if (actor)
        await this.securityEventsService.log(
          {
            eventType: SecurityEventType.ROLE_UPDATED,
            outcome: SecurityEventOutcome.SUCCESS,
            actor,
            companyId: savedRole.company_id,
            roleId: savedRole.id,
            resourceType: 'role',
            resourceId: savedRole.id,
            oldValues: previousValues,
            newValues: {
              name: savedRole.name,
              display_name: savedRole.display_name,
              description: savedRole.description,
              company_id: savedRole.company_id,
              default_scope_type: savedRole.default_scope_type,
              permission_ids:
                savedRole.permissions?.map((permission) => permission.id) ?? [],
            },
            context,
          },
          manager,
        );
      return savedRole;
    });
  }

  async remove(
    id: number,
    actor?: AuthenticatedUser,
    context?: AuditRequestContext,
  ): Promise<void> {
    if (actor?.scope === 'company')
      companyPermissionDecision(actor, [['roles:delete']], 'company');
    const role = await this.findAccessibleRoleOrFail(id, actor);

    assertCanMutateSystemGeneratedRbacRecord(actor, role, 'role');
    assertCanManageScopedRbacRecord(actor, role, 'role');

    if (role.is_system_generated && role.name === 'COMPANY_ADMIN')
      throw new ForbiddenException('The Company Admin role cannot be deleted');

    await this.rolesRepository.manager.transaction(async (manager) => {
      const companyId = role.company_id;
      let administrators: number[] = [];
      if (companyId !== null) {
        await lockCompanyAccess(manager, companyId);
        administrators = await workingCompanyAdministratorIds(
          manager,
          companyId,
        );
      }
      if (actor)
        await this.securityEventsService.log(
          {
            eventType: SecurityEventType.ROLE_DELETED,
            outcome: SecurityEventOutcome.SUCCESS,
            actor,
            companyId: role.company_id,
            roleId: role.id,
            resourceType: 'role',
            resourceId: role.id,
            oldValues: {
              name: role.name,
              display_name: role.display_name,
              description: role.description,
              permission_ids:
                role.permissions?.map((permission) => permission.id) ?? [],
            },
            context,
          },
          manager,
        );
      await manager.getRepository(Role).remove(role);
      if (companyId !== null)
        await assertCompanyAdministrationPreserved(
          manager,
          companyId,
          administrators,
        );
    });
  }
}
