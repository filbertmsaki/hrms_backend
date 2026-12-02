import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  grantPermissionsToSystemRoles,
  MigrationPermissionDefinition,
  removePermissions,
} from '../migration-helpers/role-permission-grants';

/**
 * Salary read/assign used to be reachable with `onboarding_requests:update`,
 * a self-service permission every employee holds. These dedicated
 * permissions replace it on the payroll salary endpoints; HR gets them here.
 * Values copied from permission-catalog.ts on 2026-12-02.
 */
const PERMISSIONS: MigrationPermissionDefinition[] = [
  {
    name: 'employee_salary:read',
    displayName: 'View employee salaries',
    description:
      "Allow viewing any employee's salary, salary breakdown, compensation history and salary structures",
  },
  {
    name: 'employee_salary:assign',
    displayName: 'Assign starting salaries',
    description:
      'Allow proposing a starting salary for an employee; a different assigned approver must approve it',
  },
];

const NAMES = PERMISSIONS.map((permission) => permission.name);

export class EmployeeSalaryPermissions1798000700000 implements MigrationInterface {
  name = 'EmployeeSalaryPermissions1798000700000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await ensurePermissions(queryRunner, PERMISSIONS);
    await grantPermissionsToSystemRoles(queryRunner, {
      COMPANY_ADMIN: NAMES,
      HR_MANAGER: NAMES,
      HR_OFFICER: NAMES,
    });
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await removePermissions(queryRunner, NAMES);
  }
}
