import { MigrationInterface, QueryRunner } from 'typeorm';

export class CompletePayrollEnrollmentLifecycle1798700000000 implements MigrationInterface {
  name = 'CompletePayrollEnrollmentLifecycle1798700000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "employee_payroll_enrollments"
      ADD COLUMN "activation_last_attempt_at" timestamptz,
      ADD COLUMN "activation_blocked_reason" text
    `);
    await queryRunner.query(
      `DROP INDEX "UQ_employee_payroll_enrollment_in_progress"`,
    );
    await queryRunner.query(`
      CREATE UNIQUE INDEX "UQ_employee_payroll_enrollment_in_progress"
      ON "employee_payroll_enrollments" ("company_id", "employee_id")
      WHERE "status" IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SCHEDULED', 'RETURNED', 'REJECTED')
    `);
    await queryRunner.query(`
      CREATE INDEX "IDX_employee_payroll_enrollment_due"
      ON "employee_payroll_enrollments" ("effective_from", "id")
      WHERE "status" IN ('APPROVED', 'SCHEDULED')
    `);
    await queryRunner.query(`
      UPDATE "employee_payroll_enrollments"
      SET "status" = 'SCHEDULED', "version" = "version" + 1, "updated_at" = now()
      WHERE "status" = 'APPROVED'
      AND "effective_from" > (now() AT TIME ZONE 'Africa/Dar_es_Salaam')::date
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const rows = (await queryRunner.query(`
      SELECT 1 FROM "employee_payroll_enrollments"
      WHERE "status" IN ('SCHEDULED', 'RETURNED', 'CANCELLED')
      LIMIT 1
    `)) as unknown[];
    if (rows.length) {
      throw new Error(
        'Cannot downgrade while enrollments use the new lifecycle statuses.',
      );
    }
    await queryRunner.query(`DROP INDEX "IDX_employee_payroll_enrollment_due"`);
    await queryRunner.query(
      `DROP INDEX "UQ_employee_payroll_enrollment_in_progress"`,
    );
    await queryRunner.query(`
      CREATE UNIQUE INDEX "UQ_employee_payroll_enrollment_in_progress"
      ON "employee_payroll_enrollments" ("company_id", "employee_id")
      WHERE "status" IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED')
    `);
    await queryRunner.query(`
      ALTER TABLE "employee_payroll_enrollments"
      DROP COLUMN "activation_last_attempt_at",
      DROP COLUMN "activation_blocked_reason"
    `);
  }
}
