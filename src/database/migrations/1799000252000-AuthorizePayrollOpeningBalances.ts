import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  grantPermissionsToSystemRoles,
  removePermissions,
} from '../migration-helpers/role-permission-grants';

const permissions = [
  {
    name: 'payroll:ob-prepare',
    displayName: 'Prepare payroll opening balances',
    description: 'Enter, import and submit opening balances',
  },
  {
    name: 'payroll:ob-review',
    displayName: 'Review payroll opening balances',
    description: 'Review opening balances and enter reconciliation evidence',
  },
  {
    name: 'payroll:ob-approve',
    displayName: 'Approve payroll opening balances',
    description: 'Independently lock and reverse opening balances',
  },
];

export class AuthorizePayrollOpeningBalances1799000252000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await ensurePermissions(queryRunner, permissions);
    await grantPermissionsToSystemRoles(queryRunner, {
      COMPANY_ADMIN: ['payroll:ob-prepare'],
      PAYROLL_OFFICER: ['payroll:ob-prepare'],
      PAYROLL_APPROVER: ['payroll:ob-review', 'payroll:ob-approve'],
    });
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await removePermissions(
      queryRunner,
      permissions.map(({ name }) => name),
    );
  }
}
