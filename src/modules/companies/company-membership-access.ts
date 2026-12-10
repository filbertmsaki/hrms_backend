import type { AccessGrant } from '../../common/interfaces/authenticated-user.interface';
import {
  buildAccessGrant,
  DATA_SCOPE_PREFIX,
  isAssignmentActive,
  todayIsoDate,
} from '../../common/utils/access-grants.util';
import { effectivePermissions } from '../../common/utils/permission.util';
import { PermissionScope } from '../permissions/enums/permission-scope.enum';
import { COMPANY_ROLE_SEEDS } from '../roles/company-role-catalog';
import type { CompanyUser } from './entities/company-user.entity';

export function activeCompanyRoleAssignments(membership: CompanyUser) {
  const today = todayIsoDate();
  return (membership.role_assignments ?? []).filter(
    (assignment) =>
      assignment.role?.company_id === membership.company_id &&
      isAssignmentActive(assignment, today),
  );
}

export function companyMembershipAccess(membership: CompanyUser) {
  const assignments = activeCompanyRoleAssignments(membership);
  const roles = assignments.map(({ role }) => role.name).filter(Boolean);
  const direct = (membership.permission_assignments ?? []).filter(
    (assignment) =>
      assignment.permission &&
      assignment.permission.scope !== PermissionScope.PLATFORM &&
      isAssignmentActive(assignment),
  );
  const permissions = new Set(direct.map(({ permission }) => permission.name));
  const grants: AccessGrant[] = [];
  for (const assignment of assignments) {
    const rolePermissions = (assignment.role.permissions ?? [])
      .filter(
        (permission) =>
          permission && permission.scope !== PermissionScope.PLATFORM,
      )
      .map((permission) => permission.name);
    for (const name of rolePermissions) {
      if (!assignment.scope_type || !name.startsWith(DATA_SCOPE_PREFIX))
        permissions.add(name);
    }
    const reach = assignment.scope_type ?? assignment.role.default_scope_type;
    if (reach) permissions.add(DATA_SCOPE_PREFIX + reach);
    grants.push(
      buildAccessGrant({
        roleName: assignment.role.name,
        permissions: rolePermissions,
        scopeType: assignment.scope_type,
        scopeIds: assignment.scope_ids,
        defaultScope: assignment.role.default_scope_type,
      }),
    );
  }
  for (const assignment of direct) {
    if (!assignment.scope_type) continue;
    grants.push(
      buildAccessGrant({
        roleName: null,
        permissions: [assignment.permission.name],
        scopeType: assignment.scope_type,
        scopeIds: assignment.scope_ids,
      }),
    );
  }
  const employeeSeed =
    roles.length && roles.every((role) => role === 'EMPLOYEE')
      ? COMPANY_ROLE_SEEDS.find((seed) => seed.name === 'EMPLOYEE')
      : undefined;
  const employeePermissions = employeeSeed
    ? new Set([
        ...employeeSeed.permissionNames,
        DATA_SCOPE_PREFIX + employeeSeed.defaultScope,
      ])
    : null;
  const flat = effectivePermissions(
    employeePermissions
      ? [...permissions].filter((permission) =>
          employeePermissions.has(permission),
        )
      : permissions,
  );
  const allowed = new Set(flat);
  return {
    roles,
    permissions: flat,
    grants: grants.map((grant) => ({
      ...grant,
      permissions: grant.permissions.filter((permission) =>
        allowed.has(permission),
      ),
    })),
  };
}
