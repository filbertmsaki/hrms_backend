# Payroll opening database baseline

Fresh installations create Payroll Opening tables directly. Company provisioning continues to supply standard payroll settings and roles. Finance selects the first live payroll period and loads an opening batch or records a waiver through the supported workflow.

## Upgrading an existing database

An existing database with the previous payroll schema needs the separate, approved transition artifact. The canonical migration refuses to initialize alongside the predecessor schema. The transition moves approved payroll totals and outstanding obligations into their supported tables, removes obsolete source structures, and checks exact rows for employee amounts, obligations, and remittances. The migration ledger retains the record of every migration that was already applied.

Make a verified backup and restore it into an isolated environment first. Quiesce payroll writes for the approved execution window. Run the transition in rehearsal mode, compare company and employee balances and review any exception with Finance. Commit it only after approval of the backup, reconciliation and release plan. Recover by restoring the matching backup and application release together.

The read-only reconciliation command compares current processed YTD with released-statement and recorded historical totals:

```text
node -r ts-node/register/transpile-only -r tsconfig-paths/register src/scripts/reconcile-payroll-opening-balances.ts <company-id> <payroll-year> [as-of YYYY-MM-DD]
```

An exit code of 2 reports a difference between those reporting sources. A processed but unreleased run is one reason totals can differ. Reconcile each difference to the underlying records before sign-off.

## Release verification

- A fresh local PostgreSQL database ran 368 migrations and completed system and company provisioning. The schema scan found zero retired payroll relations or columns.
- The transition passed in dry-run and commit modes on a restored predecessor database. It retained three existing opening YTD rows, one exact historical aggregate, eight posted obligation lines, and three remittances. The shared YTD calculation returned identical employee and company results across all nine test companies. The normal migration runner succeeded on the converted schema.
- PostgreSQL regression tests covered maker–checker approval, company isolation, duplicate protection, reversal, first-live payroll, loan installments, leave entries, wage releases, arrears, recovery, remittances, payslips, and reporting.
- Before a live release, repeat the backup restore and reconciliation on the target’s data. Verify company and employee totals, the review history, transaction references, and supporting evidence before reopening payroll writes.
