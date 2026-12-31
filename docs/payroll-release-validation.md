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

## Phase 5 payroll and financial readiness

Migration `1799000430000` validates employer ownership on payroll calendars, periods, runs, enrollment source records, period inputs and published payslips. Compensation and bank details on an enrollment must also belong to its employee. The migration keeps nullable links and validates existing rows in the migration transaction. Run the read-only ownership check on an approved pre-migration snapshot first. All eleven counts must be zero. Record counts by relationship and have Finance and the data owner resolve exceptions before applying the migration. [Ownership preflight](payroll-company-ownership-preflight.sql) · [Migration](../src/database/migrations/1799000430000-EnforcePayrollCompanyOwnership.ts)

### PostgreSQL replay

The same-organization fixture uses the same employee number, bank-file reference and bank receipt reference for both employers. Each has a separate calendar, fiscal year, pay currency, staff roles and funding account. The test submits, approves and activates each enrollment, opens and calculates both periods, and verifies that only one concurrent calculation succeeds for the same period. Each employer independently approves and locks payroll, releases a synthetic bank file, imports the simulated result, posts accrual and cash journals, marks the payslip paid, closes the period and exports its workbook. It checks rejection of cross-company requests and foreign database references, and verifies that payment retries create one settlement.

| Synthetic employer | Fiscal year starts | Gross pay | Employee deductions | Confirmed net pay | Employer contributions |
| --- | --- | ---: | ---: | ---: | ---: |
| TZS monthly | January | 500,000.00 | 95,000.00 | 405,000.00 | 52,500.00 |
| USD weekly | July | 700.00 | 133.00 | 567.00 | 73.50 |

The accrual journal debits and credits were TZS 647,500.00 and USD 906.50. The cash journal debits and credits matched confirmed net pay for each employer. The PostgreSQL checks passed 56 tests across 15 suites. The existing suites separately exercised opening balances and obligations, hold placement and release, staff loans and recoveries, final settlements, and currency-separated reporting. The 47-test baseline also passed before the ownership migration. [Two-employer replay](../test/payroll-company-readiness-postgres.e2e-spec.ts) · [Opening obligations](../test/payroll-opening-obligation-postgres.e2e-spec.ts) · [Wage adjustments](../test/payroll-wage-adjustments-postgres.e2e-spec.ts) · [Staff finance](../test/employee-finance-servicing.e2e-spec.ts) · [Payroll reporting](../test/payroll-reporting-postgres.e2e-spec.ts)

### Archive reconciliation

On 30 December 2026, the local review counted payroll and staff finance rows across 15 pre-rebuild PostgreSQL dumps, then selectively restored the most recent UAT and local dumps in isolation. Both restored archives had zero rows in the nine tables in the comparison. Statutory remittances and closure archives were absent from the restored schemas.

| Restored archive | Employers | Last recorded migration |
| --- | ---: | ---: |
| `hrms_uat_db-20261123-080332.dump` | 2 | `1797900100000` |
| `hrms_db-20261125-163849.dump` | 1 | `1797900220000` |

The comparison covered payroll periods, runs, employee results, payslips, bank and journal batches, final settlements, and staff finance accounts and installments. The available dumps establish the state of those backups. Historical amounts and live output parity require a representative, approved live snapshot or another verified archive. Preserve approved payroll files, settlement and bank references, and ledger evidence alongside the database for that comparison.

### Employer acceptance evidence

For each pilot employer, compare the most recent closed period and the first scheduled period on a sanitized snapshot before enabling processing. Capture the source release and migration ledger, employer and currency, calendar and fiscal year, opening items, payslip counts and totals, confirmed bank receipts and outstanding amounts, and balanced payroll accrual and cash journals. Include held wages, loan and advance recoveries, statutory balances, leaver payments, and late adjustments where applicable. Reconcile by employer, period and currency with stable references. Finance approval is pending for live parity, employer policy differences and consolidated reporting definitions. Keep combined reports partitioned by currency until Finance has approved any conversion and rollup policy.

## Deployment and recovery

Deploy the backend migration before the frontend that calls the new reconciliation endpoints. Keep the pre-release backup and verify the database and application release identifiers in deployment logs. The migration blocks a downgrade once report snapshots or settlement data are present. After payroll activity begins, use a forward fix or reconcile and preserve the newly recorded data before restoring a backup.
