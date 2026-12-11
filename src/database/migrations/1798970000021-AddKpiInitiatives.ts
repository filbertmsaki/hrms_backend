import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AddKpiInitiatives1798970000021 implements MigrationInterface {
  async up(db: QueryRunner) {
    await db.query(`
      CREATE TABLE kpi_initiatives (
        id serial PRIMARY KEY, company_id int NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        type varchar(12) NOT NULL CHECK (type IN ('project','objective')), code varchar(50) NOT NULL,
        name varchar(160) NOT NULL, description text NOT NULL, start_date date NOT NULL, end_date date,
        created_by int NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(company_id,type,code),
        CHECK (end_date IS NULL OR end_date >= start_date)
      );
    `);
  }
  async down(db: QueryRunner) {
    await db.query('DROP TABLE kpi_initiatives');
  }
}
