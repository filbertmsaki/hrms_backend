import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  grantPermissionsToSystemRoles,
  revokePermissionsFromSystemRoles,
} from '../migration-helpers/role-permission-grants';

const bankNumber = 'employee_bank_accounts:read-full';
const identificationNumber = 'employee_identifications:read-full';
const identificationCopy = 'employee_identifications:download-copy';

const grants = {
  COMPANY_ADMIN: [bankNumber, identificationNumber, identificationCopy],
  HR_ADMIN: [bankNumber, identificationNumber, identificationCopy],
  HR_OFFICER: [identificationNumber, identificationCopy],
  PAYROLL_OFFICER: [bankNumber],
};

export class EmployeeSensitiveAccessPermissions1799000310000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await ensurePermissions(queryRunner, [
      {
        name: bankNumber,
        displayName: 'Read full employee bank account numbers',
        description: 'View full bank account numbers within employee scope.',
      },
      {
        name: identificationNumber,
        displayName: 'Read full employee identification numbers',
        description: 'View full identification numbers within employee scope.',
      },
      {
        name: identificationCopy,
        displayName: 'Download employee identification copies',
        description: 'Download identification copies within employee scope.',
      },
    ]);
    await grantPermissionsToSystemRoles(queryRunner, grants);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Retain the catalogue entries so a rollback preserves delegated grants.
    await revokePermissionsFromSystemRoles(queryRunner, grants);
  }
}
