import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddDeductionAcknowledgment1798970000004 implements MigrationInterface {
  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE payroll_deduction_categories
        ADD COLUMN legal_basis varchar(20) NOT NULL DEFAULT 'WRITTEN_AUTHORITY',
        ADD COLUMN requires_acknowledgment boolean NOT NULL DEFAULT false,
        ADD COLUMN challenge_days smallint NOT NULL DEFAULT 0,
        ADD CONSTRAINT payroll_deduction_valid_authority CHECK (legal_basis IN ('WRITTEN_AUTHORITY', 'WRITTEN_DEBT', 'LOSS_DAMAGE')),
        ADD CONSTRAINT payroll_deduction_review_days CHECK (challenge_days BETWEEN 0 AND 90),
        ADD CONSTRAINT payroll_deduction_loss_controls CHECK (
          legal_basis <> 'LOSS_DAMAGE' OR
          (aggregate_percent <= 25 AND requires_document AND requires_consent AND requires_acknowledgment AND challenge_days > 0)
        ),
        ADD CONSTRAINT payroll_deduction_debt_consent CHECK (legal_basis <> 'WRITTEN_DEBT' OR requires_consent);
      ALTER TABLE payroll_employee_deductions
        DROP CONSTRAINT payroll_employee_deductions_status_check,
        ADD CONSTRAINT payroll_employee_deductions_status_check
          CHECK (status IN ('DRAFT','SUBMITTED','APPROVED','SUSPENDED','DISPUTED','REJECTED','CANCELLED','WAIVED')),
        ADD COLUMN notified_on date,
        ADD COLUMN acknowledged_at timestamptz,
        ADD COLUMN acknowledgment_membership_id integer REFERENCES company_users(id),
        ADD COLUMN dispute_reason text
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`
      UPDATE payroll_employee_deductions SET status = 'SUSPENDED' WHERE status = 'DISPUTED';
      ALTER TABLE payroll_employee_deductions
        DROP COLUMN dispute_reason, DROP COLUMN acknowledgment_membership_id,
        DROP COLUMN acknowledged_at, DROP COLUMN notified_on,
        DROP CONSTRAINT payroll_employee_deductions_status_check,
        ADD CONSTRAINT payroll_employee_deductions_status_check
          CHECK (status IN ('DRAFT','SUBMITTED','APPROVED','SUSPENDED','REJECTED','CANCELLED','WAIVED'));
      ALTER TABLE payroll_deduction_categories
        DROP CONSTRAINT payroll_deduction_valid_authority,
        DROP CONSTRAINT payroll_deduction_review_days,
        DROP CONSTRAINT payroll_deduction_loss_controls,
        DROP CONSTRAINT payroll_deduction_debt_consent,
        DROP COLUMN legal_basis, DROP COLUMN requires_acknowledgment, DROP COLUMN challenge_days
    `);
  }
}
