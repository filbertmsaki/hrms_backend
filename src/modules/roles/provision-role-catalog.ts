import { In, IsNull, Repository } from 'typeorm';
import { Permission } from '../permissions/entities/permission.entity';
import { Role } from './entities/role.entity';

export async function provisionRoleCatalog(
  roles: Repository<Role>,
  permissions: Repository<Permission>,
  entries: ReadonlyArray<{
    name: string;
    displayName: string;
    description: string;
    permissionNames: readonly string[];
    /** Default data reach; platform roles have none. */
    defaultScope?: string | null;
  }>,
  companyId: number | null,
): Promise<void> {
  if (!entries.length) return;

  const existing = await roles.find({
    where: entries.map(({ name }) => ({
      name,
      company_id: companyId ?? IsNull(),
    })),
  });
  const existingNames = new Set(existing.map(({ name }) => name));
  const missing = entries.filter(({ name }) => !existingNames.has(name));
  if (!missing.length) return;

  const names = [...new Set(missing.flatMap((entry) => entry.permissionNames))];
  const grants = names.length
    ? await permissions.find({ where: { name: In(names) } })
    : [];
  const grantsByName = new Map(grants.map((grant) => [grant.name, grant]));
  const unresolved = names.filter((name) => !grantsByName.has(name));
  if (unresolved.length) {
    throw new Error(
      'Role provisioning requires missing permissions: ' +
        unresolved.join(', '),
    );
  }

  for (const entry of missing) {
    await roles.save(
      roles.create({
        name: entry.name,
        display_name: entry.displayName,
        description: entry.description,
        company_id: companyId,
        is_system_generated: true,
        default_scope_type: entry.defaultScope ?? null,
        permissions: [...new Set(entry.permissionNames)].map(
          (name) => grantsByName.get(name)!,
        ),
      }),
    );
  }
}
