import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CompletePayrollReporting1799000160000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`
      CREATE VIEW analytics.payroll_report_sources AS
      SELECT r.company_id,'RUN'::text AS source_kind,r.id AS source_id,p.id AS period_id,
        p.start_date AS period_start,p.end_date AS period_end,p.payment_date AS scheduled_payment_date,
        REPLACE(REPLACE(REPLACE(COALESCE(r.report_context#>>'{settings,referenceFormat}','RUN-{run}'),
          '{run}',r.id::text),'{company}',r.company_id::text),'{period}',p.code) AS reference,
        (item->>'employeeId')::int AS employee_id,item->>'currency' AS currency,item AS snapshot,
        r.report_context -> 'legacyIdentities' -> (item->>'employeeId') AS legacy_identity,
        COALESCE((item->>'netSalary')::numeric,0) AS original_cash_due,0::numeric AS principal_received
      FROM payroll_runs r JOIN payroll_periods p ON (p.company_id,p.id)=(r.company_id,r.period_id)
      CROSS JOIN LATERAL jsonb_array_elements(r.results) AS a(item)
      WHERE r.status='LOCKED'
      UNION ALL
      SELECT s.company_id,'EXIT',s.id,s.period_id,s.exit_date,s.exit_date,s.due_date,s.reference,
        s.employee_id,s.currency,s.calculation,NULL::jsonb,s.net_amount,
        COALESCE((s.inputs#>>'{decision,prior_payroll,transferred}')::numeric,0)
      FROM payroll_exit_settlements s WHERE s.route<>'REGULAR' AND s.approved_at IS NOT NULL
        AND s.status IN ('APPROVED','IN_PAYMENT','PAID');

      CREATE VIEW analytics.payroll_register AS
      SELECT s.company_id,s.source_kind,s.source_id,s.period_id,s.period_start,s.period_end,s.scheduled_payment_date,
        s.reference,s.employee_id,s.currency,
        COALESCE(s.snapshot#>>'{report,identity,number}',s.legacy_identity->>'number') AS employee_number,
        COALESCE(s.snapshot#>>'{report,identity,name}',s.legacy_identity->>'name') AS employee_name,
        COALESCE((s.snapshot->>'basicSalary')::numeric,0) AS basic_pay,
        COALESCE((s.snapshot->>'grossSalary')::numeric,0) AS gross_pay,
        (s.snapshot#>>'{report,taxableIncome}')::numeric AS taxable_pay,
        COALESCE((s.snapshot->>'totalDeductions')::numeric,0) AS deductions,
        COALESCE((s.snapshot->>'employerContributions')::numeric,0) AS employer_contributions,
        COALESCE((s.snapshot->>'grossSalary')::numeric,0)+COALESCE((s.snapshot->>'employerContributions')::numeric,0) AS employer_cost,
        s.original_cash_due-s.principal_received AS net_pay,
        s.principal_received,COALESCE(transfer.amount,0) AS principal_transferred,
        s.original_cash_due-COALESCE(transfer.amount,0) AS cash_due,
        COALESCE(cash.amount,0) AS confirmed_cash,cash.last_paid_on,
        s.original_cash_due-COALESCE(transfer.amount,0)-COALESCE(cash.amount,0) AS cash_difference,
        COALESCE((s.snapshot#>>'{wageAdjustment,hold,amount}')::numeric,0) AS wages_held,
        COALESCE(cash.released,0) AS held_wages_paid,
        COALESCE(line_totals.arrears,0) AS arrears,COALESCE(recovery.amount,0) AS recoveries,
        COALESCE(statutory.paye,0) AS paye,COALESCE(statutory.employee_contributions,0) AS employee_contributions,
        COALESCE(correction.employee_delta,0) AS statutory_employee_adjustment,
        COALESCE(correction.employer_delta,0) AS statutory_employer_adjustment,
        journal.id AS journal_id,journal.posting_on AS gl_posting_date,
        s.snapshot->'accountingDimensions' AS organization,
        s.snapshot->'organizationalAllocations' AS allocations
      FROM analytics.payroll_report_sources s
      LEFT JOIN LATERAL (
        SELECT SUM(related.principal_received) AS amount FROM analytics.payroll_report_sources related
        JOIN payroll_exit_settlements e ON (e.company_id,e.id)=(related.company_id,related.source_id)
        WHERE s.source_kind='RUN' AND related.source_kind='EXIT' AND related.employee_id=s.employee_id
          AND related.company_id=s.company_id AND related.currency=s.currency
          AND (e.inputs#>>'{decision,prior_payroll,run_id}')::int=s.source_id
      ) transfer ON true
      LEFT JOIN LATERAL (
        SELECT SUM(a.amount) AS amount,MAX(a.paid_on) AS last_paid_on,
          SUM(a.amount) FILTER (WHERE a.from_release) AS released
        FROM (
          SELECT p.amount,p.settlement_date AS paid_on,p.from_release FROM payroll_verified_wage_payments p
          WHERE s.source_kind='RUN' AND (p.company_id,p.run_id,p.currency)=(s.company_id,s.source_id,s.currency)
            AND p.target='salary:'||s.employee_id
          UNION ALL
          SELECT p.amount,p.paid_on,false FROM payroll_exit_settlement_payments p
          WHERE s.source_kind='EXIT' AND (p.company_id,p.settlement_id)=(s.company_id,s.source_id) AND p.kind='PAYMENT'
            AND NOT EXISTS(SELECT 1 FROM payroll_exit_settlement_payments r
              WHERE (r.company_id,r.settlement_id,r.reverses_id)=(p.company_id,p.settlement_id,p.id))
        ) a
      ) cash ON true
      LEFT JOIN LATERAL (
        SELECT COALESCE(
          (SELECT SUM((a->>'amount')::numeric) FROM jsonb_array_elements(s.snapshot->'arrears') AS allocation(a)),
          (SELECT SUM((l->>'amount')::numeric) FROM jsonb_array_elements(s.snapshot->'lines') AS line(l)
            WHERE l->>'category'='ARREARS')
        ) AS arrears
      ) line_totals ON true
      LEFT JOIN LATERAL (
        SELECT COALESCE((SELECT SUM((r->>'amount')::numeric) FROM jsonb_array_elements(s.snapshot->'recoveries') AS x(r)),0)
          +COALESCE((SELECT SUM((d->>'amount')::numeric) FROM jsonb_array_elements(s.snapshot->'employeeDeductions') AS x(d)
            WHERE d->>'componentCode'='OVERPAYMENT'),0) AS amount
      ) recovery ON true
      LEFT JOIN LATERAL (
        SELECT SUM((l->>'employee_amount')::numeric) FILTER (WHERE l->>'scheme_type'='INCOME_TAX') AS paye,
          SUM((l->>'employee_amount')::numeric) FILTER (WHERE l->>'scheme_type'<>'INCOME_TAX'
            AND (l->>'generates_liability')::boolean IS DISTINCT FROM false) AS employee_contributions
        FROM jsonb_array_elements(s.snapshot#>'{report,statutory}') AS line(l)
      ) statutory ON true
      LEFT JOIN LATERAL (
        SELECT SUM(corrected_employee-prior_employee) AS employee_delta,SUM(corrected_employer-prior_employer) AS employer_delta
        FROM payroll_statutory_corrections c WHERE c.company_id=s.company_id AND c.employee_id=s.employee_id
          AND c.currency=s.currency AND c.status='RECONCILED'
          AND ((s.source_kind='RUN' AND c.source_run_id=s.source_id) OR (s.source_kind='EXIT' AND c.source_settlement_id=s.source_id))
      ) correction ON true
      LEFT JOIN payroll_ledger_journals journal ON (journal.company_id,journal.source_kind,journal.source_key,journal.currency)=
        (s.company_id,s.source_kind,s.source_id::text,s.currency);

      CREATE VIEW analytics.payroll_report_allocations AS
      SELECT p.company_id,p.source_kind,p.source_id,p.employee_id,p.currency,p.period_start,
        (segment.item->>'from')::date AS allocated_from,(segment.item->>'to')::date AS allocated_to,
        segment.item->>'branch' AS branch,segment.item->>'department' AS department,
        segment.item->>'costCentre' AS cost_centre,
        (segment.item->>'branchId')::int AS branch_id,(segment.item->>'departmentId')::int AS department_id,
        COALESCE((segment.item->>'gross')::numeric,p.gross_pay) AS gross_pay,
        COALESCE((segment.item->>'employerContributions')::numeric,p.employer_contributions) AS employer_contributions,
        CASE WHEN NULLIF(segment.item,'null'::jsonb) IS NULL THEN 'UNAVAILABLE' ELSE 'SNAPSHOT' END AS organization_evidence
      FROM analytics.payroll_register p CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_array_length(COALESCE(p.allocations,'[]'))>0 THEN p.allocations
          ELSE jsonb_build_array(p.organization) END
      ) AS segment(item);

      CREATE TABLE analytics.payroll_filing_files (
        id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
        company_id integer NOT NULL REFERENCES companies(id),
        report_id bigint NOT NULL REFERENCES analytics.statutory_report_runs(id),
        filing_period varchar(10) NOT NULL, scheme_code varchar(80) NOT NULL,
        layout varchar(20) NOT NULL, filename varchar(255) NOT NULL,
        file_hash varchar(64) NOT NULL, file_bytes bytea NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE(company_id,report_id,filing_period,scheme_code,layout)
      );
      ALTER TABLE analytics.statutory_filing_receipts
        ADD COLUMN filing_file_id bigint REFERENCES analytics.payroll_filing_files(id),
        ADD COLUMN outcome varchar(12) NOT NULL DEFAULT 'SUBMITTED'
          CHECK(outcome IN ('SUBMITTED','ACCEPTED','REJECTED')),
        ADD COLUMN outcome_evidence varchar(300);
    `);
  }

  async down(runner: QueryRunner) {
    const [record] = await runner.manager.query<{ used: boolean }[]>(
      'SELECT EXISTS(SELECT 1 FROM analytics.payroll_filing_files) AS used',
    );
    if (record.used)
      throw new Error(
        'Preserve versioned payroll filing files before rollback.',
      );
    await runner.query(`
      ALTER TABLE analytics.statutory_filing_receipts DROP COLUMN filing_file_id,
        DROP COLUMN outcome, DROP COLUMN outcome_evidence;
      DROP TABLE analytics.payroll_filing_files;
      DROP VIEW analytics.payroll_report_allocations,analytics.payroll_register,analytics.payroll_report_sources;
    `);
  }
}
