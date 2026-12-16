# Payroll setup (company payroll configuration)

The legacy payroll engine was removed on 2026-12-04. That removal took out runs, inputs, payslips, bank files, remittances, journals, final settlements and payroll reports. Payroll is being rebuilt in three phases:

1. **Company payroll configuration.** This is done once per company and is described in this document. It is built.
2. **Employee payroll enrollment.** HR prepares a dated assignment in Payroll → Enrollment, using company settings and existing employee records.
3. **Validation and activation before monthly payroll.** The backend validates the draft and the authorized enrollment. Future approvals activate on their effective date.

See the [enrollment and activation guide](payroll-enrollment-activation.md) for employee salary, enrollment and internal payroll runs. Finance retains responsibility for bank submission, statutory remittances and ERP journal posting.

## What HR configures (Payroll → Setup)

The frontend route is `/dashboard/payroll/setup`. Each step is a tab, opened with `?step=<key>`. The API is `/api/payroll/setup/*` (`PayrollSetupController`).

| Step | Key | What it holds | Rules |
| --- | --- | --- | --- |
| 1. General | `general` | Country, jurisdiction (TZ Mainland / Zanzibar), employer sector (PUBLIC / PRIVATE), currency, frequency, financial year, payment day, cutoff day, proration method, precision, payment method, negative net salary policy, approval switches, auto-enrollment | The cutoff day must be on or before the payment day. Settings are DRAFT until activated. The employer sector decides sector-specific schemes (NSSF vs PSSSF) and is the statutory preview's default; an unset sector is a setup warning. |
| 2. Calendars | `calendars` | Calendars and their periods, including pay, cutoff and processing dates | A monthly calendar covers whole months. Scheduled dates can follow General Settings or calendar-specific rules. Weekly and fortnightly calendars support draft planning only. |
| 3. Statutory | `statutory` | Schemes PAYE, NSSF, PSSSF, NHIF, HESLB, SDL and WCF, with effective-dated versions, tax bands, calculation base, applicability, eligibility rules, the deduct-before-PAYE / membership / liability options, legal reference and component links | A version goes DRAFT → PENDING_APPROVAL → APPROVED or REJECTED; `payroll:config` can withdraw a pending version back to DRAFT. The approver must not be its creator or submitter, and must confirm `rates_verified`. Approving ends the previous version the day before the new one starts. A scheme can be switched on only once it has an approved version. |
| 4. Components | `components` | Earnings, deductions and employer contributions, with calculation method, inclusion flags (gross, PAYE, pension, SDL, WCF), override, prorate and payslip settings | Statutory flags follow the law: earnings are in gross, and excluding an earning from a statutory base needs a written treatment note. Statutory components link a scheme and cannot be overridden. System components lock their category, method, scheme and flags. |
| 5. Grades | `grades` | Salary bands G01–G08 | Minimum ≤ midpoint ≤ maximum. The seeded bands are illustrative. |
| 6. Structures | `structures` | Versioned structures STR001–STR007 with component lines | A structure goes DRAFT → PENDING_APPROVAL → ACTIVE, with REJECTED and RETIRED as other outcomes; `payroll:config` can withdraw a pending structure back to DRAFT. It needs exactly one employee-specific (BASIC) line. Approval needs `payroll:structure-approve` from someone other than the maker; if general settings don't require approval, submitting activates it. A new version must start after the current one. |
| 7. Policies | `policies` | 15 payroll policies (proration, leave pay, overtime, lateness, loan recovery, arrears, public holidays, and others) | Parameters are checked against the catalog in `payroll-policy-catalog.ts`. The OVERTIME policy also decides whether attendance needs an approved overtime request (`APPROVED_HOURS_ONLY`). |
| 8. Accounting & approvals | `accounting` | GL accounts, debit/credit mappings per component plus the net salary payment, and the employee enrollment approval workflow | The approval levels are configurable roles or named users. The seeded chain is HR Officer → HR Manager → Finance Manager → Final Authorized Approver. |

`GET /api/payroll/setup/status?target_date=YYYY-MM-DD` evaluates the setup for the selected payroll date. The Overview shows blocking issues and advisory warnings. Enrollment readiness and period opening use the same setup checks. Extend the active calendar to append future periods and retain existing employee assignments. Every change writes a row to `payroll_audit_logs`.

### General settings in use

