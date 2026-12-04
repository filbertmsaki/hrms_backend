# Payroll enrollment, validation and activation

Company setup is described in [Payroll setup](payroll-setup.md). Use the intended payroll date in the setup overview, complete the blocking items, and have company reviewers approve the applicable configuration before preparing enrollments.

## Employee enrollment

Open Payroll → Enrollment or Payroll & compensation on an employee's profile. A payroll profile, a registered employee, or a salary record alone does not make an employee eligible. Select the calendar, payroll start date and an approved salary effective on that date. Payroll inherits the mapped position grade, salary components, employee accounting information and usable bank details where available. Corrections to salary and component overrides use Employee Management's salary approval process.

The wizard saves proposed tax, membership, allocation and authorized adjustment details on the enrollment. Effective-dated memberships and the current payroll profile are applied at activation. Keep statutory verification or exception references with the proposed membership. Bank account verification and tax identification verification are maintained in Employee Management. The API masks identifiers, and the bank account and enrollment input payload use field encryption when the environment has field encryption enabled.

The first-period simulation combines salary structure and statutory calculations with authorized adjustments and due installments from Employee Finance. The preview is a full-month estimate. It caps installments at the outstanding balance and does not post or reserve recoveries. The statutory preview uses verified company settings and applicable employee information.

## Review and activation

1. Run the simulation and resolve every blocking check. The backend repeats validation on submission.
2. Reviewers use Payroll → My approvals. Each submission keeps the workflow levels and a fingerprint of the material information reviewed. Approvers can approve, reject, or return an enrollment for correction. A different person must decide each level, and the preparer cannot approve.
3. A material change requires submission and approval again. HR can withdraw a pending or approved enrollment to edit it or cancel it before activation. Records approved before this workflow was available need fresh review before activation.
4. Future approvals remain scheduled through the day before the effective start. The scheduled job evaluates due records in the Africa/Dar_es_Salaam time zone. It revalidates before activation, records failures for follow-up, and closes any previous active assignment on the day before a replacement takes effect. The replacement and profile updates happen in the same transaction.
5. In Payroll → Activation, authorized users can review readiness, put assignments on hold, release holds, or end assignments. An open period protects affected enrollment dates. Review the effective assignments and blocking checks for the period before opening it.

The default Alliance workflow uses the HR Officer for preparation, with separate HR review, finance review and final authorization levels. Configure named reviewers or company roles and assign distinct eligible people. The enrollment workflow can only approve directly with no active workflow when the company explicitly disables the approval requirement.

## API and verification

| Area | Endpoint |
| --- | --- |
| Employee enrollment and available salary or bank options | GET /api/payroll/enrollments/employee/:employeeId and GET /api/payroll/enrollments/employee/:employeeId/options |
| Prepare or edit an enrollment | POST /api/payroll/enrollments and PUT /api/payroll/enrollments/:id |
| Simulate and submit | POST /api/payroll/enrollments/:id/preview and POST /api/payroll/enrollments/:id/submit |
| Review | GET /api/payroll/enrollments/approvals/mine, with approve, reject and return actions on the enrollment |
| Withdraw or cancel | POST /api/payroll/enrollments/:id/withdraw or /cancel |
| Validate, activate, hold, release or end | /api/payroll/activation/enrollments/:id with the applicable action |
| Evaluate or open a period | GET /api/payroll/activation/periods/:id/readiness or POST /api/payroll/activation/periods/:id/open |

Request fields use snake case. Responses use camel case. Money uses decimal strings and effective dates use YYYY-MM-DD. Changes to an existing enrollment can supply expected_version for conflict detection. Finance previews never change the underlying employee loan schedule. Pay runs, payments, remittances and accounting journals are separate work.

The [PostgreSQL setup test](../test/payroll-setup-postgres.e2e-spec.ts) covers setup approvals and calendar rollover. The [PostgreSQL enrollment test](../test/payroll-enrollment-postgres.e2e-spec.ts) exercises the illustrative salary, pre-submission blockers, returning an enrollment, effective-date activation, opening a period and replacing an active enrollment. Run these on a dedicated scratch database after migrations and the system seed.
