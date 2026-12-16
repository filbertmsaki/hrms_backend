# Payroll setup (company payroll configuration)

The legacy payroll engine was removed on 2026-12-04. That removal took out runs, inputs, payslips, bank files, remittances, journals, final settlements and payroll reports. Payroll is being rebuilt in three phases:

1. **Company payroll configuration.** This is done once per company and is described in this document. It is built.
2. **Employee payroll enrollment.** HR prepares a dated assignment in Payroll → Enrollment, using company settings and existing employee records.
3. **Validation and activation before monthly payroll.** The backend validates the draft and the authorized enrollment. Future approvals activate on their effective date.

See the [enrollment and activation guide](payroll-enrollment-activation.md) for employee salary, enrollment and internal payroll runs. Finance retains responsibility for bank submission, statutory remittances and ERP journal posting.

## Non-statutory deductions

1. In **Finance → Payroll → Deductions**, give each debt a stable authorization reference. Review related records on a case, link references that belong to the same debt, and choose one collecting source. Resolve active duplicate records in their original workflows. Payroll preserves the Staff Finance balance and installment ledger and blocks overlapping collections flagged by the register.
2. Set the combined cap and minimum take-home pay in **Limits, beneficiaries and remittances** when the company has an approved combined policy. Fixed obligations use their authorized terms. Payroll blocks a run when fixed obligations exceed the available budget. Eligible Staff Finance and recovery installments use the priority and carry-forward rules. The same checks apply in payroll previews and final settlements.
3. Record the written basis for each policy and send it to an independent approver. Loss or damage cases need the verified actual loss, findings on employee fault and the debt calculation, together with written evidence, consent and the challenge period. Payroll caps those deductions separately. [Mainland Employment and Labour Relations Act](https://oagmis.oag.go.tz/portal/acts/revised/570/download#page=25) · [Zanzibar Employment Act](https://www.zanzibarassembly.go.tz/storage/documents/acts/english/all/1674645597.pdf)
4. Use **Transfer outstanding balance** on an approved or suspended case to set the first period, approved policy and new installment. Payroll retains the prior schedule, balances and allocations. Rescheduling after the transfer uses the target calendar.
5. Link each third-party deduction component to its beneficiary reference and approved due day. The component needs a liability credit mapping. Payroll preserves the beneficiary details on the deduction and makes the amount available for remittance when the related wages are fully settled. Finance records the verified payment, allocates it against the beneficiary balance, and downloads the cash journal. Treasury can record payment reversals using the same register.
6. Submit and approve refunds against the original collected payroll amount. Treasury records the external payment. Payroll posts the original deduction account debit and bank credit once. Reconcile any beneficiary payment against the relevant amount before processing the refund.
7. For a verified pre-tax exception, enter the specific tax authority or ruling on a written-authority policy and require verified case evidence. Approval applies the treatment to PAYE only. For split salary payments, allocate the full pre-tax amount across the verified payment months. [Income Tax Act](https://www.trab.go.tz/uploads/documents/en-1776865642-THE%20INCOME%20TAX%20ACT.pdf#page=33)

## Statutory contributions and filing

1. **Approve the rules.** In Payroll Setup → Statutory, enter the effective date, base, rates, coverage, ceiling and remittance rule. Record the authority reference and submit the version to a different user for approval.
2. **Configure the company jurisdiction.** For a company using the Zanzibar jurisdiction, select **Add Zanzibar drafts**. The action adds ZSSF, ZHSF and the Zanzibar skills development levy with payroll components and accounting mappings. Confirm the rules against the employer’s coverage before approval. For ZHSF, enable **Consolidated salary** on the contractual earnings that form this base. Basic Salary is included by default. [ZSSF funding policy](https://www.zssf.or.tz/publication-media?download=1&id=35#page=46) · [Zanzibar Health Services Fund Act](https://p4h.world/app/uploads/2023/06/ZHSF-ACT.x80726.pdf#page=24) · [Zanzibar Finance Act 2026](https://www.zanrevenue.org/uploads/FINANCE_ACT_AND_ORDERS_2026.2027.pdf#page=16)
3. **Keep HESLB balances current.** In the employee’s Salary & Payroll profile, verify the HESLB loan number. Record the issued balance, the date through which the statement includes payments and the authority reference. Payroll accounts for subsequent locked deductions. A verified zero balance records a clearance or stop order. An existing verified member without a statement continues on the approved scheme rate. [HESLB employer repayment guidance](https://www.heslb.go.tz/loanrepayment/about-loan-repayment)
4. **Prepare and record a filing.** In Reports → Statutory reports, select **Health, loans, levies and WCF**. Generate payroll-month totals, save the employer registration for the selected scheme and download the supporting schedule. For annual WCF earnings, select a prior full year. After external filing, a user with payroll payment confirmation and filing export permissions can record the authority receipt against the saved report. Confirm remittance and its payment evidence separately in Payroll Reconciliation. [WCF guidance](https://www.wcf.go.tz/uploads/documents/sw-1730365663-JARIDA%20LA%203%20LA%20WCF%20FINAL%20VERSION.pdf#page=14)

The contribution workbooks support Finance’s filing process. Before rollout, Finance verifies employer coverage and exemptions, payroll registrations, the current authority return layouts, and acceptance of a sample filing. HESLB statements currently come from verified authority records entered by Payroll. Authority portal submission and online balance synchronization require approved integrations.

The report reads locked payroll runs. Reconcile contributions from independently paid final settlements separately when preparing the authority return. Payroll includes those settlements when tracking remaining verified HESLB balances.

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

### Salary grades and scales

- In **Payroll → Setup → 5. Grades**, enter a minimum, midpoint and maximum in the structure's currency. Add ordered step salaries only when the company uses a step scale. Each step must stay within the band. Existing bands and job mappings start with an initial version and preserve approved compensation.
- Check the employees and structures affected by a proposed band or mapping change. The preview includes later approved position and employment-grade moves and flags an approved salary that differs from the revised step rate, even when it fits the band. Choose the effective date and submit the change for independent review.
- Map job positions and employment grades to payroll grades where applicable. A position, employment grade and salary structure assigned to the same employee must agree. In Starting Salary or Salary Adjustments, choose a step to use its approved monthly basic salary. Select **Individual salary** for a salary with no assigned step. Promotions and step assignments use the existing salary revision and approval workflow.
- The **Due step progressions** list shows the proposed rate and date. An authorized preparer can create a salary revision draft, and the configured automatic preparer can draft eligible changes on the daily schedule. Use **Retry progression** after rejection or cancellation to prepare a replacement for independent approval. Previous attempts remain in Movement Cases. Each compensation version supports one current progression attempt.
- Payroll validates the grade and step across the payable dates and uses approved compensation for earnings and payslips. To apply a revised step rate, prepare an approved salary revision. The employee's payslip, its PDF and the **Salary Grades** workbook sheet show the grade code, version, step and dates recorded in the locked run. Use Payroll Corrections for adjustments to closed periods.

### Salary structures

- Keep **Target employees** as a description. Use **Eligible employment type** and **Eligible position** when HR should enforce who can use the structure. Set component lines to **Always** or **If applicable**. Statutory and source-based components use their own approved rules. For a conditional fixed, percentage or formula line, select an employment type. A legacy conditional line without a rule keeps paying and appears as a review warning. Resolve the warning before submitting its next version.
- Submit the version for a reviewer with the salary structure approval permission. The creator and submitter cannot approve that version. Approval checks the grade, salary range, component configuration and effective date again. Companies that disable structure approvals activate valid versions on submission.
- Use **As of** to preview the applicable structure version and statutory rates for a sample. For an active or ended employee enrollment, choose a **Pay period date** in **Payroll Enrollment** to simulate the period using the employee’s approved amounts and payroll calendar. Recurring amounts are entered monthly. The employee’s calendar determines when and how they are paid.
- Use an approved salary revision to change an employee’s structure code. Payroll splits recurring amounts on each effective date, including changes to the version under the same code. Attendance and leave use their source dates. Payroll applies statutory calculations and one-time inputs once per pay cycle. A concurrent change in currency, payment instructions or accounting allocation on an enrollment still needs review.
- Choose a **Last active date** and check retirement impact. Approve a successor or move any affected employees to eligible structures before retiring. Previously approved versions remain available for their effective dates. The payroll workbook’s **Salary Structures** sheet lists the versions applied to each employee. Locked runs and published payslips retain their recorded amounts. Use Payroll Corrections for adjustments to a closed period.

### Earning sources

Use an approved Earnings component for each source. Attendance applies approved hourly and shift rules on the work date. An annual leave allowance uses the approved rule on the qualifying leave start date. A revised formula uses the completed period’s earning totals and receives the share of the period covered by its approved version. Approved source records keep their original payroll evidence when later corrected.

- Formulas can calculate earnings, non-statutory deductions and employer contributions. Earnings use other earnings in brackets. Deduction and contribution formulas can also use processed non-statutory components. Formula dependencies are evaluated in order before statutory calculation.
- Set holiday and rest-day rates on their approved earning components and configure the applicable salary structure. Hourly Attendance components use basic salary. On-call and standby assignment pay use separate attendance sources. Choose **Approved call-out overtime** for verified call-outs that follow the overtime approval workflow.
- Payroll applies the policy effective on the work date. Policy changes preserve the prior approved treatment for historical periods.
- Payroll records the attendance date, request and original pay rule for overtime. Ordinary and call-out requests can share a day within the recorded overtime limit. Unpaid overtime can carry into the next eligible run across payroll calendars when locked Attendance evidence can verify the request and any premiums already paid.
- Enable approved pay adjustments for confirmed absences or for lateness and early departure in **Policies**. Sick-pay bands come from the approved Leave request. Payroll reads the finalized attendance handoff for unpaid time and records one adjustment per payable day.
- Select an eligible internal payroll period when handing off an approved leave encashment. Payroll includes the authorized amount, links the request when the run locks, and reflects the confirmed payment in Leave.

- **HRMS rewards.** Set an Engagement reward category’s payroll component, calendar and delegated scheduler. The existing handoff sends approved cash rewards to Payroll as draft period inputs. A payroll reviewer approves the draft before calculation.
- **Future sales or performance feeds.** Payroll Activation offers an approved earnings import. A future connector can send the same payload to `POST /api/payroll/runs/periods/{periodId}/import-earnings` using an authorized company actor with `payroll:inputs`. Set `source` to a stable source code and send `entries` with `employee_id`, `component_code`, `amount` and `source_reference`. Include `earned_on` when the earning date determines the applicable rule. The source reference identifies one approved row and must stay stable across retries. Payroll drafts still require review. No external provider needs to be configured for the HRMS reward workflow.
- **Benefits.** An approved employee housing assignment stores the verified rent, deductible cost, employee rent and annual income basis. For a sample housing calculation, use monthly rent TZS 420,000, verified annual income TZS 28,200,000, monthly employer deductible cost TZS 390,000 and monthly employee rent TZS 65,000. The example yields a TZS 325,000 monthly benefit. For employer loans, choose the Staff Finance ledger and supply the approved annual statutory rate. Payroll derives balances and interest payments from the ledger within the earning dates. [Income Tax Act §27](https://tanzlii.org/en/akn/tz/act/2004/11/eng@2026-07-01)
- **Historical source corrections.** Open the attendance correction or leave request and choose **Correct closed payroll**. Supply the certified replacement total for the affected payroll component and independently verified evidence. The handoff finds the closed payroll and the next eligible period, then prepares an arrears case for review or a recovery proposal for consent. The source snapshot and published payroll remain available for audit.
- **Closed payroll review.** Approved changes to closed Attendance and Leave records appear in Payroll Arrears. A payroll preparer with arrears permission can calculate payroll to draft corrections supported by the locked evidence, including qualifying shift and leave allowances and deductions for unpaid time. Older records with insufficient daily evidence can be corrected using a verified replacement amount from the same review list.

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
