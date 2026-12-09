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

## Deployment and recovery

Deploy the backend migration before the frontend that calls the new reconciliation endpoints. Keep the pre-release backup and verify the database and application release identifiers in deployment logs. The migration blocks a downgrade once report snapshots or settlement data are present. After payroll activity begins, use a forward fix or reconcile and preserve the newly recorded data before restoring a backup.
