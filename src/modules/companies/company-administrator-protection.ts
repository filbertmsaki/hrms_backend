import { ConflictException, ForbiddenException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { companyPermissionDecision } from '../../common/authorization/company-action-authorization';
import { AuthenticatedUser } from '../../common/interfaces/authenticated-user.interface';
import { hasPermission } from '../../common/utils/permission.util';
import { todayIsoDate } from '../../common/utils/access-grants.util';
import { companyMembershipAccess } from './company-membership-access';
import { CompanyUser } from './entities/company-user.entity';
import { Company } from './entities/company.entity';

export function assertCompanyAccessEditor(
  actor: AuthenticatedUser | undefined,
  companyId: number,
  userId: number,
) {
  const decision = companyPermissionDecision(
    actor,
    [['company_users:update']],
    'company',
  );
  if (decision.companyId !== companyId || actor?.id === userId)
    throw new ForbiddenException(
      'A different user in the active company is required',
    );
}

export async function lockCompanyAccess(
  manager: EntityManager,
  companyId: number,
) {
  await manager.getRepository(Company).findOneOrFail({
    where: { id: companyId },
    select: { id: true },
    lock: { mode: 'pessimistic_write' },
  });
}

async function activeMemberships(
  manager: EntityManager,
  companyId: number,
): Promise<CompanyUser[]> {
  return manager.getRepository(CompanyUser).find({
    where: {
      company_id: companyId,
      status: 'active',
      user: { status: 'active' },
    },
    relations: {
      role_assignments: { role: { permissions: true } },
      permission_assignments: { permission: true },
      permission_denies: { permission: true },
    },
  });
}

function isAdministrator(membership: CompanyUser, day: string): boolean {
  const now = day === todayIsoDate() ? new Date() : new Date(`${day}T00:00:00`);
  const { permissions, grants } = companyMembershipAccess(membership, day, now);
  return ['company_users:read', 'company_users:update', 'roles:read'].every(
    (key) =>
      hasPermission(permissions, key) &&
      grants.some(
        (grant) =>
          grant.scopes.includes('company') &&
          hasPermission(grant.permissions, key),
      ),
  );
}

export async function workingCompanyAdministratorIds(
  manager: EntityManager,
  companyId: number,
): Promise<number[]> {
  const today = todayIsoDate();
  return (await activeMemberships(manager, companyId))
    .filter((member) => isAdministrator(member, today))
    .map(({ id }) => id);
}

function assertNoFutureGap(memberships: CompanyUser[], today: string) {
  const checkpoints = new Set<string>();
  for (const member of memberships) {
    for (const assignment of [
      ...(member.role_assignments ?? []),
      ...(member.permission_assignments ?? []),
    ]) {
      if (!assignment.valid_to || assignment.valid_to < today) continue;
      const end = new Date(assignment.valid_to + 'T00:00:00Z');
      end.setUTCDate(end.getUTCDate() + 1);
      checkpoints.add(end.toISOString().slice(0, 10));
    }
  }
  for (const day of checkpoints) {
    if (!memberships.some((member) => isAdministrator(member, day)))
      throw new ConflictException(
        'An expiry would leave the company without a working administrator. Assign a replacement with continuous access first.',
      );
  }
}

export async function assertReplacementAdministrator(
  manager: EntityManager,
  companyId: number,
  removingMembershipId: number,
) {
  const today = todayIsoDate();
  const memberships = await activeMemberships(manager, companyId);
  if (!memberships.some((member) => isAdministrator(member, today))) return;
  const remaining = memberships.filter(
    (member) => member.id !== removingMembershipId,
  );
  if (!remaining.some((member) => isAdministrator(member, today)))
    throw new ConflictException(
      'Assign a replacement before removing the last working company administrator.',
    );
  assertNoFutureGap(remaining, today);
}

export async function assertCompanyAdministrationPreserved(
  manager: EntityManager,
  companyId: number,
  previousAdministrators: number[],
) {
  const today = todayIsoDate();
  const memberships = await activeMemberships(manager, companyId);
  const hasCurrentAdministrator = memberships.some((member) =>
    isAdministrator(member, today),
  );
  if (previousAdministrators.length && !hasCurrentAdministrator)
    throw new ConflictException(
      'Assign a replacement before removing the last working company administrator.',
    );
  if (hasCurrentAdministrator) assertNoFutureGap(memberships, today);
}
