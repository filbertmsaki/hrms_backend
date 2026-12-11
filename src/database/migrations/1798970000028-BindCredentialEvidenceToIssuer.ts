import type { MigrationInterface, QueryRunner } from 'typeorm';

export class BindCredentialEvidenceToIssuer1798970000028 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`
      ALTER TABLE hr_evidence_providers ADD COLUMN issuer_name varchar(150);
      UPDATE hr_evidence_providers SET active = false WHERE purpose = 'CREDENTIAL';
      ALTER TABLE hr_evidence_providers ADD CONSTRAINT hr_evidence_active_issuer
        CHECK (purpose <> 'CREDENTIAL' OR NOT active OR issuer_name IS NOT NULL);
      ALTER TABLE training_credential_reviews ADD COLUMN provider_issued_at timestamptz;
    `);
  }

  async down(db: QueryRunner) {
    await db.query(`
      ALTER TABLE training_credential_reviews DROP COLUMN provider_issued_at;
      ALTER TABLE hr_evidence_providers DROP CONSTRAINT hr_evidence_active_issuer, DROP COLUMN issuer_name;
    `);
  }
}
