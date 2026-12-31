import { companyMembershipAccess } from './company-membership-access';
import { CompanyUser } from './entities/company-user.entity';
import { PermissionScope } from '../permissions/enums/permission-scope.enum';

describe('company membership access', () => {
  it('expires assignments on the configured company date', () => {
    const membership = {
      company_id: 5,
      permission_assignments: [
        {
          permission: {
            name: 'access_control_sync:execute',
            scope: PermissionScope.COMPANY,
          },
          scope_type: 'company',
          valid_to: '2026-12-31',
        },
      ],
    } as unknown as CompanyUser;
    const now = new Date('2027-01-01T00:30:00Z');
    const permissions = (timezone: string) =>
      companyMembershipAccess(
        { ...membership, company: { metadata: { timezone } } } as CompanyUser,
        undefined,
        now,
      ).permissions;
    expect(permissions('Africa/Dar_es_Salaam')).not.toContain(
      'access_control_sync:execute',
    );
    expect(permissions('America/Los_Angeles')).toContain(
      'access_control_sync:execute',
    );
  });
  it('blocks a permission and its parent across two roles and a direct grant until expiry', () => {
    const child = {
      name: 'leave_balances:read-own',
      scope: PermissionScope.COMPANY,
    };
    const parent = {
      name: 'leave_balances:read',
      scope: PermissionScope.COMPANY,
    };
    const unrelated = {
      name: 'employees:read',
      scope: PermissionScope.COMPANY,
    };
    const membership = {
      company_id: 5,
      role_assignments: [parent, child].map((permission, index) => ({
        role_id: index + 1,
        role: {
          name: `ROLE_${index}`,
          company_id: 5,
          permissions: [permission, unrelated],
          default_scope_type: 'company',
        },
      })),
      permission_assignments: [{ permission: child, scope_type: 'self' }],
      permission_denies: [
        { permission: child, expires_at: new Date('2027-03-01T13:00:00Z') },
      ],
    } as unknown as CompanyUser;

    const active = companyMembershipAccess(
      membership,
      '2027-03-01',
      new Date('2027-03-01T12:59:59Z'),
    );
    expect(
      active.permissions.filter((key) => !key.startsWith('data_scope:')),
    ).toEqual([unrelated.name]);
    expect(active.grants.flatMap(({ permissions }) => permissions)).toEqual([
      unrelated.name,
      unrelated.name,
    ]);
    const expired = companyMembershipAccess(
      membership,
      '2027-03-01',
      new Date('2027-03-01T13:00:00Z'),
    );
    expect(expired.permissions).toEqual(
      expect.arrayContaining([child.name, parent.name, unrelated.name]),
    );
  });

  it('attributes an implied permission to the active scoped assignment only', () => {
    const permission = {
      name: 'leave_balances:read',
      scope: PermissionScope.COMPANY,
    };
    const member = {
      company_id: 7,
      role_assignments: [],
      permission_assignments: [
        {
          permission,
          scope_type: 'branch',
          scope_ids: [3],
          valid_to: '2027-03-01',
        },
        { permission, scope_type: 'company', valid_to: '2027-01-01' },
      ],
    } as unknown as CompanyUser;

    const access = companyMembershipAccess(member, '2027-02-01');
    expect(access.permissions).toContain('leave_balances:read-own');
    expect(access).toMatchObject({
      sources: [
        {
          via: 'direct',
          valid_to: '2027-03-01',
          grant: {
            scopes: ['branch'],
            branchIds: [3],
            permissions: expect.arrayContaining([
              permission.name,
              'leave_balances:read-own',
            ]),
          },
        },
      ],
    });
  });
});
