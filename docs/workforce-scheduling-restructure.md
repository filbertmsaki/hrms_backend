# Attendance and workforce scheduling restructure

## Baseline and dependency audit

The workspace contains independent backend and web/Expo repositories. The source baseline was backend `e518cd4d` and frontend `f78a823` on `uat`. The frontend working tree already had changes to attendance-period and responsive tests, the periods view, toolbar, and four shared UI controls. Those edits are part of the working baseline.

The local development PostgreSQL catalog was inspected in a read-only transaction. It had 358 public base tables and its latest recorded migration was `AddEmployeePayrollComponentChanges1798820000000`. Several source migrations, including attendance closing and scoped assignments, had yet to run there. Seven inspected attendance and scheduling tables were empty. These counts cover only those local tables. They do not establish the contents of UAT or production.

| Area | Current structures and dependencies | Classification and target |
| --- | --- | --- |
| Shifts and breaks | `shifts`, `shift_breaks`, `ShiftsService`, `ShiftBreaksService`, schedule-definition API and web setup, company bootstrap, onboarding, daily resolver and payroll snapshot. Company code/name uniqueness excludes soft-deleted shifts. | Working for single spans and paid/unpaid breaks. Calculation settings duplicate policy. Preserve IDs, map existing spans and breaks to versioned shift intervals, and reconcile policy differences before removing calculation columns. |
| Work schedules | `timetables`, `timetable_days`, `timetable_day_shift_options`, `timetable_rotations`, `timetable_rotation_rules`, `timetable_holiday_rules`. Definitions power the generation service, calendar and preview APIs, onboarding and setup, leave and self-service indirectly. Day options can represent alternatives. | Duplicate schedule shapes and time fields. Preserve alternative options separately from simultaneous shifts. Migrate weekday schedules and repeating cycles to effective-dated Work Schedules with explicit off days and reusable shifts. |
| Attendance policy | `attendance_policies`, company config, setup wizard, scoped policy selection, checkpoints and punch validation, retention/privacy settings, reports and calculation cron. Shift and timetable rows can override policy rules. | Partially centralized. Preserve source, privacy and correction controls. Resolve rules from an effective policy version. Move compensation rules to Payroll. Track mandatory limits separately from company choices. |
| Holiday calendar | `holiday_groups`, `attendance_holidays`, timetable holiday rules, branch-scoped holidays, leave policies and holiday catalog, web settings and Expo. | Shared persistence with different resolution paths. Preserve provenance, holiday group and branch applicability and leave inclusion rules. Work Schedule needs to reference the applicable calendar. |
| Assignments | `employee_timetables`, `shift_assignments`, `attendance_scope_assignments`, `timetables.is_default`. `TimetableScheduleGenerationService` and `AttendanceScheduleResolverService` read them. Web and onboarding expose several write paths. The scoped SQL checks overlaps within one scope reference, and resolves current department, branch and access-organization memberships. | Duplicated. The organizational precedence is only applied after several legacy choices. Multiple matching department scopes can silently pick the newer assignment. Access Control permits one access organization per employee, which differs from the target workforce groups. Migrate valid data into one date-effective scope model and resolve ambiguous results before cutover. |
| Overrides and rotation | `shift_schedules` can cover date ranges. `employee_work_schedules` has one employee/day roster row and a published lookup index. `AttendanceRotationService` publishes Saturday rest and handles date-specific approved requests; the schedule audit records actions and the service calls notifications. | Duplicated. Separate drafts from approved overrides and preserve rotation execution and decision history. Convert overlaps to explicit conflicts or audited replacements. Verify staffing across on-site, remote and external activity. |
| Employee lifecycle and organization | `employees` holds hire/exit dates and current branch/department; `employee_departments`, access-organization membership, employment history, employee movements, intercompany employment, onboarding, employee status changes and offboarding affect the schedule or population. Onboarding writes legacy timetable and shift assignments. Employee purge references attendance tables directly. | Required. Centralize eligibility and date-effective organization lookup. Migrate onboarding writers and keep company transfer evidence. Add every new employee FK to the scoped deletion and retention review. Do not infer historical memberships solely from current associations. |
| Daily resolution | `AttendanceScheduleResolverService` calculates a view from schedules, shifts, holidays and policy. `EmployeeWorkSchedule` represents a roster row. Leave and official duty are applied later in summary processing. Resolver callers include web/mobile self-service, leave duration and exit calculations, training, work activity eligibility, device processing and summary calculation. | Partial and internally duplicated. Persist one daily schedule per company, employee and date. Record base scheduled intervals, effective obligations, applicable source and config versions. Keep approved exceptions and worked time distinct. |
| Leave and workforce activity | Leave duration and exit history call the schedule resolver. Leave balances and return reports also read attendance evidence. Official-duty/business trips use `attendance_business_trips`; work activity and field check-in have their own evidence, and WFH has a separate approval record. Training checks the work schedule. | Required. Leave and Official Duty retain ownership of their approvals. Consume dated exception intervals through one daily resolver. Preserve original work hours on paid or unpaid leave and reconcile approval, cancellation and amendment. Classify training once when it already produces official duty. |
| Devices and validated punches | Access Control manages devices, access organizations, mappings, credentials and door schedules. Hikvision polling/queue jobs write original logs, then device identity/direction services validate them, and ingestion writes processed events and notifies employees. Mobile/Web write `attendance_mobile_punches` with primary-device, checkpoint, GPS, Wi-Fi, review, evidence and retry rules. CSV/XLSX import queues through processing. | Required and partially converged. Preserve source records, unmatched history, mappings and credential workflows. Keep physical authorization independent. Normalize validated inputs to the same processing contract with source identity and idempotency keys. |
| Processing and corrections | `attendance_daily_summaries` has a unique company/employee/date key, composite status and separate status dimensions. It reads device/import events, approved mobile punches, approved leave and official duty. Processing and recalculation jobs run from crons and APIs. HR adjustments and employee corrections have audit, evidence and approval dependencies. | Partial. Active-day absence can leak through status fields. The engine uses one expected span and pairs punches, with limited interval and partial-exception support. Preserve source IDs and period evidence. Use a central closure boundary, independent statuses and one safe recalculation path. |
| Closing and Payroll | `attendance_periods`, `attendance_period_actions`, `attendance_period_snapshots`, `attendance_payroll_inputs`; snapshot/lock triggers protect summaries and adjustments. Payroll enrollment reads transferred records for unpaid leave, absence and approved overtime. An overtime query can also read live approved payroll requests. | Working foundation, partial handoff. Reuse the immutable snapshots, permission checks, lock and transfer reference. Complete the metric contract and migrate remaining live input paths after reconciliation with employee settlements and old payroll runs. |
| Employee and manager portals | The self-service controller serves attendance today, history, punches, schedule and correction requests. Manager self-service, HR dashboards and readiness views use their own data access routes. Web uses `admin-api.ts` and `employee-api.ts` collections; Expo `src/lib/api.ts`, attendance screens and shift screen consume schedule/history and own offline queue and device flows. | Required. Both clients should display the same schedule and status contract. Rework navigation and scoped team views alongside API cutover. Preserve enrollment and offline idempotency. |
| Notifications and approval | Self-service approval, HR notifications/listeners, scheduled reporting, device sync alerts, rotation/schedule decisions, notification preferences and notification outbox. Employee import has a separate durable outbox pattern. | Partial. Reuse the existing approval decisions and notification channels. Persist schedule invalidation with the original transaction or reconcile it from a durable event. Give notifications stable keys across retries. |
| Reports, exports, performance | Attendance report service, preflight and snapshots, PDF/XLSX/CSV, scheduled reporting registry and jobs, Analytics SQL against daily summaries, HR and management dashboards, KPI achievement code. Leave reports read attendance return evidence. | Required. Move report filters and KPI consumers to authoritative status and closed metrics. Retain existing report names and delivery definitions where valid. Verify that authorized exclusions cannot become absence or an automatic performance penalty. |
| Permissions and configuration seeds | Permission and company role catalogs, canonical permission migrations, `HrAccessService`, nav permission maps, the setup wizard, company initialization and `companies/templates/attendance.ts`. | Partial. Audit API access by actor and scope. Map old permission grants before their removal. Split reusable patterns from the Alliance-specific 44-hour week, Saturday rest rule, checkpoints and calendar. Preserve operator edits in seed retries. |

