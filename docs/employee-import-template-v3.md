# Employee import template v3 (2026-12-18)

Template schema version `3.0`.

Scope: the employee import loads every employee with their core data. Payroll details (TIN, NSSF, bank) come
through the **payroll import**, which is a separate feature.

Code:
- `backend/src/modules/hr/employees/import/employee-import.service.ts`: template, parsing, validation, processing
- `backend/src/modules/users/users.service.ts` and `employee-import-placeholder-email.util.ts`: accounts for employees without an email
- `backend/src/modules/mail/mail.service.ts`: never sends to placeholder addresses
- `backend/src/database/migrations/1799000240000-AddEmployeeImportLeaveAdjustmentSource.ts`
- `frontend/src/components/dashboard/employee-import-view.tsx`, `frontend/src/lib/admin-api.ts`

---

## 1. Decisions

| # | Decision |
|---|---|
| D1 | Annual Leave Balance is imported only when employees are migrated as **Active** ("Existing staff"). New hires get their balance from the leave policy. |
| D2 | National ID, TIN and NSSF are removed. They belong to the payroll import. |
| D3 | One optional **Probation End Date** column is kept for migrated staff still on probation. |
| D4 | Hire Date, Branch, Department and Position are **required** for new employees. |
| D5 | **Email or Phone Number** is required on each row (not Email alone), so that employees without an email can be loaded. See §5. |
| D6 | Unknown columns are **ignored with a warning**, not a reason to reject the file. |

---

## 2. The template (20 columns)

Headers are Title Case. Matching ignores case, spaces, underscores, punctuation and a trailing `*`, `(Required)` or
`(Optional)`. The old snake_case headers (`first_name`, `employment_date`, `branch_code`, …) and a few common names
(`Sex`, `DOB`, `Mobile`, `Staff Number`, …) are accepted as aliases.

| # | Header | Required | Format and rules | Example | Saved to |
|---|---|---|---|---|---|
| **Personal details** ||||||
| 1 | First Name | **Required** | Text, max 100 | Amina | `employees.first_name` |
| 2 | Middle Name | Optional | Text, max 100 | Juma | `employees.middle_name` |
| 3 | Last Name | **Required** | Text, max 100 | Mollel | `employees.last_name` |
| 4 | Gender | **Required** | Male / Female (M and F accepted) | Female | `employees.gender` |
| 5 | Date of Birth | Optional | DD/MM/YYYY, not in the future, before the Hire Date | 14/02/1990 | `employees.date_of_birth` |
| 6 | Nationality | Optional | Text, max 100 | Tanzanian | `employees.nationality` |
| 7 | Email | Email **or** Phone | Valid email, unique in the file; it is the sign-in | amina.mollel@example.co.tz | user login + work contact |
| 8 | Phone Number | Email **or** Phone | Digits, may start with +; Text cell | +255712345678 | work contact |
| **Job details** ||||||
| 9 | Employee Number | Optional | Text, max 50. Use the current employee number to match existing employees or to reference a manager in the file. The system assigns the number for new employees. | ALC-0142 | Employee lookup |
| 10 | Hire Date | **Required** (new employees) | DD/MM/YYYY, today or earlier | 01/03/2021 | `employees.hire_date`; start of the default work schedule |
| 11 | Probation End Date | Optional | DD/MM/YYYY, after the Hire Date, at most `PROBATION_MAX_TOTAL_DAYS` (365) days from it; new employees only | 31/08/2026 | `employees.probation_*`, `confirmation_due_date` |
| 12 | Branch | **Required** (new employees) | Code from the Branches sheet | HQ | `employees.primary_branch_id` |
| 13 | Department | **Required** (new employees) | Code from the Departments sheet; must belong to the Branch | FIN | `employees.primary_department_id` |
| 14 | Position | **Required** (new employees) | Code from the Positions sheet; must belong to the Department | ACC-OFF | `employees.primary_position_id` |
| 15 | Employee Category | Optional | List (Regular, Temporary, Casual, …) | Regular | `employees.employee_category` |
| 16 | Working Arrangement | Optional | Full Time / Part Time | Full Time | `employees.working_arrangement` |
| 17 | Contract Type | Optional | Permanent, Fixed Term, or Specific Task | Fixed Term | `employees.proposed_contract_type` |
| 18 | Manager Employee Number | Optional | Employee Number of the line manager: an existing employee or another row in the file | ALC-0007 | `reports_to`, through an assignment change |
| **Leave details** ||||||
| 19 | Annual Leave Balance | Optional | Days available today, 0–365, max 2 decimals; Active migration only | 12.5 | leave ledger, see §4 |
| 20 | Sick Leave Balance | Optional | Days available in the active employee’s current leave cycle, 0–365, up to 2 decimal places | 8 | leave ledger, see §4 |

An imported Contract Type appears under **Proposed contract type** on the employee profile and preselects the type when HR starts a new contract. Actual contract records are created through **Employees › Contracts**. Leaving the column blank preserves any previously recorded type.

