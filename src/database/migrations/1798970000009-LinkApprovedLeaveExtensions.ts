import { MigrationInterface, QueryRunner } from 'typeorm';

export class LinkApprovedLeaveExtensions1798970000009 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`ALTER TABLE leave_requests
      ADD COLUMN extends_request_id integer REFERENCES leave_requests(id) ON DELETE RESTRICT,
      ADD COLUMN return_superseded_by_id integer REFERENCES leave_requests(id) ON DELETE SET NULL`);
    await runner.query(`CREATE UNIQUE INDEX "UQ_leave_active_extension" ON leave_requests(company_id, extends_request_id)
      WHERE extends_request_id IS NOT NULL AND status NOT IN ('cancelled','rejected')`);
  }

  async down(runner: QueryRunner) {
    await runner.query('DROP INDEX "UQ_leave_active_extension"');
    await runner.query(
      'ALTER TABLE leave_requests DROP COLUMN return_superseded_by_id, DROP COLUMN extends_request_id',
    );
  }
}
