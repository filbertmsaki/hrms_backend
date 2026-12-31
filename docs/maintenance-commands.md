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

## Organization mapping

Apply the organization foundation migration before running the mapping command. Use the existing platform company directory or a read-only inventory to confirm each company's ID and slug against the approved mapping. Keep the manifest with the approved change record and take the deployment backup before applying it.

```json
{
  "target": { "host": "db.example.test", "port": 5432, "database": "hrms_uat" },
  "approvalReference": "HRMS-1234",
  "organizations": [
    {
      "name": "Example Organization",
      "slug": "example-organization",
      "companies": [
        { "id": 12, "slug": "example-company-a" },
        { "id": 27, "slug": "example-company-b" }
      ]
    }
  ]
}
```

Preview using the deployment's normal database environment. The report shows the target, company IDs, organizations to create, and assignments to make. After reviewing the output, apply the same manifest with `--apply`. Preserve the report as change evidence.

```sh
npm run organization:backfill -- --manifest approved-organizations.json
npm run organization:backfill -- --manifest approved-organizations.json --apply
```

Use `organization:backfill:built` from a compiled release. Each manifest is applied in one transaction and can be rerun. The command matches existing companies by both ID and slug, creates missing organizations, and records company links in the existing security audit. Unlisted companies keep their current assignments. A conflicting assignment or organization name stops the whole batch. Use a separate approved operation for any ownership correction. The schema rollback refuses to drop populated organizations.

## Organization appointments and company sessions

Use the organization endpoints after the organization access migration and the approved company mapping have been applied. An organization appointment uses an existing account with an active membership in the organization. The account continues to sign in through the normal company session.

Use **Account menu → Organization directories → [organization] → Manage organization** to edit the parent profile, add companies and manage Central HR. [Organization onboarding and approval record](organization-onboarding-readiness.md)

| Endpoint | Access |
| --- | --- |
| `GET /api/organizations` | Lists the organizations the current account is explicitly authorized to view. |
| `GET /api/organizations/:organizationId/companies` | Lists active companies in the appointment's approved scope. `canEnter` reflects the account's current local company membership. |
| `GET /api/organizations/:organizationId/profile` | Returns the profile and its version for an authorized platform or organization administrator. |
| `PATCH /api/organizations/:organizationId/profile` | Saves the profile against its last read version and audits the changed fields. |
| `POST /api/organizations/:organizationId/companies` | Provisions a company and its first local administrator under the active organization in the route. |
| `GET /api/organizations/:organizationId/appointment-candidates?search=…` | Finds active company members eligible for an organization appointment. |
| `GET /api/organizations/:organizationId/appointments` | Lists appointment history for authorized platform or organization administrators. |
| `POST /api/organizations/:organizationId/appointments` | Grants a dated appointment to an active member. An organization administrator can grant Central HR appointments. The platform permission `organizations:manage-access` is required to appoint organization administrators. |
| `POST /api/organizations/:organizationId/appointments/:appointmentId/revoke` | Revokes within the same organization and records the reason. Revoking an organization administrator also requires the platform permission. |

Grant requests include `user_id`, `role`, `all_companies` and `reason`. For a restricted Central HR appointment, set `all_companies` to false and provide `company_ids`. Organization administrators use `all_companies: true`. Optional `valid_from` and `valid_to` are inclusive UTC dates. Organization directory access is separate from company HR, payroll, and file permissions.

Use `POST /api/auth/switch-company` to change only the authenticated session. `PATCH /api/auth/company-preference` with `company_id` changes the default for future sign-ins. `GET /api/auth/companies` returns the account's active company choices and saved preference.

Existing company sessions start at context version zero. If rolling back to an application release that predates company context versions, end sessions that switched companies before reopening access on that release.

## Verified intercompany employment handoffs

Apply the verified employment migration after the organization and appointment migrations. In each active company, use **Structure → Company profile** to record the approved legal name and registration number and configure the contract branding. The profile uses the existing company-wide employment contracts management permission. Use the linked company workspaces for branches, departments, positions and employee numbering. Handoff decisions require company-wide review or Finance permissions.

The existing **Movements → Intercompany** workflow uses independently authorized source HR, receiving HR and Finance reviewers. The company picker lists active companies in the source company’s active organization. For API clients, use `GET /api/intercompany-employment-handoffs/receiving-companies`. New submissions require `reason`, `evidence_reference` and the source company registration number. An `evidence_document_id` can refer to a document on the actor’s local employee profile or a movement letter for that profile. Keep original letters and documents in their company workspaces.

The receiving reviewer selects the local employee, confirms the receiving company registration number and verifies identity. If the profiles do not share an active account, record independent evidence and explicitly confirm the match with `verified_same_person`. Conflicting accounts or verified person links block the case. Receiving branch, department, position and employee number are recorded from the local profile. Set up that placement before receiving approval. Same-employer cases may register a receiving profile using an existing active receiving membership and the receiving company’s numbering policy. Other modes use an existing local profile.

For a change of legal employer or separation and rehire, complete source offboarding and select the matching separation in source Finance review. The receiving side supplies a signed contract for that employee and effective date. The case stores the approved issuer and contract references. Signed documents, signatory history and source employment records stay under their original owners.

Finance reviewers can open **Company workflow handoffs** on the transfer. It shows the linked company leave records, loans and advances, wage holds and releases, final settlement, and payroll enrollment. Use the links to carry out approvals and payments in the owning company. The transfer records each company’s decision and the final status of its linked records. The other company sees which workflow still blocks completion without access to private record details. [Transfer workflow runbook](intercompany-transfer-workflows.md)

Secondments require an existing receiving profile and an end date. The host cannot have a paid enrollment overlapping the approved window. The handoff records the placement and its expiry. Schedule any temporary receiving access through the existing access controls using the approved dates. The handoff grants no access and does not revoke independent memberships.

Completed historical handoffs remain visible to their original participants. Cancel or decline open cases from before this migration and submit a verified replacement. Completed cases retain the company snapshots captured at approval. The schema rollback refuses to discard verified cases or person links.

## Company HR operations and automation

Apply the company operations migration before enabling the updated workers. Set each company’s IANA timezone in its company metadata. Leave balances, return reminders, holiday loads, training reminders, offboarding reminders and attendance cleanup use the company’s business date or local reminder window. Companies without a valid timezone use the workforce calendar’s UTC default for these jobs. Dated grants use the configured company timezone wherever current membership access is resolved. Work activity reminders apply the employee’s configured submission policy and process active companies only.

Daily leave and holiday tasks use a lock and completion record for each company, job, and local date. A failed task can retry on the next scheduled poll. Attendance cleanup keeps its existing per-company opt-ins and recovery history. Holiday imports retain HR overrides and existing country selection.

Attendance device requests persist the chosen company, device, range, and requester. Redis workers and the PostgreSQL fallback use the same authorization check and job lock. Disabled Redis uses the database poller for attendance sync and the existing immediate service calls for manual credential sync. Company and requester eligibility are checked before executing queued device work.

Before delivering HR notifications, workers check company status, current recipients, the originating account when recorded, and the source rules for managed reminders. HR notification and scheduled report emails require a verified account address. Company SMTP is used when configured for the notification or required for a private employee attachment. Scheduled reports resolve dates from the scheduled occurrence and recheck the owner and recipients before sending. Report attachments require the company’s SMTP configuration.

Pilot each company with a timezone boundary, a duplicate worker attempt, a suspended company, and an expired assignment. Validate device reassignment and identity resolution against approved test hardware. Exercise the company’s SMTP and SMS settings with approved test recipients before enabling live delivery.
