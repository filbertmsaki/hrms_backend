import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  grantPermissionsToSystemRoles,
  removePermissions,
} from '../migration-helpers/role-permission-grants';

const name = 'recruitment:finance-review';

export class AddRecruitmentFinanceReviewPermission1798940000001 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await ensurePermissions(runner, [
      {
        name,
        displayName: 'Review hiring budgets and offers',
        description:
          'Approve or reject hiring budgets and approve company job offers',
      },
    ]);
    await grantPermissionsToSystemRoles(runner, { PAYROLL_APPROVER: [name] });
  }

  async down(runner: QueryRunner): Promise<void> {
    await removePermissions(runner, [name]);
  }
}
