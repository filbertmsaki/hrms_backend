import { MigrationInterface, QueryRunner } from 'typeorm';

export class ConsolidateWorkforceAssignments1799000033000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      LOCK TABLE attendance_scope_assignments, shift_assignments, employee_timetables IN ACCESS EXCLUSIVE MODE;
      CREATE SEQUENCE workforce_scoped_assignment_id_seq AS integer;

      CREATE TABLE workforce_assignments (
        origin text NOT NULL DEFAULT 'SCOPED' CHECK (origin IN ('SCOPED','SHIFT_ASSIGNMENT','EMPLOYEE_TIMETABLE')),
        id integer NOT NULL DEFAULT nextval('workforce_scoped_assignment_id_seq'),
        company_id integer NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        scope_type varchar NOT NULL DEFAULT 'EMPLOYEE' CHECK (scope_type IN ('COMPANY','BRANCH','DEPARTMENT','GROUP','EMPLOYEE')),
        scope_id integer NOT NULL,
        employee_id integer GENERATED ALWAYS AS (CASE WHEN scope_type = 'EMPLOYEE' THEN scope_id END) STORED,
        shift_id integer,
        timetable_id integer,
        policy_id integer,
        rotation_group_id integer REFERENCES shift_rotation_groups(id) ON DELETE SET NULL,
        is_primary boolean NOT NULL DEFAULT false,
        status varchar(16) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE')),
        working_days integer[] NOT NULL DEFAULT ARRAY[1,2,3,4,5],
        effective_from date NOT NULL,
        effective_to date,
        assigned_by integer,
        reason text NOT NULL DEFAULT 'Employee schedule assignment',
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (origin, id),
        FOREIGN KEY (company_id, employee_id) REFERENCES employees(company_id, id) ON DELETE CASCADE,
        FOREIGN KEY (company_id, shift_id) REFERENCES shifts(company_id, id),
        FOREIGN KEY (company_id, timetable_id) REFERENCES timetables(company_id, id),
        FOREIGN KEY (company_id, policy_id) REFERENCES attendance_policies(company_id, id),
        CHECK ((scope_type = 'COMPANY' AND scope_id = 0) OR (scope_type <> 'COMPANY' AND scope_id > 0)),
        CHECK (effective_to IS NULL OR effective_to >= effective_from),
        CHECK ((shift_id IS NOT NULL OR timetable_id IS NOT NULL OR policy_id IS NOT NULL)
               AND (shift_id IS NULL OR timetable_id IS NULL)),
        CHECK (origin = 'SCOPED' OR (scope_type = 'EMPLOYEE' AND policy_id IS NULL)),
        CHECK (origin <> 'SHIFT_ASSIGNMENT' OR shift_id IS NOT NULL),
        CHECK (origin <> 'EMPLOYEE_TIMETABLE' OR timetable_id IS NOT NULL),
        CONSTRAINT workforce_assignment_schedule_dates_exclusive EXCLUDE USING gist (company_id WITH =, scope_type WITH =, scope_id WITH =,
          daterange(effective_from, effective_to, '[]') WITH &&)
          WHERE (origin = 'SCOPED' AND status = 'ACTIVE' AND (shift_id IS NOT NULL OR timetable_id IS NOT NULL)),
        CONSTRAINT workforce_assignment_policy_dates_exclusive EXCLUDE USING gist (company_id WITH =, scope_type WITH =, scope_id WITH =,
          daterange(effective_from, effective_to, '[]') WITH &&)
          WHERE (origin = 'SCOPED' AND status = 'ACTIVE' AND policy_id IS NOT NULL)
      );
      ALTER SEQUENCE workforce_scoped_assignment_id_seq OWNED BY workforce_assignments.id;

      INSERT INTO workforce_assignments (id, company_id, scope_type, scope_id, shift_id, timetable_id, policy_id,
        working_days, effective_from, effective_to, assigned_by, reason, created_at, updated_at)
      SELECT id, company_id, scope_type, scope_id, shift_id, timetable_id, policy_id, working_days,
        effective_from, effective_to, assigned_by, reason, created_at, created_at FROM attendance_scope_assignments;

      INSERT INTO workforce_assignments (origin, id, company_id, scope_id, shift_id, rotation_group_id, is_primary, status,
        working_days, effective_from, effective_to, assigned_by, reason, created_at, updated_at)
      SELECT 'SHIFT_ASSIGNMENT', id, company_id, employee_id, shift_id, rotation_group_id, is_primary, status::text,
        ARRAY[0,1,2,3,4,5,6], effective_from, effective_to, assigned_by, 'Direct shift assignment',
        created_at AT TIME ZONE 'UTC', updated_at AT TIME ZONE 'UTC' FROM shift_assignments;

      INSERT INTO workforce_assignments (origin, id, company_id, scope_id, timetable_id, status, working_days,
        effective_from, effective_to, assigned_by, reason, created_at, updated_at)
      SELECT 'EMPLOYEE_TIMETABLE', id, company_id, employee_id, timetable_id, status::text,
        ARRAY[0,1,2,3,4,5,6], effective_from, effective_to, assigned_by, 'Employee work schedule assignment',
        created_at AT TIME ZONE 'UTC', created_at AT TIME ZONE 'UTC' FROM employee_timetables;

      SELECT setval('workforce_scoped_assignment_id_seq',
        GREATEST(COALESCE(MAX(id),1), COALESCE(s.last_value,1)), COUNT(a.id) > 0 OR s.last_value IS NOT NULL)
      FROM pg_sequences s LEFT JOIN workforce_assignments a ON a.origin = 'SCOPED'
      WHERE s.schemaname = current_schema() AND s.sequencename = 'attendance_scope_assignments_id_seq'
      GROUP BY s.last_value;

      CREATE INDEX workforce_assignments_scope ON workforce_assignments (company_id,scope_type,scope_id,effective_from,effective_to)
        WHERE status = 'ACTIVE';
      CREATE INDEX workforce_assignments_population ON workforce_assignments (company_id, employee_id, origin, id)
        WHERE employee_id IS NOT NULL;

      CREATE OR REPLACE VIEW workforce_schedule_assignments AS
      SELECT id, company_id, scope_type, scope_id, shift_id, timetable_id, policy_id, working_days,
        effective_from, effective_to, rotation_group_id, is_primary, origin,
        CASE origin WHEN 'SHIFT_ASSIGNMENT' THEN 2 WHEN 'EMPLOYEE_TIMETABLE' THEN 3
          ELSE CASE scope_type WHEN 'EMPLOYEE' THEN 1 WHEN 'GROUP' THEN 4 WHEN 'DEPARTMENT' THEN 5
            WHEN 'BRANCH' THEN 6 ELSE 7 END END AS precedence
      FROM workforce_assignments WHERE status = 'ACTIVE';

      CREATE VIEW workforce_assignment_conflicts AS
      SELECT a.company_id, a.scope_id AS employee_id, a.origin,
        a.id AS preferred_id, b.id AS overlapping_id,
        daterange(a.effective_from, a.effective_to, '[]') *
        daterange(b.effective_from, b.effective_to, '[]') AS shared_dates
      FROM workforce_assignments a
      JOIN workforce_assignments b ON b.company_id = a.company_id AND b.scope_id = a.scope_id
        AND b.origin = a.origin AND b.status = 'ACTIVE'
        AND (a.is_primary, a.effective_from, a.id) > (b.is_primary, b.effective_from, b.id)
        AND daterange(a.effective_from, a.effective_to, '[]') && daterange(b.effective_from, b.effective_to, '[]')
      WHERE a.origin <> 'SCOPED' AND a.status = 'ACTIVE';

      CREATE FUNCTION enforce_workforce_assignment_write() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_advisory_xact_lock(41952, NEW.company_id);
        IF NEW.rotation_group_id IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM shift_rotation_groups WHERE id = NEW.rotation_group_id AND company_id = NEW.company_id
        ) THEN
          RAISE EXCEPTION 'The rotation group belongs to a different company' USING ERRCODE = '23503';
        END IF;

        IF NEW.origin = 'SCOPED' OR NEW.status <> 'ACTIVE' THEN RETURN NEW; END IF;
        IF TG_OP = 'UPDATE' AND OLD.status = 'ACTIVE' AND OLD.company_id = NEW.company_id
          AND OLD.scope_id = NEW.scope_id AND OLD.origin = NEW.origin
          AND daterange(OLD.effective_from, OLD.effective_to, '[]') @> daterange(NEW.effective_from, NEW.effective_to, '[]')
          AND (OLD.shift_id, OLD.timetable_id, OLD.rotation_group_id, OLD.is_primary)
              IS NOT DISTINCT FROM (NEW.shift_id, NEW.timetable_id, NEW.rotation_group_id, NEW.is_primary)
        THEN RETURN NEW; END IF;

        IF EXISTS (
          SELECT 1 FROM workforce_assignments a WHERE a.company_id = NEW.company_id AND a.scope_id = NEW.scope_id
            AND a.origin = NEW.origin AND a.id <> NEW.id AND a.status = 'ACTIVE'
            AND daterange(a.effective_from, a.effective_to, '[]') && daterange(NEW.effective_from, NEW.effective_to, '[]')
        ) THEN
          RAISE EXCEPTION 'An assignment overlaps the requested dates'
            USING ERRCODE = '23P01', CONSTRAINT = 'workforce_assignment_dates_exclusive';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER enforce_workforce_assignment_write BEFORE INSERT OR UPDATE ON workforce_assignments
        FOR EACH ROW EXECUTE FUNCTION enforce_workforce_assignment_write();

      CREATE FUNCTION invalidate_workforce_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE
        source_name text := CASE COALESCE(NEW.origin, OLD.origin)
          WHEN 'SHIFT_ASSIGNMENT' THEN 'shift_assignments'
          WHEN 'EMPLOYEE_TIMETABLE' THEN 'employee_timetables'
          ELSE 'attendance_scope_assignments' END;
      BEGIN
        IF TG_OP = 'UPDATE' AND to_jsonb(OLD) - 'updated_at' = to_jsonb(NEW) - 'updated_at' THEN RETURN NULL; END IF;
        IF TG_OP <> 'INSERT' AND OLD.status = 'ACTIVE' THEN
          PERFORM enqueue_attendance_source_change(OLD.company_id, OLD.employee_id, OLD.effective_from, OLD.effective_to, source_name);
        END IF;
        IF TG_OP <> 'DELETE' AND NEW.status = 'ACTIVE' THEN
          PERFORM enqueue_attendance_source_change(NEW.company_id, NEW.employee_id, NEW.effective_from, NEW.effective_to, source_name);
        END IF;
        RETURN NULL;
      END;
      $$;
      CREATE TRIGGER invalidate_workforce_assignment AFTER INSERT OR UPDATE OR DELETE ON workforce_assignments
        FOR EACH ROW EXECUTE FUNCTION invalidate_workforce_assignment();

      ALTER TABLE attendance_scope_assignments RENAME TO attendance_scope_assignments_pre_cutover;
      ALTER TABLE shift_assignments RENAME TO shift_assignments_pre_cutover;
      ALTER TABLE employee_timetables RENAME TO employee_timetables_pre_cutover;

      CREATE VIEW attendance_scope_assignments AS
      SELECT id, company_id, scope_type, scope_id, shift_id, policy_id, working_days, effective_from, effective_to,
        assigned_by, reason, created_at, timetable_id, origin
      FROM workforce_assignments WHERE origin = 'SCOPED' AND status = 'ACTIVE' WITH LOCAL CHECK OPTION;

      CREATE VIEW shift_assignments AS
      SELECT id, company_id, scope_id AS employee_id, shift_id, effective_from, effective_to, rotation_group_id,
        is_primary, status, assigned_by, created_at, updated_at, origin, working_days
      FROM workforce_assignments WHERE origin = 'SHIFT_ASSIGNMENT' WITH LOCAL CHECK OPTION;

      CREATE VIEW employee_timetables AS
      SELECT id, company_id, scope_id AS employee_id, timetable_id, effective_from, effective_to, status,
        assigned_by, created_at, origin, working_days
      FROM workforce_assignments WHERE origin = 'EMPLOYEE_TIMETABLE' WITH LOCAL CHECK OPTION;

      ALTER VIEW shift_assignments ALTER COLUMN id SET DEFAULT nextval('shift_assignments_id_seq'),
        ALTER COLUMN origin SET DEFAULT 'SHIFT_ASSIGNMENT', ALTER COLUMN working_days SET DEFAULT ARRAY[0,1,2,3,4,5,6];
      ALTER VIEW employee_timetables ALTER COLUMN id SET DEFAULT nextval('employee_timetables_id_seq'),
        ALTER COLUMN origin SET DEFAULT 'EMPLOYEE_TIMETABLE', ALTER COLUMN working_days SET DEFAULT ARRAY[0,1,2,3,4,5,6];

      DO $$
      BEGIN
        IF (SELECT COUNT(*) FROM attendance_scope_assignments) <> (SELECT COUNT(*) FROM attendance_scope_assignments_pre_cutover)
          OR (SELECT COUNT(*) FROM shift_assignments) <> (SELECT COUNT(*) FROM shift_assignments_pre_cutover)
          OR (SELECT COUNT(*) FROM employee_timetables) <> (SELECT COUNT(*) FROM employee_timetables_pre_cutover)
        THEN RAISE EXCEPTION 'Workforce assignment cutover row count mismatch'; END IF;
      END;
      $$;
      TRUNCATE attendance_scope_assignments_pre_cutover, shift_assignments_pre_cutover, employee_timetables_pre_cutover;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      LOCK TABLE workforce_assignments IN ACCESS EXCLUSIVE MODE;
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM workforce_assignments WHERE origin = 'SCOPED' AND status <> 'ACTIVE') THEN
          RAISE EXCEPTION 'Export inactive scoped assignments before reverting workforce assignment storage';
        END IF;
      END;
      $$;
      DROP TRIGGER record_attendance_source_change ON attendance_scope_assignments_pre_cutover;
      DROP TRIGGER invalidate_workforce_schedule_source ON shift_assignments_pre_cutover;
      DROP TRIGGER invalidate_workforce_schedule_source ON employee_timetables_pre_cutover;
      INSERT INTO attendance_scope_assignments_pre_cutover (id,company_id,scope_type,scope_id,shift_id,policy_id,working_days,
        effective_from,effective_to,assigned_by,reason,created_at,timetable_id) OVERRIDING SYSTEM VALUE
      SELECT id,company_id,scope_type,scope_id,shift_id,policy_id,working_days,effective_from,effective_to,
        assigned_by,reason,created_at,timetable_id FROM attendance_scope_assignments;
      INSERT INTO shift_assignments_pre_cutover (id,company_id,employee_id,shift_id,effective_from,effective_to,
        rotation_group_id,is_primary,status,assigned_by,created_at,updated_at)
      SELECT id,company_id,employee_id,shift_id,effective_from,effective_to,rotation_group_id,is_primary,
        status::shift_assignments_status_enum,assigned_by,created_at AT TIME ZONE 'UTC',updated_at AT TIME ZONE 'UTC'
      FROM shift_assignments;
      INSERT INTO employee_timetables_pre_cutover (id,company_id,employee_id,timetable_id,effective_from,effective_to,
        status,assigned_by,created_at)
      SELECT id,company_id,employee_id,timetable_id,effective_from,effective_to,
        status::employee_timetables_status_enum,assigned_by,created_at AT TIME ZONE 'UTC' FROM employee_timetables;

      DROP VIEW workforce_assignment_conflicts, attendance_scope_assignments, shift_assignments, employee_timetables;
      ALTER TABLE employee_timetables_pre_cutover RENAME TO employee_timetables;
      ALTER TABLE shift_assignments_pre_cutover RENAME TO shift_assignments;
      ALTER TABLE attendance_scope_assignments_pre_cutover RENAME TO attendance_scope_assignments;

      SELECT setval(pg_get_serial_sequence('attendance_scope_assignments','id'),
        GREATEST(COALESCE(MAX(id),1), nextval(pg_get_serial_sequence('attendance_scope_assignments','id')),
          nextval('workforce_scoped_assignment_id_seq')), true)
      FROM attendance_scope_assignments;

      CREATE OR REPLACE VIEW workforce_schedule_assignments AS
      SELECT id, company_id, scope_type, scope_id, shift_id, timetable_id, policy_id, working_days,
        effective_from, effective_to, NULL::integer AS rotation_group_id, false AS is_primary, 'SCOPED'::text AS origin,
        CASE scope_type WHEN 'EMPLOYEE' THEN 1 WHEN 'GROUP' THEN 4 WHEN 'DEPARTMENT' THEN 5 WHEN 'BRANCH' THEN 6 ELSE 7 END AS precedence
      FROM attendance_scope_assignments
      UNION ALL
      SELECT id, company_id, 'EMPLOYEE', employee_id, shift_id, NULL, NULL, ARRAY[0,1,2,3,4,5,6],
        effective_from, effective_to, rotation_group_id, is_primary, 'SHIFT_ASSIGNMENT', 2
      FROM shift_assignments WHERE status = 'ACTIVE'
      UNION ALL
      SELECT id, company_id, 'EMPLOYEE', employee_id, NULL, timetable_id, NULL, ARRAY[0,1,2,3,4,5,6],
        effective_from, effective_to, NULL, false, 'EMPLOYEE_TIMETABLE', 3
      FROM employee_timetables WHERE status = 'ACTIVE';

      DROP TABLE workforce_assignments;
      DROP FUNCTION enforce_workforce_assignment_write();
      DROP FUNCTION invalidate_workforce_assignment();
      CREATE TRIGGER record_attendance_source_change AFTER INSERT OR UPDATE OR DELETE ON attendance_scope_assignments
        FOR EACH ROW EXECUTE FUNCTION record_attendance_source_change();
      CREATE TRIGGER invalidate_workforce_schedule_source AFTER INSERT OR UPDATE OR DELETE ON shift_assignments
        FOR EACH ROW EXECUTE FUNCTION invalidate_workforce_schedule_source();
      CREATE TRIGGER invalidate_workforce_schedule_source AFTER INSERT OR UPDATE OR DELETE ON employee_timetables
        FOR EACH ROW EXECUTE FUNCTION invalidate_workforce_schedule_source();
    `);
  }
}
