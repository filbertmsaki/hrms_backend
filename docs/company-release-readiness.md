# Phase 7 company release readiness

Use this runbook for the multi-company backend and frontend release. The deployment workflow stages artifacts and switches the application after its checks. Pilot access requires a separate decision.

## Evidence required before a live deployment

| Gate | Evidence and decision |
| --- | --- |
| Release and target | Operations records the approved backend and frontend revisions, database and applied migration head, protected workflow environment, and health and monitoring owners. Keep both prior application artifacts available. |
| Company ownership | HR and Data approve the legal employer roster and the target-bound organization manifest. Preview the existing [organization backfill](../src/scripts/backfill-company-organizations.ts) against that target before applying it. Match counts and company IDs against the evidence after the write. |
| Payroll preservation | Finance reconciles representative periods, funding and journal balances, published payslips, loans, deductions, holds, final settlements and external receipts by company and currency. The available historical dumps reviewed in Phase 5 contained no payroll rows in the inspected tables. Obtain a representative approved snapshot or an approved recovery plan. [Payroll release evidence](payroll-release-validation.md#phase-5-payroll-and-financial-readiness) |
| Restore and cutover | Operations and Data approve the write fence, application recovery time, permitted data loss, protected storage location, and the order for restarting workers. Rehearse an isolated restore using a sanitized representative snapshot and its matching files. |
| Access and operations | HR and Security approve the company, role and branch matrix and the workforce metrics. Operations confirms queue consumers, company SMTP and recipient permissions, bank and device reconciliation owners, and tested client releases. |

## Backup and reconciliation

1. Stop the approved sources of writes for the recorded cutover window, including queued reports, imports, payroll writes and device event ingestion where applicable. Record the queue state and external references needed to reconcile work after resuming.
2. Collect [reconciliation aggregates](company-release-reconciliation.sql) for the approved company IDs. Run the file with `psql -X -qAt -v ON_ERROR_STOP=1 -v company_ids=1,2 -f docs/company-release-reconciliation.sql`, substituting the actual approved IDs. Also capture the [UAT row fingerprints](company-uat-reconciliation.sql) when comparing the database before backup and after a restore on the same schema revision. Keep the output with the release evidence. Record matching hashes for the file contents independently.
3. Take the database backup and preserve the corresponding `APP_PRIVATE_STORAGE_PATH` and `APP_PUBLIC_STORAGE_PATH` under the same write fence. Carry the document inventory, signed artifacts and bank/ledger evidence into approved protected storage. Record each archive's checksum, size, revision, timestamp and operator. The automatic deploy backup covers PostgreSQL. Arrange separate protected copies of the storage roots and any external artifact stores before cutover.
4. Restore the exact signed-off archive into an isolated, empty database using the existing restore CLI and the explicit `--file` option. Review its `--dry-run`. New backups include a size and SHA-256 manifest. Older archives need separately verified evidence. A custom-format restore into an existing database stops at the first error and can leave changes already applied. Use an empty recovery database for production rehearsals. A confirmed custom restore with `--recreate-db` applies the archive transactionally after the database is recreated. Restore the matching files into an isolated storage root, verify file hashes against the inventory, and compare the database aggregates. Restore time includes lookup and transfer of the protected artifacts.
5. Rerun the aggregates after the migrations and before enabling writes. Review differences at the company, period, currency, record, or artifact level before resuming work.

The backend deploy script sets the default backup location to `shared/backups/database`. A relative `DB_BACKUP_DIR` during deployment resolves under `shared`. Configure an absolute approved location in `shared/.env` when operators need the same path from an interactive shell. Backups inside the retained release tree are rejected. The restore CLI selects files for the target database with `--latest`. Use an explicit file path when restoring a source archive into a differently named recovery database.

## Stage, verify and activate

1. Build and promote reviewed artifacts through the protected backend and frontend environments. Capture the release checksums and the production-approval record. Verify the deployment preflight and the active service health before staging. Use the release workflow, which validates the artifact before it calls the server-side staging script.
2. Deploy the backend first. The read-only company preflight checks migration ordering and payroll ownership before the backup and upgrade. It blocks a pending payroll replacement if its legacy tables hold rows. After migration it verifies the five company migrations and the validated payroll ownership constraints before switching the application.
   The notification broadcast, asset inventory, and asset category migrations share three timestamps with company migrations. Leave their recorded names intact. The company preflight recognizes the three specific pairs and still checks that the company migrations are present in order and that their schema objects are valid.
3. Deploy the frontend and check health, rendered pages and static assets. Confirm the selected revision and previous release marker on both servers. Keep the established company workflow available and verify that the release can run with workforce reporting disabled.
4. Release read-only workforce access for the approved organization and Central HR appointment after reconciling its metrics. Rehearse the new employer configuration in the approved test environment and keep its live company status inactive until HR and Operations accept its memberships, module settings, integrations and worker ownership. Payroll activation has a separate Finance gate. [Workforce pilot controls](organization-workforce-pilot.md)
5. Use [company observability](company-release-observability.sql) with the approved `company_ids` and a comparison `window_minutes`. Check company authorization denials, outstanding and failed report executions, and the latest recorded company job dates. Check organization/report export 403s in the existing HTTP metrics and queue backlog and retry age in the worker monitoring. Compare with the baseline and approved operating thresholds. Investigate absent activity for an enabled job as well as unexpected activity for a disabled company.

## Stop and recover

Pause the affected rollout for an unexplained data or checksum difference, cross-company visibility, duplicate external effect, missing owner, or an unexpected payment or delivery. Preserve the release state, worker records, files and external references so they can be reconciled with their owners.

- **Before the application switch** the prior release remains selected. If migrations committed, validate the previous application against the upgraded schema and use a forward repair if needed.
- **After a failed switch** the deploy script attempts to restore and health-check the previous release under the same server lock. Inspect the application state and confirm service health. The previous-release marker changes only after a healthy switch and restart persistence.
- **For an operator rollback** use the protected rollback workflow. Roll back the frontend before the backend when the frontend calls newly added endpoints. A release rollback changes the application pointer and workers. Treat database restoration as a separate recovery action with an approved replay plan for writes and external effects recorded since the backup.
- **For schema or data recovery** restore the approved database and matching files in isolation first. Reconcile banking, SMTP/SMS and biometric processing before restoring any write paths. The historical payroll replacement is irreversible through migration revert.

## Local rehearsal

Track current UAT findings and approval status in the [Step 7 evidence record](company-uat-evidence.md).

The rehearsal uses [synthetic pre-release records](../test/fixtures/company-release-rehearsal.sql) and dedicated PostgreSQL databases. The [Linux release-switch rehearsal](../test/company-release-switch-rehearsal.sh) uses real files, archives, symlinks and deployment locks with simulated PM2, readiness and dependency commands. Run it with `bash test/company-release-switch-rehearsal.sh` from the backend; pass a frontend repository path to rehearse both release scripts. It exercises staging, migration gate failures, failed candidate health and reload, rollback, lock contention and retry. Its timing measures the script and filesystem operations with simulated services.

On 31 December 2026 the PostgreSQL 18 rehearsal verified two employers and an outside company. The fresh and upgraded schemas each applied all five company migrations and had all 14 validated payroll ownership constraints. Reconciliation matched across backup, restore, error recovery, upgrade and backfill. The organization manifest replay made no new links. The restored private file matched the checksum in its database record. The preflight blocked a populated legacy payroll table and a cross-company payroll link. Restore rejected an archive changed without changing its size.

On the synthetic snapshot, the database backup took 3.9 seconds, an empty-database restore took 9.3 seconds, and the five-migration upgrade took 12.7 seconds. Extraction and checksum verification for the single private fixture file took 0.12 seconds. Rehearsals of both Linux release scripts took about 3.5 seconds with simulated services. Use representative storage and database volume for actual recovery timing.

The [query-plan fixture](../test/fixtures/company-release-performance.sql) seeded 360,000 attendance records. Across three repeated local checks, the two-company attendance query's median fell from 138 ms to 81 ms after aggregating daily records per employee before checking ownership. The query uses the existing attendance and employee indexes. Record query latency and lock duration on the approved representative dataset before a live rollout.

The regression run passed 54 PostgreSQL tests across nine suites and two Chromium scenarios. The organization suite also verified that an inactive employer is excluded from the overview and exports and that an existing member cannot switch into it.

Live release approval remains open pending representative recovery evidence, Finance reconciliation and the approved company and cutover decisions.
