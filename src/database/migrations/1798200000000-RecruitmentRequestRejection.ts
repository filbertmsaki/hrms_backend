import { MigrationInterface, QueryRunner } from 'typeorm';

export class RecruitmentRequestRejection1798200000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "recruitment_requests" ADD COLUMN "rejected_by_company_user_id" integer, ADD COLUMN "rejection_reason" text, ADD COLUMN "rejected_at" timestamp`,
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "recruitment_requests" DROP COLUMN "rejected_by_company_user_id", DROP COLUMN "rejection_reason", DROP COLUMN "rejected_at"`,
    );
  }
}
