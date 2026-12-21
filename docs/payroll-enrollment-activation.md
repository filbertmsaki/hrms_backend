# Payroll enrollment, validation and activation

Company setup is described in [Payroll setup](payroll-setup.md). Use the intended payroll date in the setup overview, complete the blocking items, and have company reviewers approve the applicable configuration before preparing enrollments.

## Employee enrollment

Open **Salary & Payroll** on the employee profile or **Payroll → Enrollment**. Select the calendar, payroll start date and the applicable approved salary. If the first approved salary starts later in the same period, pay starts on that salary's effective date. Payroll inherits the mapped position grade, authorized salary components, accounting information and usable bank details. The profile shows current enrollment alongside any pending replacement and keeps the employee's readiness checks and actions in the same workspace.

Starting salary uses the assigned salary approver. Salary adjustments use Employee Movements, with a Finance approval step for changes to compensation. Approved versions carry effective dates and retain the structure and component breakdown used at approval. A temporary revision includes its restoration date. Active enrollments pick up approved versions under the same structure by date. A different structure requires an approved replacement enrollment.

Manage the verified TIN in **Employee Profile → Identifications**. Maintain dated residency and employment tax category in **Salary & Payroll → Tax Details**, and membership dates and verification evidence in **Salary & Payroll → Statutory Memberships**. Set the preferred account under **Bank Accounts**. Payroll selects the verified account effective on the date and in the salary currency. The wizard saves the enrollment settings, approved expense allocation exceptions and authorized adjustments. Identifiers are masked in responses. Bank account numbers, membership numbers and the enrollment input payload use field encryption when enabled.

Payroll reads approved compensation, dated assignments, the position-linked grade and the employee cost centre. A cost-centre override is an enrollment decision. Reviews compare the source records used by the preview. Published payslips and finalized results retain their original amounts.

The first-period simulation combines salary structure and statutory calculations with authorized adjustments and due installments from Employee Finance. The preview is a full-month estimate. It caps installments at the outstanding balance and does not post or reserve recoveries. The statutory preview uses verified company settings and applicable employee information.

## Review and activation

1. Run the simulation and resolve every blocking check. The backend repeats validation on submission.
2. Reviewers use Payroll → My approvals. Each submission keeps the workflow levels and a fingerprint of the material information reviewed. Approvers can approve, reject, or return an enrollment for correction. With company-wide self-approval disabled, each level requires a different person. A preparer or submitter can decide an HR level for another employee when they are its sole active reviewer. The HR exception applies to level names starting with HR or Human Resources.
3. A material change requires submission and approval again. HR can withdraw a pending or approved enrollment to edit it or cancel it before activation. Records approved before this workflow was available need fresh review before activation.
4. Future approvals remain scheduled through the day before the effective start. The scheduled job evaluates due records in the Africa/Dar_es_Salaam time zone. It revalidates before activation, records failures for follow-up, and closes any previous active assignment on the day before a replacement takes effect. The replacement and profile updates happen in the same transaction.
5. In Payroll → Activation, authorized users can review readiness, put assignments on hold, release holds, or end assignments. A first enrollment can activate in an open or processing period. Open periods protect existing enrollment replacements and end dates. Locked and closed periods also protect first enrollment dates. Review the effective assignments and blocking checks before opening the period.

## Upgrade existing employee records

1. Apply `EmployeePayrollSourceRecords1798850000000` and `EmployeeExternalPayrollNumber1798860000000`. The existing payroll values and encrypted enrollment payloads are available for reconciliation.
2. Run the report for each company with the deployment's database and field encryption configuration. The report prints record categories and internal employee IDs.

   ```powershell
   node dist/database/reconcile-employee-payroll-sources.js --company-id=1
   node dist/database/reconcile-employee-payroll-sources.js --company-id=1 --apply
   ```

