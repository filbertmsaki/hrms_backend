import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddExternalWorkerEngagements1799000220000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE external_worker_engagements (
        id serial PRIMARY KEY,
        company_id integer NOT NULL REFERENCES companies(id),
        worker_type varchar(32) NOT NULL CHECK (worker_type IN (
          'CONSULTANT', 'INDEPENDENT_CONTRACTOR', 'OUTSOURCED_WORKER',
          'AGENCY_WORKER', 'VOLUNTEER', 'BOARD_MEMBER'
        )),
        full_name varchar(200) NOT NULL CHECK (length(trim(full_name)) > 0),
        email varchar(254),
        phone varchar(40),
        start_date date NOT NULL,
        end_date date CHECK (end_date >= start_date),
        branch_id integer REFERENCES branches(id) ON DELETE SET NULL,
        department_id integer REFERENCES departments(id) ON DELETE SET NULL,
        supervisor_id integer REFERENCES employees(id) ON DELETE SET NULL,
        relationship_basis text NOT NULL CHECK (length(trim(relationship_basis)) > 0),
        payment_terms text,
        created_by_company_user_id integer REFERENCES company_users(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX "IDX_external_worker_company_dates" ON external_worker_engagements (company_id, start_date, end_date);
      ALTER TYPE public.documents_entity_type_enum ADD VALUE IF NOT EXISTS 'EXTERNAL_WORKER';
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM external_worker_engagements) OR
          EXISTS (SELECT 1 FROM documents WHERE entity_type::text = 'EXTERNAL_WORKER') THEN
          RAISE EXCEPTION 'Export and reconcile external worker engagements before rollback';
        END IF;
      END $$;
      DROP TABLE external_worker_engagements;
    `);
  }
}
