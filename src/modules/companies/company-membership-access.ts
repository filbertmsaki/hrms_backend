import type { AccessGrant } from '../../common/interfaces/authenticated-user.interface';
import {
  buildAccessGrant,
  DATA_SCOPE_PREFIX,
  isAssignmentActive,
  isRoleAssignmentScope,
  todayIsoDate,
} from '../../common/utils/access-grants.util';
import {
  effectivePermissions,
  permissionBlockEffects,
} from '../../common/utils/permission.util';
import { PermissionScope } from '../permissions/enums/permission-scope.enum';
import { COMPANY_ROLE_SEEDS } from '../roles/company-role-catalog';
import type { CompanyUser } from './entities/company-user.entity';

export type MembershipPermissionSource = {
  via: 'role' | 'direct';
  role_id: number | null;
  role_display_name: string | null;
  scope_ids: number[] | null;
  valid_from: string | null;
  valid_to: string | null;
  grant: AccessGrant;
};

function membershipDate(membership: CompanyUser, now = new Date()) {
  const timezone = membership.company?.metadata?.timezone;
  if (typeof timezone !== 'string' || !timezone) return todayIsoDate(now);
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  } catch {
    return todayIsoDate(now);
  }
}

export function activeCompanyRoleAssignments(
  membership: CompanyUser,
  today = membershipDate(membership),
) {
  return (membership.role_assignments ?? []).filter(
    (assignment) =>
      assignment.role?.company_id === membership.company_id &&
      isAssignmentActive(assignment, today),
  );
}

export function companyMembershipAccess(
  membership: CompanyUser,
  today: string | undefined = undefined,
  now = new Date(),
) {
  const businessDate = today ?? membershipDate(membership, now);
  const blocked = permissionBlockEffects(
    (membership.permission_denies ?? [])
      .filter(
        ({ permission, expires_at }) =>
          permission && (!expires_at || expires_at > now),
      )
      .map(({ permission }) => permission.name),
  );
  const assignments = activeCompanyRoleAssignments(membership, businessDate);
  const roles = assignments.map(({ role }) => role.name).filter(Boolean);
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
  const direct = (membership.permission_assignments ?? []).filter(
    (assignment) =>
      assignment.permission &&
      assignment.permission.scope !== PermissionScope.PLATFORM &&
      !blocked.has(assignment.permission.name) &&
      isAssignmentActive(assignment, businessDate) &&
      (!employeePermissions ||
        employeePermissions.has(assignment.permission.name) ||
        (isRoleAssignmentScope(assignment.scope_type) &&
          !assignment.permission.name.startsWith(DATA_SCOPE_PREFIX))),
  );
  const permissions = new Set(direct.map(({ permission }) => permission.name));
  const grants: AccessGrant[] = [];
  const sources: MembershipPermissionSource[] = [];
  for (const assignment of assignments) {
    const rolePermissions = (assignment.role.permissions ?? [])
      .filter(
        (permission) =>
          permission &&
          permission.scope !== PermissionScope.PLATFORM &&
          !blocked.has(permission.name) &&
          (!employeePermissions || employeePermissions.has(permission.name)),
      )
      .map((permission) => permission.name);
    for (const name of rolePermissions) {
      if (!assignment.scope_type || !name.startsWith(DATA_SCOPE_PREFIX))
        permissions.add(name);
    }
    const reach = assignment.scope_type ?? assignment.role.default_scope_type;
    if (reach && (!employeePermissions || reach === employeeSeed?.defaultScope))
      permissions.add(DATA_SCOPE_PREFIX + reach);
    const grant = buildAccessGrant({
      roleName: assignment.role.name,
      permissions: rolePermissions,
      scopeType: assignment.scope_type,
      scopeIds: assignment.scope_ids,
      defaultScope: assignment.role.default_scope_type,
    });
    grants.push(grant);
    sources.push({
      via: 'role',
      role_id: assignment.role_id,
      role_display_name: assignment.role.display_name,
      scope_ids: assignment.scope_ids ?? null,
      valid_from: assignment.valid_from ?? null,
      valid_to: assignment.valid_to ?? null,
      grant,
    });
  }
  for (const assignment of direct) {
    const grant = buildAccessGrant({
      roleName: null,
      permissions: [assignment.permission.name],
      scopeType: assignment.scope_type,
      scopeIds: assignment.scope_ids,
    });
    if (isRoleAssignmentScope(assignment.scope_type)) grants.push(grant);
    sources.push({
      via: 'direct',
      role_id: null,
      role_display_name: null,
      scope_ids: assignment.scope_ids ?? null,
      valid_from: assignment.valid_from ?? null,
      valid_to: assignment.valid_to ?? null,
      grant,
    });
  }
  return {
    roles,
    permissions: effectivePermissions(permissions),
    grants,
    sources,
  };
}