- Select the first live payroll period before opening payroll. Earlier calendar periods are skipped. For calendars that **Follow General Settings**, pay and cutoff changes refresh scheduled periods. Individual period overrides in **Calendars → Edit dates** retain their agreed dates until reset.
- Processing defaults to the payment date less the configured lead days, bounded by cutoff. A calendar period can override the processing date. Selecting a scheduled preparer enables automatic draft calculation for due open periods. The preparer's company-wide access is checked again at execution. Use **Activation → Periods** to see processing dates and calculation failures.
- The financial-year start drives fiscal calendar defaults, the financial-year view in **My Finance → Salary history**, and workbook metadata. Employment tax years follow the calendar year of the payment date. Locking preserves the run's period metadata and its published references.
- The reference template requires `{run}` and can include `{period}` and `{company}`. The reference is saved with the run's configuration. Payslips append the employee ID and keep their database link to the run when the company changes the template later.
- Rounding controls apply to calculated and prorated earnings. The ledger still stores two decimal places. **Block** stops a negative-net calculation. **Review** permits a draft for correction and blocks approval and locking. **Carry forward** caps eligible Staff Finance installments at available pay, leaving the unpaid balance on the original installment schedule.
- Automatic enrollment creates first-time drafts for active employees who already have approved compensation. Choose an authorized enrollment preparer in General Settings. HR still submits drafts through the employee enrollment workflow. **Require a payroll approver** requires an Approval stage in **Accounting & approvals**. Configured workflow stages apply independently of that toggle.
- A Zanzibar company configures and approves the applicable statutory schemes in **Statutory**. Final Settlements uses a matching, approved jurisdiction policy and requires documented review of Zanzibar notice, annual leave and severance amounts. Weekly and fortnightly calendars remain draft-only until withholding and contribution treatment across multiple payments is verified for those cycles. [Zanzibar Employment Act, 2005](https://www.zanzibarassembly.go.tz/storage/documents/acts/english/all/1674645597.pdf) · [ZSSF employer guidance](https://www.zssf.or.tz/employer-guidance?lang=en)

### Permissions

| Permission | Allows |
| --- | --- |
| `payroll:config-read` | Viewing the setup |
| `payroll:config` | Changing the setup |
| `payroll:statutory-approve` | Approving or rejecting statutory versions |
| `payroll:structure-approve` | Approving or rejecting salary structure versions. New; granted to PAYROLL_APPROVER. |

Updates take `expected_version` (optimistic locking). A stale version returns 409.

## Code map

All paths are under `src/modules/hr/payroll/`:

- `entities/`: settings, calendars and periods, statutory (schemes, versions, tax bands), salary components, grades, structures and lines, policies, accounting (GL accounts, mappings), approval workflows and levels, audit log. Three entities are kept from before: `employee-payroll-profile`, `payroll-overtime-request` and the audit log.
- `services/statutory-calculator.ts` is pure: tax band checks, progressive tax and the statutory obligations. Percentage schemes run first; deduct-before-PAYE amounts reduce taxable income, and then PAYE is calculated. For example, 2,300,000 gross with NSSF gives taxable income of 2,070,000 and PAYE of 449,000.
- `services/salary-breakdown.ts` is pure: it builds a structure's earnings, deductions, employer cost and net pay. It is used by the structure preview, employee salary and employee movements.
- `services/payroll-period-generator.ts` is pure: it generates monthly periods.
- `SalaryStructureResolver` resolves an employee's structure **by code** and date. `EmployeeCompensationVersion.salaryStructureCode` and its component overrides keyed by component code point at it.
- Company seeds: `src/modules/companies/templates/payroll.ts` and `payroll-seed-data.ts`. They are create-only and never update existing rows.
  - In active mode (curated packs such as Alliance), settings, calendar, grades, policies and the workflow are active. The pack's `overrides.payroll.employerSector` sets the sector (Alliance: PRIVATE).
  - In draft mode (companies created in the app), those start inactive and the employer sector is unset.
  - In both modes, statutory versions are DRAFT with `requiresVerification`, and structures are DRAFT.

## Database migration

`1798660000000-ReplacePayrollWithConfigurationSetup`:

- Releases staff-loan installments that were `RESERVED_FOR_PAYROLL`: they become SCHEDULED, or PARTIALLY_PAID if anything was paid. It also clears their legacy `payroll_period_id`.
- Cancels unposted `employee_finance_payroll_instructions`, keeping the previous status in `snapshot`.
- Drops 43 legacy payroll tables and their enum types, then creates the 15 new tables.
- Keeps `employee_payroll_profiles`, `payroll_audit_logs` and `payroll_overtime_requests`.
- Grants `payroll:structure-approve` to PAYROLL_APPROVER.

**The migration is irreversible:** `down()` throws. **Back up the database before running it**; going back means restoring that backup. Legacy payroll history (runs, payslips, remittances) is lost unless the backup is kept.

`1798670000000-AddEmployerSectorToPayrollSettings` adds the nullable `payroll_settings.employer_sector` (varchar, CHECK PUBLIC/PRIVATE); existing rows stay null until HR sets it, and `down()` drops it.

After migrating, run the company seed (`npm run seed:company -- <pack>`) or create companies normally. Existing companies get the setup from their pack; any other company can configure everything from the UI.

## Verification

- Unit: `payroll-period-generator.spec.ts`, `statutory-calculator.spec.ts`, and the employee-movements specs.
- Real Postgres: `test/payroll-setup-postgres.e2e-spec.ts` covers the seeded configuration, maker-checker statutory approval with rate verification, scheme activation, optimistic locking, the statutory preview (PAYE 449,000) and structure approval to ACTIVE with gross 2,800,000 at basic 2,000,000. Run it against a scratch database whose name ends in `_e2e`.
- Migration: run every migration on a scratch database, then this one, seed twice (the second run creates nothing), and check `migration:generate --dr` shows no drift for the payroll tables.

## Known gaps and behaviour changes

- Leave encashment payment and final settlements remain separate from the internal run:
  - Leave encashments record a free-text payroll period code.
  - Loan eligibility uses effective basic salary. Confirmed internal payroll payments post approved installment recoveries to Staff Finance.
  - Offboarding final salary uses a local proration utility.
- The removed endpoints include the leave payroll-component and encashment sync/handoff endpoints, the employee-finance payroll controller, the contract payroll-run warnings, and payroll analytics reports and widgets.
- Compensation records that point at old structure codes (e.g. `STD-MONTHLY`) show a warning until the employee is enrolled on a new structure in phase 2.
- Seeded statutory rates and grade bands are examples. They must be verified against current law and company policy before approval.
- Unused leftovers to clean up when phases 2–3 land:
  - the `employee_finance:payroll` permission;
  - the notification types `PAYROLL_PROCESSED`, `PAYSLIP_AVAILABLE` and `STAFF_LOAN_INSTALLMENT_DEDUCTED`;
  - the `leave_encashment:finance_confirm` permission;
  - the leave event `payroll.final_settlement.paid`.
