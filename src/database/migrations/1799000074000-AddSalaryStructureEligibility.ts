import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddSalaryStructureEligibility1799000074000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE salary_structures
      ADD COLUMN eligible_employment_type varchar(30),
      ADD COLUMN eligible_position_id integer REFERENCES positions(id) ON DELETE RESTRICT`);
    await queryRunner.query(`ALTER TABLE salary_structure_lines
      ADD COLUMN applicable_employment_type varchar(30)`);
    await queryRunner.query(`CREATE INDEX "IDX_salary_structure_eligible_position"
      ON salary_structures (eligible_position_id) WHERE eligible_position_id IS NOT NULL`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'DROP INDEX "IDX_salary_structure_eligible_position"',
    );
    await queryRunner.query(
      'ALTER TABLE salary_structure_lines DROP COLUMN applicable_employment_type',
    );
    await queryRunner.query(`ALTER TABLE salary_structures
      DROP COLUMN eligible_position_id, DROP COLUMN eligible_employment_type`);
  }
}
