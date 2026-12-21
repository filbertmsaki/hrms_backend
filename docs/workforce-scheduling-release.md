# Workforce scheduling implementation and release report

## Implementation

| Area | Current behavior |
| --- | --- |
| Configuration history | Shifts, work schedules and attendance policies can take the contents of a prepared configuration on a selected future date. Assignments keep the target configuration ID. Holiday and employment changes have date-effective versions. Existing locked attendance keeps its saved schedule. |
| Daily planning | The worker generates the next seven dates in each active company's timezone. Attendance rebuilds save planned work and attendance obligations before reading punches. Plans retain approved leave and duty, configuration versions, working intervals, and independently assigned shifts. Source changes invalidate open plans. |
| Additional shifts and availability | Employee day assignments support shift, on-call and standby records. Duplicate shifts and overlapping availability are rejected. Shift previews check for conflicts with the same and adjacent work dates. Cancellation records the actor and time. Employee web and mobile schedules display working intervals and availability. |
| Working-time policy | A company can set effective dates for daily and weekly limits, minimum rest, consecutive work days, and on-call and standby treatment. Exceptions use stored plans. A company can elect to block attendance closing when a configured rule is breached. Weekly rest evaluates complete plan weeks. |
| Approval workflow | Rest-day rotations proceed from preview to proposal, independent review and publication. Publication revalidates staffing and writes the approved schedule and notification evidence together. The former direct-publish and Saturday-specific paths were retired. |
| Recalculation | Jobs claim an attempt using a PostgreSQL session advisory lock. Another worker can recover a job when the session ends. Attempt fencing prevents an older execution from overwriting a newer result. Failed and partial refreshes retry with a delay and a limit of five automatic attempts. |
| Web operations | Attendance Overview uses the scoped status count endpoint. Working Time and Scheduled Changes are available in Attendance. Shift details contain break management. Work Schedule details contain day management. |
| Payroll | Locking records premium evidence alongside existing overtime, leave, duty and work metrics. Payroll uses the locked transfer and the salary effective on each work date. Working-day proration can use the employee's transferred schedule evidence. Payroll calendars use holiday versions. |

### Payroll configuration

| Component code | Calculation method | Required setup |
| --- | --- | --- |
| `NIGHT_SHIFT_PREMIUM` | `HOURLY_FORMULA` | Hourly multiplier and monthly hours divisor. Qualifying minutes come from punches within a shift marked as a night shift. |
| `SHIFT_ALLOWANCE` | `DAILY_RATE` | Amount on the effective structure line or a component default. Pays once per qualifying work date. |
| `HOLIDAY_WORK_PREMIUM` | `HOURLY_FORMULA` | Hourly multiplier and monthly hours divisor. Uses worked minutes recorded on a holiday. |
| `REST_DAY_WORK_PREMIUM` | `HOURLY_FORMULA` | Hourly multiplier and monthly hours divisor. Uses worked minutes recorded on a rest day. |
| `OVERTIME` | `HOURLY_FORMULA` | Existing approved overtime workflow and configured rate. Uses approved minutes transferred from locked attendance. |

Configure applicable earning components and tax, contribution, overlap and rate treatment with the payroll owner before enabling premiums. Existing closed periods retain the evidence collected when they were locked. Night and shift premium evidence depends on summaries calculated after this release. Historical holiday and employment dates before the captured baseline depend on the source records available at migration time.

## Database and API changes

| Migration | Change |
| --- | --- |
| `1799000036000` | Adds worker lock tracking and indexes recoverable recalculation jobs. |
| `1799000037000` | Creates `workforce_holiday_versions` and `workforce_employment_versions`. Adds provenance columns for scheduled configuration versions. |
| `1799000038000` | Creates `workforce_rest_rotation_proposals`. Grants the approval permission to standard company and HR administrator roles. Custom role grants remain company-controlled. |
| `1799000039000` | Creates `workforce_daily_plans`, backfills existing schedule snapshots, and invalidates open plans when evidence changes. |
| `1799000040000` | Creates `workforce_day_assignments` and `workforce_working_time_rules`. Tenant foreign keys, conditional uniqueness, interval exclusions and period locking protect new records. |
| `1799000041000` | Adds the working-time exception evaluator used by the API and period closing. |
| `1799000042000` | Allocates IDs and applies existing defaults from the canonical tables so the application can write directly while older binaries roll out. |

