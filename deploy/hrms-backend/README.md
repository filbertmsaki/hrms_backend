HRMS backend deployments use a release-based layout with one fully isolated tree
per environment.

Expected server structure:

- `/opt/apps/hrms-v1/uat/backend`
- `/opt/apps/hrms-v1/prod/backend`

Each environment keeps its own:

- `shared/.env`
- `shared/ecosystem.config.js`
- `shared/logs/`
- `shared/storage/public/`
- `shared/storage/private/`
- `shared/backups/database/`
- `releases/<git-sha>/`
- `current -> releases/<git-sha>`

GitHub Actions flow:

- Pushes to `uat` run CI, package an artifact, and deploy it to UAT after the
  required checks pass.
- A manual `uat` dispatch with `metadata_only=true` uses the protected UAT
  connection to export read-only schema and migration metadata into private
  shared storage. It does not run migrations or deploy.
- `main` runs CI and publishes a production-ready artifact, but never deploys.
- Production deployment is started manually from `main` by selecting
  `production` in `HRMS Backend CI/CD`.
- CI builds one immutable artifact, verifies its checksum, and the self-hosted
  environment runner stages it in the environment-specific server tree.
- The complete end-to-end suite runs in two parallel jobs, each with its own
  build and a separate PostgreSQL service migrated and seeded from that build.
  Tests are distributed using recorded durations, with a coverage check; each
  shard runs serially and both must pass before the validated release is published.
- New pushes cancel older validation and test jobs for the same branch. Manual
  dispatches have separate concurrency groups. Deployments and UAT metadata
  exports share a queue and do not cancel an active deployment.
- Compiled E2E artifacts expire after one day. Release artifacts expire after
  14 days; after publication, older release artifacts beyond the newest 10 are
  pruned only when their workflow has completed. Artifacts for active or queued
  workflows are retained. These settings do not delete server-side releases or backups.
- `HRMS Backend Deployment Preflight` is a manual GitHub Action that verifies
  SSH, Node.js, PM2, permissions, the environment file, and health endpoint.
- `HRMS Backend Rollback` is a protected manual GitHub Action. Run it from the
  matching environment branch and provide an optional release SHA.

Deployment behavior:

- build once in CI, deploy the compiled artifact unchanged
- install production dependencies inside the staged release
- symlink the environment `.env` into the release
- for UAT, check the migration ledger and KPI object names in a read-only
  transaction; fail before backup/migration on an unexpected state
- require `db:backup:built` before UAT and production migrations (`BACKUP_BEFORE_MIGRATION=true`)
- run compiled TypeORM migrations with `migration:run:built`
- reload the environment-specific PM2 app
- verify `GET /api/health/ready`
- keep the current and previous releases plus the newest retained releases

### Seeding

Run seeders from the active release (`current`) with their `:built`
commands, so the compiled code and the environment's `shared/.env` are used.

```bash
node dist/database/seeds/run-seed.js system                 # global data only
npm run seed:company:built -- alliance    # one company pack
npm run seed:run:built                    # system + every company pack, one transaction
npm run seed:avatars:built                # repair built-in avatars (runs on every deploy)
```

Add `-- --dry-run` to npm commands, or `--dry-run` to the direct system command, to report what
would be created and then roll everything back. Run a dry run before seeding
UAT or production.

On a fresh database, apply the system seed before running a company seed; a
system dry run rolls its changes back and does not satisfy that prerequisite.

Every seed only inserts rows that are missing, matched on natural keys, and
never updates or deletes existing configuration or employee data. Each command
runs in one transaction behind a database lock, so a failure leaves nothing
half-written and two seed runs cannot overlap. The code lives in
`src/database/seeds`; see its README for the layout.

- **System** (`seed:system`): permissions and platform roles from
  `src/modules/permissions/permission-catalog.ts` and
  `src/modules/roles/platform-role-catalog.ts`, the first platform
  administrator, and scheduled report definitions. Nothing here belongs to a
  company.
- **Company defaults**: every company gets its own copy of the templates in
  `src/modules/companies/templates` (roles, leave, attendance, workflows,
  probation, payroll, finance products, Tanzania statutory schemes, holidays
  and draft statutory leave rules) plus its bank list, activity categories,
  avatars and reports. Companies created in the application receive these
  automatically, with policies and workflows as inactive drafts for HR to
  review and activate. Later changes to the templates never overwrite a
  company's existing configuration.
- **Alliance** (`seed:company -- alliance`): the company profile, the
  defaults applied as active with Alliance's overrides, the administrator,
  platform-owner access, branches, departments, positions, the HQ access
  controller and the all-access group.

The first platform administrator needs `PLATFORM_ADMIN_EMAIL` (with
`PLATFORM_ADMIN_PHONE`, `PLATFORM_ADMIN_USER_NO`, `PLATFORM_ADMIN_FIRST_NAME`,
`PLATFORM_ADMIN_LAST_NAME`) and a strong `PLATFORM_ADMIN_PASSWORD`; the older
`INITIAL_OWNER_*` names are also accepted. The Alliance administrator uses the
matching `COMPANY_ADMIN_*` variables. Passwords are only required when the
account is created, and `Owner123!` and `Admin123!` are refused. Alliance
employee numbering can be set with `EMPLOYEE_NUMBER_DEFAULT_PREFIX`,
`EMPLOYEE_NUMBER_DEFAULT_PADDING` and `EMPLOYEE_NUMBER_DEFAULT_NEXT_NUMBER`.
The HQ access controller's address and API login are fixed in
`src/database/seeds/companies/alliance/access-control.ts`; if the device
password changes, update it there and on the device record in the application.

