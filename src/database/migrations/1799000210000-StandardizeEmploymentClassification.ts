import { MigrationInterface, QueryRunner } from 'typeorm';

export class StandardizeEmploymentClassification1799000210000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE employees
        ADD employee_category varchar(32),
        ADD working_arrangement varchar(16),
        ADD CONSTRAINT "CHK_employee_category" CHECK (employee_category IN (
          'REGULAR', 'TEMPORARY', 'CASUAL', 'SEASONAL', 'INTERN', 'GRADUATE_TRAINEE',
          'APPRENTICE', 'PROJECT_BASED', 'RE_EMPLOYED_RETIREE', 'EXTERNALLY_FUNDED',
          'TENDER_BASED', 'PUBLIC_WORKS'
        )),
        ADD CONSTRAINT "CHK_employee_working_arrangement"
          CHECK (working_arrangement IN ('FULL_TIME', 'PART_TIME'))
    `);
    await queryRunner.query(`
      UPDATE employees SET
        employee_category = CASE employment_type::text
          WHEN 'intern' THEN 'INTERN'
          WHEN 'temporary' THEN 'TEMPORARY'
        END,
        working_arrangement = CASE employment_type::text
          WHEN 'full_time' THEN 'FULL_TIME'
          WHEN 'part_time' THEN 'PART_TIME'
        END
      WHERE employment_type::text IN ('intern', 'temporary', 'full_time', 'part_time')
    `);
    await queryRunner.query(`
      INSERT INTO employee_employment_events
        (company_id, employee_id, event_type, effective_date, title, source_module,
         old_values, new_values, dedupe_key)
      SELECT company_id, id, 'CLASSIFICATION_CHANGED',
        (CURRENT_TIMESTAMP AT TIME ZONE 'Africa/Dar_es_Salaam')::date,
        'Employment classification migrated', 'employees',
        jsonb_build_object('employment_type', employment_type),
        jsonb_build_object('employee_category', employee_category, 'working_arrangement', working_arrangement),
        'employee:classification:migration:' || id
      FROM employees WHERE employee_category IS NOT NULL OR working_arrangement IS NOT NULL
      ON CONFLICT DO NOTHING
    `);
    await queryRunner.query(`
      CREATE INDEX "IDX_employee_company_category" ON employees (company_id, employee_category);
      CREATE INDEX "IDX_employee_company_working_arrangement" ON employees (company_id, working_arrangement);
      UPDATE employment_contracts SET contract_type = 'PERMANENT' WHERE contract_type = 'UNSPECIFIED';
      UPDATE employment_letter_templates SET contract_type = 'PERMANENT' WHERE contract_type = 'UNSPECIFIED';
      ALTER TABLE employment_contracts ADD superseded_effective_date date;
      UPDATE employment_contracts AS previous SET superseded_effective_date = dates.effective_date
      FROM (
        SELECT event.company_id, event.employee_id, superseded.id::integer AS contract_id,
          min(event.effective_date) AS effective_date
        FROM employee_employment_events event
        CROSS JOIN LATERAL jsonb_array_elements_text(event.new_values->'superseded_contract_ids') superseded(id)
        WHERE event.source_module = 'contracts'
        GROUP BY event.company_id, event.employee_id, superseded.id
      ) dates
      WHERE previous.status = 'SUPERSEDED' AND previous.company_id = dates.company_id
        AND previous.employee_id = dates.employee_id AND previous.id = dates.contract_id;
      ALTER TYPE public.employee_identifications_identification_type_enum ADD VALUE IF NOT EXISTS 'work_permit_exemption';
      ALTER TYPE public.employee_identifications_identification_type_enum ADD VALUE IF NOT EXISTS 'residence_permit';
      ALTER TYPE public.employees_employment_status_enum ADD VALUE IF NOT EXISTS 'contract_expired';
    `);
    await queryRunner.query(`
      CREATE VIEW employment_classification_migration_exceptions AS
      SELECT company_id, id AS employee_id, NULL::integer AS contract_id,
        employment_type::text AS source_value, issue.code
      FROM employees
      CROSS JOIN LATERAL (VALUES
        ('EMPLOYEE_CATEGORY_UNVERIFIED', employee_category IS NULL),
        ('WORKING_ARRANGEMENT_UNVERIFIED', working_arrangement IS NULL),
        ('LEGACY_EXTERNAL_WORKER_REVIEW', employment_type::text = 'consultant'),
        ('LEGACY_EXIT_STATUS_REVIEW', employment_status::text = 'exited')
      ) AS issue(code, applies)
      WHERE issue.applies
      UNION ALL
      SELECT company_id, employee_id, id, contract_type, issue.code
      FROM employment_contracts
      CROSS JOIN LATERAL (VALUES
        ('FIXED_TERM_REASON_MISSING', contract_type = 'FIXED_TERM' AND
          nullif(trim(particulars->>'fixed_term_reason'), '') IS NULL),
        ('SPECIFIC_TASK_TERMS_MISSING', contract_type = 'SPECIFIC_TASK' AND
          (nullif(trim(particulars->>'task_description'), '') IS NULL OR
           nullif(trim(particulars->>'task_completion_conditions'), '') IS NULL)),
        ('PERMANENT_END_DATE_REVIEW', contract_type = 'PERMANENT' AND end_date IS NOT NULL)
      ) AS issue(code, applies)
      WHERE issue.applies AND status <> 'CANCELLED'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM employee_employment_events
          WHERE event_type IN ('CLASSIFICATION_CHANGED', 'CLASSIFICATION_SCHEDULED', 'CLASSIFICATION_SKIPPED') AND
            (dedupe_key IS NULL OR dedupe_key NOT LIKE 'employee:classification:migration:%')
        ) OR EXISTS (
          SELECT 1 FROM employee_identifications
          WHERE identification_type::text IN ('residence_permit', 'work_permit_exemption')
        ) OR EXISTS (
          SELECT 1 FROM employees WHERE employment_status::text = 'contract_expired'
        ) THEN
          RAISE EXCEPTION 'Export and reconcile employment classification changes before rollback';
        END IF;
      END $$;
      DROP VIEW employment_classification_migration_exceptions;
      DELETE FROM employee_employment_events WHERE dedupe_key LIKE 'employee:classification:migration:%';
      DROP INDEX "IDX_employee_company_category";
      DROP INDEX "IDX_employee_company_working_arrangement";
      ALTER TABLE employees DROP COLUMN employee_category, DROP COLUMN working_arrangement;
      UPDATE employment_letter_templates SET contract_type = 'UNSPECIFIED' WHERE contract_type = 'PERMANENT';
      UPDATE employment_contracts SET contract_type = 'UNSPECIFIED' WHERE contract_type = 'PERMANENT';
      ALTER TABLE employment_contracts DROP COLUMN superseded_effective_date;
      ALTER TABLE employee_identifications ALTER COLUMN identification_type DROP DEFAULT;
      ALTER TYPE public.employee_identifications_identification_type_enum RENAME TO employee_identifications_identification_type_enum_extended;
      CREATE TYPE public.employee_identifications_identification_type_enum AS ENUM ('national_id', 'passport', 'tax_id', 'social_security', 'driver_license', 'work_permit', 'other');
      ALTER TABLE employee_identifications ALTER COLUMN identification_type TYPE public.employee_identifications_identification_type_enum
        USING identification_type::text::public.employee_identifications_identification_type_enum;
      ALTER TABLE employee_identifications ALTER COLUMN identification_type SET DEFAULT 'other';
      DROP TYPE public.employee_identifications_identification_type_enum_extended;
    `);
  }
}
