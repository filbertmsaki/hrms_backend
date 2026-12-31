# Group reporting and employee imports

Open **Group reporting and imports** from the organization switcher or the Central HR workspace. The dashboard lists companies covered by the current Central HR appointment. Each operation also checks the applicable company permissions. Company access remains independent of appointment scope.

## Group payroll and scheduled reports

- In each participating company, open **Payroll reporting** and record the Finance decision under **Finance approval for group payroll**. The approver needs company-wide `analytics:reports`, `analytics:exports`, `payroll:runs-read`, `payroll:runs-export`, and `payroll:workflow-manage`. Record the approval or revocation reference used by Finance. The decision applies only to the active company and its current organization.
- In **Group payroll**, select the approved companies and enter a date range. The report reads the same payroll register as company reporting, including independent settlements under their register dates. Company rows are grouped by period start, period end and currency. Totals cover the requested date range and are calculated separately for each currency. CSV, Excel and PDF exports contain aggregate amounts.
- In **Scheduled reports**, select workforce or payroll, choose the exact companies, provide an approval reference and enter the run time and IANA timezone. Daily runs cover the previous day, weekly runs start Monday and cover the previous week, and monthly runs start on the first and cover the previous month. Workforce schedules require the organization's workforce reporting flag as well as the Central HR appointment.
- The schedule owner needs company-wide `scheduled_reports:run`. Every recipient, including the owner, needs company-wide `scheduled_reports:download` and current access to the complete dataset. Payroll schedules also require the company Finance approvals and payroll permissions. Results appear under **Delivered reports** for authorized accounts. The job checks access at each occurrence, and viewing or downloading a delivery checks both the report owner and the recipient again. Access loss pauses the schedule when the owner is ineligible or no recipient remains eligible. Review access and create a new schedule when the report is ready to resume.

Download delivered snapshots as CSV, Excel or PDF. Each file uses the data captured for that occurrence and checks the current schedule owner and recipient permissions.

## Employee imports

Start with the existing employee import CSV header and add a `company_slug` column. Use one of the listed company slugs on every populated row. Upload a UTF-8 CSV through **Employee imports**. The upload follows the employee import size and row limits. Every company needs current company-wide `employee_import:preview` access. A missing or out-of-scope company rejects the upload before previews are saved. Keep a single company routing column in the CSV.

The import creates a separate standard preview for each company. Local reviewers use **Employees → Registration → Bulk import** to open the batch and select **Review for approval**. Routed batches require company-wide `employee_import:read-history` to view the preview, `employee_import:execute` to confirm selected rows, and `employee_import:download-result` to view or download results. Standard preview expiration and employee validation apply. The queued worker checks the confirmed company and the confirming user's current access before processing the batch.

API clients provide a UUID `Idempotency-Key` with multipart uploads. Retrying an identical upload with the same key returns the existing previews. Use a new key when the file or import options change.

## Configuration imports

Use the JSON template on **Configuration imports** to prepare up to 100 company rows. Put the company slug in `company_slug` and include only the settings to change.

```json
{
  "rows": [
    {
      "company_slug": "example-employer",
      "settings": {
        "employee_number_prefix": "EXAMPLE",
        "attendance_queue_retention_days": 45,
        "allow_hr_own_leave": false
      }
    }
  ]
}
```

These settings require the company-wide local permissions `employee_numbering:update`, `attendance_processing:update`, and `leave_requests:hr_record_settings`, respectively. Employee number prefixes use the existing ownership and sequence rules. Attendance queue retention accepts 7 through 3,650 days and uses the company's existing cleanup switches. The leave setting controls the existing exception for HR staff recording their own leave.

Use **Preview file** or select companies and **Preview adoption** for published defaults. Review each proposed change and record an approval reference. Apply rechecks appointment scope, company permissions, previewed values, and the defaults revision if used. If any row fails, the transaction rolls back every change. Company settings remain effective until an authorized reviewer applies changes.

## Deployment and verification

Apply backend migration `1799000450000-AddOrganizationPortfolioReporting` before starting a backend with this workspace. Use the existing company reporting and import endpoints for pre-deployment reconciliation. The PostgreSQL integration suite `test/organization-portfolio.e2e-spec.ts` uses isolated fixtures and covers approval, payroll reconciliation, schedule access and upload routing. Production Finance approvals and group schedules are created by authorized users during rollout.
