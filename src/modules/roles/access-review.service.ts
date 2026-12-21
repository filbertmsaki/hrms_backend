import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import type { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import {
  buildAccessGrant,
  DATA_SCOPE_PREFIX,
  isAssignmentActive,
  widestScope,
} from '../../common/utils/access-grants.util';
import {
  effectivePermissions,
  hasPermission,
} from '../../common/utils/permission.util';
import { CompanyUser } from '../companies/entities/company-user.entity';
import {
  directPermissionForPolicy,
  evaluateRoleConflicts,
} from '../companies/role-conflicts';
import { Employee } from '../hr/employees/entities/employee.entity';
import { HrAccessService } from '../hr/shared/hr-access.service';
import { PermissionScope } from '../permissions/enums/permission-scope.enum';

export type WhoCanRow = {
  membership_id: number;
  user_id: number;
  name: string;
  email: string;
  employee_id: number | null;
  employee_no: string | null;
  via: 'role' | 'direct';
  role: string | null;
  role_display_name: string | null;
  scope_type: string | null;
  scope_ids: number[] | null;
  valid_from: string | null;
  valid_to: string | null;
  /** Only when an employee was asked about: does this grant reach them? */
  reaches_employee?: boolean;
};

/**
 * Read-only access review: who can perform an action (optionally on a given
 * employee) and why, and which members hold role combinations that break
 * segregation of duties. Uses the same scope logic the request guards apply.
 */
@Injectable()
export class AccessReviewService {
  constructor(
    @InjectRepository(CompanyUser)
    private readonly companyUsers: Repository<CompanyUser>,
    @InjectRepository(Employee)
    private readonly employees: Repository<Employee>,
    private readonly hrAccess: HrAccessService,
  ) {}

  private async loadMemberships(companyId: number) {
    return this.companyUsers.find({
      where: { company_id: companyId, status: 'active' },
      relations: {
        user: true,
        employee: true,
        role_assignments: { role: { permissions: true } },
        permission_assignments: { permission: true },
      },
      order: { id: 'ASC' },
    });
  }

  async whoCan(
    actor: AuthenticatedUser,
    permission: string,
    employeeId?: number,
  ): Promise<{
    permission: string;
    employee_id: number | null;
    rows: WhoCanRow[];
  }> {
    const companyId = this.hrAccess.ensureActorCompanyId(actor);
    const employee = employeeId
      ? await this.employees.findOne({
          where: { id: employeeId, company_id: companyId },
          relations: { department_assignments: true },
        })
      : null;
    if (employeeId && !employee)
      throw new NotFoundException('Employee not found');

    const rows: WhoCanRow[] = [];
    for (const membership of await this.loadMemberships(companyId)) {
      const name =
        `${membership.user?.first_name ?? ''} ${membership.user?.last_name ?? ''}`.trim();
      const base = {
        membership_id: membership.id,
        user_id: membership.user_id,
        name,
        email: membership.user?.email ?? '',
        employee_id: membership.employee?.id ?? null,
        employee_no: membership.employee?.employee_no ?? null,
      };
      const assignments = (membership.role_assignments ?? []).filter(
        (assignment) =>
          assignment.role?.company_id === companyId &&
          isAssignmentActive(assignment),
      );
      const legacyScopes: string[] = [];

      for (const assignment of assignments) {
        const names = (assignment.role.permissions ?? [])
          .filter((p) => p && p.scope !== PermissionScope.PLATFORM)
          .map((p) => p.name);
        const grant = buildAccessGrant({
          roleName: assignment.role.name,
          permissions: names,
          scopeType: assignment.scope_type ?? null,
          scopeIds: assignment.scope_ids ?? null,
          defaultScope: assignment.role.default_scope_type ?? null,
        });
        legacyScopes.push(...grant.scopes);
        if (!hasPermission(grant.permissions, permission)) continue;
        rows.push({
          ...base,
          via: 'role',
          role: assignment.role.name,
          role_display_name: assignment.role.display_name,
          scope_type: widestScope([grant]),
          scope_ids: assignment.scope_ids ?? null,
          valid_from: assignment.valid_from ?? null,
          valid_to: assignment.valid_to ?? null,
          ...(employee
            ? {
                reaches_employee: await this.reaches(
                  membership,
                  grant.permissions,
                  grant.scopes,
                  grant.branchIds,
                  grant.departmentIds,
                  employee,
                ),
              }
            : {}),
        });
      }

      const direct = effectivePermissions(
        (membership.permission_assignments ?? [])
          .filter(
            (a) =>
              a.permission && a.permission.scope !== PermissionScope.PLATFORM,
          )
          .map((a) => a.permission.name),
      );
      if (hasPermission(direct, permission)) {
        // Direct grants ride on the reach of the member's roles.
        const scopes = Array.from(new Set(legacyScopes)) as Array<
          'self' | 'team' | 'department' | 'branch' | 'company'
        >;
        rows.push({
          ...base,
          via: 'direct',
          role: null,
          role_display_name: null,
          scope_type: widestScope([{ scopes }]),
          scope_ids: null,
          valid_from: null,
          valid_to: null,
          ...(employee
            ? {
                reaches_employee: await this.reaches(
                  membership,
                  direct,
                  scopes,
                  null,
                  null,
                  employee,
                ),
              }
            : {}),
        });
      }
    }
    return { permission, employee_id: employee?.id ?? null, rows };
  }

  private async reaches(
    membership: CompanyUser,
    permissions: string[],
    scopes: string[],
    branchIds: number[] | null,
    departmentIds: number[] | null,
    employee: Employee,
  ): Promise<boolean> {
    if (!scopes.length) return false;
    const holder: AuthenticatedUser = {
      id: membership.user_id,
      email: membership.user?.email ?? '',
      scope: 'company',
      userType: 'COMPANY_USER',
      companyId: membership.company_id,
      companyMembershipId: membership.id,
      employeeId: membership.employee?.id,
      roles: [],
      permissions: [
        ...permissions,
        ...scopes.map((scope) => `${DATA_SCOPE_PREFIX}${scope}`),
      ],
      scopeOverrides: {
        branchIds: branchIds ?? undefined,
        departmentIds: departmentIds ?? undefined,
      },
    };
    try {
      await this.hrAccess.assertCanAccessEmployee(holder, employee);
      return true;
    } catch (error) {
      if (error instanceof ForbiddenException) return false;
      throw error;
    }
  }

  async conflicts(actor: AuthenticatedUser) {
    const companyId = this.hrAccess.ensureActorCompanyId(actor);
    const rows: Array<{
      membership_id: number;
      name: string;
      email: string;
      roles: string[];
      conflicts: ReturnType<typeof evaluateRoleConflicts>;
    }> = [];
    for (const membership of await this.loadMemberships(companyId)) {
      const roles = (membership.role_assignments ?? [])
        .filter(
          (assignment) =>
            assignment.role?.company_id === companyId &&
            (!assignment.valid_to ||
              isAssignmentActive({ valid_to: assignment.valid_to })),
        )
        .map((assignment) => ({
          roleId: assignment.role_id,
          name: assignment.role.name,
          permissions: (assignment.role.permissions ?? []).map((p) => p.name),
          validFrom: assignment.valid_from,
          validTo: assignment.valid_to,
        }));
      const direct = (membership.permission_assignments ?? [])
        .filter(
          ({ permission, valid_to }) =>
            permission &&
            permission.scope !== PermissionScope.PLATFORM &&
            isAssignmentActive({ valid_to }),
        )
        .map((assignment) =>
          directPermissionForPolicy(assignment.permission, assignment),
        );
      const conflicts = evaluateRoleConflicts([...roles, ...direct]);
      if (!conflicts.length) continue;
      rows.push({
        membership_id: membership.id,
        name: `${membership.user?.first_name ?? ''} ${membership.user?.last_name ?? ''}`.trim(),
        email: membership.user?.email ?? '',
        roles: roles.map((role) => role.name),
        conflicts,
      });
    }
    return { rows };
  }
}