The significant database keys to preserve are the unique summary and roster company/employee/day keys, timetable day and rotation index uniqueness, timetable shift option uniqueness, the period snapshot primary key, the payroll-to-snapshot FK and the shared period-lock advisory lock. Composite tenant keys and database-enforced overlap protection are still required for the target models. Physical access tables and raw event retention are independent of the scheduling migration.

The [database inventory](workforce-scheduling-schema.md) lists the inspected columns, constraints, indexes and triggers for 68 tables in the migrated test schema.

## Target contract and migration order

1. Keep Shifts, Work Schedules, Attendance Policies and Holiday Calendars as company-owned masters. Store immutable effective versions and reference their IDs from each resolved day. Interpret dates in the Work Schedule's IANA timezone, record attendance timestamps in UTC and distinguish expected, elapsed, credited and payable time.
2. Resolve one applicable Schedule Assignment in the order employee, group, department, branch, company. Evaluate organization memberships and employment as of the work date. The selected Work Schedule provides the rotation anchor and explicit cycle day. Attach one effective policy after validating company ownership. Flag ambiguous same-priority records and missing configurations.
3. Apply approved Schedule Overrides in the same write path for manual changes, rosters, swaps and rest rotations. Preserve base intervals alongside effective attendance obligations. Leave and Official Duty contribute approved intervals from their own records. Use a unique company/employee/work-date key for Employee Daily Schedules.
4. Combine validated punches with the employee's daily schedule. Keep provisional operational statuses separate from closed attendance and payroll evidence. Close Attendance Periods only after review. Snapshot all approved metrics and transfer a version once into the matching Payroll Period.
5. Start migration with company-scoped mappings from each legacy ID and read-only conflict reports. Reconcile missing references, same-priority assignments, overlapping overrides, policy disagreements and unknowable historical membership before enforcing constraints. Keep original attendance and approved payroll evidence. Compare legacy and target daily schedules and payroll totals in a restored, representative database before moving writers.
6. Move configuration, onboarding, assignment and roster writes to the target APIs. Update the resolver and batch jobs, then switch attendance, leave, official duty, payroll, reports, web and Expo readers. Recalculate affected open dates only. Preserve locked periods and snapshot versions. Invalidate through durable jobs and hold the period lock during record changes.
7. Remove legacy routes, permissions, services and storage after source references, schema references, coverage and reconciliation pass. Before removal, rollback can switch readers and writers back to reconciled legacy data. After removal, rollback requires a verified backup and replay of post-cutover records from the retained audit and source logs.

