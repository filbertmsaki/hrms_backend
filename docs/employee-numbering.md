# Employee numbering

Company administrators configure **Employee Number Prefix** under **Structure → Employee numbering**. Use 2–20 ASCII letters or digits. The application saves the prefix in uppercase and displays the next number before saving. A company starting from 1 receives a number ending in `0001`. The counter continues from `9999` to `10000`.

Registration, invitation acceptance, and employee imports use the same backend allocator. The preview uses that allocator’s formatting with a read-only view of the company counter. PostgreSQL increments the company’s `bigint` counter inside the employee creation transaction. A committed number stays consumed when an employee leaves, moves to a different status, or is removed. The employee’s existing number and sequence survive a prefix change. Previously used prefixes remain reserved to their company. Company-wide numbering permission is required to change the prefix.

Employee numbers in import files identify existing employees and connect records within the file. The system assigns numbers when it creates new employees. For intercompany transfers, the receiving reviewer may register a new profile for an employee with an active receiving-company account, subject to company-wide employee creation permission. Registration assigns the receiving company’s next number. Existing receiving profiles keep their assigned number. The handoff links the separate employee IDs and records each company’s number in employment history when it completes.

## Database transition

`1799000260000-StandardizeEmployeeNumbers` is a forward migration. It leaves the previously applied baseline migration and its ledger entry intact. Fresh installations finish with a per-company sequence and no default company prefix.

For an existing database on the earlier Payroll Opening schema, complete that release’s approved database transition first. [Payroll Opening migration report](opening-balance/MIGRATION_REPORT.md)

1. Take a database backup and verify the restore in an isolated environment. Review the employee count and the highest previously issued number for each company. Confirm that every employer with existing employees has its approved prefix in the existing numbering settings. The company seeder can optionally initialize its prefix through `EMPLOYEE_NUMBER_DEFAULT_PREFIX`. Other companies receive their prefix through Company Setup.
2. Run the read-only preflight against the restored predecessor database with the normal database environment variables set. Store the output securely because it can include employee numbers.

   ```sh
   node -r ts-node/register/transpile-only -r tsconfig-paths/register src/scripts/audit-employee-number-migration.ts
   ```

   Exit code `2` means the report found blocking data. Resolve missing or invalid numbers, missing or invalid company prefixes, shared current prefixes, and duplicated numeric sequences with HR. A different prefix on a usable historical number is counted separately. The migration will convert that number using the company’s approved prefix. If records share a numeric suffix, obtain an authoritative correction before proceeding.

3. Rehearse the migration with `npm run migration:run`. Confirm that every employee ID is unchanged and the suffix is preserved, including leavers and numbers greater than `9999`. Verify that the next counter is the larger of its previous value and the highest preserved suffix plus one. Confirm that old URLs resolve for authorized users, a biometric punch still resolves through its existing device mapping, and reports show the new employee number on live records.
4. For an approved rollout, drain in-flight employee and payroll imports and pause registration, company setup updates and payroll writes. Repeat the final backup and preflight, run the migration, then deploy the matching backend, web and mobile changes. Obtain fresh import templates and use current employee numbers in new HR files. Rollback after a live rollout requires the matching database backup and application versions.

## Integration

| Area | Behavior |
| --- | --- |
| Company setup, employee registrations, invitations and bulk imports | Company-scoped permission and one transaction-safe allocator. Manual overrides and configurable padding are retired. Imports use the company prefix and preserve links within a workbook. |
| Employee portal, web profile and mobile | The employee number is display text. The employee ID is used for data requests and remains stable. The profile endpoint resolves exact former numbers within the caller’s company and employee scope. |
| Transfers, promotions, branches, departments, terminations and retirement | Ordinary changes keep the employee number. Intercompany handoffs link separate employer records, with an independent number for new receiving profiles. |
| Attendance, shifts, access control and biometrics | Device identifiers and device mappings keep their original values. Linked mappings take precedence. Attendance can still resolve a former HRMS number when an explicit device mapping is absent. Unlink decisions still take precedence. Live organization and access-group labels migrate by employee ID. |
| Payroll, finance, leave, contracts, training, performance and reporting | Live views and exports read the employee record and use the current number. Imports use employee numbers as lookup keys. Recognized external payroll numbers retain their own mapping. Previously issued documents, posted payroll snapshots, and raw upload files retain their original evidence. |

The migration adds prefix ownership and employee number history, removes configurable padding, and protects employee numbers against ordinary updates. The old employee numbers remain as company-scoped aliases tied to the same employee IDs. Existing published payroll and access audit evidence remains available under its original identifiers. New registrations and imports use the new format.

## Verification on 19 December 2026

| Check | Result |
| --- | --- |
| Fresh install | Local PostgreSQL applied 369 migrations. System and company seeders completed and provisioned 13 company roles. A seed-supplied prefix started at 1. The retired override permission was absent. |
| Upgrade rehearsal | On an isolated predecessor copy, preflight reported a malformed number. Separate validation confirmed that missing prefixes and duplicate numeric sequences also block conversion. After correcting the synthetic fixture, migration converted four employees across two companies without changing employee IDs. It retained all four former numbers, including `SOURCE/10000`, and left the existing device identifier intact. The two next counters were `10001` and `151`, preserving a previous high-water mark above the last employee still present. |
| PostgreSQL workflows | Three tests passed across employee numbering and payroll opening. They covered concurrent registration, required and unique prefixes, employees leaving or being removed, rollback, independent company sequences, continuation past `9999`, historical profile links, receiving-company registration, and payroll opening imports. Concurrent registration also required serializing the separate account-number allocation shared by user creation and employee imports. |
| Backend, import and attendance | The NestJS production build passed. 61 backend tests passed across the employee import services and attendance employee resolver. |
| Web and mobile | The Next.js production build and 33 web unit tests passed. Three Chromium tests covered prefix settings and previews on desktop and mobile. The Expo Android TypeScript check and offline Android bundle export passed. |

The database changes were verified against local test data. An existing UAT or production database still requires its own restored-backup preflight and reconciliation. Existing records without a reliable numeric suffix require an approved correction before migration. Attendance was verified against stored test mappings. Device-side checks need the employer’s configured hardware.
