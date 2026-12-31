import type {
  AccessGrant,
  AuthenticatedUser,
} from '../interfaces/authenticated-user.interface';
import { effectivePermissions, hasPermission } from './permission.util';

export type RoleAssignmentScope =
  | 'self'
  | 'direct_reports'
  | 'team'
  | 'department'
  | 'branch'
  | 'company';

export const DATA_SCOPE_PREFIX = 'data_scope:';

const SCOPE_ORDER: RoleAssignmentScope[] = [
  'self',
  'direct_reports',
  'team',
  'department',
  'branch',
  'company',
];

/** `YYYY-MM-DD` for today in the server's local time (dates are stored as DATE). */
export function todayIsoDate(now = new Date()): string {
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
}

/** An assignment counts only inside its validity window (inclusive, open ends). */
export function isAssignmentActive(
  assignment: { valid_from?: string | null; valid_to?: string | null },
  today = todayIsoDate(),
): boolean {
  if (assignment.valid_from && assignment.valid_from > today) return false;
  if (assignment.valid_to && assignment.valid_to < today) return false;
  return true;
}

/**
 * SQL condition that keeps only role assignments inside their validity window.
 * `alias` is the query alias of a `company_user_roles` row (e.g. `cur` or
 * TypeORM's `roleAssignment`). Use in every query that resolves people by
 * role or role permission, so expired assignments never act as approvers or
 * notification recipients.
 */
export function activeRoleAssignmentSql(
  alias: string,
  effectiveDate = 'CURRENT_DATE',
): string {
  const a = alias.includes('"') ? alias : `"${alias}"`;
  return `((${a}."valid_from" IS NULL OR ${a}."valid_from" <= ${effectiveDate}) AND (${a}."valid_to" IS NULL OR ${a}."valid_to" >= ${effectiveDate}))`;
}

export function companyWideRoleAssignmentSql(
  assignment: string,
  role: string,
): string {
  return `(${assignment}.scope_type = 'company' OR (${assignment}.scope_type IS NULL AND (
    ${role}.default_scope_type = 'company' OR EXISTS (
      SELECT 1 FROM permission_role scope_link JOIN permissions scope ON scope.id = scope_link."permissionsId"
      WHERE scope_link."rolesId" = ${role}.id AND scope.name = 'data_scope:company'
    )
  )))`;
}

export const ROLE_SCOPE_TYPES: readonly RoleAssignmentScope[] = SCOPE_ORDER;

export function isRoleAssignmentScope(
  value: unknown,
): value is RoleAssignmentScope {
  return (
    typeof value === 'string' &&
    SCOPE_ORDER.includes(value as RoleAssignmentScope)
  );
}

/**
 * Builds one grant per role assignment. When the assignment has no explicit
 * scope, the role's `default_scope_type` applies, plus any legacy
 * `data_scope:*` permissions still held by the role.
 */
export function buildAccessGrant(input: {
  roleName: string | null;
  permissions: Iterable<string>;
  scopeType: RoleAssignmentScope | null;
  scopeIds: number[] | null;
  /** The role's `default_scope_type`; used when the assignment has none. */
  defaultScope?: string | null;
}): AccessGrant {
  const all = effectivePermissions(Array.from(input.permissions));
  const legacyScopes = all
    .filter((name) => name.startsWith(DATA_SCOPE_PREFIX))
    .map((name) => name.slice(DATA_SCOPE_PREFIX.length))
    .filter((scope): scope is RoleAssignmentScope =>
      SCOPE_ORDER.includes(scope as RoleAssignmentScope),
    );
  const roleDefault = isRoleAssignmentScope(input.defaultScope)
    ? input.defaultScope
    : null;
  const scopes: RoleAssignmentScope[] = input.scopeType
    ? [input.scopeType]
    : roleDefault
      ? Array.from(new Set([roleDefault, ...legacyScopes]))
      : legacyScopes;
  const ids = input.scopeType && input.scopeIds?.length ? input.scopeIds : null;
  return {
    role: input.roleName,
    permissions: all.filter((name) => !name.startsWith(DATA_SCOPE_PREFIX)),
    scopes,
    branchIds: input.scopeType === 'branch' ? ids : null,
    departmentIds: input.scopeType === 'department' ? ids : null,
  };
}

/**
 * A role's permissions plus its default reach as a `data_scope:*` entry, for
 * delegation checks (the actor must hold the reach the role hands out).
 */
export function roleDelegatedPermissions(role: {
  permissions?: Array<{ name: string }> | null;
  default_scope_type?: string | null;
}): Array<{ name: string }> {
  const permissions = [...(role.permissions ?? [])];
  if (isRoleAssignmentScope(role.default_scope_type))
    permissions.push({
      name: `${DATA_SCOPE_PREFIX}${role.default_scope_type}`,
    });
  return permissions;
}

