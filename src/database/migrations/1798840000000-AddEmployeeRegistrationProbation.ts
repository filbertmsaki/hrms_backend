import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddEmployeeRegistrationProbation1798840000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE employees
      ADD COLUMN probation_required boolean,
      ALTER COLUMN preferred_name TYPE varchar(302)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE employees
      DROP COLUMN probation_required,
      ALTER COLUMN preferred_name TYPE varchar(100)
    `);
  }
}
