-- Extend the synthetic Phase 7 source after company-release-rehearsal.sql.
BEGIN;
DO $$
BEGIN
  IF current_database() <> 'hrms_org_phase7_source_e2e' THEN
    RAISE EXCEPTION 'Use the disposable Phase 7 source database for this fixture';
  END IF;
END $$;

INSERT INTO organizations (name, slug, status)
VALUES ('Rehearsal Group', 'phase7-pilot', 'active'),
  ('Rehearsal Outside Group', 'phase7-outside', 'active');

UPDATE companies c
SET organization_id = o.id
FROM organizations o
WHERE (c.slug IN ('phase7-a', 'phase7-b') AND o.slug = 'phase7-pilot')
   OR (c.slug = 'phase7-c' AND o.slug = 'phase7-outside');

CREATE TEMP TABLE uat_employers ON COMMIT DROP AS
SELECT c.id AS company_id, e.id AS employee_id, cu.id AS member_id,
  p.id AS period_id, p.end_date AS exit_date, s.currency
FROM companies c
JOIN employees e ON e.company_id = c.id AND e.employee_no = 'STAFF-001'
JOIN company_users cu ON cu.company_id = c.id
JOIN users u ON u.id = cu.user_id AND u.user_no = 'PHASE7-USER'
JOIN payroll_periods p ON p.company_id = c.id AND p.code = 'PHASE7'
JOIN published_payslips s ON s.company_id = c.id AND s.employee_id = e.id
WHERE c.slug IN ('phase7-a', 'phase7-b');

DO $$
BEGIN
  IF (SELECT count(*) FROM uat_employers) <> 2 THEN
    RAISE EXCEPTION 'Load both synthetic employers before extending the recovery fixture';
  END IF;
END $$;

INSERT INTO employment_contracts (
  company_id, employee_id, version, contract_type, start_date, particulars,
  issued_by_company_user_id, reference_no, title, salary_currency
)
SELECT company_id, employee_id, 1, 'PERMANENT', '2026-10-01', '{}',
  member_id, 'UAT-CONTRACT', 'Synthetic employment contract', currency
FROM uat_employers;

INSERT INTO leave_balances (
  company_id, employee_id, leave_type_id, fiscal_year, allocated_days, used_days
)
SELECT e.company_id, e.employee_id, t.id, 2026, 20, 1
FROM uat_employers e JOIN leave_types t ON t.company_id = e.company_id AND t.code = 'PHASE7';

INSERT INTO employee_finance_products (
  company_id, product_type, code, name, minimum_amount, maximum_term_months,
  maximum_installment_percentage, eligibility_configuration, approval_configuration, effective_from, version
)
SELECT company_id, 'STAFF_LOAN', 'UAT-LOAN', 'Synthetic Staff Loan', 100, 12, 25, '{}', '{}', '2026-11-01', 1
FROM uat_employers;

INSERT INTO employee_finance_applications (
  company_id, employee_id, product_id, application_no, product_type, status, requested_amount,
  requested_term_months, purpose, eligibility_snapshot, eligibility_snapshot_hash, product_snapshot,
  product_snapshot_hash, employee_snapshot, created_by_company_user_id, version
)
SELECT e.company_id, e.employee_id, p.id, 'UAT-APPLICATION', 'STAFF_LOAN', 'DISBURSED', 600,
  6, 'Synthetic loan', '{}', repeat('a', 64), '{}', repeat('b', 64), '{}', e.member_id, 1
FROM uat_employers e
JOIN employee_finance_products p ON p.company_id = e.company_id AND p.code = 'UAT-LOAN';

INSERT INTO employee_finance_accounts (
  company_id, employee_id, application_id, product_id, account_no, product_type, status,
  principal_amount, total_payable, outstanding_principal, outstanding_total, scheduled_monthly_installment,
  term_months, first_repayment_date, maturity_date, product_snapshot, agreement_snapshot, version
)
SELECT a.company_id, a.employee_id, a.id, a.product_id, 'UAT-ACCOUNT', 'STAFF_LOAN', 'ACTIVE',
  600, 600, 600, 600, 100, 6, '2026-12-01', '2027-05-01', '{}', '{}', 1
FROM employee_finance_applications a JOIN uat_employers e ON e.company_id = a.company_id
WHERE a.application_no = 'UAT-APPLICATION';

INSERT INTO employee_finance_ledger_entries (
  company_id, account_id, entry_type, direction, principal_amount, total_amount,
  effective_date, posted_at, source_type, idempotency_key, balance_snapshot, posted_by_company_user_id
)
SELECT a.company_id, a.id, 'PRINCIPAL_DISBURSEMENT', 'DEBIT', 600, 600,
  '2026-11-05', '2026-11-05 09:00:00+00', 'DISBURSEMENT', 'UAT-LEDGER',
  jsonb_build_object('outstandingPrincipal', 600, 'outstandingTotal', 600), e.member_id
FROM employee_finance_accounts a JOIN uat_employers e ON e.company_id = a.company_id
WHERE a.account_no = 'UAT-ACCOUNT';

INSERT INTO payroll_wage_adjustments (
  company_id, employee_id, period_id, entry_mode, value, currency, reference, reason, authority_reference, requested_by
)
SELECT company_id, employee_id, period_id, 'AMOUNT', 25, currency, 'UAT-HOLD',
  'Synthetic wage hold', 'UAT-AUTHORITY', member_id
FROM uat_employers;

INSERT INTO offboarding_requests (
  company_id, employee_id, offboarding_code, title, offboarding_type, reason, last_working_date, version
)
SELECT company_id, employee_id, 'UAT-EXIT-' || company_id, 'Synthetic exit', 'resignation', 'Synthetic exit', exit_date, 1
FROM uat_employers;

INSERT INTO payroll_exit_settlement_policies (company_id, effective_from, authority_reference, rules, prepared_by)
SELECT company_id, '2026-11-01', 'UAT-EXIT-POLICY', '{}', member_id FROM uat_employers;

INSERT INTO payroll_exit_settlements (
  company_id, case_id, employee_id, policy_id, period_id, revision, reference, route, status,
  exit_date, due_date, currency, net_amount, inputs, calculation, fingerprint, prepared_by, approved_at
)
SELECT e.company_id, o.id, e.employee_id, p.id, e.period_id, 1, 'UAT-EXIT-SETTLEMENT', 'INDEPENDENT',
  'IN_PAYMENT', e.exit_date, e.exit_date + 7, e.currency, 125, '{}',
  jsonb_build_object('netSalary', '125.00', 'currency', e.currency), repeat('c', 64), e.member_id, now()
FROM uat_employers e
JOIN offboarding_requests o ON o.company_id = e.company_id AND o.offboarding_code = 'UAT-EXIT-' || e.company_id
JOIN payroll_exit_settlement_policies p ON p.company_id = e.company_id AND p.authority_reference = 'UAT-EXIT-POLICY';

INSERT INTO payroll_exit_settlement_payments (
  company_id, settlement_id, kind, amount, paid_on, reference, evidence, recorded_by
)
SELECT e.company_id, s.id, 'PAYMENT', 50, e.exit_date + 1,
  'UAT-EXIT-RECEIPT', 'Synthetic receipt', e.member_id
FROM uat_employers e
JOIN payroll_exit_settlements s ON s.company_id = e.company_id AND s.reference = 'UAT-EXIT-SETTLEMENT';

COMMIT;