The xlsx template also has an **Instructions** sheet (each column, its rule and an example, plus general rules), the
reference sheets **Branches**, **Departments** and **Positions**, and a **Lists** sheet behind the drop-downs. Required
headers are yellow; Email and Phone Number are light yellow. Code and number columns are formatted as Text so
leading zeros survive. Date columns use `dd/mm/yyyy` with a date check. Each header has a note with its rule.

## 3. Removed columns

Removed columns are not read. When an old file still has them, the preview shows one warning per group, saying
where to enter the data instead. The rest of the file imports normally.

| Old column(s) | Where it goes now | Reason |
|---|---|---|
| nationality_classification | — | Calculated from Nationality |
| employment_status | "Employees are" option in step 2 | The column could only repeat the option |
| contract_start_date, contract_end_date, fixed_term_contract_reason, fixed_term_details, fixed_term_basis_end_date, task_description, task_completion_conditions | Employees › Contracts | Contracts need pay, clauses and signatures |
| work_permit_*, residence_permit_* | Employee profile | Need a document upload and verification |
| probation_status, probation_start_date, confirmation_date | Probation End Date column, then Employees › Probation | Replaced by one column (D3) |
| access_device_codes, device_employee_number, card_number | Access Control › Access Groups | Bulk assignment exists there |
| shift_code, timetable_code and their effective dates | Attendance › Work Schedules | The company default timetable and shift are applied from the Hire Date |
| national_id, tax_id / TIN, social_security_number / NSSF, bank details | Payroll import | D2 |
| passport_number, address, emergency contact, marital_status, notes | Employee profile / self-service | Easier to complete per employee |
| employment_type (hidden) | Employee Category + Working Arrangement | Duplicated them |
| grade_code, cost_center_code (hidden) | — | Never saved by the old code |

## 4. Leave balances

### Annual Leave Balance

Meaning: the annual leave days the employee has **available on the import date**, in the **current leave year**.
Accrual continues on top of it.

| Rule | Message |
|---|---|
| Blank | Allowed. The leave policy calculates the balance. |
| Not a number | `Annual Leave Balance "abc" is not a number. Enter days, for example 12 or 12.5.` |
| Negative | `Annual Leave Balance cannot be negative. Enter 0 if the employee has no days left.` |
| More than 2 decimals | `Annual Leave Balance can have at most 2 decimal places, for example 12.5 or 12.25.` |
| More than 365 | `Annual Leave Balance cannot be more than 365 days.` |
| Existing employee | `Annual Leave Balance is only imported for new employees. Change an existing employee's balance in Leave Management › Balance Import.` |
| Not an Active migration | `Annual Leave Balance is only imported when employees are migrated as Active. …` |
| No active ANNUAL leave type | `No active Annual leave type (code ANNUAL) is set up for this company. …` |

Where it is saved: in the transaction that creates the employee, `ensureBalanceForEmployee` (ANNUAL type, current
leave year), then `applyManualAdjustment` with mode `SET` and source `EMPLOYEE_IMPORT`. This is the same path as
Leave Balance Import. The value lands in `leave_balances.adjusted_days`, which recalculation keeps, with an adjustment
row and a ledger entry. It is **not** written to `opening_balance_days`, because recalculation overwrites that from
carried-forward days. The idempotency key is `employee-import:<batch id>:row:<row id>:annual-opening`, so a retried
row cannot apply it twice. If saving fails, the whole row rolls back.

The policy's maximum accumulation is not checked at preview: the employee's policy is only known once the employee
exists.

### Sick Leave Balance

Enter the sick leave days each employee has available on the import date. The import applies the value to the current cycle under the employee’s sick leave policy. Enter `0` to record zero available days. A blank leaves the current balance or policy default in place.

For new rows, select **Existing staff (Active)**. For employees already in HRMS, the employee must be active and the importer must have `leave_balances:import`. The company needs an active leave type with code `SICK`. The leave ledger records the adjustment and applies the configured maximum accumulation on credits.

## 5. Employees without an email

**Finding:** a required Email did block employees without an email. Every employee needs a user account, and
`users.email` is unique and NOT NULL. Sign-in is by email only.

**Now:** each row needs an Email **or** a Phone Number.
- Row with an email: as before. The account signs in with that email.
- Row with only a phone number: the employee and an account are created. The account gets an unroutable placeholder
  address (`employee-<random>@no-email.invalid`) and a random password that is never shown, so it **cannot sign in**.
  The preview warns: "No Email: the employee is imported, but cannot sign in until HR adds their email on the
  employee profile."
- When HR adds the real email on the profile, identity sync replaces the placeholder on the user, the same way the
  `+999…` placeholder phone is already replaced. The employee can then reset their password.
- The mail service drops placeholder recipients and skips a message that has none left.
- Two phone-only rows with the same number (last 9 digits) are flagged as duplicates.

## 6. Manager Employee Number

