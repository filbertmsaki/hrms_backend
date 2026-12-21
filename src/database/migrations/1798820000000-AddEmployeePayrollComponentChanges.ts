import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddEmployeePayrollComponentChanges1798820000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE employee_payroll_component_changes (
        id serial PRIMARY KEY,
        company_id int NOT NULL REFERENCES companies(id),
        employee_id int NOT NULL REFERENCES employees(id),
        component_code varchar(40) NOT NULL,
        section varchar(20) NOT NULL CHECK (section IN ('EARNING', 'DEDUCTION', 'BENEFIT', 'EXTERNAL_LOAN')),
        effective_from date NOT NULL,
        effective_to date CHECK (effective_to >= effective_from),
        amount numeric(18,2) CHECK (amount > 0),
        rate numeric(9,4) CHECK (rate > 0 AND rate <= 1000),
        stopped boolean NOT NULL DEFAULT false,
        provider varchar(150),
        reference varchar(150),
        document_id int,
        previous_id int REFERENCES employee_payroll_component_changes(id),
        reason text NOT NULL,
        status varchar(20) NOT NULL CHECK (status IN ('DRAFT', 'APPROVED', 'REJECTED', 'CANCELLED')),
        decision_reason text,
        requested_by int NOT NULL,
        decided_by int,
        version int NOT NULL DEFAULT 1,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CHECK ((stopped AND amount IS NULL AND rate IS NULL) OR
          (NOT stopped AND ((amount IS NULL) <> (rate IS NULL)))),
        FOREIGN KEY (company_id, component_code) REFERENCES salary_components(company_id, code)
      )
    `);
    await queryRunner.query(`
      CREATE INDEX "IDX_payroll_component_changes_employee"
      ON employee_payroll_component_changes (company_id, employee_id, component_code, effective_from)
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX "UQ_payroll_component_changes_draft"
      ON employee_payroll_component_changes (company_id, employee_id, component_code)
      WHERE status = 'DRAFT'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP TABLE employee_payroll_component_changes');
  }
}
