-- Used by the release preflight inside a read-only transaction.
SELECT 'compensation → employee' AS relationship, count(*) AS mismatches
FROM employee_compensation_versions c
WHERE NOT EXISTS (
  SELECT 1 FROM employees e WHERE (e.company_id, e.id) = (c.company_id, c.employee_id)
)
UNION ALL
SELECT 'period → calendar', count(*)
FROM payroll_periods p
WHERE NOT EXISTS (
  SELECT 1 FROM payroll_calendars c WHERE (c.company_id, c.id) = (p.company_id, p.calendar_id)
)
UNION ALL
SELECT 'enrollment → employee', count(*)
FROM employee_payroll_enrollments n
WHERE NOT EXISTS (
  SELECT 1 FROM employees e WHERE (e.company_id, e.id) = (n.company_id, n.employee_id)
)
UNION ALL
SELECT 'enrollment → calendar', count(*)
FROM employee_payroll_enrollments n
WHERE NOT EXISTS (
  SELECT 1 FROM payroll_calendars c WHERE (c.company_id, c.id) = (n.company_id, n.calendar_id)
)
UNION ALL
SELECT 'enrollment → employee bank account', count(*)
FROM employee_payroll_enrollments n
WHERE n.bank_account_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM employee_bank_accounts b WHERE (b.employee_id, b.id) = (n.employee_id, n.bank_account_id)
)
UNION ALL
SELECT 'enrollment → employee compensation', count(*)
FROM employee_payroll_enrollments n
WHERE n.compensation_version_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM employee_compensation_versions c
  WHERE (c.company_id, c.employee_id, c.id) = (n.company_id, n.employee_id, n.compensation_version_id)
)
UNION ALL
SELECT 'run → period', count(*)
FROM payroll_runs r
WHERE NOT EXISTS (
  SELECT 1 FROM payroll_periods p WHERE (p.company_id, p.id) = (r.company_id, r.period_id)
)
UNION ALL
SELECT 'input → employee', count(*)
FROM employee_payroll_period_inputs i
WHERE NOT EXISTS (
  SELECT 1 FROM employees e WHERE (e.company_id, e.id) = (i.company_id, i.employee_id)
)
UNION ALL
SELECT 'input → period', count(*)
FROM employee_payroll_period_inputs i
WHERE NOT EXISTS (
  SELECT 1 FROM payroll_periods p WHERE (p.company_id, p.id) = (i.company_id, i.period_id)
)
UNION ALL
SELECT 'input → source period', count(*)
FROM employee_payroll_period_inputs i
WHERE i.source_period_id IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM payroll_periods p WHERE (p.company_id, p.id) = (i.company_id, i.source_period_id)
)
UNION ALL
SELECT 'published payslip → employee', count(*)
FROM published_payslips s
WHERE NOT EXISTS (
  SELECT 1 FROM employees e WHERE (e.company_id, e.id) = (s.company_id, s.employee_id)
);
