# Organization onboarding and approval record

Copy the tables into the protected release record for the intended environment. Record the release revision, source environment, target environment, review date and change ticket. Keep personal data, passwords, payroll files and backup credentials in their approved systems and record access-controlled references here.

## 1. Confirm legal scope and access

| Proposed parent and organization slug | Current company ID and slug | Legal employer and registration number | Relationship and effective date | Confirmed by and evidence reference |
| --- | --- | --- | --- | --- |
| | | | | |

Record each approved company and each company expressly outside the pilot. Verify the source IDs and slugs against the database and have the business owner approve the legal relationships. Record employer profile details in the company's **Structure → Company profile** workspace. The organization profile holds the parent organization's identity and contact details.

| Account reference | Role | Organization | Approved company IDs | Start and end dates | Approver and evidence reference |
| --- | --- | --- | --- | --- | --- |
| | | | | | |

Record the initial organization administrator, designated Central HR users, local HR leads and local Finance reviewers. Confirm the organization appointees' active local memberships. An authorized platform administrator appoints the initial organization administrator. For the pilot, use explicit company IDs for Central HR unless the approver authorizes coverage of future companies as well. Review access to company HR, payroll, Finance and files through each company's existing roles.

## 2. Approve settings ownership

| Setting | Proposed owner and precedence | Approval or requested exception |
| --- | --- | --- |
| Organization identity, registration and contact details | Organization profile | |
| Legal employer identity, registration, contract branding and employee numbering | Company's own settings | |
| HR policy, working calendar, leave and attendance | Company's own settings. Confirm any shared policy before each employer adopts a template. | |
| Pay calendars, currency, statutory registration, employment terms, banking, journals and approvals | Company's own settings with local Finance sign-off | |
| Pilot workforce metrics and authorized company set | Organization reporting definitions and Central HR appointment scope | |

For proposed shared defaults, record the owner, effective date, participating companies and override rules. A newly provisioned company gets its own draft settings from the existing setup templates. Enter approved company overrides in that company's workspace.

## 3. Record the snapshot and restore evidence

Use a common capture point for the approved sanitized database, private storage, public storage and relevant external artifacts. Have the data owner verify sanitization and access. Restore into an isolated environment and record reconciliation results by company, including file checksums, missing references and measured recovery time. Follow the existing release and restore procedure. [Company release readiness](company-release-readiness.md)

| Artifact or check | Source revision and capture time | Protected reference | Size and SHA-256, or reconciliation result | Verified by and when |
| --- | --- | --- | --- | --- |
| Sanitized PostgreSQL backup and migration ledger | | | | |
| Private and public file archives and inventory | | | | |
| External signed, payroll, bank and ledger evidence | | | | |
| Isolated restore and sample file verification | | | | |

## 4. Resolve payroll history with Finance

The local archive review covered 15 dumps and found no recoverable rows in the nine payroll and staff finance tables reviewed. Collect approved records for the pilot employers, reconcile the latest closed and first scheduled periods, and attach the Finance-signed results. If history remains unavailable, record the periods and employers affected, source evidence, approved opening balances and reconciliation method, acceptance criteria, cutover date and accountable owner in a Finance-approved recovery plan. Include liabilities, bank and ledger commitments, remittances and staff-finance balances where applicable. Record each discrepancy and its approved disposition before processing live payroll. [Archive reconciliation and employer acceptance](payroll-release-validation.md#archive-reconciliation)

## 5. Rehearse and record release approval

With an approved roster, generate the backfill manifest using the host, port and database of the intended target. Use a separate manifest for the isolated restore. This example uses fictional values.

```json
{
  "target": { "host": "127.0.0.1", "port": 35468, "database": "hrms_organization_fixture_e2e" },
  "approvalReference": "FIXTURE-ONLY",
  "organizations": [
    {
      "name": "Example group",
      "slug": "example-group",
      "companies": [
        { "id": 17, "slug": "example-company-a" },
        { "id": 18, "slug": "example-company-b" }
      ]
    }
  ]
}
```

Run `npm run organization:backfill -- --manifest approved-organizations.json` from the backend for the read-only preview. Compare the proposed links with the signed roster. Record the preview, apply only in the approved environment after sign-off, and rerun the preview to verify the final links. Record evidence that the outside company stayed outside the organization. [Backfill command](maintenance-commands.md#organization-mapping)

| Approval | Owner | Evidence and decision date | Live status |
| --- | --- | --- | --- |
| Legal roster and named appointment scopes | Organization owner and HR | | Pending |
| Settings ownership and pilot workforce definitions | HR and employer owners | | Pending |
| Sanitization and authorized handling of backups and files | Data owner | | Pending |
| Reconciled payroll history or approved recovery plan | Finance | | Pending |
| Restore rehearsal, migration readiness and release window | Operations | | Pending |

The synthetic database and file restore rehearsal covers two employers and an outside company. Record live approvals and evidence against the actual environment when available. [Synthetic rehearsal](company-release-readiness.md#local-rehearsal)

A read-only preview on the isolated rehearsal database returned `already_linked` for both approved synthetic companies. A separate roster query confirmed that the third company belonged to the outside organization.

## Use the organization workspace

After the roster is linked and the administrator is appointed, sign in and open **Account menu → Organization directories → [organization] → Manage organization**. Save profile details, add a new company with its own first administrator, or appoint and revoke Central HR. For a restricted appointment, select the approved companies and include dates and a reason. Review the company roster and appointment history after each change.

Company creation makes the company available to its first administrator through the existing sign-in flow and creates its policy and payroll settings as drafts. Coordinate secure delivery of the initial password separately. Activating workforce reporting is a separate approved operation. [Workforce reporting pilot](organization-workforce-pilot.md)

The PostgreSQL verification covers profile saves, stale edits, company creation, draft payroll status, appointment scope, revocation and audit events. It verifies that an administrator for the two pilot companies cannot govern the outside organization. The browser verification covers the account menu entry and the same workspace actions. [PostgreSQL scenario](../test/organization-access.e2e-spec.ts) · [Browser scenario](../../frontend/e2e/organization-management.spec.ts)

After appointments and company grants are in place, Central HR can open the employee directory, approvals inbox, group views and template catalog. [Central HR workspace](central-hr-workspace.md)
