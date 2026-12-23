import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Per-company setting for the automatic public-holiday load (yearly load on
 * 1 January, weekly update of estimated dates). Off for every company until HR
 * turns it on.
 */
export class AddHolidayAutoLoadSettings1799000360000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE holiday_auto_load_settings (
        company_id integer NOT NULL,
        enabled boolean NOT NULL DEFAULT false,
        country_code varchar(2) NOT NULL,
        last_loaded_year integer,
        last_loaded_at timestamptz,
        last_checked_at timestamptz,
        last_result jsonb,
        updated_by_company_user_id integer,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_holiday_auto_load_settings" PRIMARY KEY (company_id),
        CONSTRAINT "FK_66e5e175212529f6815915a2a24" FOREIGN KEY (company_id)
          REFERENCES companies(id) ON DELETE CASCADE
      )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE holiday_auto_load_settings`);
  }
}
