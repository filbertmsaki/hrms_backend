import type { MigrationInterface, QueryRunner } from 'typeorm';

export class RecordStatutoryFilingReceipts1799000070000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`CREATE TABLE analytics.statutory_filing_receipts (
      report_id bigint NOT NULL REFERENCES analytics.statutory_report_runs(id) ON DELETE CASCADE,
      company_id integer NOT NULL,
      filing_period varchar(7) NOT NULL,
      scheme_code varchar(30) NOT NULL,
      authority varchar(20) NOT NULL,
      authority_reference varchar(160) NOT NULL,
      submitted_on date NOT NULL,
      recorded_by integer NOT NULL REFERENCES company_users(id),
      recorded_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (report_id, filing_period, scheme_code, authority_reference),
      UNIQUE (company_id, authority, filing_period, scheme_code, authority_reference)
    )`);
  }

  async down(runner: QueryRunner) {
    const [{ used }]: { used: boolean }[] = (await runner.query(
      'SELECT EXISTS (SELECT 1 FROM analytics.statutory_filing_receipts) AS used',
    )) as { used: boolean }[];
    if (used)
      throw new Error(
        'Statutory filing receipts exist. Use a forward migration.',
      );
    await runner.query('DROP TABLE analytics.statutory_filing_receipts');
  }
}
