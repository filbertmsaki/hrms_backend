import type { MigrationInterface, QueryRunner } from 'typeorm';
import {
  employeeNumberCandidates,
  employeeNumberIssues,
} from '../migration-helpers/employee-number-preflight';

export class StandardizeEmployeeNumbers1799000260000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(
      'LOCK TABLE employee_number_sequences, employees IN ACCESS EXCLUSIVE MODE',
    );
    const blockers = (await q.query(`
      SELECT issue,count(*)::int AS records FROM (${employeeNumberIssues}) issues
      GROUP BY issue ORDER BY issue
    `)) as { issue: string; records: number }[];
    if (blockers.length) {
      throw new Error(
        `Employee number preflight failed: ${blockers.map(({ issue, records }) => `${issue}=${records}`).join(', ')}. Run the read-only preflight to locate the affected records.`,
      );
    }

    await q.query(`
      CREATE TEMP TABLE employee_number_conversion ON COMMIT DROP AS
      SELECT company_id,employee_id,previous_number,ordinal::bigint,
        prefix||'-'||lpad(ordinal::text,greatest(4,length(ordinal::text)),'0') AS employee_number
      FROM (${employeeNumberCandidates}) candidates;

      CREATE TABLE employee_number_prefixes (
        prefix varchar(20) PRIMARY KEY CHECK(prefix ~ '^[A-Z0-9]{2,20}$'),
        company_id int NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(company_id,prefix)
      );
      INSERT INTO employee_number_prefixes (company_id,prefix)
      SELECT company_id,upper(btrim(prefix)) FROM employee_number_sequences WHERE btrim(prefix)<>'';

      ALTER TABLE employee_number_sequences
        ALTER COLUMN prefix DROP NOT NULL,
        ALTER COLUMN next_number TYPE bigint,
        DROP COLUMN padding;
      UPDATE employee_number_sequences SET prefix=nullif(upper(btrim(prefix)),''),next_number=greatest(next_number,1);
      UPDATE employee_number_sequences s SET next_number=greatest(s.next_number,latest.ordinal+1)
      FROM (SELECT company_id,max(ordinal) AS ordinal FROM employee_number_conversion GROUP BY company_id) latest
      WHERE s.company_id=latest.company_id;
      ALTER TABLE employee_number_sequences
        ADD CONSTRAINT employee_number_positive_sequence CHECK(next_number>0),
        ADD CONSTRAINT employee_number_company_prefix FOREIGN KEY(company_id,prefix)
          REFERENCES employee_number_prefixes(company_id,prefix);

      CREATE TABLE employee_number_history (
        company_id int NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        employee_id int NOT NULL,
        previous_number varchar(50) NOT NULL,
        employee_number varchar(50) NOT NULL,
        recorded_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY(company_id,previous_number)
      );
      CREATE INDEX employee_number_history_employee ON employee_number_history(company_id,employee_id);
      CREATE INDEX employee_number_history_lookup ON employee_number_history(company_id,upper(btrim(previous_number)));
      INSERT INTO employee_number_history (company_id,employee_id,previous_number,employee_number)
      SELECT company_id,employee_id,previous_number,employee_number FROM employee_number_conversion
      WHERE previous_number<>employee_number;

      UPDATE employees e SET employee_no=c.employee_number FROM employee_number_conversion c
      WHERE (e.company_id,e.id)=(c.company_id,c.employee_id) AND e.employee_no<>c.employee_number;
      UPDATE access_group_employees a SET employee_no=c.employee_number FROM employee_number_conversion c
      WHERE a.employee_id=c.employee_id AND a.employee_no=c.previous_number AND a.employee_no<>c.employee_number;
      UPDATE organization_employees o SET employee_no=c.employee_number FROM employee_number_conversion c
      WHERE o.employee_id=c.employee_id AND o.employee_no=c.previous_number AND o.employee_no<>c.employee_number;

      CREATE FUNCTION prevent_employee_number_change() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF (OLD.company_id,OLD.employee_no) IS DISTINCT FROM (NEW.company_id,NEW.employee_no) THEN
          RAISE EXCEPTION 'An employee number can only change through an approved employee number migration';
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER employee_number_immutable BEFORE UPDATE OF employee_no,company_id ON employees
        FOR EACH ROW EXECUTE FUNCTION prevent_employee_number_change();

      DELETE FROM permission_role WHERE "permissionsId" IN (SELECT id FROM permissions WHERE name='employees:override-number');
      DELETE FROM permission_user WHERE "permissionsId" IN (SELECT id FROM permissions WHERE name='employees:override-number');
      DELETE FROM permissions WHERE name='employees:override-number';
    `);
  }

  down(): Promise<void> {
    return Promise.reject(
      new Error(
        'Restore the verified database backup and its matching application release. Employee numbers may already have been issued.',
      ),
    );
  }
}
