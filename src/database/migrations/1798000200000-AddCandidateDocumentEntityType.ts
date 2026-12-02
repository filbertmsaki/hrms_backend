import { MigrationInterface, QueryRunner } from 'typeorm';

/** The entity enum already includes CANDIDATE, but older databases do not. */
export class AddCandidateDocumentEntityType1798000200000 implements MigrationInterface {
  name = 'AddCandidateDocumentEntityType1798000200000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "public"."documents_entity_type_enum" ADD VALUE IF NOT EXISTS 'CANDIDATE'`,
    );
  }

  async down(): Promise<void> {
    // PostgreSQL cannot remove an enum value in place. Retain it because
    // recruitment may already have candidate documents that depend on it.
  }
}
