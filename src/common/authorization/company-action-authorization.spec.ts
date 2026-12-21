import { ForbiddenException } from '@nestjs/common';
import type {
  AccessGrant,
  AuthenticatedUser,
} from '../interfaces/authenticated-user.interface';
import {
  authorizeCompanyAction,
  resolveActionEmployeeIds,
} from './company-action-authorization';

function grant(
  permission: string,
  scope: AccessGrant['scopes'][number],
  branchIds: number[] | null = null,
): AccessGrant {
  return {
    role: 'CUSTOM',
    permissions: [permission],
    scopes: [scope],
    branchIds,
    departmentIds: null,
  };
}

function actor(...grants: AccessGrant[]): AuthenticatedUser {
  return {
    id: 1,
    scope: 'company',
    companyId: 2,
    companyMembershipId: 3,
    employeeId: 4,
    email: 'actor@example.test',
    userType: 'COMPANY_USER',
    roles: ['CUSTOM'],
    permissions: [
      'data_scope:company',
      ...grants.flatMap((item) => item.permissions),
    ],
    grants,
  };
}

describe('company action authorization', () => {
  it('requires company-wide reach for the export grant itself', () => {
    const input = actor(
      grant('payroll:runs-read', 'company'),
      grant('payroll:runs-export', 'branch', [5]),
    );
    expect(() => authorizeCompanyAction(input, 'payroll.run.export')).toThrow(
      ForbiddenException,
    );
    input.permissions.push('payroll:runs-export');
    input.grants?.push(grant('payroll:runs-export', 'company'));
    expect(authorizeCompanyAction(input, 'payroll.run.export').companyId).toBe(
      2,
    );
  });

  it('does not use ambient reach for legacy direct grants', () => {
    const input = actor(grant('payroll:runs-read', 'company'));
    input.permissions.push('payroll:runs-export');
    expect(() => authorizeCompanyAction(input, 'payroll.run.export')).toThrow(
      ForbiddenException,
    );
  });

  it('unions explicit and fallback grants for one capability, then intersects required capabilities', async () => {
    const input = actor(
      grant('analytics:reports', 'branch', [5]),
      grant('analytics:reports', 'branch'),
      grant('analytics:exports', 'department'),
    );
    const decision = authorizeCompanyAction(
      input,
      'analytics.operational-report.export',
    );
    const lookup = jest.fn(async (scoped: AuthenticatedUser) => {
      if (scoped.permissions.includes('data_scope:department'))
        return [6, 7, 9];
      return scoped.scopeOverrides?.branchIds ? [5, 6] : [7, 8];
    });
    await expect(
      resolveActionEmployeeIds(input, decision, lookup),
    ).resolves.toEqual([6, 7]);
    expect(lookup).toHaveBeenCalledTimes(3);
    expect(input.permissions).toContain('data_scope:company');
  });

  it('rejects reuse of a decision after a company switch', async () => {
    const input = actor(
      grant('analytics:reports', 'company'),
      grant('analytics:exports', 'company'),
    );
    const decision = authorizeCompanyAction(
      input,
      'analytics.operational-report.export',
    );
    await expect(
      resolveActionEmployeeIds(
        { ...input, companyId: 7 },
        decision,
        async () => [],
      ),
    ).rejects.toThrow(ForbiddenException);
  });
});
