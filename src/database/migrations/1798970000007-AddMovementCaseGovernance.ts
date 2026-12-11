import { MigrationInterface, QueryRunner } from 'typeorm';
import {
  ensurePermissions,
  removePermissions,
} from '../migration-helpers/role-permission-grants';

const permissions = [
  {
    name: 'employee_movements:legal-review',
    displayName: 'Review Employment Change Basis',
    description:
      'Independently validate employment change and compensation evidence',
  },
  {
    name: 'employee_movements:appeal-review',
    displayName: 'Review Employment Change Appeals',
    description:
      'Record and resolve confidential appeals on employment changes',
  },
];

export class AddMovementCaseGovernance1798970000007 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`ALTER TABLE employee_movements
      ADD COLUMN temporary_end_date date,
      ADD COLUMN reverses_movement_id int REFERENCES employee_movements(id) ON DELETE RESTRICT,
      ADD COLUMN case_terms jsonb,
      ADD COLUMN case_decisions jsonb,
      ADD CONSTRAINT "CHK_employee_movement_temporary_window" CHECK (temporary_end_date IS NULL OR temporary_end_date >= effective_date)`);
    await runner.query(`CREATE INDEX "IDX_employee_movement_temporary_end"
      ON employee_movements(company_id, temporary_end_date) WHERE temporary_end_date IS NOT NULL`);
    await runner.query(`CREATE UNIQUE INDEX "UQ_employee_movement_active_reversal"
      ON employee_movements(company_id, reverses_movement_id)
      WHERE reverses_movement_id IS NOT NULL AND status NOT IN ('REJECTED', 'CANCELLED')`);
    await ensurePermissions(runner, permissions);
  }

  async down(runner: QueryRunner) {
    await removePermissions(
      runner,
      permissions.map(({ name }) => name),
    );
    await runner.query('DROP INDEX "UQ_employee_movement_active_reversal"');
    await runner.query('DROP INDEX "IDX_employee_movement_temporary_end"');
    await runner.query(`ALTER TABLE employee_movements DROP COLUMN case_decisions, DROP COLUMN case_terms,
      DROP COLUMN reverses_movement_id, DROP COLUMN temporary_end_date`);
  }
}
