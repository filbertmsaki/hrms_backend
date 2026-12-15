import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddShiftWorkingIntervals1799000026000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE FUNCTION valid_shift_working_intervals(intervals jsonb) RETURNS boolean
      LANGUAGE plpgsql IMMUTABLE STRICT AS $$
      DECLARE
        interval_row jsonb;
        first_start integer;
        previous_end integer;
        start_minute integer;
        end_minute integer;
      BEGIN
        IF jsonb_typeof(intervals) <> 'array' THEN RETURN false; END IF;
        IF jsonb_array_length(intervals) NOT BETWEEN 1 AND 12 THEN RETURN false; END IF;
        FOR interval_row IN SELECT value FROM jsonb_array_elements(intervals) LOOP
          IF jsonb_typeof(interval_row) <> 'object'
             OR COALESCE(jsonb_typeof(interval_row->'startMinute'), '') <> 'number'
             OR COALESCE(jsonb_typeof(interval_row->'endMinute'), '') <> 'number'
             OR (interval_row->>'startMinute') !~ '^[0-9]{1,4}$'
             OR (interval_row->>'endMinute') !~ '^[0-9]{1,4}$' THEN RETURN false; END IF;
          start_minute := (interval_row->>'startMinute')::integer;
          end_minute := (interval_row->>'endMinute')::integer;
          IF first_start IS NULL THEN first_start := start_minute; END IF;
          IF first_start >= 1440 OR end_minute <= start_minute
            OR end_minute > first_start + 1440 OR start_minute < previous_end THEN RETURN false; END IF;
          previous_end := end_minute;
        END LOOP;
        RETURN true;
      END;
      $$;

      ALTER TABLE shifts ADD COLUMN working_intervals jsonb,
        ADD CONSTRAINT valid_shift_working_interval_configuration CHECK (valid_shift_working_intervals(working_intervals));
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE shifts DROP COLUMN working_intervals;
      DROP FUNCTION valid_shift_working_intervals(jsonb);
    `);
  }
}
