# Central HR workspace

Open **Account menu → Organization directories → [organization] → Central HR workspace**. A current Central HR appointment determines the company list. Use the company filter to see one employer at a time. A company membership and the relevant local grants determine which records and actions are available within that list. The workforce-reporting pilot has its own enablement setting.

| View | What it shows | Company access used |
| --- | --- | --- |
| Employee directory | Work name, employee number, employer, branch, department, position and employment status. Search by work name or employee number. | `employees:read` with its assigned employee reach. A branch grant exposes the employees within that grant. |
| KPIs | Counts of KPI assignments by status. | Company-wide `kpi_analytics:company-read` |
| Recruitment | Counts of recruitment requests by workflow status. | Company-wide `recruitment:manage` |
| Training | Counts of training sessions by status. | Company-wide training configuration, management, approval, or export access |
| Recognition | Counts of recognition and award cases by status. | Company-wide `engagement:read` |
| Approvals inbox | Pending leave, onboarding, offboarding, KPI and training approval assignments. Eligible HR-stage recruitment requests and reviewed recognition cases also appear. | The current local assignee or eligible company reviewer, as appropriate for the workflow |

Group views count records currently in each status. Use the company view for names, periods, and detail. From the approvals inbox, **Open company review** uses the existing company switch and opens the company workflow. For assigned leave, onboarding, or offboarding items, the local inbox focuses on the item when it is still available. The company workflow checks access, assignment, stage, and any independence rules again when recording a decision.

Use **Detailed reports** for company-by-company KPI assignments, recruitment requests, training sessions, and recognition or award records. Select an area, UTC creation date range, and an optional status. The report shows the owning company, record reference, title, and status. CSV, Excel, and PDF exports recheck the appointment and company-wide export grants. Training and recognition use their module export permissions. KPI and recruitment use Analytics export. Narrow any export over 5,000 records by company or date.

## Shared HR templates

An organization administrator can open **Manage organization → Publish HR templates**. Choose KPI, recruitment, training, or recognition, then enter the content and the organization's approval reference. Publishing the same area and code makes a new version. Published content remains available to companies that previously adopted that version.

In Central HR, select one company and open **Shared templates**. Use **Adopt for company** to pin the current version with a company approval reference. The authorized company editor can add a title or content override. For each field, the company override takes precedence over the pinned published value. **Manage company version** can keep the current version, remove an override by clearing the field, or explicitly adopt a newer version. Each write records its version and approval reference in the security audit. Use **Copy template** to reuse the effective content in a company's existing HR form. Local reviewers still enter and approve any workflow-specific settings in that form.

Adoption requires the Central HR appointment to cover the company and a company-wide configuration grant for that area. The grants are `kpi_templates:create`, `recruitment:manage`, `training:configure`, and `engagement:configure`. Templates hold reusable text. Employer settings, approved local workflows, documents and historical records remain in their existing company workspaces.

Organization administrators can publish **Shared operational settings** for attendance queue retention and HR leave recording. Companies adopt a published revision through **Group reporting and imports → Configuration imports**. The user previews the changes and records an approval reference. An updated shared revision requires a fresh preview. [Configuration imports](organization-portfolio.md#configuration-imports)

## Deployment and verification

Apply backend migration `1799000440000` before deploying the Central HR workspace. The migration adds published template versions and company adoptions. Release rollback can retain both tables. The migration's downgrade rejects populated template storage so adopted versions and provenance are preserved.

The new API routes are all under `/api/organizations/:organizationId`. `GET central-hr`, `GET central-hr/employees`, and `GET central-hr/approvals` accept an optional `company_id`. `GET central-hr/templates` returns the latest published versions and the selected company's authorized adoptions. `GET hr-templates` and `POST hr-templates` require organization administration. `PUT central-hr/companies/:companyId/templates` requires a template version, the current adoption revision or zero for a new adoption, and an approval reference.

The PostgreSQL fixtures verify directory scope, all four metric groups, pending approval visibility, template version pinning, and revocation with two affiliated employers and an outside company. Chromium covers search, company filtering, template publication and overrides, and opening a review after switching to its company. [PostgreSQL scenarios](../test/central-hr-workspace.e2e-spec.ts) · [Browser scenarios](../../frontend/e2e/central-hr-workspace.spec.ts)
