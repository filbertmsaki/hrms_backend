import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddPublishedPayslipProration1798920000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE published_payslips ADD COLUMN proration jsonb',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE published_payslips DROP COLUMN proration',
    );
  }
}
