import { MigrationInterface, QueryRunner } from 'typeorm';

export class GeneralizeRestDayRotation1799000031000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE attendance_saturday_rotations
        ALTER COLUMN department_id DROP NOT NULL,
        ADD COLUMN scope_type varchar(16) NOT NULL DEFAULT 'DEPARTMENT' CHECK (scope_type IN ('COMPANY','BRANCH','DEPARTMENT','GROUP')),
        ADD COLUMN scope_id integer,
        ADD COLUMN weekdays integer[] NOT NULL DEFAULT '{6}' CHECK (cardinality(weekdays) >= 1 AND weekdays <@ ARRAY[0,1,2,3,4,5,6]),
        ADD COLUMN rest_days_per_employee integer NOT NULL DEFAULT 1 CHECK (rest_days_per_employee BETWEEN 1 AND 12),
        ADD COLUMN week_interval integer NOT NULL DEFAULT 1 CHECK (week_interval BETWEEN 1 AND 4);
      UPDATE attendance_saturday_rotations SET scope_id = department_id;
      CREATE UNIQUE INDEX workforce_rest_rotation_scope_month ON attendance_saturday_rotations
        (company_id, scope_type, COALESCE(scope_id, 0), month);
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX workforce_rest_rotation_scope_month;
      ALTER TABLE attendance_saturday_rotations ALTER COLUMN department_id SET NOT NULL,
        DROP COLUMN scope_type, DROP COLUMN scope_id, DROP COLUMN weekdays,
        DROP COLUMN rest_days_per_employee, DROP COLUMN week_interval;
    `);
  }
}
