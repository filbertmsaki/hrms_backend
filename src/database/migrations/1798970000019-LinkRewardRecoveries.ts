import type { MigrationInterface, QueryRunner } from 'typeorm';

export class LinkRewardRecoveries1798970000019 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`
      CREATE TABLE engagement_reward_recoveries (
        id serial PRIMARY KEY, company_id int NOT NULL REFERENCES companies(id), recipient_id int NOT NULL REFERENCES engagement_recipients(id),
        deduction_id int NOT NULL, original_run_id int NOT NULL, reason text NOT NULL, recorded_by int NOT NULL REFERENCES company_users(id),
        created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(company_id, deduction_id),
        FOREIGN KEY(company_id,deduction_id) REFERENCES payroll_employee_deductions(company_id,id),
        FOREIGN KEY(company_id,original_run_id) REFERENCES payroll_runs(company_id,id)
      );
      CREATE INDEX engagement_reward_recoveries_recipient ON engagement_reward_recoveries(company_id,recipient_id);
    `);
  }

  async down(db: QueryRunner) {
    await db.query('DROP TABLE engagement_reward_recoveries');
  }
}
