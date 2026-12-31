-- Synthetic data for the disposable, pre-multi-company rehearsal database.
BEGIN;
DO $$
BEGIN
  IF current_database() <> 'hrms_org_phase7_source_e2e' THEN
    RAISE EXCEPTION 'Use the disposable Phase 7 source database for this fixture';
  END IF;
END $$;

INSERT INTO companies (name, slug, status, metadata)
VALUES
  ('Rehearsal Employer A', 'phase7-a', 'active', '{"timezone":"Africa/Dar_es_Salaam"}'),
  ('Rehearsal Employer B', 'phase7-b', 'active', '{"timezone":"America/Los_Angeles"}'),
  ('Rehearsal Outside Employer', 'phase7-c', 'active', '{"timezone":"Pacific/Auckland"}');

INSERT INTO users (user_no, first_name, last_name, phone, email, password)
VALUES ('PHASE7-USER', 'Release', 'Fixture', '+255700000417', 'phase7@example.test', 'fixture-non-login');

INSERT INTO company_users (company_id, user_id, status, is_default)
SELECT c.id, u.id, 'active', c.slug = 'phase7-a'
FROM companies c CROSS JOIN users u
WHERE c.slug IN ('phase7-a', 'phase7-b') AND u.user_no = 'PHASE7-USER';

INSERT INTO employees (company_id, employee_no, first_name, last_name, gender, hire_date, employment_status, version)
SELECT id, 'STAFF-001', 'Synthetic', 'Employee', 'female', '2026-10-01', 'active', 1
FROM companies WHERE slug IN ('phase7-a', 'phase7-b', 'phase7-c');

INSERT INTO attendance_daily_summaries (company_id, employee_id, attendance_date, schedule_source, attendance_status, primary_status)
SELECT e.company_id, e.id, '2026-11-02', 'REHEARSAL', 'PRESENT', 'PRESENT'
FROM employees e JOIN companies c ON c.id = e.company_id
WHERE c.slug IN ('phase7-a', 'phase7-b', 'phase7-c');

INSERT INTO leave_types (company_id, name, code)
SELECT id, 'Synthetic Leave', 'PHASE7' FROM companies WHERE slug IN ('phase7-a', 'phase7-b');

INSERT INTO leave_requests (
  company_id, employee_id, leave_type_id, leave_no, start_date, end_date,
  total_days, reason, created_by_company_user_id, status, version
)
SELECT c.id, e.id, t.id, 'PHASE7-LEAVE', '2026-11-03', '2026-11-03', 1, 'Synthetic',
  cu.id, 'approved', 1
FROM companies c
JOIN employees e ON e.company_id = c.id AND e.employee_no = 'STAFF-001'
JOIN leave_types t ON t.company_id = c.id AND t.code = 'PHASE7'
JOIN company_users cu ON cu.company_id = c.id
WHERE c.slug IN ('phase7-a', 'phase7-b');

INSERT INTO payroll_calendars (
  company_id, code, name, frequency, start_date, end_date, payment_day, cutoff_day, version
)
SELECT id, 'PHASE7', 'Synthetic Calendar',
  CASE WHEN slug = 'phase7-a' THEN 'MONTHLY' ELSE 'WEEKLY' END,
  '2026-11-01', '2026-11-30', 7, 6, 1
FROM companies WHERE slug IN ('phase7-a', 'phase7-b');

INSERT INTO payroll_periods (
  company_id, calendar_id, sequence, code, name, start_date, end_date, cutoff_date, payment_date, status, version
)
SELECT c.id, cal.id, 1, 'PHASE7', 'Synthetic Closed Period', '2026-11-01',
  CASE WHEN c.slug = 'phase7-a' THEN DATE '2026-11-30' ELSE DATE '2026-11-07' END,
  '2026-11-06', '2026-11-07', 'CLOSED', 1
FROM companies c JOIN payroll_calendars cal ON cal.company_id = c.id AND cal.code = 'PHASE7';

