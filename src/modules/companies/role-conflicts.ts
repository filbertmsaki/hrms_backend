import { ConflictException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { effectivePermissions } from '../../common/utils/permission.util';
import { isAssignmentActive } from '../../common/utils/access-grants.util';
import {
  PAYROLL_APPROVE_PERMISSIONS,
  PAYROLL_PREPARE_PERMISSIONS,
  PAYROLL_READ_PERMISSIONS,
  COMPANY_ROLE_SEEDS,
} from '../roles/company-role-catalog';
import { CompanyUserRole } from './entities/company-user-role.entity';
import { CompanyUserPermission } from './entities/company-user-permission.entity';
import { Role } from '../roles/entities/role.entity';

/**
 * Segregation-of-duties rules for role combinations held by one person
 * (docs/rbac-role-restructure-plan.md §3). Blocking conflicts are rejected
 * when a role is assigned or a permission is added to a role; warnings are
 * allowed and recorded in the audit trail.
 */

export type RoleForPolicy = {
  roleId?: number;
  name: string;
  displayName?: string | null;
  permissions: string[];
  validFrom?: string | null;
  validTo?: string | null;
};

export type RoleConflict = {
  rule: string;
  severity: 'blocking' | 'warning';
  roles: string[];
  message: string;
};

const PAYROLL_PREPARE_ONLY = PAYROLL_PREPARE_PERMISSIONS.filter(
  (name) => !PAYROLL_READ_PERMISSIONS.includes(name),
);
const HR_AND_PAYROLL_ROLES = [
  'HR_ADMIN',
  'HR_OFFICER',
  'TIME_OFFICER',
  'PAYROLL_OFFICER',
  'PAYROLL_APPROVER',
  'PAYROLL_REVIEWER',
];
const AUDITOR_COMPATIBLE_ROLES = ['AUDITOR', 'EMPLOYEE', 'VIEWER'];

function roleLabel(role: RoleForPolicy): string {
  if (role.displayName?.trim()) return role.displayName.trim();
  const { name } = role;
  const builtIn = COMPANY_ROLE_SEEDS.find((role) => role.name === name);
  if (builtIn) return builtIn.displayName;
  return /^[A-Z0-9_]+$/.test(name)
    ? name
        .toLowerCase()
        .split('_')
        .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : ''))
        .join(' ')
    : name;
}

/** Validity windows overlap (inclusive dates, null = open-ended). */
function windowsOverlap(a: RoleForPolicy, b: RoleForPolicy): boolean {
  const startA = a.validFrom ?? '0000-01-01';
  const endA = a.validTo ?? '9999-12-31';
  const startB = b.validFrom ?? '0000-01-01';
  const endB = b.validTo ?? '9999-12-31';
  return startA <= endB && startB <= endA;
}

function holds(role: RoleForPolicy, names: string[]): boolean {
  const granted = new Set(effectivePermissions(role.permissions));
  return names.some((name) => granted.has(name));
}

/**
 * Evaluates every pair of roles (a role is also paired with itself, so a
 * single custom role carrying both payroll sides is caught). Pairs whose
 * validity windows do not overlap never conflict.
 */
export function evaluateRoleConflicts(roles: RoleForPolicy[]): RoleConflict[] {
  const conflicts = new Map<string, RoleConflict>();
  const add = (conflict: RoleConflict) =>
    conflicts.set(
      `${conflict.rule}|${[...conflict.roles].sort().join(',')}`,
      conflict,
    );

  for (const a of roles) {
    for (const b of roles) {
      if (!windowsOverlap(a, b)) continue;
      if (
        holds(a, PAYROLL_PREPARE_ONLY) &&
        holds(b, PAYROLL_APPROVE_PERMISSIONS)
      ) {
        add({
          rule: 'payroll-maker-checker',
          severity: 'blocking',
          roles: Array.from(new Set([a.name, b.name])),
          message:
            a.name === b.name
              ? `Role "${roleLabel(a)}" can both prepare and approve payroll or staff-loan transactions`
              : `"${roleLabel(a)}" prepares payroll and "${roleLabel(b)}" approves it; one person cannot hold both`,
        });
      }
      if (a === b) continue;
      if (a.name === 'SYSTEM_ADMIN' && HR_AND_PAYROLL_ROLES.includes(b.name)) {
        add({
          rule: 'system-admin-separation',
          severity: 'blocking',
          roles: [a.name, b.name],
          message: `A system administrator cannot also hold the HR or payroll role "${roleLabel(b)}"`,
        });
      }
      if (a.name === 'AUDITOR' && !AUDITOR_COMPATIBLE_ROLES.includes(b.name)) {
        add({
          rule: 'auditor-independence',
          severity: 'blocking',
          roles: [a.name, b.name],
          message: `An auditor must stay read-only and cannot also hold "${roleLabel(b)}"`,
        });
      }
      if (
        (a.name === 'HR_OFFICER' || a.name === 'HR_ADMIN') &&
        b.name === 'PAYROLL_OFFICER'
      ) {
        add({
          rule: 'hr-and-payroll-preparer',
          severity: 'warning',
          roles: [a.name, b.name],
          message: `"${roleLabel(a)}" with "${roleLabel(b)}" lets one person create an employee and set their pay; review periodically`,
        });
      }
    }
  }
  return Array.from(conflicts.values());
}

