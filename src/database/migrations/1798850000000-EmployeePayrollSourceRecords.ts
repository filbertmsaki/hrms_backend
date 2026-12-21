import { MigrationInterface, QueryRunner } from 'typeorm';

export class EmployeePayrollSourceRecords1798850000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE employee_tax_details (
        id serial PRIMARY KEY,
        company_id integer NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        employee_id integer NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
        tax_residency_code varchar(40) NOT NULL,
        employment_tax_category varchar(60) NOT NULL,
        effective_from date NOT NULL,
        effective_to date,
        updated_by_company_user_id integer,
        version integer NOT NULL DEFAULT 1,
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_employee_tax_details_start" UNIQUE (company_id, employee_id, effective_from),
        CONSTRAINT "CK_employee_tax_details_dates" CHECK (effective_to IS NULL OR effective_from <= effective_to)
      )
    `);
    await queryRunner.query(`
      ALTER TABLE employee_statutory_memberships
        ALTER COLUMN membership_number TYPE text,
        ADD COLUMN verification_reference varchar(160),
        ADD COLUMN verified_at timestamptz,
        ADD COLUMN verified_by_company_user_id integer,
        ADD COLUMN exception_reference varchar(160)
    `);
    await queryRunner.query(
      `ALTER TABLE employee_payroll_enrollments ADD COLUMN cost_center_override boolean NOT NULL DEFAULT false`,
    );
  }

  down(): Promise<void> {
    return Promise.reject(
      new Error(
        'This migration stores employee payroll source records. Roll back the application with the additive schema in place.',
      ),
    );
  }
}
