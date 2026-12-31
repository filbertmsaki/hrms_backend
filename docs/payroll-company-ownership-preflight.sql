-- Run with psql on an approved snapshot of the current payroll schema.
-- Each count must be zero before migration 1799000430000.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL search_path = public;
\ir payroll-company-ownership-check.sql
COMMIT;