3. Review `conflicting` and `missing` records in Employee Profile. Check any legacy tax defaults the report flags. Legacy-only membership numbers need verification unless a matching published enrollment provides evidence. Review preferred bank accounts, cost-centre exceptions and older drafts with staged values. Repeat the dry run after reconciliation.
4. Enable the backend and frontend together after company review. Recheck pending enrollments and resubmit any that require a new review. Existing finalized runs and payslips retain their snapshots.

The default Alliance workflow uses the HR Officer for preparation, with separate HR review, finance review and final authorization levels. Configure named reviewers or company roles and assign distinct eligible people. Without an active workflow, a validated enrollment is approved on submission. A user with **Override a payroll workflow stage** can bypass the current assigned level with a written reason. The approval history records the override, and the enrollment must still match the validated submission. The restriction on approving one's own enrollment applies to overrides.

## Employee salary and payroll changes

Use the Salary & Payroll tab to prepare changes to basic salary, grade, structure, or a component already included in the structure. These changes use Employee Movements and the dated salary versions created at approval. The salary preview shows gross, employee deductions, and net for the proposed structure and applicable employee assignments. View the period simulation for overtime, one-time inputs, authorized enrollment deductions, and Staff Finance installments.

The Earnings & Allowances, Deductions & Contributions, Employee Benefits, and Loans & Salary Advances sections support separately assigned monthly components from the approved company catalog. The component must allow employee-level assignments. The company component determines calculation method, tax bases, cash treatment, and proration. A separate payroll reviewer approves or rejects each change. A later approved change replaces the earlier assignment from its effective date. Enter an expiry for temporary assignments or request a stop date to suspend or discontinue an assignment. Submit a new dated change to resume it.

For components configured to prorate, payroll uses the dates each assignment was effective within the employee's payable window and applies the company's proration method. Other assignments use the version effective on the last payable date. Any overlap with a structure component or separately authorized deduction must be resolved before payroll can continue.

Record lender details and the payroll authorization reference for external deductions. Configure a distinct deduction component for each independently tracked payroll obligation. The lender maintains its loan balance and settlement record. Staff Finance accounts continue to use their own schedules, balances, approved deferments, rescheduling, adjustments, and settlement quotes. Approved Staff Finance recoveries enter payroll from the account schedule.

Salary & Payroll History shows salary versions, recurring assignment changes, one-time inputs, and enrollment records. The account drawer contains the repayment schedule and servicing history for each Staff Finance account. View, preparation, review, and Finance permissions follow the grants of each source workflow.

## API and verification

| Area | Endpoint |
| --- | --- |
| Employee enrollment and available salary or bank options | GET /api/payroll/enrollments/employee/:employeeId/workspace and GET /api/payroll/enrollments/employee/:employeeId/options |
| Prepare or edit an enrollment | POST /api/payroll/enrollments and PUT /api/payroll/enrollments/:id |
| Simulate and submit | POST /api/payroll/enrollments/:id/preview and POST /api/payroll/enrollments/:id/submit |
| Review | GET /api/payroll/enrollments/approvals/mine, with approve, reject and return actions on the enrollment |
| Withdraw or cancel | POST /api/payroll/enrollments/:id/withdraw or /cancel |
| Validate, activate, hold, release or end | /api/payroll/activation/enrollments/:id with the applicable action |
| Evaluate or open a period | GET /api/payroll/activation/periods/:id/readiness or POST /api/payroll/activation/periods/:id/open |

Request fields use snake case. Enrollment responses use camel case. Money uses decimal strings and effective dates use YYYY-MM-DD. Changes to an existing enrollment can supply expected_version for conflict detection. Finance previews read the loan schedule. Confirmed payments on internally published payslips post the corresponding recoveries.

## Internal payroll runs

