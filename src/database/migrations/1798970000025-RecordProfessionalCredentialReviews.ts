import type { MigrationInterface, QueryRunner } from 'typeorm';

export class RecordProfessionalCredentialReviews1798970000025 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`
      CREATE TABLE training_credential_reviews (
        id serial PRIMARY KEY,
        company_id int NOT NULL REFERENCES companies(id),
        employee_id int NOT NULL REFERENCES employees(id),
        qualification_id int NOT NULL,
        qualification_revision timestamptz NOT NULL,
        qualification_snapshot jsonb NOT NULL,
        action varchar(12) NOT NULL CHECK (action IN ('VERIFY','REJECT','REVOKE')),
        credential_type varchar(20) NOT NULL CHECK (credential_type IN ('LICENSE','CERTIFICATE','CPD')),
        issuer_reference varchar(300) NOT NULL,
        evidence_reference varchar(300) NOT NULL,
        reason varchar(1000),
        renewal_lead_days smallint CHECK (renewal_lead_days BETWEEN 1 AND 365),
        reviewed_by int NOT NULL REFERENCES company_users(id),
        reviewed_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX training_credential_review_latest
        ON training_credential_reviews (company_id, employee_id, qualification_id, id DESC);
    `);
  }

  async down(db: QueryRunner) {
    await db.query('DROP TABLE training_credential_reviews');
  }
}
