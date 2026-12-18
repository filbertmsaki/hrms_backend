import type { MigrationInterface, QueryRunner } from 'typeorm';

export class BackfillPayrollOpeningBalances1799000251000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT INTO ob_batches (
        company_id, reference, payroll_year, cutoff_date, go_live_on,
        currency, source, status, legacy_batch_id, prepared_by, approved_by,
        locked_at, review_comment, created_by, updated_by, created_at, updated_at
      )
      SELECT DISTINCT b.company_id,
        concat('MIGRATED-', b.id, '-', extract(year FROM l.source_on), '-', l.currency),
        extract(year FROM l.source_on), b.cutover_on - 1, b.cutover_on, l.currency,
        'MIGRATED', CASE WHEN checkpoint.processed THEN 'LOCKED' ELSE 'DRAFT' END,
        b.id, b.prepared_by, reviewer.id,
        CASE WHEN checkpoint.processed THEN COALESCE(b.reviewed_at, b.prepared_at) END,
        b.review_evidence, b.prepared_by, COALESCE(reviewer.id, b.prepared_by),
        b.prepared_at, COALESCE(b.reviewed_at, b.prepared_at)
      FROM payroll_cutover_batches b
      JOIN payroll_cutover_lines l ON (l.company_id,l.batch_id)=(b.company_id,b.id)
      JOIN company_users maker ON (maker.company_id,maker.id)=(b.company_id,b.prepared_by)
      LEFT JOIN company_users reviewer ON (reviewer.company_id,reviewer.id)=(b.company_id,b.reviewed_by)
      CROSS JOIN LATERAL (
        SELECT b.status='POSTED' AND EXISTS (
          SELECT 1 FROM payroll_runs r
          JOIN payroll_periods p ON (p.company_id,p.id)=(r.company_id,r.period_id)
          WHERE r.company_id=b.company_id AND r.status='LOCKED' AND p.start_date>=b.cutover_on
        ) AS processed
      ) checkpoint
      WHERE b.status IN ('POSTED','STAGED') AND l.kind='YTD' AND l.employee_id IS NOT NULL
        AND l.detail->'ytd' IS NOT NULL AND l.currency ~ '^[A-Z]{3}$'
        AND extract(year FROM l.source_on) BETWEEN 1900 AND 2199
      ON CONFLICT (company_id,legacy_batch_id,payroll_year,currency) DO NOTHING;

      INSERT INTO ob_employee_ytd (
        company_id,batch_id,employee_id,basic,paye,gross,taxable_income,net_pay,
        validation_status,validation_messages,created_by,updated_by
      )
      SELECT b.company_id,b.id,l.employee_id,
        sum((l.detail#>>'{ytd,basic}')::numeric),
        sum((l.detail#>>'{ytd,paye}')::numeric),sum(l.amount),
        CASE WHEN count(*)=count(l.detail#>>'{ytd,taxable}')
          THEN sum((l.detail#>>'{ytd,taxable}')::numeric) END,
        sum((l.detail#>>'{ytd,net}')::numeric),'ERROR',
        jsonb_build_array(jsonb_build_object(
          'level','ERROR','code','LEGACY_BREAKDOWN_REQUIRED','field','basic',
          'message','The legacy cutover contains aggregate totals.',
          'hint','Verify covered months, pension fund and the component breakdown against the payroll register.'
        )),
        b.created_by,b.updated_by
      FROM ob_batches b
      JOIN payroll_cutover_lines l ON (l.company_id,l.batch_id,l.currency)=(b.company_id,b.legacy_batch_id,b.currency)
      WHERE l.kind='YTD' AND extract(year FROM l.source_on)=b.payroll_year
        AND l.employee_id IS NOT NULL AND l.detail->'ytd' IS NOT NULL
      GROUP BY b.company_id,b.id,l.employee_id
      ON CONFLICT (company_id,batch_id,employee_id) DO NOTHING;

      INSERT INTO ob_legacy_ytd_sources (
        company_id,legacy_line_id,batch_id,employee_id,coverage_from,source_on,
        gross,basic,taxable,paye,employee_contributions,employer_contributions,deductions,net,
        created_by,updated_by
      )
      SELECT b.company_id,l.id,b.id,l.employee_id,(l.detail->>'coverage_from')::date,l.source_on,
        l.amount,(l.detail#>>'{ytd,basic}')::numeric,(l.detail#>>'{ytd,taxable}')::numeric,
        (l.detail#>>'{ytd,paye}')::numeric,(l.detail#>>'{ytd,employee_contributions}')::numeric,
        (l.detail#>>'{ytd,employer_contributions}')::numeric,(l.detail#>>'{ytd,deductions}')::numeric,
        (l.detail#>>'{ytd,net}')::numeric,b.created_by,b.updated_by
      FROM ob_batches b
      JOIN payroll_cutover_lines l ON (l.company_id,l.batch_id,l.currency)=(b.company_id,b.legacy_batch_id,b.currency)
      JOIN ob_employee_ytd y ON (y.company_id,y.batch_id,y.employee_id)=(b.company_id,b.id,l.employee_id)
      WHERE l.kind='YTD' AND extract(year FROM l.source_on)=b.payroll_year AND l.detail->'ytd' IS NOT NULL
      ON CONFLICT (company_id,legacy_line_id) DO NOTHING;

      INSERT INTO ob_employee_ytd_locks (
        company_id,payroll_year,employee_id,batch_id,ytd_id,created_by,updated_by
      )
      SELECT b.company_id,b.payroll_year,y.employee_id,b.id,y.id,b.created_by,b.updated_by
      FROM ob_batches b JOIN ob_employee_ytd y ON (y.company_id,y.batch_id)=(b.company_id,b.id)
      WHERE b.source='MIGRATED' AND b.status='LOCKED' AND NOT EXISTS (
        SELECT 1 FROM ob_batches other
        JOIN ob_employee_ytd competing ON (competing.company_id,competing.batch_id)=(other.company_id,other.id)
        WHERE other.company_id=b.company_id AND other.payroll_year=b.payroll_year
          AND other.status='LOCKED' AND other.id<>b.id AND competing.employee_id=y.employee_id
      )
      ON CONFLICT DO NOTHING;
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    const [{ used }] = (await queryRunner.query(`
      SELECT EXISTS (SELECT 1 FROM ob_batches WHERE source <> 'MIGRATED')
        OR EXISTS (SELECT 1 FROM ob_company_settings WHERE opening_balance_v2)
        OR EXISTS (SELECT 1 FROM ob_audit_log)
        OR EXISTS (SELECT 1 FROM ob_import_jobs)
        OR EXISTS (SELECT 1 FROM ob_reconciliation) AS used
    `)) as { used: boolean }[];
    if (used)
      throw new Error(
        'Preserve the live opening balance workflow before reverting the backfill.',
      );
    await queryRunner.query(`
      DELETE FROM ob_employee_ytd_locks l USING ob_batches b
        WHERE (l.company_id,l.batch_id)=(b.company_id,b.id) AND b.source='MIGRATED';
      DELETE FROM ob_legacy_ytd_sources l USING ob_batches b
        WHERE (l.company_id,l.batch_id)=(b.company_id,b.id) AND b.source='MIGRATED';
      DELETE FROM ob_employee_ytd l USING ob_batches b
        WHERE (l.company_id,l.batch_id)=(b.company_id,b.id) AND b.source='MIGRATED';
      DELETE FROM ob_batches WHERE source='MIGRATED';
    `);
  }
}