1. Open an eligible period in **Payroll → Activation**. The period drawer shows run controls for users with the corresponding payroll grants.
2. Prepare eligible one-time earnings and deductions in **Salary & Payroll**. Arrears and linked deduction corrections use an earlier finalized internal run for the employee and a unique correction reference. A separate reviewer approves each input before the receiving period's cutoff.
3. Calculate the run. Pay starts on the latest of the period start, hire date, enrollment start and first applicable approved salary date. Basic salary and eligible recurring components use the company's calendar-day, working-day or fixed 30-day method. Working days exclude weekends and company-wide non-working holidays. The fixed method divides eligible calendar days in a partial period by 30, capped at full monthly pay. An active **Pay from the next full period** policy defers mid-period hires. Approved salary changes within the same structure and component configuration are weighted by eligible days. Mid-period structure, currency or override changes still require a reviewed correction.
   The run also includes approved period inputs, overtime within the eligible dates and applicable Staff Finance installments. Statutory rules use the eligible earnings and configured benefits. **Calculation details** shows the payroll dates, eligibility, full monthly salary, prorated salary and the amounts used to publish the payslip.
4. Set optional assignments under **Payroll → Setup → Accounting & approvals → Payroll run workflow**. Assign a Reviewer, an Approver, or both. The assigned stages apply in order and are saved with the calculation. Recalculating resets their decisions. HR Admin can lock an undelegated run directly, or lock after its assigned stages are complete. The **Override** action bypasses the current stage and records the reason, assignment, actor, calculation version and fingerprint in the audit log.
5. After cutoff, lock the run to publish payslips as pending payment. A change to payroll inputs requires a fresh calculation. HR Admin or the authorized payroll role can record confirmed payment outcomes and download the journal.
6. Confirmed payments post Staff Finance recoveries using the run and account reference. Repeating the confirmation preserves a single posting. Close the period after payment confirmation and recovery reconciliation.

Bank submission, statutory remittances and ERP journal posting use the organization's separate Finance processes. The run supplies frozen payslips, payment status and the journal export.

The [PostgreSQL setup test](../test/payroll-setup-postgres.e2e-spec.ts) covers setup approvals and calendar rollover. The [PostgreSQL enrollment test](../test/payroll-enrollment-postgres.e2e-spec.ts) exercises the illustrative salary, pre-submission blockers, returning an enrollment, effective-date activation, opening a period and replacing an active enrollment. Run these on a dedicated scratch database after migrations and the system seed.

## Employee self-service finance

My Finance shows the current business month in the Africa/Dar_es_Salaam time zone. A published payslip takes precedence over the estimate. The estimate uses effective approved compensation and, where the active enrollment can be simulated, the existing payroll preview. Published statements supply historical earnings and payment information. Approved compensation changes appear separately from paid amounts.

| Action | Endpoint | Required permission |
| --- | --- | --- |
| Publish an already-approved monthly statement | `POST /api/payroll/payslips/published` | `payroll:payslips` |
| Record a payment outcome from an external payroll or bank process | `PATCH /api/payroll/payslips/published/:id/payment-status` | `payroll:payments-confirm` |
| Read personal current-month salary and annual history | `GET /api/me/finance/payroll/overview` and `GET /api/me/finance/payroll/history?year=2026` | `payroll:payslips-self` |
| List, preview, and download personal published payslips | `GET /api/me/finance/payslips`, `GET /api/me/finance/payslips/:id`, and `GET /api/me/finance/payslips/:id/download` | `payroll:payslips-self` |

Publish from a trusted payroll export after its totals have been approved. Send one final statement per employee and month with `employee_id`, `period` (`YYYY-MM`), `reference`, `approval_reference`, `confirmed_approved: true`, `currency`, the five salary totals, categorized `lines`, and `payment_status`. A `PAID` statement needs a `payment_date`. Pass money amounts as decimal strings. The API checks totals against the lines and stores the publisher and approval reference. It does not replace an already-published salary with a conflicting submission. Payment updates require a `payment_reference` and leave the published salary and lines intact.

The employee endpoints derive the company and employee from the authenticated session and serve private PDFs generated from the published statement. Historical statements from before the rebuild require a verified source export with the employee and company mapping before they can be published into My Finance.
