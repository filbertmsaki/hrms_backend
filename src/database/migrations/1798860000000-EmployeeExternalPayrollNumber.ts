import { MigrationInterface, QueryRunner } from 'typeorm';

export class EmployeeExternalPayrollNumber1798860000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE employees ADD COLUMN payroll_external_number varchar(60)`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_employee_external_payroll_number" ON employees (company_id, lower(payroll_external_number)) WHERE payroll_external_number IS NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE employee_payroll_profiles DROP CONSTRAINT IF EXISTS "UQ_employee_payroll_number", ALTER COLUMN payroll_number DROP NOT NULL`,
    );
  }

  down(): Promise<void> {
    return Promise.reject(
      new Error(
        'Retain the external payroll identifiers when rolling back the application.',
      ),
    );
  }
}
