# Step 7 UAT evidence and sign-off

**Step 7 sign-off pending.** Record the exact release revision and approval references in the protected [organization onboarding record](organization-onboarding-readiness.md). Store sanitized snapshots, provider access details and any personal or financial data in their approved systems.

## Local recovery rehearsal

On 31 December 2026, PostgreSQL 18 restored a synthetic backup containing two employers in one organization and a third company in a separate organization. The comparison matched 9,003 employee records, 360,003 attendance summaries and all 72 company-level table fingerprints. The source and restored databases both had 388 applied migrations with the same migration head. The fixture included contracts, leave requests and balances, payroll runs and payslips in TZS and USD, loan balances and ledger entries, wage holds, cash settlements, and partial exit settlement payments. The restored public file and private file matched their inventories. The private file also matched the checksum stored with its document record.

| Operation | Local elapsed time |
| --- | ---: |
| Create and hash the 5,164,222-byte database backup | 21.23 s |
| Restore PostgreSQL into an empty recovery database | 71.73 s |
| Extract and verify both storage archives | 1.32 s |
| Reconcile the restored database | 39.65 s |

The timings include local workstation load. The file sample contained one public and one private fixture file. Record representative storage, backup transfer, service recovery and write replay timings in the approved environment. Bank batch and installment tables had zero rows in the restore fixture.

Both Linux release-switch rehearsals passed with simulated services. They verified staging, failed health and reload checks, lock handling, retry and manual rollback.

## Local functional checks

All 107 selected checks passed across the initial runs and targeted reruns. These included 68 PostgreSQL integration checks, 24 delivery unit checks and 15 Chromium scenarios.

- All 15 Chromium scenarios passed after rerunning the Central HR scenario with a longer browser navigation timeout. The browser fixtures covered organization administration, access revocation, workforce and payroll reporting, intercompany handoffs on desktop and mobile viewports, and notification configuration.
- The HR checks covered employment contracts, attendance and overtime, leave authorization, Central HR access, and the organization workspace. The Finance checks covered staff finance servicing, bank-file generation and payment reconciliation, wage adjustments, payroll reporting, exit settlements, approval revocation, and routing an employee import to its employer.
- The simulated reader, company operations, notification automation and local SMTP delivery checks passed. The SMS safety assertion was updated to expect the current application brand while still checking that UAT sends a test message to the configured test recipient.

## Representative UAT and approvals

| Owner | Evidence to review | Decision |
| --- | --- | --- |
| HR | Verify the legal-employer roster and payroll employer boundaries. Reconcile employee records, employment contracts, attendance and leave for the approved companies. Accept the Central HR and local HR workflows. | Pending |
| Finance | Reconcile payroll, payslips, loans, holds, deductions, payments and final settlements by employer, period and currency. Confirm the approved bank sandbox accepts the file layout and returns results that reconcile, including partial payments, rejections and retries. Attach the Finance-approved opening-balance plan where historical records are unavailable. | Pending |
| Security | Review actual role, company and branch assignments, stale sessions and grant revocation, and access to reports, bank exports and private attachments. Verify approved provider hosts and test recipients. | Pending |
| Operations | Restore the approved sanitized database and matching public and private archives at representative volume. Confirm measured recovery against the approved recovery time and recovery point objectives. Accept device and notification sandbox evidence and demonstrate application rollback, worker restart and replay ownership. | Pending |

Use a common capture point for the database and files. Capture the [company totals](company-release-reconciliation.sql) and [row fingerprints](company-uat-reconciliation.sql) for the same approved company IDs. Capture the row fingerprints before migrating the restored database so both sides use the same schema. Confirm expected tables have rows in the selected sample. Verify the public and private file inventories separately and match stored document checksums against the restored files. Record test results, discrepancies, their disposition, the approving person and the decision date.

The run needs the approved sanitized snapshot and inventories, an approved company roster, sandbox details for banking, attendance devices and notification delivery, and recovery targets. Follow the [restore and rollback runbook](company-release-readiness.md#backup-and-reconciliation).
