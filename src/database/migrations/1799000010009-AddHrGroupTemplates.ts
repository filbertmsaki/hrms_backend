import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddHrGroupTemplates1799000010009 implements MigrationInterface {
  name = 'AddHrGroupTemplates1799000010009';

  async up(queryRunner: QueryRunner) {
    await queryRunner.query(`
      CREATE TABLE hr_group_template_versions (
        id serial PRIMARY KEY, source_company_id int NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        kind varchar(12) NOT NULL CHECK (kind IN ('KPI','APPRAISAL')), source_template_id int NOT NULL,
        version int NOT NULL CHECK (version > 0), code varchar(80) NOT NULL, name varchar(160) NOT NULL,
        payload jsonb NOT NULL, published_by int NOT NULL REFERENCES users(id), published_at timestamptz NOT NULL DEFAULT now(),
        withdrawn_by int REFERENCES users(id), withdrawn_at timestamptz,
        UNIQUE (source_company_id, kind, source_template_id, version)
      );
      CREATE TABLE hr_group_template_audiences (
        group_template_id int NOT NULL REFERENCES hr_group_template_versions(id) ON DELETE CASCADE,
        company_id int NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        PRIMARY KEY (group_template_id, company_id)
      );
      CREATE INDEX hr_group_template_audience_company ON hr_group_template_audiences(company_id, group_template_id);
      CREATE TABLE hr_group_template_adoptions (
        group_template_id int NOT NULL REFERENCES hr_group_template_versions(id) ON DELETE CASCADE,
        company_id int NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        template_id int NOT NULL, code varchar(80) NOT NULL,
        adopted_by int NOT NULL REFERENCES users(id), adopted_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (group_template_id, company_id)
      );
    `);
  }

  async down(queryRunner: QueryRunner) {
    await queryRunner.query(
      'DROP TABLE hr_group_template_adoptions, hr_group_template_audiences, hr_group_template_versions',
    );
  }
}
