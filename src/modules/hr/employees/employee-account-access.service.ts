import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import {
  IsBoolean,
  IsISO8601,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';
import { DataSource, EntityManager, In } from 'typeorm';
import { PickType } from '@nestjs/swagger';
import { companyPermissionDecision } from '../../../common/authorization/company-action-authorization';
import type { AuditRequestContext } from '../../../common/interfaces/audit-request-context.interface';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import {
  DATA_SCOPE_PREFIX,
  roleDelegatedPermissions,
} from '../../../common/utils/access-grants.util';
import {
  assertCanDelegatePermissions,
  hasCompanyAdminDelegation,
} from '../../../common/utils/permission-scope.util';
import {
  effectivePermissions,
  permissionBlockEffects,
} from '../../../common/utils/permission.util';
import { CompaniesService } from '../../companies/companies.service';
import {
  assertCompanyAccessEditor,
  assertCompanyAdministrationPreserved,
  lockCompanyAccess,
  workingCompanyAdministratorIds,
} from '../../companies/company-administrator-protection';
import { companyMembershipAccess } from '../../companies/company-membership-access';
import { EditCompanyUserRolesDto } from '../../companies/dtos/assign-company-user-role.dto';
import { CompanyUser } from '../../companies/entities/company-user.entity';
import { CompanyUserPermissionDeny } from '../../companies/entities/company-user-permission-deny.entity';
import { roleAssignmentScopeSnapshot } from '../../companies/role-assignment-scope';
import { Role } from '../../roles/entities/role.entity';
import { Permission } from '../../permissions/entities/permission.entity';
import { PermissionScope } from '../../permissions/enums/permission-scope.enum';
import { SecurityEventsService } from '../../security/security-events.service';
import { QuerySecurityEventsDto } from '../../security/dto/query-security-events.dto';
import { SecurityEventOutcome } from '../../security/enums/security-event-outcome.enum';
import { SecurityEventType } from '../../security/enums/security-event-type.enum';
import { HrAccessService } from '../shared/hr-access.service';
import { Employee } from './entities/employee.entity';

export class EditEmployeeAccountRolesDto extends EditCompanyUserRolesDto {
  @IsInt()
  @Min(1)
  membership_id: number;

  @Matches(/^[a-f0-9]{64}$/)
  revision: string;
}

export class EditEmployeePermissionBlockDto {
  @IsInt()
  @Min(1)
  membership_id: number;

  @Matches(/^[a-f0-9]{64}$/)
  revision: string;

  @IsBoolean()
  blocked: boolean;

  @IsString()
  @MaxLength(500)
  @Matches(/\S/)
  reason: string;

  @IsOptional()
  @IsISO8601({ strict: true })
  @Matches(/(?:Z|[+-]\d{2}:\d{2})$/i)
  expires_at?: string | null;
}

export class QueryEmployeeAccessHistoryDto extends PickType(
  QuerySecurityEventsDto,
  ['page', 'limit'] as const,
) {}

@Injectable()
export class EmployeeAccountAccessService {
  constructor(
    private readonly db: DataSource,
    private readonly companies: CompaniesService,
    private readonly hrAccess: HrAccessService,
    private readonly events: SecurityEventsService,
  ) {}

  async summary(actor: AuthenticatedUser, employeeId: number) {
    const employee = await this.employee(this.db.manager, actor, employeeId);
    const membership = await this.membership(this.db.manager, employee);
    return membership
      ? this.describe(this.db.manager, actor, membership, employee)
      : null;
  }

  async history(
    actor: AuthenticatedUser,
    employeeId: number,
    pagination: QueryEmployeeAccessHistoryDto,
  ) {
    const employee = await this.employee(this.db.manager, actor, employeeId);
    if (
      !(await this.hrAccess.canAccessEmployeeWithPermission(
        actor,
        employee,
        'security_events:read',
      ))
    )
      throw new ForbiddenException(
        'You do not have access to this employee’s access history.',
      );
    const membership = await this.membership(this.db.manager, employee);
    if (!membership)
      throw new NotFoundException(
        'No company membership is linked to this employee.',
      );
    return this.events.findMembershipAccessHistory(
      actor,
      membership.id,
      pagination,
    );
  }

  async editRoles(
    actor: AuthenticatedUser,
    employeeId: number,
    dto: EditEmployeeAccountRolesDto,
    context?: AuditRequestContext,
  ) {
    return this.withEditableAccount(
      actor,
      employeeId,
      dto,
      (manager, membership) =>
        this.companies.editRoleAssignments(
          membership.company_id,
          membership.user_id,
          dto,
          actor,
          context,
          manager,
        ),
    );
  }

  async editBlock(
    actor: AuthenticatedUser,
    employeeId: number,
    permissionId: number,
    dto: EditEmployeePermissionBlockDto,
    context?: AuditRequestContext,
  ) {
    return this.withEditableAccount(
      actor,
      employeeId,
      dto,
      async (manager, member) => {
        const permission = await manager.findOneBy(Permission, {
          id: permissionId,
        });
        if (
          !permission ||
          permission.scope === PermissionScope.PLATFORM ||
          permission.name.startsWith(DATA_SCOPE_PREFIX)
        )
          throw new NotFoundException('Blockable permission not found');
        const previous = member.permission_denies.find(
          (deny) => deny.permission_id === permissionId,
        );
        const now = new Date();
        const expiresAt = dto.expires_at ? new Date(dto.expires_at) : null;
        if (
          (expiresAt &&
            (!dto.blocked ||
              !Number.isFinite(expiresAt.getTime()) ||
              expiresAt <= now)) ||
          !dto.reason.trim()
        )
          throw new BadRequestException(
            'Enter a reason and use a future expiry for a block.',
          );
        if (!dto.blocked && !previous)
          throw new NotFoundException('Permission block not found');
        if (
          dto.blocked &&
          previous &&
          (!previous.expires_at || previous.expires_at > now)
        )
          throw new ConflictException(
            'This permission already has an active block.',
          );

        const { effects, remaining } = this.blockEffects(
          member,
          permission,
          now,
        );
        if (dto.blocked && !remaining.includes(permission.name) && !previous)
          throw new ConflictException(
            'This permission is no longer effective. Reload account access.',
          );
        this.assertCanDelegateBlock(actor, member.company_id, effects);
        const administrators = await workingCompanyAdministratorIds(
          manager,
          member.company_id,
        );
        const repository = manager.getRepository(CompanyUserPermissionDeny);
        const next = dto.blocked
          ? await repository.save(
              repository.create({
                ...(previous ? { id: previous.id } : {}),
                company_user_id: member.id,
                permission_id: permissionId,
                reason: dto.reason.trim(),
                denied_by: actor.id,
                created_at: now,
                expires_at: expiresAt,
              }),
            )
          : null;
        if (!dto.blocked && previous) await repository.delete(previous.id);
        await assertCompanyAdministrationPreserved(
          manager,
          member.company_id,
          administrators,
        );
        const snapshot = (
          deny: CompanyUserPermissionDeny | undefined | null,
        ) =>
          deny
            ? {
                permission: permission.name,
                reason: deny.reason,
                denied_by: deny.denied_by,
                created_at: deny.created_at.toISOString(),
                expires_at: deny.expires_at?.toISOString() ?? null,
              }
            : null;
        await this.events.log(
          {
            eventType: dto.blocked
              ? SecurityEventType.MEMBERSHIP_PERMISSION_BLOCKED
              : SecurityEventType.MEMBERSHIP_PERMISSION_UNBLOCKED,
            outcome: SecurityEventOutcome.SUCCESS,
            actor,
            companyId: member.company_id,
            targetUserId: member.user_id,
            targetCompanyUserId: member.id,
            permissionId,
            reason: dto.reason.trim(),
            oldValues: snapshot(previous),
            newValues: snapshot(next),
            context,
          },
          manager,
        );
        return { blocked: dto.blocked };
      },
    );
  }

  private assertCanDelegateBlock(
    actor: AuthenticatedUser,
    companyId: number,
    permissions: string[],
  ) {
    if (!hasCompanyAdminDelegation(actor, companyId))
      companyPermissionDecision(
        actor,
        permissions.map((key) => [key]),
        'company',
      );
  }

  private blockEffects(
    membership: CompanyUser,
    permission: Permission,
    now: Date,
  ) {
    const explicit = [...permissionBlockEffects([permission.name])];
    const otherBlocks = membership.permission_denies.filter(
      (deny) => deny.permission_id !== permission.id,
    );
    const remaining = companyMembershipAccess(
      { ...membership, permission_denies: otherBlocks },
      undefined,
      now,
    ).permissions;
    if (effectivePermissions(explicit).length === explicit.length)
      return { effects: explicit, remaining };
    const filtered = companyMembershipAccess(
      {
        ...membership,
        permission_denies: [
          ...otherBlocks,
          { permission, expires_at: null } as CompanyUserPermissionDeny,
        ],
      },
      undefined,
      now,
    ).permissions;
    return {
      effects: [
        ...new Set([
          ...explicit,
          ...remaining.filter((key) => !filtered.includes(key)),
        ]),
      ].sort(),
      remaining,
    };
  }

  private withEditableAccount<T>(
    actor: AuthenticatedUser,
    employeeId: number,
    expected: Pick<EditEmployeeAccountRolesDto, 'membership_id' | 'revision'>,
    action: (manager: EntityManager, member: CompanyUser) => Promise<T>,
  ) {
    const companyId = this.hrAccess.ensureActorCompanyId(actor);
    companyPermissionDecision(actor, [['company_users:update']], 'company');
    return this.db.transaction(async (manager) => {
      await lockCompanyAccess(manager, companyId);
      const employee = await this.employee(manager, actor, employeeId, true);
      if (employee.company_user_id !== expected.membership_id) this.stale();
      const membership = await this.membership(manager, employee);
      if (!membership || membership.status !== 'active') this.stale();
      assertCompanyAccessEditor(actor, companyId, membership.user_id);
      const current = await this.describe(manager, actor, membership);
      if (current.revision !== expected.revision) this.stale();
      return action(manager, membership);
    });
  }

  private async employee(
    manager: EntityManager,
    actor: AuthenticatedUser,
    id: number,
    lock = false,
  ) {
    const { companyId } = companyPermissionDecision(
      actor,
      [['company_users:read']],
      'company',
    );
    const employee = await manager.findOne(Employee, {
      where: { id, company_id: companyId },
      select: { id: true, company_id: true, company_user_id: true },
      ...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}),
    });
    if (
      !employee ||
      !(await this.hrAccess.canAccessEmployeeWithPermission(
        actor,
        employee,
        'employees:read',
      ))
    )
      throw new NotFoundException('Employee not found');
    return employee;
  }

  private async membership(manager: EntityManager, employee: Employee) {
    if (!employee.company_user_id) return null;
    return manager.findOne(CompanyUser, {
      where: { id: employee.company_user_id, company_id: employee.company_id },
      relations: {
        user: true,
        role_assignments: { role: { permissions: true } },
        permission_assignments: { permission: true },
        permission_denies: { permission: true, denier: true },
        branch_accesses: true,
        department_accesses: true,
      },
    });
  }

  private stale(): never {
    throw new ConflictException(
      'Account access has changed. Reload it before editing.',
    );
  }

  private async describe(
    manager: EntityManager,
    actor: AuthenticatedUser,
    membership: CompanyUser,
    employee?: Employee,
  ) {
    let canEdit = membership.status === 'active';
    try {
      assertCompanyAccessEditor(
        actor,
        membership.company_id,
        membership.user_id,
      );
    } catch (error) {
      if (!(error instanceof ForbiddenException)) throw error;
      canEdit = false;
    }
    const canDelegate = (role: Role) => {
      try {
        assertCanDelegatePermissions(
          actor,
          roleDelegatedPermissions(role),
          membership.company_id,
        );
        return canEdit;
      } catch (error) {
        if (error instanceof ForbiddenException) return false;
        throw error;
      }
    };
    const assigned = membership.role_assignments
      .filter(({ role }) => role?.company_id === membership.company_id)
      .sort((a, b) => a.role_id - b.role_id);
    const catalog = canEdit
      ? await manager.find(Role, {
          where: { company_id: membership.company_id },
          relations: { permissions: true },
          order: { id: 'ASC' },
        })
      : assigned.map(({ role }) => role);
    const roles = assigned.map((assignment) => ({
      role_id: assignment.role_id,
      ...roleAssignmentScopeSnapshot(assignment),
    }));
    const direct = membership.permission_assignments
      .filter(
        ({ permission }) =>
          permission &&
          permission.scope !== PermissionScope.PLATFORM &&
          !permission.name.startsWith(DATA_SCOPE_PREFIX),
      )
      .sort((a, b) => a.id - b.id)
      .map(
        ({ id, permission, scope_type, scope_ids, valid_from, valid_to }) => ({
          id,
          permission_id: permission.id,
          permission: permission.name,
          scope_type,
          scope_ids,
          valid_from,
          valid_to,
        }),
      );
    const enabled =
      membership.status === 'active' && membership.user.status === 'active';
    const access = companyMembershipAccess(membership);
    const effective = enabled
      ? access.permissions
          .filter((key) => !key.startsWith(DATA_SCOPE_PREFIX))
          .sort()
          .map((key) => ({
            key,
            sources: access.sources.filter(({ grant }) =>
              grant.permissions.includes(key),
            ),
          }))
      : [];
    const now = new Date();
    const blocks = membership.permission_denies
      .sort((a, b) => a.id - b.id)
      .map((deny) => ({
        permission_id: deny.permission_id,
        key: deny.permission.name,
        reason: deny.reason,
        denied_by: deny.denied_by,
        denied_by_name: deny.denier
          ? `${deny.denier.first_name} ${deny.denier.last_name}`.trim()
          : null,
        created_at: deny.created_at,
        expires_at: deny.expires_at,
        active: !deny.expires_at || deny.expires_at > now,
      }));
    const keys = [
      ...effective.map(({ key }) => key),
      ...blocks.map(({ key }) => key),
    ];
    const candidates =
      canEdit && keys.length
        ? await manager.findBy(Permission, { name: In(keys) })
        : [];
    const blockOptions = candidates.flatMap((permission) => {
      if (
        permission.scope === PermissionScope.PLATFORM ||
        permission.name.startsWith(DATA_SCOPE_PREFIX)
      )
        return [];
      const { effects } = this.blockEffects(membership, permission, now);
      try {
        this.assertCanDelegateBlock(actor, membership.company_id, effects);
        return [
          {
            key: permission.name,
            permission_id: permission.id,
            also_blocks: effects.filter((key) => key !== permission.name),
          },
        ];
      } catch (error) {
        if (error instanceof ForbiddenException) return [];
        throw error;
      }
    });
    const revision = createHash('sha256')
      .update(
        JSON.stringify([
          membership.id,
          membership.status,
          membership.user.status,
          roles,
          direct,
          blocks,
          membership.branch_accesses
            .map(({ branch_id }) => branch_id)
            .sort((a, b) => a - b),
          membership.department_accesses
            .map(({ department_id }) => department_id)
            .sort((a, b) => a - b),
          catalog.map((role) => [
            role.id,
            role.name,
            role.default_scope_type,
            role.permissions.map(({ name }) => name).sort(),
          ]),
          effective.map(({ key, sources }) => [
            key,
            sources.map(({ role_id, via }) => `${via}:${role_id ?? ''}`).sort(),
          ]),
        ]),
      )
      .digest('hex');
    return {
      revision,
      membership_id: membership.id,
      user_id: membership.user_id,
      email: membership.user.email,
      status: membership.status,
      user_status: membership.user.status,
      last_login_at: membership.user.last_login_at,
      can_edit: canEdit,
      can_view_history: Boolean(
        employee &&
        (await this.hrAccess.canAccessEmployeeWithPermission(
          actor,
          employee,
          'security_events:read',
        )),
      ),
      roles,
      role_catalog: catalog
        .filter(
          (role) =>
            canDelegate(role) ||
            assigned.some(({ role_id }) => role_id === role.id),
        )
        .map(({ id, name, display_name, default_scope_type }) => ({
          id,
          name,
          display_name,
          default_scope_type,
        })),
      direct_permissions: direct,
      effective_permissions: effective,
      blocks,
      block_options: blockOptions,
    };
  }
}
