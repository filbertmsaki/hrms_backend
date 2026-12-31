-- Use the same schema revision on both databases and compare ordered output.
-- psql -X -qAt -v ON_ERROR_STOP=1 -v company_ids=1,2 -f docs/company-uat-reconciliation.sql
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = public;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL DateStyle = 'ISO, YMD';
SET LOCAL IntervalStyle = 'postgres';
SET LOCAL bytea_output = 'hex';
SET LOCAL extra_float_digits = 3;

SELECT jsonb_build_object(
  'company_id', c.id,
  'relation', 'companies',
  'count', 1,
  'sha256', encode(sha256(convert_to(jsonb_build_array(to_jsonb(c), to_jsonb(o))::text, 'UTF8')), 'hex')
)
FROM companies c
LEFT JOIN organizations o ON o.id = c.organization_id
WHERE c.id = ANY(string_to_array(:'company_ids', ',')::int[])
ORDER BY c.id;

-- The fixed list includes company-owned tables with an id column. The left join
-- records empty tables too, so zero coverage remains visible in the evidence.
SELECT format($query$
  SELECT jsonb_build_object(
    'company_id', c.id,
    'relation', %L,
    'count', count(records.id),
    'sha256', encode(sha256(convert_to(COALESCE(string_agg(
      CASE WHEN records.id IS NOT NULL
        THEN encode(sha256(convert_to(to_jsonb(records)::text, 'UTF8')), 'hex')
      END,
      '' ORDER BY records.id
    ), ''), 'UTF8')), 'hex')
  )
  FROM companies c
  LEFT JOIN %I records ON records.company_id = c.id
  WHERE c.id = ANY(string_to_array(%L, ',')::int[])
  GROUP BY c.id
  ORDER BY c.id;
$query$, relation, relation, :'company_ids')
FROM unnest(ARRAY[
  'attendance_daily_summaries',
  'company_users',
  'documents',
  'employee_finance_accounts',
  'employee_finance_applications',
  'employee_finance_installments',
  'employee_finance_ledger_entries',
  'employee_finance_products',
  'employees',
  'employment_contracts',
  'leave_balances',
  'leave_requests',
  'offboarding_requests',
  'payroll_exit_settlement_payments',
  'payroll_exit_settlement_policies',
  'payroll_exit_settlements',
  'payroll_payment_batch_lines',
  'payroll_payment_batches',
  'payroll_periods',
  'payroll_runs',
  'payroll_settlement_entries',
  'payroll_wage_adjustments',
  'published_payslips'
]) AS tables(relation)
ORDER BY relation COLLATE "C"
\gexec
COMMIT;