## Verification limits

The local database catalog is an older development baseline. Validate fresh migrations in an isolated database, then separately validate a representative populated upgrade. Do not apply migrations, seed, or reset any existing database based on the local counts. Discretionary overtime configuration does not establish statutory compensation treatment. Use validated jurisdiction-specific rules before activating the corresponding policy.

## Implemented foundation

- Company-wide recalculation selects eligible employees from employment records, including employees without linked user accounts or punches. The scheduled job also creates missing summaries before the regular policy calculation time. It records missing configurations as processing exceptions. Attendance and timetable lookups use the employee's company as the tenant boundary.
- Calculation keeps a missed arrival pending until the processing window closes. It exposes overdue check-in in the arrival dimension. Missing checkout exceptions also wait for closure. Period review rejects unfinished absences from earlier processing versions, and its date checks respect the company's configured timezone.
- `attendance_daily_summaries.schedule_snapshot` stores planned hours and effective attendance obligations under the existing company, employee and date key. Recalculation preserves summary IDs and skips equivalent updates. `POST /attendance/processing/run-range` uses `rebuild_summaries` for in-place recalculation. The former `force_rebuild_summaries` request field was removed. The existing period trigger protects these snapshots when locked. Period approval and transfer include them, and Payroll uses the original scheduled minutes for partial unpaid absence calculations when available. Existing transferred results are retained.
- The employee schedule API uses the central resolver for scoped assignments, roster overrides and recurring schedules. It restores planned hours from persisted snapshots for locked dates. Web and Expo consume the corrected pending and overdue states. Day boundaries, shift times and short-leave times use a shared IANA wall-time conversion. Repeated wall times use the first occurrence and skipped wall times advance by the size of the clock change.
- Scoped assignments now enforce same-company shift, schedule and policy references in PostgreSQL. Two date-range exclusion constraints protect schedule and policy assignments within a scope. Resolution surfaces same-priority conflicts across applicable scopes.
- Original device logs, imports, correction approval, existing Saturday rotation, attendance snapshots and handoff identities continue to use their existing storage and routes. No attendance table or column was removed, and existing historical summaries were left intact during migration.