- **At preview**, the number is looked up case-insensitively among existing employees **and** all rows of the
  file, in any position: above, below, or a manager who is also being imported. The row is rejected when the number
  matches nothing, points to itself, or forms a loop (A → B → A). It gets a warning when the manager's own row has
  errors and may not be imported.
- **At import**, managers are linked in a **second pass, after every row has been imported**, so row order does
  not matter. File numbers are mapped to the created employees even when employee numbers are generated (the saved
  number then differs from the one in the file). Rows of the file take precedence over an older employee with the
  same number.
- Each row records the outcome (`manager_assignment`: SET or NOT_SET). A manager that could not be set, for example
  because its row failed, becomes a row warning in the result. Nothing fails silently.

The old code had two silent failures here. With generated numbers, a manager in the same file was looked up by the
saved number and never found. Existing managers were looked up using the rows' own numbers instead of the manager
numbers.

## 7. Bugs fixed, with their regression tests

Tests: `backend/src/modules/hr/employees/import/employee-import.template-v3.spec.ts`.

| Bug | Fix | Test |
|---|---|---|
| A blank header cell shifted every column after it | Headers are mapped to their column number; rows are read by that number | "reads values by column position when a header cell is blank" |
| Leading zeros lost (0712…, 00042) | Text format on code/number columns; values read as text; warning when Excel stored a phone as a number | "formats code and number columns as Text…", "keeps leading zeros in Text cells…", "keeps leading zeros in CSV files" |
| One unknown column rejected the whole file | Unknown and retired columns are ignored with a file warning | "ignores unknown and retired columns with a warning…" |
| Messages used internal keys | Messages use the template headers; each issue carries its `column` | "uses the template header and plain wording…", "explains a missing required column and a repeated column…" |
| Excel serial dates saved as garbage (`45000` → `+044999-12`) | Serials (number or text) are converted | "converts Excel date serials…" |
| Impossible dates rolled over (`2025-02-30` → 2 March) | Calendar round-trip check | "rejects impossible calendar dates…" |
| `03/04/2025` read as 3 March, shifted by time zone | DD/MM/YYYY is read day-first, as UTC dates | "reads DD/MM/YYYY day first" |
| Stored previews hold ISO timestamps | `YYYY-MM-DDT00:00:00.000Z` accepted | "reads Excel date cells and the ISO timestamps…" |
| "Today" was UTC (00:00–03:00 EAT rejected today's hire date) | Today is computed in Africa/Dar_es_Salaam | covered by the date tests |
| Managers in the file not linked with generated numbers; wrong DB lookup | See §6 | "links managers by the number in the file…", "accepts a manager further down the file…" |
| Email blocked employees without one | §5 | the "email or phone" tests, plus `users.service.spec.ts` and `mail.service.spec.ts` |

Other tests in that file cover the template layout, the required job fields, Annual Leave Balance validation and its
ledger call, Probation End Date, and the schema-version guard.

## 8. Import options (frontend)

Step 2 of the wizard asks whether the employees are new hires or existing staff:
- **Employees are:** "New hires (onboarding)" (default) or "Existing staff (Active)". Active needs the
  `employees:change-status` permission. Annual Leave Balance is imported only with Active.

New employees receive numbers from the company sequence. Configure **Employee Number Prefix** under **Structure → Employee numbering** before importing new employees. [Employee numbering](employee-numbering.md)

The preview shows file warnings (ignored columns) in an amber notice above the rows, issue labels use the template
header, and the device summary under each name is replaced by the annual leave days, when given.

## 9. Migration and backward compatibility

- **Database:** migration `1799000240000` adds `EMPLOYEE_IMPORT` to `leave_balance_adjustments_source_enum`.
  Migration `1799000270000` adds the optional proposed contract type to employees. The import tables are unchanged.
- **Old files keep working.** Old headers are aliases, and old columns that are gone produce a warning, not an
  error.
- **Previews made before the deploy** have `schema_version` other than `3.0`. Confirming them is refused ("Upload
  the file again"), and a queued batch of that kind is marked FAILED instead of being imported with old rules.
- **Behaviour changes to tell HR:**
  1. Hire Date, Branch, Department and Position are required for new employees.
  2. Dates are read as DD/MM/YYYY: `03/04/2025` is 3 April.
  3. Contract Type can be imported as a proposal. Contract terms, permits, devices, schedules, IDs and probation status are handled separately (see §3).
  4. Employees without an email can be imported, but cannot sign in until HR adds the email.
  5. In update mode, blank cells never clear an existing value.
- **Hikvision import sync:** no longer scheduled by this import, because device columns are gone. The outbox
  event type and its dispatcher remain, so events already queued still drain.

## 10. Known gaps (not changed here)

- In update mode, `employeesService.update` and `changeAssignment` run without the row's transaction manager, so
  they may commit even if a later step of the same row fails. This was already the case before this change.
- Placeholder addresses are visible in user administration until HR adds the real email.
- The policy's maximum accumulation is not checked against Annual Leave Balance at preview.
