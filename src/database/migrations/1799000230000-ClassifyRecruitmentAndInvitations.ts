import { MigrationInterface, QueryRunner } from 'typeorm';

export class ClassifyRecruitmentAndInvitations1799000230000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    for (const table of ['recruitment_requests', 'employee_invitations']) {
      await queryRunner.query(`
        ALTER TABLE "${table}"
          ADD employee_category varchar(32) CHECK (employee_category IN (
            'REGULAR', 'TEMPORARY', 'CASUAL', 'SEASONAL', 'INTERN', 'GRADUATE_TRAINEE',
            'APPRENTICE', 'PROJECT_BASED', 'RE_EMPLOYED_RETIREE', 'EXTERNALLY_FUNDED',
            'TENDER_BASED', 'PUBLIC_WORKS'
          )),
          ADD working_arrangement varchar(16) CHECK (working_arrangement IN ('FULL_TIME', 'PART_TIME')),
          ADD proposed_contract_type varchar(30) CHECK (proposed_contract_type IN ('PERMANENT', 'FIXED_TERM', 'SPECIFIC_TASK'))
      `);
    }
    await queryRunner.query(`
      UPDATE employee_invitations SET
        employee_category = CASE employment_type WHEN 'intern' THEN 'INTERN' WHEN 'temporary' THEN 'TEMPORARY' END,
        working_arrangement = CASE employment_type WHEN 'full_time' THEN 'FULL_TIME' WHEN 'part_time' THEN 'PART_TIME' END
      WHERE employment_type IN ('intern', 'temporary', 'full_time', 'part_time')
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM recruitment_requests WHERE employee_category IS NOT NULL
            OR working_arrangement IS NOT NULL OR proposed_contract_type IS NOT NULL
        ) OR EXISTS (
          SELECT 1 FROM employee_invitations WHERE proposed_contract_type IS NOT NULL
            OR employee_category IS DISTINCT FROM
              CASE employment_type WHEN 'intern' THEN 'INTERN' WHEN 'temporary' THEN 'TEMPORARY' END
            OR working_arrangement IS DISTINCT FROM
              CASE employment_type WHEN 'full_time' THEN 'FULL_TIME' WHEN 'part_time' THEN 'PART_TIME' END
        ) THEN
          RAISE EXCEPTION 'Export and reconcile active employment proposals before rolling back';
        END IF;
      END $$;
      ALTER TABLE recruitment_requests DROP COLUMN employee_category, DROP COLUMN working_arrangement, DROP COLUMN proposed_contract_type;
      ALTER TABLE employee_invitations DROP COLUMN employee_category, DROP COLUMN working_arrangement, DROP COLUMN proposed_contract_type;
    `);
  }
}
