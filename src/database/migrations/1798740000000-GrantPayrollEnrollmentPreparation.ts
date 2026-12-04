import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  grantPermissionsToSystemRoles,
  revokePermissionsFromSystemRoles,
} from '../migration-helpers/role-permission-grants';

const grants = {
  HR_OFFICER: [
    'payroll:config-read',
    'payroll:profiles-read',
    'payroll:profiles',
  ],
};

export class GrantPayrollEnrollmentPreparation1798740000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await grantPermissionsToSystemRoles(queryRunner, grants);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await revokePermissionsFromSystemRoles(queryRunner, grants);
  }
}
