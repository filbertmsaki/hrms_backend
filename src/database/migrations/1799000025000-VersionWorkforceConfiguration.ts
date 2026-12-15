import { MigrationInterface, QueryRunner } from 'typeorm';

export class VersionWorkforceConfiguration1799000025000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE workforce_configuration_versions (
        id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        company_id integer NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        kind varchar(20) NOT NULL CHECK (kind IN ('SHIFT', 'WORK_SCHEDULE', 'POLICY')),
        configuration_id integer NOT NULL CHECK (configuration_id > 0),
        effective_on date NOT NULL,
        recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        configuration jsonb,
        CHECK (configuration IS NULL OR jsonb_typeof(configuration) = 'object')
      );

      CREATE INDEX workforce_configuration_versions_lookup
      ON workforce_configuration_versions (company_id, kind, configuration_id, effective_on DESC, id DESC);

      CREATE FUNCTION capture_workforce_configuration(
        configuration_kind varchar, master_id integer, deleted_company integer DEFAULT NULL,
        initial_version boolean DEFAULT false
      ) RETURNS void LANGUAGE plpgsql AS $$
      DECLARE
        tenant_id integer;
        company_timezone text;
        snapshot jsonb;
        latest jsonb;
        effective_date date;
      BEGIN
        IF master_id IS NULL THEN RETURN; END IF;
        PERFORM pg_advisory_xact_lock(hashtextextended(configuration_kind || ':' || master_id, 41955));

        IF configuration_kind = 'SHIFT' THEN
          SELECT s.company_id, jsonb_build_object(
            'master', to_jsonb(s) - 'updated_at',
            'breaks', COALESCE((SELECT jsonb_agg(to_jsonb(b) - 'updated_at' ORDER BY b.id)
              FROM shift_breaks b WHERE b.shift_id = s.id), '[]'::jsonb)
          ) INTO tenant_id, snapshot
          FROM shifts s WHERE s.id = master_id AND s.deleted_at IS NULL;
        ELSIF configuration_kind = 'WORK_SCHEDULE' THEN
          SELECT t.company_id, jsonb_build_object(
            'master', to_jsonb(t) - 'updated_at',
            'days', COALESCE((SELECT jsonb_agg(to_jsonb(d) - 'updated_at' ORDER BY d.id)
              FROM timetable_days d WHERE d.timetable_id = t.id), '[]'::jsonb),
            'dayOptions', COALESCE((SELECT jsonb_agg(to_jsonb(o) - 'updated_at' ORDER BY o.id)
              FROM timetable_day_shift_options o JOIN timetable_days d ON d.id = o.timetable_day_id
              WHERE d.timetable_id = t.id), '[]'::jsonb),
            'holidayRules', COALESCE((SELECT jsonb_agg(to_jsonb(h) - 'updated_at' ORDER BY h.id)
              FROM timetable_holiday_rules h WHERE h.timetable_id = t.id), '[]'::jsonb),
            'rotations', COALESCE((SELECT jsonb_agg(to_jsonb(r) - 'updated_at' ORDER BY r.id)
              FROM timetable_rotations r WHERE r.timetable_id = t.id), '[]'::jsonb),
            'rotationRules', COALESCE((SELECT jsonb_agg(to_jsonb(rr) - 'updated_at' ORDER BY rr.id)
              FROM timetable_rotation_rules rr JOIN timetable_rotations r ON r.id = rr.rotation_id
              WHERE r.timetable_id = t.id), '[]'::jsonb)
          ) INTO tenant_id, snapshot FROM timetables t WHERE t.id = master_id;
        ELSIF configuration_kind = 'POLICY' THEN
          SELECT p.company_id, jsonb_build_object('master', to_jsonb(p) - 'updated_at')
          INTO tenant_id, snapshot FROM attendance_policies p WHERE p.id = master_id;
        END IF;

        tenant_id := COALESCE(tenant_id, deleted_company);
        IF tenant_id IS NULL THEN RETURN; END IF;
        SELECT COALESCE(z.name, 'UTC') INTO company_timezone
          FROM companies c LEFT JOIN pg_timezone_names z ON z.name = c.metadata->>'timezone'
          WHERE c.id = tenant_id;
        IF company_timezone IS NULL THEN RETURN; END IF;
        effective_date := CASE WHEN initial_version THEN '-infinity'::date
          ELSE (CURRENT_TIMESTAMP AT TIME ZONE company_timezone)::date END;

        SELECT v.configuration INTO latest FROM workforce_configuration_versions v
          WHERE v.company_id = tenant_id AND v.kind = configuration_kind AND v.configuration_id = master_id
            AND v.effective_on <= effective_date ORDER BY v.effective_on DESC, v.id DESC LIMIT 1;
        IF FOUND AND latest IS NOT DISTINCT FROM snapshot THEN RETURN; END IF;

        INSERT INTO workforce_configuration_versions (company_id, kind, configuration_id, effective_on, configuration)
        VALUES (tenant_id, configuration_kind, master_id, effective_date, snapshot);
      END;
      $$;

      CREATE FUNCTION record_workforce_configuration_change() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE
        before_row jsonb;
        after_row jsonb;
        before_id integer;
        after_id integer;
      BEGIN
        IF TG_OP <> 'INSERT' THEN before_row := to_jsonb(OLD); END IF;
        IF TG_OP <> 'DELETE' THEN after_row := to_jsonb(NEW); END IF;
        before_id := (before_row->>TG_ARGV[1])::integer;
        after_id := (after_row->>TG_ARGV[1])::integer;

        IF TG_TABLE_NAME = 'timetable_day_shift_options' THEN
          SELECT timetable_id INTO before_id FROM timetable_days WHERE id = before_id;
          SELECT timetable_id INTO after_id FROM timetable_days WHERE id = after_id;
        ELSIF TG_TABLE_NAME = 'timetable_rotation_rules' THEN
          SELECT timetable_id INTO before_id FROM timetable_rotations WHERE id = before_id;
          SELECT timetable_id INTO after_id FROM timetable_rotations WHERE id = after_id;
        END IF;

        IF before_id IS DISTINCT FROM after_id THEN
          PERFORM capture_workforce_configuration(TG_ARGV[0], before_id,
            CASE WHEN TG_ARGV[1] = 'id' THEN (before_row->>'company_id')::integer END);
        END IF;
        PERFORM capture_workforce_configuration(TG_ARGV[0], after_id,
          CASE WHEN TG_ARGV[1] = 'id' THEN (after_row->>'company_id')::integer END);
        RETURN NULL;
      END;
      $$;

      SELECT capture_workforce_configuration('SHIFT', id, NULL, true) FROM shifts WHERE deleted_at IS NULL;
      SELECT capture_workforce_configuration('WORK_SCHEDULE', id, NULL, true) FROM timetables;
      SELECT capture_workforce_configuration('POLICY', id, NULL, true) FROM attendance_policies;
    `);

    for (const [table, kind, key] of this.versionedTables) {
      await queryRunner.query(`
        CREATE TRIGGER record_workforce_configuration AFTER INSERT OR UPDATE OR DELETE ON ${table}
        FOR EACH ROW EXECUTE FUNCTION record_workforce_configuration_change('${kind}', '${key}');
      `);
    }
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    for (const [table] of this.versionedTables) {
      await queryRunner.query(
        `DROP TRIGGER record_workforce_configuration ON ${table}`,
      );
    }
    await queryRunner.query(`
      DROP FUNCTION record_workforce_configuration_change();
      DROP FUNCTION capture_workforce_configuration(varchar, integer, integer, boolean);
      DROP TABLE workforce_configuration_versions;
    `);
  }

  private readonly versionedTables = [
    ['shifts', 'SHIFT', 'id'],
    ['shift_breaks', 'SHIFT', 'shift_id'],
    ['attendance_policies', 'POLICY', 'id'],
    ['timetables', 'WORK_SCHEDULE', 'id'],
    ['timetable_days', 'WORK_SCHEDULE', 'timetable_id'],
    ['timetable_day_shift_options', 'WORK_SCHEDULE', 'timetable_day_id'],
    ['timetable_holiday_rules', 'WORK_SCHEDULE', 'timetable_id'],
    ['timetable_rotations', 'WORK_SCHEDULE', 'timetable_id'],
    ['timetable_rotation_rules', 'WORK_SCHEDULE', 'rotation_id'],
  ] as const;
}
