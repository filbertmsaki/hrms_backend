import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddHrDevelopmentAutomation1798970000027 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`
      ALTER TABLE training_program_versions ADD COLUMN gap_rules jsonb NOT NULL DEFAULT '[]'::jsonb;
      CREATE TABLE training_gap_reviews (
        company_id int NOT NULL REFERENCES companies(id),
        employee_id int NOT NULL REFERENCES employees(id),
        program_id int NOT NULL REFERENCES training_program_versions(id),
        source_key varchar(250) NOT NULL, decision varchar(12) NOT NULL CHECK (decision IN ('APPROVED','DISMISSED')),
        reason varchar(1000) NOT NULL, reviewer_id int NOT NULL REFERENCES company_users(id),
        reviewed_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (company_id, employee_id, program_id, source_key)
      );
      CREATE TABLE hr_evidence_providers (
        company_id int NOT NULL REFERENCES companies(id), code varchar(60) NOT NULL,
        purpose varchar(16) NOT NULL CHECK (purpose IN ('KPI','CREDENTIAL')),
        public_key text NOT NULL, active boolean NOT NULL DEFAULT true,
        updated_by int NOT NULL REFERENCES company_users(id),
        PRIMARY KEY (company_id, purpose, code)
      );
      CREATE TABLE kpi_external_observations (
        id bigserial PRIMARY KEY, company_id int NOT NULL REFERENCES companies(id),
        employee_id int NOT NULL REFERENCES employees(id), provider_code varchar(60) NOT NULL,
        reference varchar(120) NOT NULL, metric_code varchar(60) NOT NULL,
        observed_on date NOT NULL, value numeric(16,4) NOT NULL,
        accepted_by int NOT NULL REFERENCES company_users(id), accepted_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (company_id, provider_code, reference),
        UNIQUE (company_id, provider_code, employee_id, metric_code, observed_on)
      );
      CREATE INDEX kpi_external_observations_assignment
        ON kpi_external_observations(company_id, employee_id, provider_code, metric_code, observed_on);
      ALTER TABLE training_credential_reviews ADD COLUMN provider_code varchar(60);
      ALTER TABLE training_credential_reviews ADD COLUMN provider_reference varchar(120);
      CREATE UNIQUE INDEX training_credential_provider_reference ON training_credential_reviews
        (company_id, provider_code, provider_reference) WHERE provider_reference IS NOT NULL;
      CREATE TABLE engagement_reward_handoffs (
        company_id int NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        case_id int NOT NULL REFERENCES engagement_cases(id) ON DELETE CASCADE,
        calendar_id int NOT NULL REFERENCES payroll_calendars(id),
        scheduler_membership_id int NOT NULL REFERENCES company_users(id),
        status varchar(16) NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED','RETRY','STAGED','CANCELLED')),
        attempts int NOT NULL DEFAULT 0, retry_at timestamptz NOT NULL DEFAULT now(),
        message varchar(300), payroll_period_id int REFERENCES payroll_periods(id),
        PRIMARY KEY (company_id, case_id)
      );
      CREATE INDEX engagement_reward_handoffs_retry ON engagement_reward_handoffs (retry_at, case_id)
        WHERE status IN ('QUEUED','RETRY');
    `);
  }

  async down(db: QueryRunner) {
    await db.query(`
      DROP INDEX training_credential_provider_reference;
      DROP TABLE engagement_reward_handoffs;
      ALTER TABLE training_credential_reviews DROP COLUMN provider_reference, DROP COLUMN provider_code;
      DROP TABLE kpi_external_observations, hr_evidence_providers, training_gap_reviews;
      ALTER TABLE training_program_versions DROP COLUMN gap_rules;
    `);
  }
}
