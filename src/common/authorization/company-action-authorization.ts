import { ForbiddenException } from '@nestjs/common';
import type {
  AccessGrant,
  AuthenticatedUser,
} from '../interfaces/authenticated-user.interface';
import { ensureCompanyScopedActor } from '../utils/scoped-rbac.util';
import { hasPermission } from '../utils/permission.util';
import { DATA_SCOPE_PREFIX } from '../utils/access-grants.util';
import {
  COMPANY_ACTION_POLICIES,
  CompanyAction,
} from './company-action-policy';

export interface CompanyActionDecision {
  readonly action: CompanyAction;
  readonly companyId: number;
  readonly membershipId: number;
  readonly requirements: ReadonlyArray<ReadonlyArray<ReadonlyGrant>>;
}

type ReadonlyGrant = {
  readonly scopes: readonly AccessGrant['scopes'][number][];
  readonly branchIds: readonly number[] | null;
  readonly departmentIds: readonly number[] | null;
};

export function authorizeCompanyAction(
  actor: AuthenticatedUser | undefined,
  action: CompanyAction,
  resourcePermissions?: readonly string[],
): CompanyActionDecision {
  const policy = COMPANY_ACTION_POLICIES[action];
  if (!policy) throw new ForbiddenException('Authorization policy is required');
  const requiredPermissions: readonly string[] = policy.permissions;

  const groups: readonly (readonly string[])[] = [
    ...requiredPermissions.map((permission) => [permission]),
    ...(resourcePermissions ? [resourcePermissions] : []),
  ];
  return Object.freeze({
    action,
    ...companyPermissionDecision(actor, groups, policy.reach),
  });
}

export function companyPermissionDecision(
  actor: AuthenticatedUser | undefined,
  groups: readonly (readonly string[])[],
  reach: 'company' | 'employee',
): Omit<CompanyActionDecision, 'action'> {
  const companyActor = ensureCompanyScopedActor(actor);
  if (!groups.length)
    throw new ForbiddenException('Authorization policy is required');
  const requirements = groups.map((alternatives) => {
    const grants = (companyActor.grants ?? []).filter(
      (grant) =>
        alternatives.some(
          (permission) =>
            hasPermission(companyActor.permissions, permission) &&
            hasPermission(grant.permissions, permission),
        ) &&
        (reach === 'company'
          ? grant.scopes.includes('company')
          : grant.scopes.length > 0),
    );
    if (!grants.length)
      throw new ForbiddenException('You do not have access to this action');
    return Object.freeze(
      grants.map((grant) =>
        Object.freeze({
          scopes: Object.freeze([...grant.scopes]),
          branchIds: grant.branchIds && Object.freeze([...grant.branchIds]),
          departmentIds:
            grant.departmentIds && Object.freeze([...grant.departmentIds]),
        }),
      ),
    );
  });

  return Object.freeze({
    companyId: companyActor.companyId,
    membershipId: companyActor.companyMembershipId,
    requirements: Object.freeze(requirements),
  });
}

/** Resolve the union within each permission and the intersection across permissions. */
export async function resolveActionEmployeeIds(
  actor: AuthenticatedUser,
  decision: Pick<
    CompanyActionDecision,
    'companyId' | 'membershipId' | 'requirements'
  >,
  employeeIdsForGrant: (scoped: AuthenticatedUser) => Promise<number[] | null>,
): Promise<number[] | null> {
  if (
    actor.companyId !== decision.companyId ||
    actor.companyMembershipId !== decision.membershipId
  ) {
    throw new ForbiddenException('The authorization context has changed');
  }

  let intersection: Set<number> | null = null;
  for (const alternatives of decision.requirements) {
    if (alternatives.some((grant) => grant.scopes.includes('company')))
      continue;

    const visibleSets = await Promise.all(
      alternatives.map((grant) =>
        employeeIdsForGrant({
          ...actor,
          permissions: grant.scopes.map((scope) => DATA_SCOPE_PREFIX + scope),
          permissionScopeGroups: undefined,
          scopeOverrides: {
            branchIds: grant.branchIds ? [...grant.branchIds] : undefined,
            departmentIds: grant.departmentIds
              ? [...grant.departmentIds]
              : undefined,
          },
        }),
      ),
    );
    const union = new Set(visibleSets.flatMap((ids) => ids ?? []));
    intersection =
      intersection === null
        ? union
        : new Set([...intersection].filter((id) => union.has(id)));
  }
  return intersection === null ? null : [...intersection];
}
