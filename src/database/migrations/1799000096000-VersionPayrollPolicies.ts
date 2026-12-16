import { MigrationInterface, QueryRunner } from 'typeorm';

export class VersionPayrollPolicies1799000096000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE payroll_policy_revisions (
        policy_id integer NOT NULL REFERENCES payroll_policies(id) ON DELETE CASCADE,
        company_id integer NOT NULL,
        policy_key varchar(60) NOT NULL,
        version integer NOT NULL,
        treatment varchar(60) NOT NULL,
        parameters jsonb,
        effective_from date NOT NULL,
        is_active boolean NOT NULL,
        PRIMARY KEY (policy_id, version)
      );
      CREATE INDEX payroll_policy_revisions_lookup ON payroll_policy_revisions
        (company_id, policy_key, effective_from DESC, version DESC);
      INSERT INTO payroll_policy_revisions
        SELECT id,company_id,policy_key,version,treatment,parameters,effective_from,is_active FROM payroll_policies;
      INSERT INTO payroll_policy_revisions
        SELECT p.id,p.company_id,p.policy_key,(snapshot->>'version')::int,snapshot->>'treatment',
          NULLIF(snapshot->'parameters','null'::jsonb),(snapshot->>'effectiveFrom')::date,(snapshot->>'isActive')::boolean
        FROM payroll_audit_logs log JOIN payroll_policies p ON p.company_id=log.company_id AND p.policy_key=log.entity_id
        CROSS JOIN LATERAL (VALUES (log.before_values),(log.after_values)) history(snapshot)
        WHERE log.action='payroll.policy.saved' AND log.entity_type='PAYROLL_POLICY' AND jsonb_typeof(snapshot)='object'
          AND snapshot->>'id'=p.id::text AND snapshot->>'version' ~ '^[0-9]+$'
          AND snapshot->>'effectiveFrom' ~ '^\\d{4}-\\d{2}-\\d{2}$' AND snapshot->>'treatment' IS NOT NULL
          AND snapshot->>'isActive' IN ('true','false')
        ON CONFLICT DO NOTHING;
      CREATE FUNCTION capture_payroll_policy_revision() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        INSERT INTO payroll_policy_revisions VALUES (NEW.id,NEW.company_id,NEW.policy_key,NEW.version,
          NEW.treatment,NEW.parameters,NEW.effective_from,NEW.is_active);
        RETURN NEW;
      END $$;
      CREATE TRIGGER capture_payroll_policy_revision AFTER INSERT OR UPDATE ON payroll_policies
        FOR EACH ROW EXECUTE FUNCTION capture_payroll_policy_revision();
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    const [history] = (await runner.query(
      'SELECT EXISTS (SELECT 1 FROM payroll_policy_revisions GROUP BY policy_id HAVING count(*) > 1) AS retained',
    )) as { retained: boolean }[];
    if (history.retained)
      throw new Error('Payroll policy history must be retained.');
    await runner.query(
      'DROP TRIGGER capture_payroll_policy_revision ON payroll_policies; DROP FUNCTION capture_payroll_policy_revision(); DROP TABLE payroll_policy_revisions',
    );
  }
}
