# Organization workforce reporting pilot

The account menu opens an organization directory. Select **Workforce overview** to compare active companies within your appointment by reporting period. The company selector applies to the table, totals and CSV, Excel and PDF downloads. **Open dashboard** uses the existing company switch and appears for companies with an active local membership. Users with access to the selected active company's scheduled reporting can open **Company report schedules** from the overview.

## Enable an approved organization

An active `CENTRAL_HR` appointment supplies the reporting company set independently of directory and administration access. An organization administrator can grant the appointment in **Manage organization** from the account menu. Use explicit company IDs for a restricted pilot. The pilot is off until the organization metadata contains the Boolean `workforceReportingEnabled`. [Organization onboarding and approval record](organization-onboarding-readiness.md)

In **Manage organization → Workforce reporting**, enter the approval reference and enable or pause reporting. An authorized organization administrator can use the same control from **Settings → Company and organization** on Android. The setting uses the current organization profile version and records changes in the security audit. Every report and file request checks the flag and current appointment.

## Metrics and exports

| Metric | Definition |
| --- | --- |
| Period-end headcount | Employment records with a recorded hire date on or before the end date and no earlier exit date. An exit on the end date is included in that day's headcount. Each employer counts its own employment, so the combined figure is a count of employments. |
| Joiners and completed exits | Recorded hire dates and completed offboarding cases with a last working date within the inclusive range. |
| Attendance records and days marked present | Daily summary records and records classified `PRESENT` on the recorded business dates in the period. Incomplete attendance processing can reduce coverage. |
| Approved leave requests | Approved requests that overlap the inclusive range. Counts refer to requests. |

The report uses current records and a consistent database snapshot for each request. The organization name, legal employer where configured, date range, timestamp and selected-company totals are in the exports. The browser sends the company IDs from the displayed result when requesting a download. The server checks that entire set again and rejects a request if any company is outside the user's appointment. A new download reflects changes to source records since the last preview.

## Existing company workflows

Company reports, scheduled queues and notifications use the active company and existing company grants. Company employee Excel templates now include an **Import company** sheet. The preview rejects a template issued for another company before it saves a batch. Older workbooks and CSV files continue through the existing company-scoped preview and confirmation workflow. Switch to the target company before downloading a template or starting a preview.

The workforce pilot exposes company aggregates. Review representative live company totals and reporting definitions with HR before enabling a pilot organization. Use [Group reporting and employee imports](organization-portfolio.md) to record Finance approvals, schedule group reports and route a company CSV. Verify live payroll reconciliation and approve the company set, delivery owners and recipients before creating production schedules.

## Local verification

The PostgreSQL scenario compares Company A's headcount, joiners and completed exits with its existing management dashboard, reconciles the two-company totals, and verifies the three export formats. It checks mixed and foreign company filters, access revocation, the disabled pilot, and the difference between directory, reporting and company workspace access. The browser scenario exercises the account menu, filters, downloaded company set and revocation. [PostgreSQL scenario](../test/organization-access.e2e-spec.ts) · [Playwright scenario](../../frontend/e2e/organization-workforce.spec.ts)

Local verification on 31 December 2026 passed nine PostgreSQL tests, 66 backend unit tests, 11 frontend unit tests and two Chromium scenarios. The company regression checks cover switching memberships, employee import templates and company report queue authorization.
