import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  removePermissions,
} from '../migration-helpers/role-permission-grants';

const permissions = [
  {
    name: 'employee_movements:intercompany-review',
    displayName: 'Review Intercompany Transfers',
    description:
      'Initiate and independently review company-to-company employment handoffs',
  },
  {
    name: 'employee_movements:intercompany-finance',
    displayName: 'Reconcile Intercompany Transfers',
    description:
      'Reconcile and confirm company-to-company payroll and liability evidence',
  },
];

export class AddIntercompanyEmploymentHandoffs1798970000008 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`CREATE TABLE intercompany_employment_handoffs (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      source_company_id int NOT NULL REFERENCES companies(id),
      receiving_company_id int NOT NULL REFERENCES companies(id),
      source_employee_id int NOT NULL REFERENCES employees(id),
      receiving_employee_id int REFERENCES employees(id),
      mode text NOT NULL CHECK (mode IN ('SAME_EMPLOYER', 'SECONDMENT', 'EMPLOYER_CHANGE', 'SEPARATION_AND_REHIRE')),
      status text NOT NULL DEFAULT 'SUBMITTED' CHECK (status IN ('SUBMITTED', 'SOURCE_APPROVED', 'RECEIVING_APPROVED', 'READY', 'COMPLETED', 'CANCELLED')),
      effective_date date NOT NULL,
      end_date date,
      source_employer_reference text NOT NULL,
      receiving_employer_reference text,
      requested_by_user_id int NOT NULL REFERENCES users(id),
      confirmed_source_finance_at timestamptz,
      confirmed_receiving_finance_at timestamptz,
      source_offboarding_id int REFERENCES offboarding_requests(id),
      decisions jsonb NOT NULL DEFAULT '[]'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now(),
      completed_at timestamptz,
      CHECK (source_company_id <> receiving_company_id),
      CHECK (end_date IS NULL OR end_date >= effective_date),
      CHECK (mode <> 'SECONDMENT' OR end_date IS NOT NULL)
    )`);
    await runner.query(`CREATE UNIQUE INDEX "UQ_intercompany_employment_open_source"
      ON intercompany_employment_handoffs(source_company_id, source_employee_id) WHERE status NOT IN ('COMPLETED', 'CANCELLED')`);
    await runner.query(
      'CREATE INDEX "IDX_intercompany_receiving_status" ON intercompany_employment_handoffs(receiving_company_id, status, effective_date)',
    );
    await ensurePermissions(runner, permissions);
  }

  async down(runner: QueryRunner) {
    await removePermissions(
      runner,
      permissions.map(({ name }) => name),
    );
    await runner.query('DROP TABLE intercompany_employment_handoffs');
  }
}
