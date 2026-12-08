import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  grantPermissionsToSystemRoles,
  removePermissions,
  revokePermissionsFromSystemRoles,
} from '../migration-helpers/role-permission-grants';

const permissions = [
  {
    name: 'payroll:runs-review',
    displayName: 'Review payroll runs',
    description:
      'Review a calculated payroll run when assigned its review stage',
  },
  {
    name: 'payroll:workflow-manage',
    displayName: 'Manage internal payroll workflow',
    description:
      'Configure payroll delegation and complete internal payroll operations after required stages are resolved',
  },
  {
    name: 'payroll:workflow-override',
    displayName: 'Override a payroll workflow stage',
    description:
      'Bypass an assigned payroll review or approval with a recorded reason',
  },
];

const hrPreparation = [
  'payroll:config-read',
  'payroll:inputs-read',
  'payroll:periods-read',
  'payroll:profiles-read',
  'payroll:runs-read',
  'payroll:payslips-read',
  'payroll:reports',
  'payroll:config',
  'payroll:inputs',
  'payroll:periods',
  'payroll:profiles',
  'payroll:runs-process',
];

export class ConfigurePayrollWorkflowDelegation1798910000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE payroll_runs ADD COLUMN approval_levels jsonb',
    );
    await ensurePermissions(queryRunner, permissions);
    await queryRunner.query(`
      INSERT INTO roles (name, display_name, description, company_id, default_scope_type, is_system_generated)
      SELECT 'PAYROLL_REVIEWER', 'Payroll Reviewer', 'Reviews calculated payroll when assigned the review stage.',
        id, 'company', true FROM companies
      ON CONFLICT DO NOTHING
    `);
    await grantPermissionsToSystemRoles(queryRunner, {
      HR_ADMIN: [
        ...hrPreparation,
        'payroll:workflow-manage',
        'payroll:workflow-override',
      ],
      PAYROLL_APPROVER: ['payroll:runs-review'],
      PAYROLL_REVIEWER: [
        'payroll:periods-read',
        'payroll:runs-read',
        'payroll:runs-review',
      ],
    });
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await revokePermissionsFromSystemRoles(queryRunner, {
      HR_ADMIN: hrPreparation,
    });
    await removePermissions(
      queryRunner,
      permissions.map(({ name }) => name),
    );
    await queryRunner.query(`
      DELETE FROM roles r WHERE r.name = 'PAYROLL_REVIEWER' AND r.is_system_generated
        AND NOT EXISTS (SELECT 1 FROM company_user_roles a WHERE a.role_id = r.id)
        AND NOT EXISTS (SELECT 1 FROM payroll_approval_levels l WHERE l.role_id = r.id)
    `);
    await queryRunner.query(
      'ALTER TABLE payroll_runs DROP COLUMN approval_levels',
    );
  }
}