/** Active (or future) role assignments of a membership, as policy input. */
export async function loadMembershipRolesForPolicy(
  manager: EntityManager,
  companyUserId: number,
): Promise<RoleForPolicy[]> {
  const [assignments, direct] = await Promise.all([
    manager.getRepository(CompanyUserRole).find({
      where: { company_user_id: companyUserId },
      relations: { role: { permissions: true } },
    }),
    manager.getRepository(CompanyUserPermission).find({
      where: { company_user_id: companyUserId },
      relations: { permission: true },
    }),
  ]);
  const roles = assignments
    .filter(
      (assignment) =>
        !assignment.valid_to ||
        isAssignmentActive({ valid_to: assignment.valid_to }),
    )
    .map((assignment) => ({
      roleId: assignment.role_id,
      name: assignment.role.name,
      displayName: assignment.role.display_name,
      permissions: (assignment.role.permissions ?? []).map((p) => p.name),
      validFrom: assignment.valid_from,
      validTo: assignment.valid_to,
    }));
  const directGrants = direct
    .filter((assignment) =>
      isAssignmentActive({ valid_to: assignment.valid_to }),
    )
    .map((assignment) =>
      directPermissionForPolicy(assignment.permission, assignment),
    );
  return [...roles, ...directGrants];
}

export function directPermissionForPolicy(
  permission: { id: number; name: string; display_name: string },
  assignment?: { valid_from?: string | null; valid_to?: string | null },
): RoleForPolicy {
  return {
    roleId: -permission.id,
    name: `DIRECT:${permission.name}`,
    displayName: permission.display_name,
    permissions: [permission.name],
    validFrom: assignment?.valid_from,
    validTo: assignment?.valid_to,
  };
}

export async function loadRoleForPolicy(
  manager: EntityManager,
  roleId: number,
): Promise<RoleForPolicy> {
  const role = await manager.getRepository(Role).findOneOrFail({
    where: { id: roleId },
    relations: { permissions: true },
  });
  return {
    roleId: role.id,
    name: role.name,
    displayName: role.display_name,
    permissions: (role.permissions ?? []).map((p) => p.name),
  };
}

/**
 * Throws when the membership's roles, with `candidate` added or replacing
 * the same role, contain a blocking conflict. Returns the warnings.
 */
export async function assertNoRoleConflicts(
  manager: EntityManager,
  companyUserId: number,
  candidates: RoleForPolicy[],
  options: { removeIds?: number[]; preview?: boolean } = {},
): Promise<RoleConflict[]> {
  const current = await loadMembershipRolesForPolicy(manager, companyUserId);
  const replaced = new Set(candidates.map((candidate) => candidate.roleId));
  for (const id of options.removeIds ?? []) replaced.add(id);
  const conflicts = evaluateRoleConflicts([
    ...current.filter((role) => !replaced.has(role.roleId)),
    ...candidates,
  ]);
  const blocking = conflicts.filter((c) => c.severity === 'blocking');
  // Only report conflicts the candidates take part in, so an old violation
  // never blocks an unrelated assignment.
  const candidateNames = new Set(candidates.map((candidate) => candidate.name));
  const relevant = blocking.filter((c) =>
    c.roles.some((name) => candidateNames.has(name)),
  );
  if (options.preview) {
    return conflicts.filter((conflict) =>
      conflict.roles.some((name) => candidateNames.has(name)),
    );
  }
  if (relevant.length) {
    throw new ConflictException({
      message: 'Role assignment breaks segregation of duties',
      conflicts: relevant,
    });
  }
  return conflicts.filter(
    (c) =>
      c.severity === 'warning' &&
      c.roles.some((name) => candidateNames.has(name)),
  );
}
