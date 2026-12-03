import { MigrationInterface, QueryRunner } from 'typeorm';

export class KpiProposalLifecycle1798610000000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`ALTER TABLE phase1a_kpi_assignments
      ADD COLUMN proposal_revision int,
      ADD COLUMN proposal_history jsonb NOT NULL DEFAULT '[]'::jsonb`);
    await runner.query(`UPDATE phase1a_kpi_assignments SET proposal_revision = 1
      WHERE status IN ('pending_approval', 'rejected')`);
  }

  down(): Promise<void> {
    return Promise.reject(
      new Error(
        'Use a forward migration to preserve KPI proposal decisions and revisions.',
      ),
    );
  }
}