## Staged deployment and recovery

1. Back up the target PostgreSQL database and restore a representative populated copy. Record existing migration history and check for cross-company configuration references, overlapping `attendance_scope_assignments` date ranges at the same scope, and ambiguous shared group memberships. Confirm the migration role can install `btree_gist` or that the extension is already installed. The integrity migration stops if existing data violates the new constraints.
2. Run the source migrations using `npm run migration:run` against the restored environment. Verify locked summaries, corrections, period snapshots, device events and payroll inputs reconcile to the backup. Check dry runs for an employee with no punches, a date range crossing a daylight-saving change, an approved leave day and a locked period.
3. Once the restored upgrade and tenant checks pass, apply the backend schema migrations before deploying the backend binaries. Deploy web and Expo together with the backend contract when practical. Rebuild verified open attendance dates affected by the change. Leave previously locked periods and payroll handoffs intact.
4. For application rollback, restore the prior backend and clients and keep the additive schema in place while investigating. An authorized schema rollback can remove the assignment constraints independently. Export or retain new schedule snapshots before reverting the snapshot migration. Retain the shared PostgreSQL extension because other schema objects may use it.

Use this read-only preflight on a restored database that already has `attendance_scope_assignments`. Every returned assignment pair requires reconciliation before adding the exclusion constraints.

```sql
SELECT a.company_id, a.scope_type, a.scope_id, a.id AS earlier_id, b.id AS later_id
FROM attendance_scope_assignments a
JOIN attendance_scope_assignments b
  ON b.company_id = a.company_id AND b.scope_type = a.scope_type
 AND b.scope_id = a.scope_id AND b.id > a.id
 AND daterange(a.effective_from, a.effective_to, '[]')
     && daterange(b.effective_from, b.effective_to, '[]')
WHERE (a.policy_id IS NOT NULL AND b.policy_id IS NOT NULL)
   OR (COALESCE(a.shift_id, a.timetable_id) IS NOT NULL
       AND COALESCE(b.shift_id, b.timetable_id) IS NOT NULL);
```

The employee schedule response includes `timezone`, `policy_id` and `expected_work_minutes` on each day. The `schedule_snapshot` object, when available, contains `scheduled` and `attendanceObligation` with UTC boundaries and working minutes. Attendance History and Attendance Today also expose the stored snapshot. Reviewers see `PENDING` attendance before the processing cutoff and `OVERDUE_CHECK_IN` after arrival grace. A pending row blocks period approval.

After the upgrade, inspect grandfathered override collisions before retiring the source writers. The initial migration preserves existing overlapping publications for reconciliation.

```sql
SELECT a.company_id, a.employee_id,
       a.origin AS first_source, a.origin_id AS first_source_id,
       b.origin AS second_source, b.origin_id AS second_source_id,
       daterange(a.effective_from, a.effective_to, '[]') *
       daterange(b.effective_from, b.effective_to, '[]') AS shared_dates
FROM workforce_schedule_overrides a
JOIN workforce_schedule_overrides b
  ON b.company_id = a.company_id AND b.employee_id = a.employee_id
 AND b.id > a.id
 AND daterange(a.effective_from, a.effective_to, '[]') &&
     daterange(b.effective_from, b.effective_to, '[]')
WHERE a.revoked_at IS NULL AND b.revoked_at IS NULL
ORDER BY a.company_id, a.employee_id, shared_dates;
```

## Verification completed

- Applied the repository migrations on a scratch PostgreSQL database. Restored and upgraded an older synthetic schema archive in a second scratch database. Reverted both new migrations there, seeded nine affected tables including a roster, a locked attendance snapshot and a payroll handoff, reapplied the migrations and compared the records exactly.
- Passed 36 attendance API and PostgreSQL integration tests covering closing, snapshot preservation, handoff, import, reporting and assignment constraints. Passed the focused backend regression suites, 11 web unit tests and the Chromium period-review workflow. Web and Android type checks passed.
- The broader backend rerun passed all 371 tests across 57 suites with a 20-second per-test timeout. Three QR tests had exceeded the five-second default on the first run. The backend type check also passed.

