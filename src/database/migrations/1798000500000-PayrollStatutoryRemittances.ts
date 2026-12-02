import { MigrationInterface, QueryRunner } from 'typeorm';

export class PayrollStatutoryRemittances1798000500000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`CREATE TABLE payroll_closure_archives (
      payroll_run_id integer PRIMARY KEY REFERENCES payroll_runs(id) ON DELETE CASCADE,
      company_id integer NOT NULL REFERENCES companies(id) ON DELETE CASCADE, snapshot jsonb NOT NULL)`);
    await runner.query(`CREATE TABLE payroll_statutory_remittances (
      id serial PRIMARY KEY, company_id integer NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      payroll_run_id integer NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
      component_code varchar(80) NOT NULL, amount numeric(20,2) NOT NULL CHECK (amount>0),
      paid_on date NOT NULL, reference varchar(150) NOT NULL, recorded_by integer NOT NULL,
      recorded_at timestamptz NOT NULL DEFAULT now(), UNIQUE(company_id,payroll_run_id,component_code,reference))`);
  }
  async down(runner: QueryRunner) {
    await runner.query('DROP TABLE payroll_statutory_remittances');
    await runner.query('DROP TABLE payroll_closure_archives');
  }
}
