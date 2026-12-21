import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ProtectOpeningBalanceWorkflow1799000253001 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE ob_company_settings ADD COLUMN go_live_period_id integer,
        ADD FOREIGN KEY(company_id,go_live_period_id) REFERENCES payroll_periods(company_id,id);

      CREATE TABLE ob_posting_effects (
        company_id integer NOT NULL REFERENCES companies(id),
        batch_id integer NOT NULL,
        entity varchar(10) NOT NULL CHECK (entity IN ('LOAN','HESLB','LEAVE')),
        entity_id integer NOT NULL,
        target_id integer NOT NULL,
        detail jsonb NOT NULL,
        created_by integer NOT NULL,
        updated_by integer NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY(company_id,batch_id,entity,entity_id),
        FOREIGN KEY(company_id,batch_id) REFERENCES ob_batches(company_id,id),
        FOREIGN KEY(company_id,created_by) REFERENCES company_users(company_id,id),
        FOREIGN KEY(company_id,updated_by) REFERENCES company_users(company_id,id)
      );

      CREATE FUNCTION ob_reject_immutable_change() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'This opening balance record is immutable.' USING ERRCODE='23514';
      END $$;
      CREATE FUNCTION ob_protect_locked_batch() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.status='LOCKED' THEN
          RAISE EXCEPTION 'Locked opening balance batches are immutable.' USING ERRCODE='23514';
        END IF;
        IF TG_OP='DELETE' THEN RETURN OLD; END IF;
        IF NEW.status<>OLD.status AND NOT (
          (OLD.status IN ('DRAFT','RETURNED') AND NEW.status='SUBMITTED') OR
          (OLD.status='SUBMITTED' AND NEW.status IN ('RETURNED','APPROVED')) OR
          (OLD.status='APPROVED' AND NEW.status='LOCKED')
        ) THEN
          RAISE EXCEPTION 'Invalid opening balance status transition.' USING ERRCODE='23514';
        END IF;
        RETURN NEW;
      END $$;
      CREATE FUNCTION ob_protect_batch_rows() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE candidate jsonb; owner_company integer; owner_batch integer; state varchar(12);
      BEGIN
        IF TG_OP='INSERT' THEN candidate:=to_jsonb(NEW); ELSE candidate:=to_jsonb(OLD); END IF;
        owner_company:=(candidate->>'company_id')::int;
        IF TG_TABLE_NAME='ob_employee_ytd_items' THEN
          SELECT batch_id INTO owner_batch FROM ob_employee_ytd
            WHERE (company_id,id)=(owner_company,(candidate->>'ytd_id')::int);
        ELSE
          owner_batch:=(candidate->>'batch_id')::int;
        END IF;
        SELECT status INTO state FROM ob_batches WHERE (company_id,id)=(owner_company,owner_batch) FOR UPDATE;
        IF state NOT IN ('DRAFT','RETURNED') AND
          (TG_TABLE_NAME<>'ob_reconciliation' OR state<>'SUBMITTED') THEN
          RAISE EXCEPTION 'This opening balance batch is read-only.' USING ERRCODE='23514';
        END IF;
        IF TG_OP='UPDATE' AND (
          NEW.company_id<>OLD.company_id OR
          (TG_TABLE_NAME='ob_employee_ytd_items' AND to_jsonb(NEW)->>'ytd_id'<>candidate->>'ytd_id') OR
          (TG_TABLE_NAME<>'ob_employee_ytd_items' AND to_jsonb(NEW)->>'batch_id'<>candidate->>'batch_id')
        ) THEN
          RAISE EXCEPTION 'An opening balance row cannot change ownership.' USING ERRCODE='23514';
        END IF;
        IF TG_OP='DELETE' THEN RETURN OLD; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER ob_protect_batch BEFORE UPDATE OR DELETE ON ob_batches
        FOR EACH ROW EXECUTE FUNCTION ob_protect_locked_batch();
      CREATE TRIGGER ob_protect_ytd BEFORE INSERT OR UPDATE OR DELETE ON ob_employee_ytd
        FOR EACH ROW EXECUTE FUNCTION ob_protect_batch_rows();
      CREATE TRIGGER ob_protect_items BEFORE INSERT OR UPDATE OR DELETE ON ob_employee_ytd_items
        FOR EACH ROW EXECUTE FUNCTION ob_protect_batch_rows();
      CREATE TRIGGER ob_protect_loans BEFORE INSERT OR UPDATE OR DELETE ON ob_loans
        FOR EACH ROW EXECUTE FUNCTION ob_protect_batch_rows();
      CREATE TRIGGER ob_protect_leave BEFORE INSERT OR UPDATE OR DELETE ON ob_leave
        FOR EACH ROW EXECUTE FUNCTION ob_protect_batch_rows();
      CREATE TRIGGER ob_protect_reconciliation BEFORE INSERT OR UPDATE OR DELETE ON ob_reconciliation
        FOR EACH ROW EXECUTE FUNCTION ob_protect_batch_rows();
      CREATE TRIGGER ob_protect_audit BEFORE UPDATE OR DELETE ON ob_audit_log
        FOR EACH ROW EXECUTE FUNCTION ob_reject_immutable_change();
      CREATE TRIGGER ob_protect_reported_totals BEFORE UPDATE OR DELETE ON ob_reported_payroll_totals
        FOR EACH ROW EXECUTE FUNCTION ob_reject_immutable_change();
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const [{ used }] = (await queryRunner.query(
      'SELECT EXISTS (SELECT 1 FROM ob_posting_effects) AS used',
    )) as { used: boolean }[];
    if (used)
      throw new Error(
        'Preserve opening balance loan and leave effects before reverting.',
      );
    await queryRunner.query(`
      DROP TRIGGER ob_protect_batch ON ob_batches;
      DROP TRIGGER ob_protect_ytd ON ob_employee_ytd;
      DROP TRIGGER ob_protect_items ON ob_employee_ytd_items;
      DROP TRIGGER ob_protect_loans ON ob_loans;
      DROP TRIGGER ob_protect_leave ON ob_leave;
      DROP TRIGGER ob_protect_reconciliation ON ob_reconciliation;
      DROP TRIGGER ob_protect_audit ON ob_audit_log;
      DROP TRIGGER ob_protect_reported_totals ON ob_reported_payroll_totals;
      DROP FUNCTION ob_protect_locked_batch(),ob_protect_batch_rows(),ob_reject_immutable_change();
      DROP TABLE ob_posting_effects;
      ALTER TABLE ob_company_settings DROP COLUMN go_live_period_id;
    `);
  }
}
