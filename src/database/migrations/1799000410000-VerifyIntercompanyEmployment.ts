import { MigrationInterface, QueryRunner } from 'typeorm';

export class VerifyIntercompanyEmployment1799000410000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`
      ALTER TABLE employees ADD CONSTRAINT "UQ_employees_company_identity" UNIQUE (company_id, id);
      CREATE TABLE organization_people (
        organization_id integer NOT NULL REFERENCES organizations(id),
        id uuid NOT NULL DEFAULT gen_random_uuid(),
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (organization_id, id)
      );
      CREATE TABLE organization_person_employments (
        organization_id integer NOT NULL,
        person_id uuid NOT NULL,
        company_id integer NOT NULL,
        employee_id integer PRIMARY KEY,
        verified_at timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY (organization_id, person_id) REFERENCES organization_people(organization_id, id),
        FOREIGN KEY (organization_id, company_id) REFERENCES companies(organization_id, id),
        FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id)
      );
      CREATE INDEX "IDX_organization_person_employments_person" ON organization_person_employments(organization_id, person_id);
      ALTER TABLE intercompany_employment_handoffs
        ADD COLUMN organization_id integer,
        ADD COLUMN person_id uuid,
        ADD COLUMN reason text,
        ADD COLUMN source_issuer jsonb,
        ADD COLUMN receiving_issuer jsonb,
        ADD COLUMN receiving_placement jsonb,
        ADD COLUMN receiving_contract jsonb,
        ADD COLUMN identity_method text CHECK (identity_method IN ('SHARED_ACCOUNT', 'REVIEWED_EVIDENCE')),
        ADD CONSTRAINT "FK_handoff_source_organization" FOREIGN KEY (organization_id, source_company_id) REFERENCES companies(organization_id, id),
        ADD CONSTRAINT "FK_handoff_receiving_organization" FOREIGN KEY (organization_id, receiving_company_id) REFERENCES companies(organization_id, id),
        ADD CONSTRAINT "FK_handoff_organization_person" FOREIGN KEY (organization_id, person_id) REFERENCES organization_people(organization_id, id),
        ADD CONSTRAINT "CHK_handoff_verified_case" CHECK (organization_id IS NULL OR (
          reason IS NOT NULL AND source_issuer IS NOT NULL AND (mode = 'SECONDMENT' OR end_date IS NULL)
          AND (status NOT IN ('RECEIVING_APPROVED', 'READY', 'COMPLETED') OR
            (receiving_employee_id IS NOT NULL AND receiving_issuer IS NOT NULL AND receiving_placement IS NOT NULL
              AND identity_method IS NOT NULL AND (mode IN ('SAME_EMPLOYER', 'SECONDMENT') OR receiving_contract IS NOT NULL)))
          AND (status <> 'COMPLETED' OR person_id IS NOT NULL)
        ));
      CREATE INDEX "IDX_handoff_receiving_employee" ON intercompany_employment_handoffs(receiving_employee_id, effective_date)
        WHERE status IN ('RECEIVING_APPROVED', 'READY', 'COMPLETED');
    `);
  }

  async down(runner: QueryRunner) {
    await runner.query(`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM intercompany_employment_handoffs WHERE organization_id IS NOT NULL)
          OR EXISTS (SELECT 1 FROM organization_people) THEN
          RAISE EXCEPTION 'Preserve verified handoff and person records before reverting this migration';
        END IF;
      END $$;
      DROP INDEX "IDX_handoff_receiving_employee";
      ALTER TABLE intercompany_employment_handoffs DROP COLUMN organization_id, DROP COLUMN person_id,
        DROP COLUMN reason, DROP COLUMN source_issuer, DROP COLUMN receiving_issuer,
        DROP COLUMN receiving_placement, DROP COLUMN receiving_contract, DROP COLUMN identity_method;
      DROP TABLE organization_person_employments;
      DROP TABLE organization_people;
      ALTER TABLE employees DROP CONSTRAINT "UQ_employees_company_identity";
    `);
  }
}
