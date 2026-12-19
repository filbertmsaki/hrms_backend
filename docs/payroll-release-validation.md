# Payroll reporting release validation

## Local rehearsal

Use a dedicated PostgreSQL database. The backend test guard requires a name ending in `_e2e` or `_test_db`. Set the database connection to the isolated server before running migrations or tests. Set `NODE_ENV=test`, disable Redis, and use local test settings for email and other integrations.

1. Apply the repository migrations to a clean database and run the system seed with test credentials.
2. For upgrade rehearsal, restore a sanitized backup of the pre-release schema into a separate test database. Record the results and fingerprints of representative locked runs before applying migration `1798930000000`. Verify those results and fingerprints after the upgrade. Confirm that the migration marks backfilled identities as such and finds the correct previous run in the same company and calendar.
3. Run the payroll API suites from the backend. The enrollment suite covers calculation, approval, lock, payslips, Excel export, reconciled payment, and period close. It also checks statement and settlement retries, partial payments, reversals, Finance permissions, and requests from a different company.

```shell
node -r dotenv/config ./node_modules/jest/bin/jest.js --config ./test/jest-e2e.json --runInBand --runTestsByPath test/payroll-enrollment-postgres.e2e-spec.ts test/payroll-setup-postgres.e2e-spec.ts test/my-finance-payroll-postgres.e2e-spec.ts test/tenant-isolation.e2e-spec.ts
```

4. Run the payroll browser suite from the frontend using its production test server, as in the frontend CI workflow.

```shell
npm run build
npm run test:e2e -- e2e/payroll-phases.spec.ts
```

Set `PLAYWRIGHT_SERVER_MODE=production` for the browser command. It uses fixture API responses. The backend suites verify behavior against PostgreSQL.

## UAT acceptance

Use a sanitized payroll period with an independently approved register, scheme schedules, and settlement evidence. Reconcile basic salary, other earnings, deductions, employer contributions, taxable pay, net pay, and headcount by currency. Open the exported workbook in Excel and verify calculation controls, repeated print headers, and date and amount formatting.

In the period drawer, compare one complete payment, one incomplete payment, and the statutory remittance totals with Finance's evidence. Confirm a user from another company cannot access the period, and a reviewer without payment authority cannot record settlement. Record the approved inputs, expected amounts, observed amounts, and outstanding differences in the UAT handoff. Finance approval is required for production rollout.

## Step 8 employer acceptance record

Use one record per company and representative live payroll period. Record the company identifier, jurisdiction, calendar, first live period, currencies, locked run reference, opening batch reference where applicable, and backend and frontend release identifiers. Use stable redacted employee and transfer references across the exports so Finance can trace differences by employee, currency and source.

| Review | Evidence to match | Completion check | Reviewer |
|---|---|---|---|
| Approved payroll and reporting | Independently approved register, locked HRMS register and exported payroll results | Match headcount, basic pay, other earnings, taxable pay, PAYE, deductions, employer contributions and net pay by currency. Reconcile material differences to approved source corrections. | Payroll and Finance |
| Opening balances and internal ledger | Approved source controls, opening evidence export, opening journal and trial balance | Match each opening balance to its source and account. Trace accrual and cash journals to the locked run and verified receipts. Reconcile debits and credits by currency and record the closing position. | Finance |
| Salary payments | Bank-approved layout or interface, approved HRMS batch, submission receipt, bank results and statement reconciliation | Match approved, confirmed and outstanding transfers. Link any rejection, return or retry to the original transfer and reflected ledger entry. | Treasury and Finance |
| PAYE and statutory contributions | Dated approved employer rules, independent calculations, archived HRMS workbooks, authority receipts, remittance proofs and applicable certificate delivery records | Verify employee and employer totals, filing periods, accepted submission references, remittances and PAYE certificate delivery. Record differences as reviewed corrections. | Statutory filing owner and Finance |
| Arrears and recoveries | Approved cases, source periods, opening or prior balances, installments and receipt or correction references | Match the amounts paid or collected and the remaining balances against the approved schedules and confirmed payment evidence. | Payroll and Finance |
| Salary hold and release | Approved authority and limits, hold and release approvals, employee notice, payment receipt and any relevant filing evidence | Match the original hold, released amount and outstanding balance to Treasury and the ledger. Verify any applicable filing treatment. | Payroll and Treasury |
| Termination and retirement | Approved employer policies, calculated final pay, payment and filing receipts, pension outcome and document delivery evidence where applicable | Match the approved settlement and actual payment. Verify receipts, the disposition of pension cases, required documents and the employee or approved payee. | HR and Finance |
| Payslips and notifications | Approved template and release policy, employee statement samples, release record and enabled channel delivery results | Match released statement totals and YTD to the run and opening controls. Verify authorized employee access and review delivery evidence for enabled email or SMS channels. | Payroll and Finance |

