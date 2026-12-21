import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddInternalPayrollRunsAndInputs1798810000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE payroll_runs (
        id serial PRIMARY KEY,
        company_id int NOT NULL REFERENCES companies(id),
        period_id int NOT NULL REFERENCES payroll_periods(id),
        status varchar(20) NOT NULL CHECK (status IN ('CALCULATED', 'APPROVED', 'LOCKED')),
        results jsonb NOT NULL,
        fingerprint varchar(64) NOT NULL,
        prepared_by int NOT NULL,
        approved_by int,
        locked_by int,
        version int NOT NULL DEFAULT 1,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_rebuilt_payroll_run_period" UNIQUE (company_id, period_id)
      )
    `);
    await queryRunner.query(`
      CREATE TABLE employee_payroll_period_inputs (
        id serial PRIMARY KEY,
        company_id int NOT NULL REFERENCES companies(id),
        period_id int NOT NULL REFERENCES payroll_periods(id),
        employee_id int NOT NULL REFERENCES employees(id),
        source_period_id int REFERENCES payroll_periods(id),
        reference varchar(100),
        component_code varchar(80) NOT NULL,
        amount numeric(18,2) NOT NULL CHECK (amount > 0),
        reason text NOT NULL,
        status varchar(20) NOT NULL CHECK (status IN ('DRAFT', 'APPROVED', 'CANCELLED')),
        requested_by int NOT NULL,
        approved_by int,
        version int NOT NULL DEFAULT 1,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_payroll_period_input_correction_reference" UNIQUE (company_id, employee_id, source_period_id, reference)
      )
    `);
    await queryRunner.query(
      'CREATE INDEX "IDX_payroll_period_input_employee" ON employee_payroll_period_inputs (company_id, period_id, employee_id)',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE employee_payroll_period_inputs');
    await queryRunner.query('DROP TABLE payroll_runs');
  }
}
