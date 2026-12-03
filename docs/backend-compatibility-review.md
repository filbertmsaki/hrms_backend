# Backend compatibility review

This review records the source-code findings for the letter, attendance-device,
field-visit, and operational-report interfaces. It does not establish whether
external clients use an API or whether a deployment's integrations work.

## Letters

`LettersModule` registers both `/employment-letters` for employment-letter
templates and generated candidate/employee documents, and `/letters` for the
employee-letter lifecycle, including templates, approvals, issuance, and
verification. They still use separate services, entities, and permissions.
The `/dashboard/employees/letters` page and employee profile letter section use
the newer `/letters` client. Eight employment-letter and two probation-template
web client functions had no callers in the workspace and were removed. The
backend still generates historical download links using the legacy interface.

The legacy service stores PDFs in the shared `documents` table and private
storage; its download links use `/api/employment-letters/documents/:id/download`.
The contract template service also uses the `employment_letter_templates` table
for `CONTRACT` templates, through `/employment-contracts/templates` and the
frontend contract workspace. Removing the old API does not justify dropping this
table. Consolidation needs a data mapping, retained download access, permission
mapping, consumer inventory, and verification of contract templates.

The lifecycle suite passed on local PostgreSQL `hrms_e2e` with its database
guard enabled and a local SMTP sink. It covers draft, approval, issuance,
verification and cancellation. Chromium edited the draft against the test API.
The suite also generated an employee appointment and candidate offer through
the legacy HTTP routes, verified the recruitment document link, downloaded the
archived PDF, and excluded a contract attachment from letter history. The
legacy service now supplies the documented snake_case placeholders. The test
also staged the wording of a legacy appointment as an inactive, non-default
modern template with approval enabled, then downloaded the original again and
compared the PDF bytes. The contract redesign suite passed 20 checks including
clauses and document access.

## Compatibility routes

Both `/attendance/devices` and `/access-control/attendance-devices` now use one
controller and service, including list, CRUD, employee list, sync, connection,
status, fingerprints, and assignment matching. The frontend uses the
access-control prefix; the older prefix remains a compatibility alias.

The compatibility paths `/me/field-follow-ups`,
`/me/field-follow-ups/:id/complete`, `/me/field-sync`, and
`/me/field-sync/:syncRequestId` share controller methods and permission labels with their counterparts under
`/me/field-visits`. Frontend field-sync helpers use the canonical paths. External
and deployed clients remain unknown, so both route forms remain available.
An HTTP-level test checks that both field sync-status paths deny access without
the read permission and that both sync-status paths and both follow-up list
paths, sync writes, and completion paths return the same mocked service data for
an authorized user. It does not exercise real devices or external clients.

Android's `src/app/field.tsx` calls `syncMyFieldVisitAction` both for immediate
work and to replay its offline outbox. Its API client posts to
`/api/me/field-visits/sync`. Electron's `desktop/main.cjs` loads the web URL.
The web field screen calls the canonical follow-up helpers. Four redundant web
helper names and one uncalled sync-status helper were removed. The remaining
web sync writer has a contract test. The native app uses its own implementation.

## Operational reports

`AnalyticsOperationalReportService` rejects unknown report codes. The existing
`analytics-core.services.spec.ts` test checks that every catalogue entry treated
as an executable operational report has a corresponding definition. Dashboard,
custom report builder, and saved reports are treated as tools in that test. This
check does not prove that every report query runs against a real database or that
every external caller supplies a valid code.

On 2026-12-01, the existing real-Postgres E2E suite was run against a newly
created, migrated, isolated test database. All 60 operational runners returned
success through the HTTP API and all 70 suite checks passed after fixing a
first-day-of-month fixture expectation. Additional tests cover selected populated
reconciliations, exports, authorization and tenant isolation. Many individual
runner checks assert successful execution and response shape rather than a
complete reconciliation of populated data; the result does not validate all
business totals, filters, dates, or production data.

## API and integration verification

The route prefixes in a module inventory are not an endpoint catalogue. The app
generates OpenAPI from registered controllers when `APP_ENABLE_API_DOCS=true`.
`endpoint-inventory.json` is a snapshot generated from the initialized app on
2026-12-01 with the `/api` prefix: 1,687 documented method/path operations.
It includes OpenAPI security metadata, which does not substitute for examining
global guards, permission decorators, and runtime authorization. OpenAPI can
also omit hidden or otherwise undocumented routes, or collapse duplicate
method/path registrations; this snapshot is not proof of a complete security or
route-collision audit. The app exposes `/openapi.json`, `/api-swagger-documentation`,
and `/api-documentation` when API documentation is enabled.

Database, queue, device, mail, and SMS checks require appropriately configured
test services; registration and unit tests do not verify them.

## Source inventory