- `GET /api/attendance/configuration-versions/:kind` lists revisions and masters. `POST /api/attendance/configuration-versions/:kind/:id` schedules a revision. Each configuration type requires its own company-wide update grant.
- `/api/attendance/working-time` provides rule history, rule creation, working-time exceptions and employee day assignments. Employee reads and writes are checked against tenant and permission scope.
- `/api/attendance/rest-day-rotations/proposals` provides proposal submission and review through `/proposals/:id/decision`, followed by `/proposals/:id/publish`. The approval action requires `rest_day_rotations:approve` and a reviewer other than the proposer.
- The operational dashboard and employee schedules use the existing scoped summary and employee schedule endpoints. Published payroll and locked attendance snapshots retain their original IDs and evidence.

## Integration and cleanup

Onboarding and administration use the consolidated assignment store. Leave duration, leave exit history, training, work activities and the employee schedule call the centralized schedule resolver. Official duty and leave invalidate edited dates through the durable queue. KPI attendance hours read the locked metric, with a fallback to the older locked field. Analytics fallbacks read the attendance status dimensions. Attendance imports and device punches remain separate evidence sources feeding the same daily processor.

The shift assignment, employee work schedule assignment, manual override, and generated schedule repositories now read and write the canonical tables through their record types. The Alliance seed also writes the canonical assignment table. Origin-specific IDs and active permission grants are preserved. The unused `/api/attendance/scope-assignments` alias was removed. The `/api/attendance/assignments` API and the Schedule Assignments dashboard remain active.

## Retire the legacy storage

1. Apply migration `1799000042000` and deploy the application that writes the canonical tables. Finish replacing all older API and worker instances. Check deployment access logs for callers of the removed route before the maintenance window.
2. Run `npm run workforce:retire-legacy:built -- --database <database-name>` with the exact deployment connection. The default action reports the five legacy views, five rollback tables, open overlaps and historical overlaps. For source installations, the equivalent command is `npm run workforce:retire-legacy -- --database <database-name>`.
3. Review open assignment overlaps in Schedule Assignments and use the existing reconciliation action to end or deactivate the losing assignment with a recorded reason. For an open roster overlap, review both published records and amend the manual override or unpublish the generated entry that should yield. Preserve the existing record and decision history. Past overlaps use the recorded precedence and remain visible in the report. Locked attendance and transferred payroll inputs remain protected.
4. During the approved maintenance window, take a pre-retirement backup and verify it on a restore. Run the report again, then repeat the same command with `--apply`. The transaction checks for remaining current or future overlaps and populated rollback tables. PostgreSQL also rejects drops with unresolved database dependencies. The command preserves the sequences and the canonical data, removes the five writable views and five empty rollback tables, and can be rerun safely.
5. Verify the object list is empty and run a scoped assignment, roster publication and attendance resolution smoke test. Rolling back to a binary that still uses the views requires the pre-retirement backup. Treat all transactions accepted after that backup as part of the recovery reconciliation.

## Release gates

- Restore a representative, access-controlled copy of the target. Resolve each assignment or override in the cutover conflict reports and compare employee schedule precedence, daily summary, approval and payroll counts before and after the upgrade. Include an old locked payroll period and approval and cancellation scenarios.
- Confirm company-approved work limits, holiday and employment history, premium rates and statutory payroll treatment. Reconcile expected payroll figures against the calculated outputs for each pay group. Exercise split and overnight shifts, paid and unpaid leave, rest day work and official duty.
- Verify live device ingestion and Android/iOS check-in credentials, offline recovery, timezone and boundary behavior. Exercise each operational, scoped HR and approval role. Confirm outbox delivery and period-close evidence with representative volume.
- Validate tenant-specific role grants and complete the guarded retirement on the representative target restore before applying it in production. Verify security, load, monitoring and restore procedures in the deployment environment.

## Backup, migration and rollback

1. Record the deployed revisions and migration history. Take an encrypted PostgreSQL backup and the corresponding application file/object storage backup. Verify restoration before the maintenance window. Record the open attendance, payroll and rotation workflow states for reconciliation.
2. Build the backend and frontend artifacts. Point the migrator explicitly to the target restore first. Review the output from `npm run migration:show:built` and apply the migration chain with `npm run migration:run:built`. For a new installation, use the deployment secret store to supply the initial platform administrator settings and run `npm run seed:system:built`. Review the existing cutover preflight queries, resolve conflicts, then repeat on the target during the approved maintenance window.
3. Deploy the backend and frontend together. Confirm backend `/api/health/ready` and the frontend readiness endpoint. Monitor daily-plan backlog, pending and failed recalculations, open exceptions, and payroll handoff consistency. Confirm company timezone and role grants before enabling operational changes.
4. If the application must be reverted, pause scheduling, attendance finalization, payroll handoff and workers. Retain the upgraded schema while validating the previous application against it. Once new approvals, assignments or payroll evidence exist, export and reconcile those records before considering schema reversal. Restore the verified backup if necessary and reconcile every approved or finalized transaction since the backup. Run schema reversal only on a verified restore with explicit release-owner approval for the resulting data loss.

