# Migration helpers

Code shared by migrations in `../migrations/`. A migration runs once on each
existing database, but again on every fresh install, so whatever it imports
must keep producing the same result for as long as the migration exists.

## Rules

1. **Only migrations import from here.** Specs that test a migration are the
   only exception. Application code, seeders and scripts must not import from
   this folder.
2. **Snapshots are frozen.** Files named after a migration
   (`permission-keys-1797900200000.ts`, `company-bank-directory-1797900205000.ts`)
   are the inputs that migration used. Never edit them after release. To change
   the data, add a new migration with its own snapshot.
3. **Live data belongs in modules.** Catalogs the application or seeders use
   live beside their module, for example
   `src/modules/permissions/permission-catalog.ts` and
   `src/modules/hr/employees/company-bank-directory.ts`. A new migration copies
   the values it needs from the catalog at the time it is written.
4. **Shared helpers keep their behaviour.** Many released migrations call
   `role-permission-grants.ts`. Changing what an existing function does would
   silently change those migrations on the next fresh install. Add a new
   function instead.

## Files

| File | Used by |
| --- | --- |
| `role-permission-grants.ts` | Migrations that add permissions and grant them to the built-in company roles. Deployments run migrations, not seeders, so this is how new permissions reach existing environments. |
| `permission-keys-1797900200000.ts` | Frozen mapping from legacy permission names to `resource:action` keys, used by `1797900200000-CanonicalPermissionKeys`. |
| `canonical-permissions.ts` | Rename/merge logic for that migration, including the conflict inspection it runs before changing anything. |
| `company-bank-directory-1797900205000.ts` | Frozen bank list used by `1797900205000-InitializeCompanyBankDirectories`. |
