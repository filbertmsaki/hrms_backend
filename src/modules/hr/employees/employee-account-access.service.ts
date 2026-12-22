import { createHash } from 'node:crypto';
import {
  ConflictException,
  Injectable,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { IsInt, Matches, Min } from 'class-validator';
import { DataSource, EntityManager } from 'typeorm';
import { companyPermissionDecision } from '../../../common/authorization/company-action-authorization';
import type { AuditRequestContext } from '../../../common/interfaces/audit-request-context.interface';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import {
  DATA_SCOPE_PREFIX,
  roleDelegatedPermissions,
} from '../../../common/utils/access-grants.util';
import { assertCanDelegatePermissions } from '../../../common/utils/permission-scope.util';
import { CompaniesService } from '../../companies/companies.service';
import {
  assertCompanyAccessEditor,
  lockCompanyAccess,
} from '../../companies/company-administrator-protection';
import { companyMembershipAccess } from '../../companies/company-membership-access';
import { EditCompanyUserRolesDto } from '../../companies/dtos/assign-company-user-role.dto';
import { CompanyUser } from '../../companies/entities/company-user.entity';
import { roleAssignmentScopeSnapshot } from '../../companies/role-assignment-scope';
import { Role } from '../../roles/entities/role.entity';
import { HrAccessService } from '../shared/hr-access.service';
import { Employee } from './entities/employee.entity';

export class EditEmployeeAccountRolesDto extends EditCompanyUserRolesDto {
  @IsInt()
  @Min(1)
  membership_id: number;

  @Matches(/^[a-f0-9]{64}$/)
  revision: string;
}

@Injectable()
export class EmployeeAccountAccessService {
  constructor(
    private readonly db: DataSource,
    private readonly companies: CompaniesService,
    private readonly hrAccess: HrAccessService,
  ) {}

  async summary(actor: AuthenticatedUser, employeeId: number) {
    const employee = await this.employee(this.db.manager, actor, employeeId);
    const membership = await this.membership(this.db.manager, employee);
    return membership
      ? this.describe(this.db.manager, actor, membership)
      : null;
  }

  async editRoles(
    actor: AuthenticatedUser,
    employeeId: number,
    dto: EditEmployeeAccountRolesDto,
    context?: AuditRequestContext,
  ) {
    const companyId = this.hrAccess.ensureActorCompanyId(actor);
    companyPermissionDecision(actor, [['company_users:update']], 'company');
    return this.db.transaction(async (manager) => {
      await lockCompanyAccess(manager, companyId);
      const employee = await this.employee(manager, actor, employeeId, true);
      if (employee.company_user_id !== dto.membership_id) this.stale();
      const membership = await this.membership(manager, employee);
      if (!membership || membership.status !== 'active') this.stale();
      assertCompanyAccessEditor(actor, companyId, membership.user_id);
      const current = await this.describe(manager, actor, membership);
      if (current.revision !== dto.revision) this.stale();
      return this.companies.editRoleAssignments(
        companyId,
        membership.user_id,
        dto,
        actor,
        context,
        manager,
      );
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
          permission.scope !== 'platform' &&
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
    const revision = createHash('sha256')
      .update(
        JSON.stringify([
          membership.id,
          membership.status,
          membership.user.status,
          roles,
          direct,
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
    };
  }
}