### Rollout checks

```sql
SELECT company_id, status, count(*), min(updated_at) AS oldest_update
FROM attendance_recalculation_jobs
WHERE status IN ('PENDING', 'PROCESSING', 'FAILED')
GROUP BY company_id, status
ORDER BY company_id, status;

SELECT company_id, min(attendance_date) AS oldest_stale_date, count(*)
FROM workforce_daily_plans
WHERE stale
GROUP BY company_id;

SELECT p.company_id, i.payroll_period_id, count(*) AS transferred_employee_days
FROM attendance_payroll_inputs i JOIN attendance_periods p ON p.id = i.attendance_period_id
WHERE p.status = 'LOCKED'
GROUP BY p.company_id, i.payroll_period_id;
```

## Verification

- Fresh PostgreSQL 18 and an existing synthetic database advanced to all 303 migrations. The system seed and Alliance company seed dry run succeeded. A separate backup and restore of the synthetic upgrade matched its employee and consolidated assignment counts. The PostgreSQL attendance suite passed 17 tests. A separate locked-handoff regression checked the calculated night-shift premium and shift allowance from transferred evidence. The end-to-end payroll enrollment, run and final-settlement scenario passed against the updated schema.
- The focused backend run passed 52 attendance, checkpoint, recalculation and payroll-proration tests. The backend production build, standalone Next.js production build, and Expo TypeScript check passed. The web unit run passed 1,158 tests across 179 files. Four Chromium workflow tests passed for overview and navigation, future-dated revisions, rotation submission and publication, and assignment conflict resolution. The full set of attendance routes in the responsive suite passed at mobile, tablet and laptop sizes.
- The full backend unit run reported 2,392 passed, 47 skipped and three checkpoint QR timeouts during concurrent build and test activity. The three timed-out tests passed on an isolated rerun with the original timeout.
- Migration `1799000042000` upgraded a populated synthetic cutover fixture to 304 migrations. The retirement guard rejected the fixture's open assignment conflict. The normal reconciliation service deactivated the overlapping synthetic Evening assignment and retained the primary Office assignment. The historical roster overlap remained in the canonical evidence, and the guarded transaction retired all ten legacy objects on the fixture. A fresh PostgreSQL 18 database also completed all 304 migrations and retired the same ten objects.
- The pre-retirement backup restored the five views and five rollback tables on a separate scratch database. The restored and retired databases matched on the canonical assignment and override fingerprints after reconciliation. A separate test also verified that the guard detected a future roster overlap, that withdrawing the competing roster cleared it, and that later repository updates and deletes stayed within their record type even when two types shared an ID.
- After retirement, the PostgreSQL attendance, attendance HTTP, and payroll enrollment suites passed 47 tests. The performance and development HTTP suite passed all 11 tests after its historical training fixture was given a shift version effective on the session date.
- The 25 November 2026 `hrms_db` archive restored one tenant with 120 employees. On an isolated PostgreSQL 18 instance, the migration ledger advanced from 181 to 309 entries through `1799000042000`. The guard found zero open assignment or roster conflicts and five empty rollback tables. A second restore verified the pre-retirement snapshot. After retirement, all ten legacy objects were absent and the tenant, employee, assignment, roster, roster evidence, attendance period and payroll handoff tables matched the restored snapshot. The archive contained zero attendance periods or payroll handoff rows, so the rehearsal uses test fixtures to exercise period close and handoff. [PostgreSQL archive restore](https://www.postgresql.org/docs/18/app-pgrestore.html)
- The compiled application resolved 70 workdays for ten employees from the archived tenant after retirement. The attendance and endpoint suites passed 46 tests on a test copy of the retired database, including period close and payroll handoff. The compiled cutover build also passed the full payroll enrollment and activation scenario on that copy. Application tests used a disabled device with a local test credential. Keep the existing device encryption key available to the live API and workers during deployment so they can read existing device credentials.
- The backend and mobile production dependency scans report zero findings after installation. Backend Pug rendering and an ExcelJS streaming workbook write/read passed, along with 43 report and import tests. The mobile TypeScript check and Android production bundle export passed on Expo SDK 56 with a Metro compatibility adapter for Expo Router's query-string imports. A clean mobile production install passed with the Android npm configuration, which enables `legacy-peer-deps` for the existing Fluent UI React Native peer dependency ranges. [Glob advisory](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g) · [URI decoder advisory](https://github.com/advisories/GHSA-qr28-fpjm-wq7f)
- Production acceptance remains open for representative customer data, jurisdiction-specific payroll setup, deployed services, and real biometric and mobile devices.