## Restructure implementation

| Area | Implemented behavior |
| --- | --- |
| Configuration | Shift, work schedule and attendance policy changes create immutable revisions. Work-date resolution reads the applicable revision. The migration captures existing configuration as a historical baseline. |
| Schedule resolution | The assignment view applies precedence across scoped, direct shift and work schedule assignments. Published manual, roster, rotation and schedule-request overrides resolve through one durable store. PostgreSQL rejects new overlapping published overrides. |
| Organization | Workforce groups and effective memberships have their own storage. Schedule and holiday selection use dated department and branch information. The migration reconstructs available primary organization changes from applied movement snapshots. |
| Daily schedule and attendance | The unique daily record stores schedule and obligation intervals, configuration and override identities, timezone, and planned minutes. Locked schedules are read from the saved snapshot. The engine supports split intervals, unpaid gaps, timed official duty, pending arrivals and delayed absence finalization. |
| Cross-module invalidation | PostgreSQL records durable recalculation jobs when approved leave, official duty, remote work, assignments, group memberships, organization, holidays, overrides or configuration change. Jobs deduplicate pending ranges, retry failures and process open summaries. |
| Rest-day rotations | Company, branch, department and workforce group scopes support configurable days, frequency, staffing and employee quotas. Branch and department operations enforce both scope and employee access. Publish and swap validate eligibility, retain audit history and persist notification outbox events in the same transaction. |
| Payroll | Closing snapshots include planned, actual and credited minutes, leave, duty, lateness, early departure, approved overtime and adjustments. Payroll reads locked attendance inputs for overtime and uses original planned minutes to prorate partial unpaid leave. |
| Web and Android | Attendance navigation groups operational work, scheduling, period review, configuration and reports. Shift setup edits working intervals. The schedule previews display each working session, and Android uses the server's current punch session. |
| Alliance seed | The standard configuration uses weekday Full Day and Saturday Half Day shifts, the 44-hour office schedule and a company assignment when eligible. The seed reuses an existing named standard policy and protects active operator configuration. |

## Acceptance items identified before the production-readiness work

See the [production-readiness report](workforce-scheduling-release.md) for the current implementation and release gates. The following items record the baseline before migrations `1799000036000` through `1799000041000`.

- The legacy cutover below moves the active assignment and schedule entry data to shared storage. Retiring compatibility routes, permissions, and rollback tables still requires reconciliation on a representative target restore.
- Existing locked snapshots remain valid. The baseline has only the configuration and organization history available in source records. Authorized future-dated configuration revisions, full historical employment eligibility, versioned holiday calendars and a separate daily schedule covering dates before attendance materialization still require work.
- Multiple intervals within one shift are supported. Independently assigned shifts on the same day, jurisdiction-specific maximum-hours and rest rules, standby arrangements, night premiums, and full statutory payroll rules still require implementation and policy verification.
- The web navigation and scheduling screens are updated. A dedicated overview, nested management of breaks and schedule days, migration of the full role catalog, and detailed verification of every downstream report, manager, KPI and training workflow are still open.
- Complete acceptance on a representative target restore before cutover. It includes approval and payroll reconciliation, live biometric and device testing, real Android and browser role testing, and confirmation of the active Alliance calendar, checkpoints and staffing rules.

The reversible application rollout uses the new schema with the existing source tables. Keep the schema during an application rollback. Reverting the rest-day rotation migration after publishing a non-department rotation requires retaining or exporting those records first.

## Restructure verification

- Applied 294 migrations through `1799000032000` to a fresh PostgreSQL database and to a restored synthetic baseline. The seeded upgrade retained matching fingerprints across nine tables, including daily summaries, period snapshots, payroll inputs and schedules. The shift comparison excluded the newly added working interval field.
- Reverted and reapplied all ten restructure migrations on the empty scratch database. Both preflight queries completed against the restored synthetic database.
- Passed 42 attendance API and PostgreSQL integration tests across the reporting, endpoint and closing suites. The closing suite covers configuration history, override conflicts, organization history, durable invalidation, scoped rotations, snapshots, and payroll handoff.
- The full backend Jest run passed 2,393 tests across 299 suites, with 47 tests skipped.
- Passed the backend, web and Expo type checks and all 1,155 web unit tests. Chromium exercised period review, approval, lock and transfer, and publishing an adjusted rest day within the available scope. The split-shift regression passed with the daily summary suite.
- The Alliance system and company seed passed on scratch PostgreSQL. Replaying it in the same rollback-only transaction produced the same two shifts and the same single company assignment.