For a fresh installation:

```bash
npm run migration:run:built && npm run seed:run:built
```

For backup recovery from an active release, preview the latest backup with
`npm run db:restore:dry-run:built`. After verifying the target and recovery
plan, `npm run db:restore:latest:built -- --yes` restores it. Use PostgreSQL
backup and restore tools compatible with the server version, and verify that
backups can be restored to an isolated database before relying on them.

The explicit UAT workflow option (`run_uat_seed`) runs `seed:run:built`.
`RUN_SEEDER_ON_STARTUP` is off by default; when enabled, the application runs
the same seed at startup.

Initial server setup:

- Run `deploy/hrms-backend/server-setup.sh` as root once for each environment.
- Use an environment-specific non-sudo deploy user such as `hrms-uat` or
  `hrms-prod`, plus the appropriate `BASE_DIR`.
- Populate each environment's `shared/.env` with its own secrets, `APP_ENV`,
  `APP_HOST`, `APP_PORT`, `APP_URL`, and `APP_FRONTEND_URL` before running the
  preflight workflow. `APP_URL` and `APP_FRONTEND_URL` must be the public URLs
  for that environment; all email and SMS action links use them dynamically.
- Set `APP_PUBLIC_STORAGE_PATH` to the absolute `shared/storage/public` directory
  under that environment's backend base directory. Profile photos are read from
  `profile-photos/company-<id>/` inside that directory. If an older release stored
  photos in its own `uploads` directory, copy the existing files into shared
  storage before switching the setting so the saved photo paths still resolve.
- Configure GitHub Environments named `hrms-backend-uat` and
  `hrms-backend-production`, each with secrets `DEPLOY_HOST`,
  `DEPLOY_SSH_KEY`, and `DEPLOY_KNOWN_HOSTS`.
- Set environment variables in GitHub for `DEPLOY_USER`, `BASE_DIR`,
  `PM2_APP_NAME`, `APP_ENV`, `APP_HOST`, `APP_PORT`, and `HEALTH_PATH`.
- Set `KEEP_RELEASES` per environment and `BACKUP_BEFORE_MIGRATION=true`
  for UAT and production. Both deployment paths reject a disabled backup.
- Require reviewers for `hrms-backend-production`; production deployment and
  rollback will then wait for explicit approval.
- The bootstrap script registers PM2 with systemd and installs log rotation;
  every successful deployment runs `pm2 save` so the service survives reboots.

Manual database reset:

- Set `DB_BACKUP_DIR` in each server-side `shared/.env` to a persistent,
  environment-specific location. Use
  `/opt/apps/hrms-v1/uat/backend/shared/backups/database` for UAT and
  `/opt/apps/hrms-v1/prod/backend/shared/backups/database` for production;
  never use a directory inside `current` or a release.
- From an active release, run `npm run db:reset:fresh:built`. It creates a
  PostgreSQL backup first, recreates the `public` schema, runs all compiled
  migrations, then runs the compiled seed chain (`seed:run:built`).
- This operation permanently removes the current database contents. It is not
  part of CI/CD and must never be used against production without an approved
  recovery plan and a verified backup.

For the multi-company release, use the [release readiness runbook](../../docs/company-release-readiness.md)
for the migration preflight, database and storage recovery, approval gates, and rollback.

Manually import an explicitly selected PostgreSQL custom-format dump:

- From the active release, preview the operation with
  `node dist/scripts/drop-import-migrate-seed.js --database hrms_db --file /path/to/approved-backup.dump`.
- The import tool requires a readable regular `.dump` file and checks its
  archive with `pg_restore --list` before any database changes. No historical
  database dump is included in release artifacts.
- Verify `DB_BACKUP_DIR` points to persistent shared storage and the database
  connection values in `shared/.env` target the intended environment.
- The database role in `shared/.env` must have `CREATEDB` and own the target
  database. The importer checks these permissions before backing up or dropping
  the target.
- To execute on UAT, run
  `node dist/scripts/drop-import-migrate-seed.js --database hrms_db --file /path/to/approved-backup.dump --execute --confirm-drop hrms_db`.
- The command backs up an existing target database, imports the selected dump,
  then runs compiled migrations and the compiled standard seed chain. It is
  manual and is not part of deployment automation.

Environment-specific values enforced by the workflows:

- UAT: `APP_ENV=uat`, `APP_HOST=0.0.0.0`, `APP_PORT=9999`, PM2 app `hrms-uat-api`
- Production: `APP_ENV=production`, `APP_HOST=0.0.0.0`, `APP_PORT=8888`, PM2 app `hrms-prod-api`

Temporary public exposure note:

- If you are exposing the APIs directly on `:8888` and `:9999` before adding a
  reverse proxy and TLS, use `APP_HOST=0.0.0.0`.
- Once you have DNS and HTTPS in front of the backend, switch `APP_HOST` back
  to `127.0.0.1` and keep external access on `80/443` only.
