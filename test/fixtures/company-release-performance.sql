-- Run only on a disposable clone of the migrated Phase 7 fixture.
\set ON_ERROR_STOP on
DO $$
BEGIN
  IF current_database() <> 'hrms_org_phase7_benchmark_e2e' THEN
    RAISE EXCEPTION 'Use the disposable Phase 7 benchmark database';
  END IF;
END $$;

INSERT INTO employees (company_id, employee_no, first_name, last_name, gender, hire_date, employment_status, version)
SELECT c.id, 'BENCH-' || n, 'Synthetic', 'Benchmark', 'female', '2026-09-01', 'active', 1
FROM companies c CROSS JOIN generate_series(1, 3000) AS n
WHERE c.slug IN ('phase7-a', 'phase7-b', 'phase7-c');

INSERT INTO attendance_daily_summaries (
  company_id, employee_id, attendance_date, schedule_source, attendance_status, primary_status
)
SELECT e.company_id, e.id, DATE '2026-10-01' + n, 'REHEARSAL', 'PRESENT', 'PRESENT'
FROM employees e CROSS JOIN generate_series(0, 39) AS n
WHERE e.employee_no LIKE 'BENCH-%';

ANALYZE companies;
ANALYZE employees;
ANALYZE attendance_daily_summaries;

SELECT count(*) AS seeded_attendance_records
FROM attendance_daily_summaries WHERE schedule_source = 'REHEARSAL';

EXPLAIN (ANALYZE, BUFFERS, TIMING OFF)
SELECT c.id FROM companies c JOIN organizations o ON o.id = c.organization_id
WHERE o.slug = 'phase7-pilot' AND c.status = 'active';

-- The attendance branch of the organization workforce report for both employers.
EXPLAIN (ANALYZE, BUFFERS, TIMING OFF)
SELECT s.company_id, count(*) AS recorded,
  count(*) FILTER (WHERE s.primary_status = 'PRESENT') AS present
FROM attendance_daily_summaries s
JOIN companies c ON c.id = s.company_id
JOIN organizations o ON o.id = c.organization_id
JOIN employees e ON (e.company_id, e.id) = (s.company_id, s.employee_id)
WHERE o.slug = 'phase7-pilot' AND c.status = 'active'
  AND s.attendance_date BETWEEN '2026-11-01' AND '2026-11-07'
GROUP BY s.company_id;

-- Company and employee ownership is joined once per employee in the release query.
EXPLAIN (ANALYZE, BUFFERS, TIMING OFF)
WITH attendance_by_employee AS (
  SELECT s.company_id, s.employee_id, count(*)::int AS recorded,
    count(*) FILTER (WHERE s.primary_status = 'PRESENT')::int AS present
  FROM attendance_daily_summaries s
  JOIN companies c ON c.id = s.company_id
  JOIN organizations o ON o.id = c.organization_id
  WHERE o.slug = 'phase7-pilot' AND c.status = 'active'
    AND s.attendance_date BETWEEN '2026-11-01' AND '2026-11-07'
  GROUP BY s.company_id, s.employee_id
)
SELECT s.company_id, SUM(s.recorded)::int AS recorded, SUM(s.present)::int AS present
FROM attendance_by_employee s
JOIN employees e ON (e.company_id, e.id) = (s.company_id, s.employee_id)
GROUP BY s.company_id;
