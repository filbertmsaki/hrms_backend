import type { MigrationInterface, QueryRunner } from 'typeorm';

export class LinkHistoricalPayrollAdjustments1799000110000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`
      ALTER TABLE payroll_overtime_requests
        ADD COLUMN historical_period_id integer;
      ALTER TABLE payroll_overtime_requests
        ADD CONSTRAINT payroll_overtime_historical_period_fk
        FOREIGN KEY (company_id,historical_period_id) REFERENCES payroll_periods(company_id,id);
      CREATE UNIQUE INDEX payroll_overtime_company_request ON payroll_overtime_requests(company_id,id);
      CREATE INDEX payroll_overtime_historical_reviews ON payroll_overtime_requests(company_id,historical_period_id)
        WHERE historical_period_id IS NOT NULL AND status='APPROVED';

      ALTER TABLE payroll_earning_source_corrections ADD COLUMN overtime_request_id integer;
      ALTER TABLE payroll_earning_source_corrections
        ADD CONSTRAINT payroll_source_overtime_request_fk
        FOREIGN KEY (company_id,overtime_request_id) REFERENCES payroll_overtime_requests(company_id,id);
      CREATE INDEX payroll_source_overtime_review ON payroll_earning_source_corrections(company_id,overtime_request_id)
        WHERE overtime_request_id IS NOT NULL;

      ALTER TABLE payroll_statutory_corrections
        ADD COLUMN earning_source_correction_id integer REFERENCES payroll_earning_source_corrections(id);
      CREATE INDEX payroll_statutory_linked_source ON payroll_statutory_corrections(company_id,earning_source_correction_id)
        WHERE earning_source_correction_id IS NOT NULL;
    `);
  }

  async down(runner: QueryRunner) {
    const [{ used }] = await runner.manager.query<{ used: boolean }[]>(`
      SELECT EXISTS (SELECT 1 FROM payroll_overtime_requests WHERE historical_period_id IS NOT NULL)
        OR EXISTS (SELECT 1 FROM payroll_statutory_corrections WHERE earning_source_correction_id IS NOT NULL)
        OR EXISTS (SELECT 1 FROM payroll_earning_source_corrections WHERE overtime_request_id IS NOT NULL) AS used
    `);
    if (used)
      throw new Error(
        'Preserve historical payroll review and statutory correction links.',
      );
    await runner.query(`
      ALTER TABLE payroll_statutory_corrections DROP COLUMN earning_source_correction_id;
      ALTER TABLE payroll_earning_source_corrections DROP COLUMN overtime_request_id;
      ALTER TABLE payroll_overtime_requests DROP COLUMN historical_period_id;
      DROP INDEX payroll_overtime_company_request;
    `);
  }
}
