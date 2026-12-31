import { MigrationInterface, QueryRunner } from 'typeorm';

export class TrackCompanyOperationsRuns1799000420000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`
      CREATE TABLE company_operations_runs (
        company_id integer NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        job text NOT NULL,
        business_date date NOT NULL,
        completed_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (company_id, job, business_date)
      );
    `);
  }

  async down(runner: QueryRunner) {
    await runner.query('DROP TABLE company_operations_runs');
  }
}
