import { MigrationInterface, QueryRunner } from 'typeorm';

export class AllowSalaryProgressionRetries1799000092000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX employee_movements_salary_progression_idx;
      CREATE UNIQUE INDEX employee_movements_salary_progression_idx
        ON employee_movements (company_id, salary_progression_source_id)
        WHERE salary_progression_source_id IS NOT NULL AND status NOT IN ('REJECTED', 'CANCELLED');
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('LOCK TABLE employee_movements IN SHARE MODE');
    const duplicates = (await queryRunner.query(`
      SELECT 1 FROM employee_movements WHERE salary_progression_source_id IS NOT NULL
      GROUP BY company_id, salary_progression_source_id HAVING COUNT(*) > 1 LIMIT 1
    `)) as Record<string, number>[];
    if (duplicates.length)
      throw new Error(
        'Salary progression retry history prevents restoring the original unique index.',
      );
    await queryRunner.query(`
      DROP INDEX employee_movements_salary_progression_idx;
      CREATE UNIQUE INDEX employee_movements_salary_progression_idx
        ON employee_movements (company_id, salary_progression_source_id)
        WHERE salary_progression_source_id IS NOT NULL;
    `);
  }
}
