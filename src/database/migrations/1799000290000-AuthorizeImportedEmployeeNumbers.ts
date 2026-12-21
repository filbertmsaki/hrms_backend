import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AuthorizeImportedEmployeeNumbers1799000290000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`
      ALTER TABLE users ALTER COLUMN user_no TYPE varchar(50);
      ALTER TABLE users DROP CONSTRAINT "UQ_e5f6813966537a78538a896d74b",
        ADD CONSTRAINT "UQ_e5f6813966537a78538a896d74b" UNIQUE (user_no) DEFERRABLE INITIALLY IMMEDIATE;
      ALTER TABLE employees DROP CONSTRAINT "UQ_employee_company_employee_no",
        ADD CONSTRAINT "UQ_employee_company_employee_no" UNIQUE (company_id, employee_no) DEFERRABLE INITIALLY IMMEDIATE;
      ALTER TABLE access_group_employees DROP CONSTRAINT "UQ_access_group_employees_group_employee_no",
        ADD CONSTRAINT "UQ_access_group_employees_group_employee_no" UNIQUE (access_group_id, employee_no) DEFERRABLE INITIALLY IMMEDIATE;

      ALTER TABLE employee_number_history DROP CONSTRAINT employee_number_history_pkey;
      ALTER TABLE employee_number_history ADD PRIMARY KEY (company_id, previous_number, employee_id);

      CREATE OR REPLACE FUNCTION prevent_employee_number_change() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.company_id IS DISTINCT FROM NEW.company_id OR (
          OLD.employee_no IS DISTINCT FROM NEW.employee_no AND
          current_setting('hrms.employee_number_import_company', true) IS DISTINCT FROM OLD.company_id::text
        ) THEN
          RAISE EXCEPTION 'Use the employee import to change an assigned employee number';
        END IF;
        RETURN NEW;
      END $$;

      CREATE TABLE employee_import_number_changes (
        id bigserial PRIMARY KEY,
        company_id int NOT NULL,
        batch_id int NOT NULL,
        row_number int NOT NULL,
        employee_id int NOT NULL,
        user_id int NOT NULL,
        changed_by_company_user_id int,
        previous_employee_number varchar(50),
        previous_user_number varchar(50),
        employee_number varchar(50) NOT NULL,
        changed_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (batch_id, row_number)
      );
      CREATE INDEX employee_import_number_changes_employee
        ON employee_import_number_changes(company_id, employee_id, changed_at);
    `);
  }

  down(): Promise<void> {
    return Promise.reject(
      new Error(
        'Restore the matching pre-import backup to revert employee number history.',
      ),
    );
  }
}
