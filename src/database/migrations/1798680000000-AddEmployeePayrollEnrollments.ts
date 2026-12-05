import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Payroll → Enrollment (phase 2): an employee's enrollment on payroll, its
 * approval decisions and the employee's statutory scheme memberships.
 *
 * - `employee_payroll_enrollments`: calendar, salary structure code, approved
 *   compensation version, payment details, status and approval level. Partial
 *   unique indexes allow one in-progress (DRAFT / PENDING_APPROVAL / APPROVED /
 *   REJECTED) and one ACTIVE enrollment per employee.
 * - `employee_payroll_enrollment_approvals`: one row per level decision.
 * - `employee_statutory_memberships`: scheme memberships (NSSF, PSSSF, NHIF,
 *   HESLB…) with membership numbers and effective dates.
 *
 * Hand-written to match the entities in
 * `modules/hr/payroll/entities/employee-payroll-enrollment.entities.ts`;
 * primary and foreign keys carry the readable names declared there.
 */
const CREATE_STATEMENTS: string[] = [
  `CREATE TABLE "employee_payroll_enrollments" ("id" SERIAL NOT NULL, "company_id" integer NOT NULL, "employee_id" integer NOT NULL, "calendar_id" integer NOT NULL, "salary_structure_code" character varying(40) NOT NULL, "compensation_version_id" integer, "grade_code" character varying(20), "payment_method" character varying(30) NOT NULL, "bank_account_id" integer, "cost_center" character varying(60), "effective_from" date NOT NULL, "effective_to" date, "status" character varying(30) NOT NULL DEFAULT 'DRAFT', "current_level_order" smallint, "notes" text, "rejection_reason" text, "validation_summary" jsonb, "approved_at" TIMESTAMP WITH TIME ZONE, "activated_at" TIMESTAMP WITH TIME ZONE, "activated_by_company_user_id" integer, "ended_at" TIMESTAMP WITH TIME ZONE, "end_reason" text, "created_by_company_user_id" integer, "submitted_by_company_user_id" integer, "submitted_at" TIMESTAMP WITH TIME ZONE, "updated_by_company_user_id" integer, "version" integer NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_employee_payroll_enrollment" PRIMARY KEY ("id"))`,
  `CREATE UNIQUE INDEX "UQ_employee_payroll_enrollment_active" ON "employee_payroll_enrollments" ("company_id", "employee_id") WHERE "status" = 'ACTIVE'`,
  `CREATE UNIQUE INDEX "UQ_employee_payroll_enrollment_in_progress" ON "employee_payroll_enrollments" ("company_id", "employee_id") WHERE "status" IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED')`,
  `CREATE INDEX "IDX_employee_payroll_enrollment_status" ON "employee_payroll_enrollments" ("company_id", "status") `,
  `CREATE TABLE "employee_payroll_enrollment_approvals" ("id" SERIAL NOT NULL, "company_id" integer NOT NULL, "enrollment_id" integer NOT NULL, "level_order" smallint, "level_name" character varying(120), "decision" character varying(20) NOT NULL, "decided_by_company_user_id" integer, "note" text, "decided_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_employee_payroll_enrollment_approval" PRIMARY KEY ("id"))`,
  `CREATE INDEX "IDX_employee_payroll_enrollment_approval_enrollment" ON "employee_payroll_enrollment_approvals" ("enrollment_id") `,
  `CREATE TABLE "employee_statutory_memberships" ("id" SERIAL NOT NULL, "company_id" integer NOT NULL, "employee_id" integer NOT NULL, "scheme_code" character varying(30) NOT NULL, "membership_number" character varying(100), "effective_from" date NOT NULL, "effective_to" date, "notes" text, "updated_by_company_user_id" integer, "version" integer NOT NULL, "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "UQ_employee_statutory_membership" UNIQUE ("company_id", "employee_id", "scheme_code", "effective_from"), CONSTRAINT "PK_employee_statutory_membership" PRIMARY KEY ("id"))`,
  `CREATE INDEX "IDX_employee_statutory_membership_employee" ON "employee_statutory_memberships" ("company_id", "employee_id") `,
  `ALTER TABLE "employee_payroll_enrollments" ADD CONSTRAINT "FK_employee_payroll_enrollment_employee" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
  `ALTER TABLE "employee_payroll_enrollments" ADD CONSTRAINT "FK_employee_payroll_enrollment_calendar" FOREIGN KEY ("calendar_id") REFERENCES "payroll_calendars"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
  `ALTER TABLE "employee_payroll_enrollments" ADD CONSTRAINT "FK_employee_payroll_enrollment_compensation_version" FOREIGN KEY ("compensation_version_id") REFERENCES "employee_compensation_versions"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
  `ALTER TABLE "employee_payroll_enrollments" ADD CONSTRAINT "FK_employee_payroll_enrollment_bank_account" FOREIGN KEY ("bank_account_id") REFERENCES "employee_bank_accounts"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
  `ALTER TABLE "employee_payroll_enrollment_approvals" ADD CONSTRAINT "FK_employee_payroll_enrollment_approval_enrollment" FOREIGN KEY ("enrollment_id") REFERENCES "employee_payroll_enrollments"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
  `ALTER TABLE "employee_statutory_memberships" ADD CONSTRAINT "FK_employee_statutory_membership_employee" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE CASCADE ON UPDATE NO ACTION`,
];

export class AddEmployeePayrollEnrollments1798680000000 implements MigrationInterface {
  name = 'AddEmployeePayrollEnrollments1798680000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    for (const statement of CREATE_STATEMENTS)
      await queryRunner.query(statement);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    // Dropping a table drops its indexes and the foreign keys it owns.
    await queryRunner.query(
      `DROP TABLE IF EXISTS "employee_payroll_enrollment_approvals"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "employee_statutory_memberships"`,
    );
    await queryRunner.query(
      `DROP TABLE IF EXISTS "employee_payroll_enrollments"`,
    );
  }
}
