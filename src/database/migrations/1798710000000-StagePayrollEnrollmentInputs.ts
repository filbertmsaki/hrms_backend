import { MigrationInterface, QueryRunner } from 'typeorm';

export class StagePayrollEnrollmentInputs1798710000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "employee_payroll_enrollments"
        ADD COLUMN "approval_fingerprint" varchar(64),
        ADD COLUMN "approval_levels" jsonb
    `);
    await queryRunner.query(`
      CREATE TABLE "payroll_enrollment_inputs" (
        "enrollment_id" integer NOT NULL,
        "payload" text NOT NULL,
        CONSTRAINT "PK_payroll_enrollment_inputs" PRIMARY KEY ("enrollment_id"),
        CONSTRAINT "FK_payroll_enrollment_inputs_enrollment"
          FOREIGN KEY ("enrollment_id") REFERENCES "employee_payroll_enrollments"("id")
          ON DELETE CASCADE
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE "payroll_enrollment_inputs"');
    await queryRunner.query(`
      ALTER TABLE "employee_payroll_enrollments"
        DROP COLUMN "approval_levels",
        DROP COLUMN "approval_fingerprint"
    `);
  }
}
