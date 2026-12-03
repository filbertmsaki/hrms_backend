import { BadRequestException } from '@nestjs/common';
import { EntityManager, In } from 'typeorm';
import type { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import { DATA_SCOPE_PREFIX } from '../../common/utils/access-grants.util';
import { assertCanDelegatePermissions } from '../../common/utils/permission-scope.util';
import { Branch } from '../hr/branches/entities/branch.entity';
import { Department } from '../hr/departments/entities/department.entity';
import type { RoleAssignmentScopeDto } from './dtos/assign-company-user-role.dto';
import type { AssignCompanyUserRoleDto } from './dtos/assign-company-user-role.dto';
import type { CompanyUserRole } from './entities/company-user-role.entity';

export type RoleAssignmentScopeValues = Pick<
  CompanyUserRole,
  'scope_type' | 'scope_ids' | 'valid_from' | 'valid_to' | 'reason'
>;

/** True when the request carries any scope field (absent = leave as is). */
export function hasRoleAssignmentScope(
  scope: RoleAssignmentScopeDto | undefined,
): scope is RoleAssignmentScopeDto {
  return (
    !!scope &&
    (
      ['scope_type', 'scope_ids', 'valid_from', 'valid_to', 'reason'] as const
    ).some((key) => scope[key] !== undefined)
  );
}

/**
 * Validates an assignment's reach and dates. Branch/department ids must belong
 * to the company, and the actor may not hand out a reach they do not hold
 * themselves (same rule as delegating permissions).
 */
export async function normalizeRoleAssignmentScope(
  manager: EntityManager,
  companyId: number,
  scope: RoleAssignmentScopeDto,
  actor?: AuthenticatedUser,
): Promise<RoleAssignmentScopeValues> {
  const scopeType = scope.scope_type ?? null;
  const ids = scope.scope_ids?.length
    ? Array.from(new Set(scope.scope_ids))
    : null;
  if (ids && scopeType !== 'branch' && scopeType !== 'department') {
    throw new BadRequestException(
      'scope_ids can only be set for a branch or department scope',
    );
  }
  if (ids) {
    const repository =
      scopeType === 'branch'
        ? manager.getRepository(Branch)
        : manager.getRepository(Department);
    const found = await repository.count({
      where: { company_id: companyId, id: In(ids) },
    });
    if (found !== ids.length)
      throw new BadRequestException(`Unknown ${scopeType} in scope_ids`);
  }
  const validFrom = scope.valid_from ? scope.valid_from.slice(0, 10) : null;
  const validTo = scope.valid_to ? scope.valid_to.slice(0, 10) : null;
  if (validFrom && validTo && validFrom > validTo) {
    throw new BadRequestException('valid_from must be on or before valid_to');
  }
  if (scopeType) {
    assertCanDelegatePermissions(
      actor,
      [{ name: `${DATA_SCOPE_PREFIX}${scopeType}` }],
      companyId,
    );
  }
  return {
    scope_type: scopeType,
    scope_ids: ids,
    valid_from: validFrom,
    valid_to: validTo,
    reason: scope.reason?.trim() || null,
  };
}

export function roleAssignmentScopeSnapshot(
  assignment: Partial<CompanyUserRole>,
): RoleAssignmentScopeValues {
  return {
    scope_type: assignment.scope_type ?? null,
    scope_ids: assignment.scope_ids ?? null,
    valid_from: assignment.valid_from ?? null,
    valid_to: assignment.valid_to ?? null,
    reason: assignment.reason ?? null,
  };
}

export function mergeRoleAssignmentScope(
  assignment: Partial<CompanyUserRole> | undefined | null,
  changes: RoleAssignmentScopeDto,
): RoleAssignmentScopeDto {
  if (!assignment) return changes;
  const previous = roleAssignmentScopeSnapshot(assignment);
  if (
    changes.scope_type !== undefined &&
    changes.scope_type !== previous.scope_type
  ) {
    previous.scope_ids = null;
  }
  return { ...previous, ...changes };
}

export function roleAssignmentScopesById(
  scopes: AssignCompanyUserRoleDto[] | undefined,
  roleIds: number[],
) {
  const entries: Record<number, RoleAssignmentScopeDto> = {};
  for (const { role_id, ...scope } of scopes ?? []) {
    if (!roleIds.includes(role_id)) {
      throw new BadRequestException(
        'Reach and dates can only be set for a selected role.',
      );
    }
    if (entries[role_id])
      throw new BadRequestException('Provide reach and dates once per role.');
    entries[role_id] = scope;
  }
  return entries;
}
