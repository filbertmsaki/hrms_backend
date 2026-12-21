import { MigrationInterface, QueryRunner } from 'typeorm';

export class VersionSalaryGradesAndSteps1799000076000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE payroll_grade_revisions (
        id serial PRIMARY KEY, company_id integer NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        grade_id integer NOT NULL REFERENCES salary_grades(id) ON DELETE CASCADE,
        version_number int NOT NULL, effective_from date NOT NULL, state varchar(12) NOT NULL,
        band jsonb NOT NULL, reason text, reviewer_note text,
        prepared_by integer, reviewed_by integer,
        created_at timestamptz NOT NULL DEFAULT now(), reviewed_at timestamptz,
        UNIQUE (grade_id, version_number),
        CHECK (state IN ('PENDING', 'APPROVED', 'REJECTED'))
      );
      CREATE UNIQUE INDEX payroll_grade_revisions_effective_idx
        ON payroll_grade_revisions (grade_id, effective_from) WHERE state = 'APPROVED';
      CREATE UNIQUE INDEX payroll_grade_revisions_pending_idx
        ON payroll_grade_revisions (grade_id) WHERE state = 'PENDING';
      CREATE TABLE payroll_grade_mappings (
        id serial PRIMARY KEY, company_id integer NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        target_type varchar(16) NOT NULL CHECK (target_type IN ('POSITION', 'EMPLOYMENT_GRADE')),
        target_id integer NOT NULL, grade_id integer REFERENCES salary_grades(id) ON DELETE CASCADE,
        effective_from date NOT NULL, state varchar(12) NOT NULL,
        reason text, reviewer_note text, prepared_by integer, reviewed_by integer,
        created_at timestamptz NOT NULL DEFAULT now(), reviewed_at timestamptz,
        CHECK (state IN ('PENDING', 'APPROVED', 'REJECTED'))
      );
      CREATE UNIQUE INDEX payroll_grade_mappings_effective_idx
        ON payroll_grade_mappings (company_id, target_type, target_id, effective_from) WHERE state = 'APPROVED';
      CREATE UNIQUE INDEX payroll_grade_mappings_pending_idx
        ON payroll_grade_mappings (company_id, target_type, target_id) WHERE state = 'PENDING';
      INSERT INTO payroll_grade_revisions (company_id, grade_id, version_number, effective_from, state, band)
      SELECT company_id, id, 1, '0001-01-01', 'APPROVED', jsonb_build_object(
        'name', name, 'currency', currency, 'minimumAmount', minimum_amount::text,
        'midpointAmount', midpoint_amount::text, 'maximumAmount', maximum_amount::text,
        'sortOrder', sort_order, 'description', description, 'status', status,
        'steps', '[]'::jsonb, 'progressionMonths', NULL)
      FROM salary_grades grade WHERE EXISTS (SELECT 1 FROM companies WHERE id = grade.company_id);
      INSERT INTO payroll_grade_mappings (company_id, target_type, target_id, grade_id, effective_from, state)
      SELECT company_id, 'POSITION', id, payroll_salary_grade_id, '0001-01-01', 'APPROVED'
      FROM positions position WHERE EXISTS (SELECT 1 FROM companies WHERE id = position.company_id)
        AND EXISTS (SELECT 1 FROM salary_grades grade
          WHERE grade.id = position.payroll_salary_grade_id AND grade.company_id = position.company_id);
      ALTER TABLE employee_compensation_versions
        ADD COLUMN salary_step_number int,
        ADD COLUMN salary_step_since date,
        ADD COLUMN salary_step_grade_id integer REFERENCES salary_grades(id) ON DELETE RESTRICT,
        ADD CONSTRAINT employee_compensation_step_check CHECK (
          (salary_step_number IS NULL AND salary_step_grade_id IS NULL AND salary_step_since IS NULL) OR
          (salary_step_number IS NOT NULL AND salary_step_number > 0 AND salary_step_grade_id IS NOT NULL AND salary_step_since IS NOT NULL)
        );
      ALTER TABLE employee_movements ADD COLUMN salary_progression_source_id int;
      CREATE UNIQUE INDEX employee_movements_salary_progression_idx
        ON employee_movements (company_id, salary_progression_source_id)
        WHERE salary_progression_source_id IS NOT NULL;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const [{ in_use }] = (await queryRunner.query(`
      SELECT EXISTS (SELECT 1 FROM employee_compensation_versions WHERE salary_step_number IS NOT NULL)
        OR EXISTS (SELECT 1 FROM payroll_grade_revisions WHERE effective_from <> '0001-01-01')
        OR EXISTS (SELECT 1 FROM payroll_grade_mappings WHERE effective_from <> '0001-01-01') AS in_use
    `)) as { in_use: boolean }[];
    if (in_use)
      throw new Error(
        'Salary grade changes or step assignments would be lost.',
      );
    await queryRunner.query(`
      DROP INDEX employee_movements_salary_progression_idx;
      ALTER TABLE employee_movements DROP COLUMN salary_progression_source_id;
      ALTER TABLE employee_compensation_versions DROP COLUMN salary_step_grade_id, DROP COLUMN salary_step_number, DROP COLUMN salary_step_since;
      DROP TABLE payroll_grade_mappings;
      DROP TABLE payroll_grade_revisions;
    `);
  }
}