INSERT INTO payroll_runs (company_id, period_id, status, results, fingerprint, prepared_by, locked_by)
SELECT c.id, p.id, 'LOCKED', jsonb_build_array(jsonb_build_object(
  'employeeId', e.id, 'currency', CASE WHEN c.slug = 'phase7-a' THEN 'TZS' ELSE 'USD' END,
  'grossSalary', CASE WHEN c.slug = 'phase7-a' THEN '500000.00' ELSE '700.00' END,
  'netSalary', CASE WHEN c.slug = 'phase7-a' THEN '405000.00' ELSE '567.00' END
)), repeat('a', 64), cu.id, cu.id
FROM companies c
JOIN payroll_periods p ON p.company_id = c.id AND p.code = 'PHASE7'
JOIN employees e ON e.company_id = c.id AND e.employee_no = 'STAFF-001'
JOIN company_users cu ON cu.company_id = c.id;

INSERT INTO published_payslips (
  company_id, employee_id, payroll_run_id, reference, period, currency, basic_salary, gross_salary,
  net_salary, total_deductions, employer_contributions, lines, approval_reference, payment_status, payment_date
)
SELECT r.company_id, e.id, r.id, c.slug || '-PAYSLIP', '2026-11',
  r.results->0->>'currency', (r.results->0->>'grossSalary')::numeric, (r.results->0->>'grossSalary')::numeric,
  (r.results->0->>'netSalary')::numeric,
  (r.results->0->>'grossSalary')::numeric - (r.results->0->>'netSalary')::numeric,
  CASE WHEN c.slug = 'phase7-a' THEN 52500.00 ELSE 73.50 END,
  '[]', 'PHASE7-FIXTURE', 'PAID', '2026-11-07'
FROM payroll_runs r JOIN companies c ON c.id = r.company_id
JOIN employees e ON e.company_id = c.id AND e.employee_no = 'STAFF-001'
WHERE c.slug IN ('phase7-a', 'phase7-b');

INSERT INTO payroll_settlement_entries (
  company_id, run_id, target, currency, amount, kind, settlement_date, reference, recorded_by
)
SELECT s.company_id, s.payroll_run_id, 'salary:' || s.employee_id, s.currency,
  s.net_salary, 'SETTLEMENT', '2026-11-07', 'PHASE7-RECEIPT', cu.id
FROM published_payslips s JOIN company_users cu ON cu.company_id = s.company_id
WHERE s.approval_reference = 'PHASE7-FIXTURE';

INSERT INTO documents (
  company_id, entity_type, entity_id, module, title, file_name, original_file_name, mime_type,
  file_path, metadata
)
SELECT c.id, 'EMPLOYEE', e.id, 'EMPLOYEE', 'Synthetic private record',
  'employee-record.txt', 'employee-record.txt', 'text/plain', 'documents/employee-record.txt',
  jsonb_build_object('sha256', :'document_sha')
FROM companies c JOIN employees e ON e.company_id = c.id WHERE c.slug = 'phase7-a';

INSERT INTO report_templates (company_id, report_definition_id, name)
SELECT c.id, definition.id, 'Phase 7 synthetic report'
FROM companies c
CROSS JOIN (SELECT id FROM report_definitions ORDER BY id LIMIT 1) definition
WHERE c.slug = 'phase7-b';

INSERT INTO report_executions (company_id, template_id, report_definition_id, source, status, idempotency_key)
SELECT t.company_id, t.id, t.report_definition_id, 'SCHEDULER', 'QUEUED', 'phase7-report-fixture'
FROM report_templates t WHERE t.name = 'Phase 7 synthetic report';

INSERT INTO security_events (event_type, outcome, company_id, occurred_at)
SELECT 'ACCESS_DENIED', 'DENIED', id, now() FROM companies WHERE slug = 'phase7-a';

COMMIT;
