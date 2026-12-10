# Maintenance commands

Run these commands from the backend directory. Built commands require a compiled release; source commands require development dependencies. Check the target environment and command options before running database-changing operations.

The npm script list contains routine development, CI and deployment commands. The following less frequent tools remain available directly:

- **audit:source-usage**: `node scripts/audit-source-usage.cjs --write`
- **start**: `npx nest start`
- **start:debug**: `npx nest start --debug --watch`
- **lint:check:files**: `node scripts/lint-changed-files.mjs`
- **attendance:uat:preflight**: `node scripts/module-6-uat-preflight.cjs`
- **attendance:production:preflight**: `node scripts/module-8-production-preflight.cjs`
- **attendance:device-secrets**: `node -r ./deploy/hrms-backend/register-src-alias.cjs dist/scripts/encrypt-attendance-device-secrets.js`
- **attendance:device-secrets:source**: `npx ts-node -r tsconfig-paths/register src/scripts/encrypt-attendance-device-secrets.ts`
- **payroll:bank-accounts:encrypt**: `node -r ./deploy/hrms-backend/register-src-alias.cjs dist/scripts/encrypt-bank-accounts.js`
- **payroll:bank-accounts:encrypt:source**: `npx ts-node -r tsconfig-paths/register src/scripts/encrypt-bank-accounts.ts`
- **access:employee-pin-secrets**: `node -r ./deploy/hrms-backend/register-src-alias.cjs dist/scripts/encrypt-employee-access-pins.js`
- **access:employee-pin-secrets:source**: `npx ts-node -r tsconfig-paths/register src/scripts/encrypt-employee-access-pins.ts`
- **test:watch**: `npx jest --watch`
- **test:debug**: `node --inspect-brk -r tsconfig-paths/register -r ts-node/register node_modules/.bin/jest --runInBand`
- **migration:normalize-metadata**: `npx ts-node -r tsconfig-paths/register src/database/normalize-migration-metadata.ts`
- **kpi:phase5-dev-migration**: `npx ts-node -r tsconfig-paths/register src/modules/hr/kpi/dev-migrations/run-phase5-local.ts`
- **kpi:uat-preflight:built**: `node dist/database/kpi-uat-preflight.js`
- **kpi:migration-audit:built**: `KPI_PREFLIGHT_LOCAL=true node dist/database/kpi-uat-preflight.js`
- **kpi:uat-metadata:built**: `node dist/database/kpi-uat-metadata-export.js`
- **seed:system**: `npx ts-node -r tsconfig-paths/register src/database/seeds/run-seed.ts system`
- **seed:avatars**: `npx ts-node -r tsconfig-paths/register src/database/seeds/run-seed.ts avatars`
- **db:drop-import-migrate-seed**: `node dist/scripts/drop-import-migrate-seed.js`
- **db:drop-import-migrate-seed:source**: `npx ts-node -r tsconfig-paths/register src/scripts/drop-import-migrate-seed.ts`
- **reconcile:leave-cycle**: `npx ts-node -r tsconfig-paths/register src/scripts/reconcile-leave-cycle.ts`
- **Daily attendance report setup and send** uses `npx ts-node -r tsconfig-paths/register src/scripts/setup-and-send-daily-attendance-report.ts`. Set `REPORT_COMPANY_ID` and `REPORT_OWNER_MEMBERSHIP_ID`. The owner needs company-wide scheduled report run, create, update, SMTP management, and attendance dataset access. The recipient and any configured delivery override addresses need company-wide download access for the attendance dataset.
- **validate:push**: `node scripts/validate-pre-push.mjs`
- **leave:allocation-backfill**: `npx ts-node -r tsconfig-paths/register src/scripts/leave-allocation-backfill.ts`
- **leave:config-readiness**: `npx ts-node -r tsconfig-paths/register src/scripts/leave-config-readiness.ts`

For a fresh database reset, see the warnings and procedure in [the deployment runbook](../deploy/hrms-backend/README.md).