/** Flat `data_scope:*` permissions for a set of grants. */
export function dataScopePermissions(grants: AccessGrant[]): string[] {
  return Array.from(
    new Set(
      grants.flatMap((grant) =>
        grant.scopes.map((scope) => `${DATA_SCOPE_PREFIX}${scope}`),
      ),
    ),
  );
}

/**
 * Returns a copy of the actor whose `data_scope:*` permissions (and explicit
 * branch/department ids) come only from the grants that carry one of the
 * required permissions. Other permissions are untouched, so feature checks
 * inside services behave exactly as before. Returns the actor unchanged when
 * the actor has no grants, or no grant carries a required
 * permission (e.g. a direct, role-less permission assignment).
 */
export function narrowActorToPermissions(
  actor: AuthenticatedUser,
  requiredPermissions: string[],
  requireAll = false,
): AuthenticatedUser {
  const alternatives = requireAll
    ? requiredPermissions.map((permission) => [permission])
    : [requiredPermissions];
  return narrowActorToGrants(
    actor,
    alternatives.map(
      (group) => (grant) =>
        group.some((permission) =>
          hasPermission(grant.permissions, permission),
        ),
    ),
    requiredPermissions,
  );
}

/**
 * Same as narrowActorToPermissions for guards that authorize by role name
 * (KPI): the grants of those roles count as well as permission matches.
 */
export function narrowActorToRolesOrPermissions(
  actor: AuthenticatedUser,
  roleNames: string[],
  requiredPermissions: string[],
): AuthenticatedUser {
  return narrowActorToGrants(
    actor,
    [
      (grant) =>
        (grant.role !== null && roleNames.includes(grant.role)) ||
        requiredPermissions.some((permission) =>
          hasPermission(grant.permissions, permission),
        ),
    ],
    [...roleNames.map((role) => `role:${role}`), ...requiredPermissions],
  );
}

function narrowActorToGrants(
  actor: AuthenticatedUser,
  relevantGroups: Array<(grant: AccessGrant) => boolean>,
  narrowedFor: string[],
): AuthenticatedUser {
  if (!actor.grants?.length) return actor;
  const groups = relevantGroups.map((matches) => actor.grants!.filter(matches));
  if (groups.length === 1 && !groups[0].length) return actor;
  const requiredPermissions = narrowedFor;

  const constrained = [...(actor.permissionScopeGroups ?? [])];
  for (const group of groups) {
    if (group.some((grant) => grant.scopes.includes('company'))) continue;
    if (
      !constrained.some(
        (prior) =>
          prior.length === group.length &&
          prior.every((grant, index) => grant === group[index]),
      )
    ) {
      constrained.push(group);
    }
  }
  const relevant = constrained.length ? constrained.flat() : groups.flat();
  const combineScopes = constrained.length > 1;
  const scopes = combineScopes ? [] : dataScopePermissions(relevant);
  const explicit = (
    key: 'branchIds' | 'departmentIds',
    scope: RoleAssignmentScope,
  ) => {
    const withScope = relevant.filter((grant) => grant.scopes.includes(scope));
    // Any grant without explicit ids falls back to the membership's access
    // rows, so the override only applies when every grant names its ids.
    if (!withScope.length || withScope.some((grant) => !grant[key]))
      return undefined;
    return Array.from(new Set(withScope.flatMap((grant) => grant[key]!)));
  };

  return {
    ...actor,
    permissions: [
      ...actor.permissions.filter(
        (permission) => !permission.startsWith(DATA_SCOPE_PREFIX),
      ),
      ...scopes,
    ],
    scopeOverrides: {
      branchIds: explicit('branchIds', 'branch'),
      departmentIds: explicit('departmentIds', 'department'),
    },
    narrowedFor: requiredPermissions,
    permissionScopeGroups: constrained.length ? constrained : undefined,
  };
}

export function hasCombinedPermissionScope(actor: AuthenticatedUser): boolean {
  const groups = actor.permissionScopeGroups;
  return !!groups?.length && (groups.length !== 1 || groups[0].length !== 1);
}

/** Widest scope a set of grants reaches, for display and validation. */
export function widestScope(
  grants: Pick<AccessGrant, 'scopes'>[],
): RoleAssignmentScope | null {
  let widest = -1;
  for (const grant of grants)
    for (const scope of grant.scopes)
      widest = Math.max(widest, SCOPE_ORDER.indexOf(scope));
  return widest >= 0 ? SCOPE_ORDER[widest] : null;
}
