-- Run with psql -qAt -v ON_ERROR_STOP=1 -v company_ids=1,2.
-- Compare the ordered output at the same write fence for each rehearsal.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = public;
SELECT jsonb_build_object(
  'company_id', c.id,
  'members', (
    SELECT jsonb_build_object('count', count(*), 'fingerprint',
      md5(COALESCE(string_agg(jsonb_build_array(u.id, u.user_id, u.status, u.is_default)::text, ',' ORDER BY u.id), '')))
    FROM company_users u WHERE u.company_id = c.id
  ),
  'employees', (
    SELECT jsonb_build_object('count', count(*), 'fingerprint',
      md5(COALESCE(string_agg(jsonb_build_array(e.id, e.employee_no, e.hire_date, e.exit_date, e.employment_status)::text, ',' ORDER BY e.id), '')))
    FROM employees e WHERE e.company_id = c.id
  ),
  'attendance', (SELECT count(*) FROM attendance_daily_summaries a WHERE a.company_id = c.id),
  'leave', (SELECT count(*) FROM leave_requests l WHERE l.company_id = c.id),
  'contracts', (SELECT count(*) FROM employment_contracts ec WHERE ec.company_id = c.id),
  'documents', (
    SELECT jsonb_build_object('count', count(*), 'fingerprint',
      md5(COALESCE(string_agg(jsonb_build_array(d.id, d.entity_type, d.entity_id, d.file_path, d.metadata->>'sha256')::text, ',' ORDER BY d.id), '')))
    FROM documents d WHERE d.company_id = c.id
  ),
  'payroll_runs', (
    SELECT jsonb_build_object('count', count(*), 'fingerprint',
      md5(COALESCE(string_agg(jsonb_build_array(r.id, r.period_id, r.status, r.fingerprint, md5(r.results::text))::text, ',' ORDER BY r.id), '')))
    FROM payroll_runs r WHERE r.company_id = c.id
  ),
  'payslips', (
    SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.period, p.currency, p.payment_status), '[]'::jsonb)
    FROM (
      SELECT period, currency, payment_status, count(*) AS count, sum(gross_salary) AS gross, sum(net_salary) AS net
      FROM published_payslips WHERE company_id = c.id GROUP BY period, currency, payment_status
    ) p
  ),
  'cash', (
    SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY s.currency, s.kind), '[]'::jsonb)
    FROM (
      SELECT currency, kind, count(*) AS count, sum(amount) AS total
      FROM payroll_settlement_entries WHERE company_id = c.id GROUP BY currency, kind
    ) s
  ),
  'loan_accounts', (SELECT count(*) FROM employee_finance_accounts f WHERE f.company_id = c.id),
  'wage_adjustments', (SELECT count(*) FROM payroll_wage_adjustments w WHERE w.company_id = c.id),
  'exit_settlements', (SELECT count(*) FROM payroll_exit_settlements x WHERE x.company_id = c.id),
  'company_reports', (
    SELECT COALESCE(jsonb_object_agg(status, count ORDER BY status), '{}'::jsonb)
    FROM (
      SELECT status::text, count(*) FROM report_executions
      WHERE company_id = c.id GROUP BY status
    ) reports
  )
)
FROM companies c
WHERE c.id = ANY(string_to_array(:'company_ids', ',')::int[])
ORDER BY c.id;
COMMIT;
