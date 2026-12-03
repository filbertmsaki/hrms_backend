import { MigrationInterface, QueryRunner } from 'typeorm';

export class OfficialDutyActivityType1798640000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE attendance_business_trips
      ADD COLUMN activity_type varchar(50) NOT NULL DEFAULT 'BUSINESS_TRIP'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE attendance_business_trips DROP COLUMN activity_type
    `);
  }
}