## Legacy assignment and override cutover

Migrations `1799000033000` through `1799000035000` create writable `workforce_assignments` and `workforce_schedule_entries` stores. They preserve IDs by origin, effective dates, rotation settings, draft rows, published override history, and attendance and payroll snapshots. The previous assignment and schedule tables become writable views over those stores. Empty rollback tables retain the old schema for migration reversal. Existing permission keys retain their separate shift, work schedule, and roster grants.

The migration interprets timezone-free legacy creation and update timestamps as UTC, consistent with the existing override history backfill. Effective work dates retain their local date values.

Onboarding and default employee scheduling use the shared assignment writer under the employee transaction. Explicit onboarding shifts create assignments. Retrying an onboarding request can reuse a matching assignment or a previously provisioned override. New roster publications and rotation changes use the shared schedule entry store.

The Schedule Assignments workspace uses `/api/attendance/assignments` to list active assignments, review overlaps, and record end dates or deactivations. Reconciliation holds the period lock, rejects changes that touch locked periods, and logs the actor, reason, and before and after states.

Exact duplicate legacy assignments are deactivated with a `CUTOVER_DUPLICATE` audit record. The migration preserves the existing priority for other overlaps. The following views report the remaining legacy collisions for administrators with the relevant access.

```sql
SELECT * FROM workforce_assignment_conflicts ORDER BY company_id, employee_id, shared_dates;
SELECT * FROM workforce_override_conflicts ORDER BY company_id, employee_id, shared_dates;
```

On the restored target, capture row counts by origin and existing department and payroll evidence before migration. Confirm that employee, shift, and work schedule references are tenant-consistent and repair invalid ranges found by the new constraints. Compare the resolved schedules and locked payroll outputs for representative workers. Review remaining collision rows before removing compatibility grants or routes.

This preflight lists direct source rows that need repair before the storage migration.

```sql
WITH sources AS (
  SELECT 'shift_assignments' AS source, id, company_id, employee_id, shift_id,
         null::integer AS override_shift_id, null::integer AS timetable_id,
         effective_from, effective_to FROM shift_assignments
  UNION ALL
  SELECT 'employee_timetables', id, company_id, employee_id, null, null, timetable_id,
         effective_from, effective_to FROM employee_timetables
  UNION ALL
  SELECT 'shift_schedules', id, company_id, employee_id, shift_id, override_shift_id, null,
         effective_from, effective_to FROM shift_schedules
  UNION ALL
  SELECT 'employee_work_schedules', id, company_id, employee_id, shift_id, null, timetable_id,
         schedule_date, schedule_date FROM employee_work_schedules
)
SELECT a.source, a.id, a.company_id
FROM sources a
WHERE a.effective_to < a.effective_from
   OR NOT EXISTS (SELECT 1 FROM employees e WHERE e.company_id=a.company_id AND e.id=a.employee_id)
   OR EXISTS (
     SELECT 1 FROM unnest(ARRAY[a.shift_id,a.override_shift_id]) AS ref(id)
     WHERE ref.id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM shifts s WHERE s.company_id=a.company_id AND s.id=ref.id
     )
   )
   OR (a.timetable_id IS NOT NULL AND NOT EXISTS (
     SELECT 1 FROM timetables t WHERE t.company_id=a.company_id AND t.id=a.timetable_id
   ))
ORDER BY a.company_id, a.source, a.id;
```

Application rollback retains the shared stores and compatibility views. Schema rollback restores the original source rows from shared storage and preserves their IDs, including rows created since cutover. Export or retain inactive scoped assignments before schema rollback because the prior scoped model has no inactive status.

Verification covered migration, rollback and replay on a seeded PostgreSQL copy with duplicate assignments, non-identical overlaps, and draft and published roster rows. The PostgreSQL attendance suites passed, including onboarding retries, compatibility writes, and rejection of reconciliation during a locked period. The 88 onboarding and employee creation tests passed. Chromium verified the admin reconciliation through the shared API.