For each review, record the source reference, currency, approved amount or count, HRMS amount or count, confirmed cash where relevant, variance, owner, disposition, reviewer and review date. Keep the payment-date and filing-period figures linked to their respective evidence. Where a case is absent from the pilot period, use an approved representative case from the same employer or record why the requirement does not apply. Attach the final sign-off to the period and release identifiers above.

### Rehearsal evidence available for review

The fictional November 2026 PostgreSQL rehearsal provides the following reference checks for the live comparison. The employer acceptance record is awaiting an approved company and period with evidence and reviewer decisions. [Opening obligations rehearsal](../test/payroll-opening-obligation-postgres.e2e-spec.ts)

| Fictional control | Observed result |
|---|---:|
| Opening journal debits and credits | TZS 175.00 each |
| Migrated held wages after confirmed release | TZS 0.00 remaining from TZS 50.00 |
| Migrated arrears after confirmed payment | TZS 0.00 remaining from TZS 25.00 |
| Migrated recovery after the first installment | TZS 5.00 remaining from TZS 10.00 |
| Opening statutory liability after a remittance and its linked return | TZS 100.00 outstanding |
| Calendar gross YTD including imported history, approved opening YTD and the first HRMS payslip | TZS 476,525.00 |

## Payroll reporting workspace

1. Open **Reports & Analytics → Other reports → Payroll reporting**. Select companies and a date range. Each company requires an active membership with company-wide Analytics and payroll access. Export requires both export permissions in each selected company. The consolidated totals stay in their original currencies.
2. Match regular-run detail by payroll period start and independent settlement detail by exit date. The register shows earned net pay, the amount due after wage transfers, confirmed cash, remaining cash difference, and GL posting date. In **Payment and posting evidence**, use the actual receipt, reversal, or statutory correction dates. The cash balance uses the latest verified evidence available when the report runs.
3. Use **Employer cost by organization** to check cost-centre allocations. An employee transfer does not change frozen labels or identifiers. Older results whose saved calculation lacks the organization show unavailable evidence. When a legacy result has only a label, identifier filters can match it while the historical label still uniquely identifies the same company branch or department.
4. In **Build report**, choose **Payroll Results** to group and save comparisons. Gross pay, employer contributions, and employer cost support branch, department, and cost-centre splits. Net pay and cash remain at payroll-source level. Schedule the **Payroll Register** through the existing company reporting scheduler. The scheduler checks its owner and authorized recipients when it runs.
5. Compare verified gross pay, taxable pay, PAYE, employee and employer contributions, arrears, recoveries, held wages, and confirmed cash with the period workbook and the internal ledger. For variance, verify the selected range against the immediately preceding period of equal length. Use the original currency and stable source reference when tracing differences.
6. In **Statutory reports**, generate and download the selected filing workbook or supporting schedule. HRMS retains the exact exported file and its checksum. Record the authority submission reference, then link the acceptance or rejection evidence to the archived workbook. Confirm the portal layout and reconcile the actual receipt during employer acceptance.
7. Use two fictional companies with different financial years and currencies, a monthly and submonthly run, a historic department split, independent exit pay and confirmed partial cash and returns. Verify the consolidated totals, company register, saved report, scheduled export and the scope of the roles that can download them.
8. Record the Finance sign-off against one representative live period and the accepted filing evidence. Record which companies, currencies, schedules and report presets were checked.

Local verification on 17 December 2026 applied reporting migration `1799000160000` in the isolated database, which has 357 applied migrations. Backend and frontend TypeScript checks passed. The payroll and statutory-reporting unit suites passed 235 tests. PostgreSQL scenarios passed for reporting, enrollment and the ledger, including a fictional statutory acceptance and archived workbook download. Chromium passed the two-company selection, report preview, and CSV download with fixture API responses. Jest reported the existing Redis open-handle warning after the PostgreSQL tests.

## Deployment and recovery

Deploy the backend migration before the frontend that calls the new reconciliation endpoints. Keep the pre-release backup and verify the database and application release identifiers in deployment logs. The migration blocks a downgrade once report snapshots or settlement data are present. After payroll activity begins, use a forward fix or reconcile and preserve the newly recorded data before restoring a backup.
