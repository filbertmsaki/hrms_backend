import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Why a user may sign in without verifying their email. It does not mean the
 * email was verified: `is_email_verified` keeps that. Only EMPLOYEE_IMPORT
 * exists: accounts the employee import created, which receive a temporary
 * password from HR's sign-in sheet instead of a verification email.
 *
 * No existing rows are changed here. Existing imported accounts get the
 * exemption when HR issues their sign-in sheet (which also replaces the old
 * shared import password) or when the employee completes a password reset.
 */
export class AddUserEmailVerificationExemption1799000300000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE users ADD COLUMN email_verification_exempt_reason varchar(40)
        CONSTRAINT "CHK_users_email_verification_exempt_reason"
        CHECK (email_verification_exempt_reason IN ('EMPLOYEE_IMPORT'))
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE users DROP COLUMN email_verification_exempt_reason
    `);
  }
}
