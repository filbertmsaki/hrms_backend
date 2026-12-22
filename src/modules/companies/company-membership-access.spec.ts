import { companyMembershipAccess } from './company-membership-access';
import { CompanyUser } from './entities/company-user.entity';
import { PermissionScope } from '../permissions/enums/permission-scope.enum';

describe('company membership access', () => {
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
