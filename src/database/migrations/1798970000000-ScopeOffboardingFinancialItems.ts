import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  grantPermissionsToSystemRoles,
  removePermissions,
} from '../migration-helpers/role-permission-grants';

const permissions = [
  {
    name: 'offboarding_settlements:read',
    displayName: 'View offboarding financial items',
    description:
      'Read scoped employee offboarding settlement amounts and records',
  },
  {
    name: 'offboarding_settlements:prepare',
    displayName: 'Prepare offboarding financial items',
    description: 'Create and update scoped draft offboarding settlement items',
  },
];

export class ScopeOffboardingFinancialItems1798970000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE "offboarding_settlement_items" ADD COLUMN "prepared_by_company_user_id" integer REFERENCES "company_users"("id") ON DELETE RESTRICT',
    );
    await ensurePermissions(queryRunner, permissions);
    const names = permissions.map(({ name }) => name);
    await grantPermissionsToSystemRoles(queryRunner, {
      COMPANY_ADMIN: names,
      HR_ADMIN: names,
    });
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await removePermissions(
      queryRunner,
      permissions.map(({ name }) => name),
    );
    await queryRunner.query(
      'ALTER TABLE "offboarding_settlement_items" DROP COLUMN "prepared_by_company_user_id"',
    );
  }
}
