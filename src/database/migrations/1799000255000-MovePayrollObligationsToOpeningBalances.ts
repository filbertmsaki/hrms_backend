import type { MigrationInterface, QueryRunner } from 'typeorm';

const tables = [
  ['payroll_cutover_batches_legacy', 'payroll_opening_obligation_batches'],
  ['payroll_cutover_lines_legacy', 'payroll_opening_obligation_lines'],
  [
    'payroll_cutover_remittances_legacy',
    'payroll_opening_obligation_remittances',
  ],
] as const;

export class MovePayrollObligationsToOpeningBalances1799000255000 implements MigrationInterface {
  async up(queryRunner: QueryRunner) {
    // Renaming the backing tables preserves IDs, foreign keys and the views
    // used by the preceding application release during a deployment rollback.
    for (const [legacy, current] of tables) {
      await queryRunner.query(`ALTER TABLE ${legacy} RENAME TO ${current}`);
    }
    await queryRunner.query(`
      DROP INDEX payroll_one_posted_cutover;
      CREATE UNIQUE INDEX payroll_one_posted_opening_obligations
        ON payroll_opening_obligation_batches
        (company_id, (controls @? '$[*] ? (@.kind != "YTD")'))
        WHERE status = 'POSTED';
    `);
  }

  async down(queryRunner: QueryRunner) {
    const [{ split }] = (await queryRunner.query(`
      SELECT EXISTS (
        SELECT company_id FROM payroll_opening_obligation_batches
        WHERE status = 'POSTED' GROUP BY company_id HAVING count(*) > 1
      ) AS split
    `)) as { split: boolean }[];
    if (split)
      throw new Error(
        'An organization has separate posted payroll history and obligations. Preserve both records before reverting the schema.',
      );
    await queryRunner.query(`
      DROP INDEX payroll_one_posted_opening_obligations;
      CREATE UNIQUE INDEX payroll_one_posted_cutover
        ON payroll_opening_obligation_batches(company_id) WHERE status = 'POSTED';
    `);
    for (const [legacy, current] of [...tables].reverse()) {
      await queryRunner.query(`ALTER TABLE ${current} RENAME TO ${legacy}`);
    }
  }
}
