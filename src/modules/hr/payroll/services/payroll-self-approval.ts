import { ForbiddenException } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import {
  hasAnyPermission,
  hasPermission,
} from '../../../../common/utils/permission.util';
import { PayrollSettings } from '../entities/payroll-settings.entity';

export const PAYROLL_SETUP_APPROVE = 'payroll:setup-approve';

export function hasPayrollSetupApproval(actor: AuthenticatedUser): boolean {
  return (
    hasPermission(actor.permissions, PAYROLL_SETUP_APPROVE) &&
    (actor.grants ?? []).some(
      (grant) =>
        grant.scopes.includes('company') &&
        hasPermission(grant.permissions, PAYROLL_SETUP_APPROVE),
    )
  );
}

export function assertPayrollSetupReviewPermission(
  actor: AuthenticatedUser,
  ...otherPermissions: string[]
): void {
  if (
    !hasPayrollSetupApproval(actor) &&
    !hasAnyPermission(actor.permissions, otherPermissions)
  ) {
    throw new ForbiddenException(
      'You do not have permission to review this payroll setup change.',
    );
  }
}

export async function payrollSetupSelfApprovalAllowed(
  manager: EntityManager,
  companyId: number,
  actor: AuthenticatedUser,
): Promise<boolean> {
  return (
    hasPayrollSetupApproval(actor) ||
    (await payrollSelfApprovalAllowed(manager, companyId))
  );
}

/**
 * Company-wide self-approval setting for setup, enrollments and starting
 * salaries. Own-pay decisions require authorization specific to that workflow.
 */
export async function payrollSelfApprovalAllowed(
  manager: EntityManager,
  companyId: number,
): Promise<boolean> {
  const settings = await manager.getRepository(PayrollSettings).findOne({
    where: { companyId },
    select: { id: true, allowSelfApproval: true },
  });
  return settings?.allowSelfApproval === true;
}
