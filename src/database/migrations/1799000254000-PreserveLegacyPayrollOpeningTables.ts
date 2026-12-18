import type { MigrationInterface, QueryRunner } from 'typeorm';

const legacyTables = [
  'payroll_cutover_batches',
  'payroll_cutover_lines',
  'payroll_cutover_remittances',
];

export class PreserveLegacyPayrollOpeningTables1799000254000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    for (const table of legacyTables) {
      await queryRunner.query(`ALTER TABLE ${table} RENAME TO ${table}_legacy`);
      await queryRunner.query(
        `CREATE VIEW ${table} AS SELECT * FROM ${table}_legacy`,
      );
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    for (const table of [...legacyTables].reverse()) {
      await queryRunner.query(`DROP VIEW ${table}`);
      await queryRunner.query(`ALTER TABLE ${table}_legacy RENAME TO ${table}`);
    }
  }
}
