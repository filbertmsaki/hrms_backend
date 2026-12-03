# Seeds

| File | Purpose |
| --- | --- |
| `run-seed.ts` | Command line and `runSeeds()`: `system`, `company <key>`, `all` (default), `avatars`, plus `--dry-run`. |
| `seed-context.ts` | One transaction per run behind an advisory lock, dry-run rollback, environment and password helpers. |
| `system.seed.ts` | Global data with no company: permissions, platform roles, first platform administrator, report definitions. |
| `companies/index.ts` | Registry of company packs, keyed by the name used on the command line. |
| `companies/alliance/` | Alliance Insurance: profile, administrator and owner access (`alliance.seed.ts`), organization structure (`organization.ts`), access control (`access-control.ts`). |

The default configuration every company receives does not live here. It is in
`src/modules/companies/company-initialization.ts` and
`src/modules/companies/templates/`, because the application applies the same
defaults (as inactive drafts) when a company is created.

## Data ownership

- **Global** rows have no `company_id` and exist once (`system.seed.ts`, the
  permission and role catalogs, migrations for notification and letter
  templates).
- **Templates** are code catalogs in `src/modules/companies/templates`. They
  are copied into a company when it is initialized and are never read at run
  time, so editing them only affects companies initialized later.
- **Company-owned** rows carry `company_id` and belong to that company once
  created. Seeds never update or delete them.

## Rules

- Insert only what is missing, matched on natural keys (`company_id` + code or
  name). Never update or delete existing configuration or employee data.
- No personal data or user passwords in code: read them from environment
  variables and require a password only when the account is created. The
  Alliance HQ access-controller login in `companies/alliance/access-control.ts`
  is fixed in code by decision of the Alliance team.
- A company pack applies `initializeCompany(..., { mode: 'active', overrides })`
  and then adds its own data. Put differences from the defaults in
  `overrides`; do not copy template data into the pack.

## Adding a company

1. Create `companies/<key>/<key>.seed.ts` exporting a `SeedStep` that creates
   or finds the company, calls `initializeCompany` with its overrides, and adds
   its own data.
2. Register it in `companies/index.ts`.
3. Run `npm run seed:company:built -- <key> --dry-run`, then without `--dry-run`.
