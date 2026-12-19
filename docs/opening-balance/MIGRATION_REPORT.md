# Payroll opening-balance migration report

## Verification and rollout status

The original migration retained the source cutover tables with their original IDs, constraints, and operational links. The follow-up moves the backing tables to `payroll_opening_obligation_*` in place, with those links intact. The original SQL views remain available for application rollback. Legacy aggregate YTD amounts and original coverage dates are copied to the migration evidence table. Ambiguous component splits continue to require source registers.

Finance can view historical batches and remittances under **Opening obligations**. One posted history-only batch and one posted obligations batch may coexist for a company. The older schema supported only one posted record, so schema rollback stops if both records exist. The evidence download includes historical and current audit events. Existing Cutover bookmarks redirect to the obligations page.

An isolated PostgreSQL rehearsal used a posted gross opening of TZS 9,000,000.00 with net TZS 4,752,000.00 and a subsequent locked run. The gross and net matched at exact cents. Replaying backfill produced one active opening record. Reversing the schema and backfill in the rehearsal preserved the original source record.

The seeded end-to-end API rehearsal also verified a TZS 1,200,000.00 opening, a TZS 3,000.00 deduction on the next payroll date, eight opening leave days, and an exact reversal. After adding a fictional locked run, the opening and run reconciled at exact cents. Reversal removed the opening contribution and retained the processed run in YTD. The legacy payroll cutover regression and both browser smoke tests passed.

The comparison command flagged the fictional locked run after reversal because it has no released statement. It reported the same difference at the employee and company levels: TZS 1,000,000.35 gross and taxable pay, TZS 100,000.25 deductions, and TZS 900,000.10 net. This is the expected difference between the two reporting sources.

No representative current production/UAT snapshot was available for reconciliation. Production counts, balances and unexplained differences remain unverified. The feature flag defaults to disabled.

## Comparison command

Use an approved restored database and the backend's normal database configuration. This comparison opens a repeatable-read, read-only transaction. It compares old posted amounts with the backfilled amounts by employee, company and currency. It also compares the former published-statement YTD to the shared processed-run YTD and reports those differences separately.

```text
node -r ts-node/register/transpile-only -r tsconfig-paths/register src/scripts/reconcile-payroll-opening-balances.ts <company-id> <payroll-year> [as-of YYYY-MM-DD]
```

An exit code of 2 means the source count, a mapped amount, or a YTD result differs. Review incomplete legacy YTD rows alongside the arithmetic comparison. Common examples are combined pension and other statutory deductions, missing taxable income, unknown months covered, and multiple currencies or coverage slices for the same employee.

The former payslip YTD calculation used released statements. With the company flag enabled, the shared payroll YTD source includes processed locked runs. As-issued statutory exports retain their source and verification rules. Record any difference caused by the changed source policy in the company sign-off.

## Release checks

- Compare employee and company totals at exact cents on the same restored snapshot. Include a leaver, a mid-year hire, an imported statement, and an employee affected by a correction.
- Tie the first live payroll, verified legacy files, and loan and leave ledger effects to the source records. Check that there is one effective opening per employee and year.
- Confirm the first live payroll is blocked before lock or waiver. Confirm no opening row produced a payment, payslip or bank file.
- Confirm the finance reviewer approved every difference. Record the company, tax year, comparison date, sign-off and remaining evidence gaps before enabling the flag.

## Changed YTD call sites

- `PublishedPayslipService.yearToDate` supplies the employee statement drawer and PDF.
- `MyFinanceOverviewService.history` supplies Salary History, My Finance Overview and Android payroll.
- `PayeCertificatesService.evidence` includes eligible opening evidence for annual and termination certificates.
- `AnalyticsStatutoryReportService.run` exposes opening reconciliation for PAYE, pension, SDL, WCF and HESLB. The filing screen offers January–June and July–December ranges, and identifies amounts that cannot be allocated to the selected dates.
