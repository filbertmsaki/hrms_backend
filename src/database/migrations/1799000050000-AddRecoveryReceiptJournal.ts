import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddRecoveryReceiptJournal1799000050000 implements MigrationInterface {
  async up(queryRunner: QueryRunner) {
    await queryRunner.query(`
      ALTER TABLE payroll_gl_accounts ADD CONSTRAINT payroll_gl_account_company_key UNIQUE(company_id,id);
      CREATE TABLE payroll_recovery_receipt_journal (
        company_id integer NOT NULL,
        deduction_id integer NOT NULL,
        receipt_id integer NOT NULL,
        debit_account_id integer NOT NULL,
        credit_account_id integer NOT NULL,
        PRIMARY KEY (company_id, receipt_id),
        FOREIGN KEY (company_id,deduction_id,receipt_id) REFERENCES payroll_recovery_repayments(company_id,deduction_id,id),
        FOREIGN KEY (company_id,debit_account_id) REFERENCES payroll_gl_accounts(company_id,id),
        FOREIGN KEY (company_id,credit_account_id) REFERENCES payroll_gl_accounts(company_id,id),
        CHECK (debit_account_id <> credit_account_id)
      );
      CREATE TRIGGER payroll_recovery_receipt_journal_immutable
        BEFORE UPDATE OR DELETE ON payroll_recovery_receipt_journal
        FOR EACH ROW EXECUTE FUNCTION immutable_payroll_adjustment_entry();
    `);
  }

  async down(queryRunner: QueryRunner) {
    const [{ present }] = await queryRunner.manager.query<
      { present: boolean }[]
    >(`
      SELECT EXISTS (SELECT 1 FROM payroll_recovery_receipt_journal) AS present
    `);
    if (present)
      throw new Error(
        'Preserve recovery receipt journal postings before reverting.',
      );
    await queryRunner.query(`
      DROP TABLE payroll_recovery_receipt_journal;
      ALTER TABLE payroll_gl_accounts DROP CONSTRAINT payroll_gl_account_company_key;
    `);
  }
}
