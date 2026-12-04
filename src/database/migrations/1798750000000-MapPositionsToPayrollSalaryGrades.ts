import { MigrationInterface, QueryRunner } from 'typeorm';

export class MapPositionsToPayrollSalaryGrades1798750000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "positions"
        ADD COLUMN "payroll_salary_grade_id" integer,
        ADD CONSTRAINT "FK_position_payroll_salary_grade"
          FOREIGN KEY ("payroll_salary_grade_id") REFERENCES "salary_grades"("id")
          ON DELETE SET NULL
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE "positions" DROP COLUMN "payroll_salary_grade_id"',
    );
  }
}