The local baseline was backend `7c778e9212a7` and frontend
`edc273ee6242` with uncommitted changes in both working trees.
The December 1 snapshot covers 3,154 JS/TS files. Of these, 2,321 are
reachable from application roots, 259 more from tooling, 552 more from tests,
one is a standalone declaration, and 21 have no path from a scanned entry point.

Run `node scripts/audit-source-usage.cjs --write` from `backend` with the frontend checkout
alongside it. The resulting `docs/source-usage.json` lists each scanned file
once. Application roots include Nest bootstrap, TypeORM entities, Next App and
Pages Router conventions, Expo routes, Electron and the web service worker.
Tooling includes migrations, package commands and paths referenced by CI and
deployment scripts. Tests have their own roots. Type-only references count.
For each file under review, `reviewImporters` lists the scanned files that
import it. Two unlinked components can still depend on one another.
The inventory covers JS and TS within the scope in its first field. It does
not measure route traffic, dynamically constructed file names, arbitrary
external commands, unused individual exports, binary assets or installed builds.

The frontend review removed 51 web and three Android files. The current reports
workspace handles attendance reporting, the contract creation page uses
`ContractCreate`, and the Android leave screen uses its own balance checks.
The component generator references `tailwind.config.js` in `components.json`.
The payroll tabs regression runs through `npm run test:payroll-tabs` and the
Playwright suite. The remaining unlinked web file, `overtime-requests-panel.tsx`,
contains employee submission and manager/HR decision actions. The payroll
operations tab lists approved overtime. Restoring or retiring the request
workflow remains a product decision. The other 20 review entries are backend
files, including standalone scripts and historical KPI migration runners.
The unresolved import of
`.next/standalone/server.js` is a Next build output referenced by the launcher.

## Deployment and retirement

No deployed release identifiers, traffic records, or supported client inventory
were available on 2026-12-01. Keep the old HTTP routes and historical PDFs
available while obtaining that evidence. The two device prefixes and the two
forms of each field alias already share their implementations.

1. Record the backend and frontend release identifiers for each environment,
   supported mobile/desktop versions, and the owners of integrations. Include
   offline devices that may reconnect after a release. Workspace revisions are
   insufficient to identify installed builds.
2. Enable `APP_LOG_COMPATIBILITY_USAGE=true` on the environment being observed.
   The backend emits an activation message per process and one
   `CompatibilityUsage` event per completed request under the selected route
   families. Record the observation dates, replica coverage and log retention.
   Verify a known canonical and a known legacy request reach the log, and
   exclude those probes from consumer totals. Only the fixed interface label,
   method and status are recorded. Group by label, method and status. A 403 or
   404 still indicates an attempted call. Collection starts after body parsing
   and excludes requests that disconnect before a response finishes. Match
   results with client release records to identify consumers.
3. Run `scripts/letter-retirement-inventory.sql` with a read-only account on
   the target or a fresh copy. It counts shared contract and legacy templates,
   historical document references, linked candidate offers and modern template
   defaults. Save the aggregate results with the release record. Verify the
   private file store separately, since a populated path cannot prove that a
   file exists. Before a data change, take a database and private-file backup
   from the same recovery point and rehearse restoring both. A local rehearsal
   restored the test schema and a synthetic historical document into a second
   scratch database, reproduced the inventory results and matched the PDF SHA-256.
4. For any templates selected for transfer, record tenant, source ID/version
   and target ID/version. Use the template management workflow to stage an
   inactive, non-default template. Compare the sample rendering, signatory,
   confidential fields and required approvals before activation. Keep existing
   grants during that review. Legacy `employees:update` alone does not confer
   modern issuance or approval authority.
5. Retire an alias only after all supported clients and integration owners
   account for it and traffic observations cover their reporting and offline
   cycles. Retire downloads separately from generation. Preserve old document
   IDs, candidate offer links and private files for as long as they are needed.
   Re-enable the alias or redeploy the compatible backend release if requests
   recur. A missing or incomplete observation window leaves usage unknown.

| Legacy data | Treatment |
| --- | --- |
| `CONTRACT` templates | Keep under employment contracts with their contract type and clause sections. |
| `APPOINTMENT` | The modern type is also `APPOINTMENT`. Review the title as subject and display name. Legacy titles can exceed the modern name limit of 160 characters. Preserve stored wording and signatory. |
| Candidate `OFFER` | Review `hire_date` as `offer_start_date` and `salary` as `offer_salary`. The modern candidate has no employee number. Verify date and money formatting and offer-specific required fields. |
| `JOINING_FORM` and `OTHER` | The modern catalogue has no exact type. A tenant may choose a named `CUSTOM` template after checking the workflow and required fields. |
| Generated PDFs | Keep their original bytes, tenant, document ID and download permission. Historical records do not establish approval events, verification tokens or modern letter status. |
