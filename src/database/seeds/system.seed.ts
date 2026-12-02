import { EntityManager, In, IsNull } from 'typeorm';
import { hashPassword } from '../../common/utils/hash.util';
import { Permission } from '../../modules/permissions/entities/permission.entity';
import { PermissionScope } from '../../modules/permissions/enums/permission-scope.enum';
import {
  PERMISSION_SEEDS,
  resolvePermissionScope,
} from '../../modules/permissions/permission-catalog';
import { PLATFORM_ROLE_SEEDS } from '../../modules/roles/platform-role-catalog';
import { Role } from '../../modules/roles/entities/role.entity';
import { ReportDefinition } from '../../modules/scheduled-reporting/entities/report-definition.entity';
import { REGISTERED_REPORT_DEFINITIONS } from '../../modules/scheduled-reporting/services/report-registry.service';
import { User } from '../../modules/users/entities/user.entity';
import { envValue, requireSecurePassword, SeedContext } from './seed-context';

/**
 * Global data shared by every company: nothing here has a company_id and
 * nothing here is specific to one company. Insert-only: existing rows are
 * never changed.
 */
export async function seedSystem(
  manager: EntityManager,
  context: SeedContext,
): Promise<void> {
  await seedPermissions(manager, context);
  await seedPlatformRoles(manager, context);
  await seedPlatformOwner(manager, context);
  await seedReportDefinitions(manager, context);
}

async function seedPermissions(manager: EntityManager, context: SeedContext) {
  const repo = manager.getRepository(Permission);
  const existingNames = new Set(
    (await repo.find({ select: ['name'] })).map((p) => p.name),
  );
  const newPermissions = PERMISSION_SEEDS.filter(
    (seed) => !existingNames.has(seed.name),
  ).map((seed) => ({
    name: seed.name,
    display_name: seed.displayName,
    description: seed.description,
    scope: resolvePermissionScope(seed.name),
    is_system_generated: true,
  }));
  if (newPermissions.length > 0) await repo.insert(newPermissions);

  const totals = PERMISSION_SEEDS.reduce(
    (acc, seed) => {
      acc[resolvePermissionScope(seed.name)] += 1;
      return acc;
    },
    {
      [PermissionScope.PLATFORM]: 0,
      [PermissionScope.COMPANY]: 0,
      [PermissionScope.SHARED]: 0,
    },
  );
  context.log(
    'Permissions',
    `Created ${newPermissions.length} new permissions ` +
      `(${PERMISSION_SEEDS.length - newPermissions.length} already existed, left unchanged) ` +
      `(platform=${totals[PermissionScope.PLATFORM]}, ` +
      `company=${totals[PermissionScope.COMPANY]}, ` +
      `shared=${totals[PermissionScope.SHARED]})`,
  );
}

async function seedPlatformRoles(manager: EntityManager, context: SeedContext) {
  const roleRepo = manager.getRepository(Role);
  const permissionRepo = manager.getRepository(Permission);
  const permissions = await permissionRepo.find({
    where: {
      name: In(PLATFORM_ROLE_SEEDS.flatMap((r) => r.permissionNames)),
    },
  });
  const permissionMap = new Map(permissions.map((p) => [p.name, p]));

  let createdCount = 0;
  for (const seed of PLATFORM_ROLE_SEEDS) {
    const role = await roleRepo.findOne({
      where: { name: seed.name, company_id: IsNull() },
    });
    if (role) continue;
    await roleRepo.save(
      roleRepo.create({
        name: seed.name,
        display_name: seed.displayName,
        description: seed.description,
        company_id: null,
        is_system_generated: true,
        permissions: [...new Set(seed.permissionNames)]
          .map((name) => permissionMap.get(name))
          .filter((p): p is Permission => p !== undefined),
      }),
    );
    createdCount += 1;
  }
  context.log(
    'GlobalRoles',
    `Created ${createdCount} new platform role(s) (${PLATFORM_ROLE_SEEDS.length - createdCount} already existed, left unchanged)`,
  );
}

/**
 * The first platform administrator comes from PLATFORM_ADMIN_* (or the older
 * INITIAL_OWNER_*) variables. Without an email, an installation that already
 * has a platform owner is left alone; a new installation must configure one.
 */
async function seedPlatformOwner(manager: EntityManager, context: SeedContext) {
  const userRepo = manager.getRepository(User);
  const roleRepo = manager.getRepository(Role);
  const email = envValue(['PLATFORM_ADMIN_EMAIL', 'INITIAL_OWNER_EMAIL']);
  const phone = envValue(['PLATFORM_ADMIN_PHONE', 'INITIAL_OWNER_PHONE']);

  if (!email) {
    if (await userRepo.existsBy({ user_type: 'OWNER' })) {
      context.log(
        'PlatformUsers',
        'No PLATFORM_ADMIN_EMAIL configured and a platform owner already exists; left unchanged',
      );
      return;
    }
    throw new Error(
      'PLATFORM_ADMIN_EMAIL (or INITIAL_OWNER_EMAIL) must be set to create the first platform administrator.',
    );
  }

  const existing =
    (await userRepo.findOne({ where: { email } })) ??
    (phone ? await userRepo.findOne({ where: { phone } }) : null);
  if (existing) {
    context.log(
      'PlatformUsers',
      `Platform user ${email} already existed; left unchanged`,
    );
    return;
  }

  const password = requireSecurePassword([
    'PLATFORM_ADMIN_PASSWORD',
    'INITIAL_OWNER_PASSWORD',
  ]);
  const ownerRole = await roleRepo.findOne({
    where: { name: 'SUPER_ADMIN', company_id: IsNull() },
  });
  const user = userRepo.create({
    user_no:
      envValue(['PLATFORM_ADMIN_USER_NO', 'INITIAL_OWNER_USER_NO']) ??
      'OWNER-00001',
    first_name:
      envValue(['PLATFORM_ADMIN_FIRST_NAME', 'INITIAL_OWNER_FIRST_NAME']) ??
      'Platform',
    last_name:
      envValue(['PLATFORM_ADMIN_LAST_NAME', 'INITIAL_OWNER_LAST_NAME']) ??
      'Administrator',
    email,
    phone: phone ?? '+255700000001',
    password: await hashPassword(password),
    user_type: 'OWNER',
    status: 'active',
    is_email_verified: true,
  });
  if (ownerRole) user.roles = [ownerRole];
  await userRepo.save(user);
  context.log(
    'PlatformUsers',
    `Created platform user: ${email} with role SUPER_ADMIN`,
  );
}

async function seedReportDefinitions(
  manager: EntityManager,
  context: SeedContext,
) {
  const repository = manager.getRepository(ReportDefinition);
  const existingCodes = new Set(
    (await repository.find({ select: ['reportCode'] })).map(
      (d) => d.reportCode,
    ),
  );
  const newDefinitions = REGISTERED_REPORT_DEFINITIONS.filter(
    (definition) => !existingCodes.has(definition.reportCode),
  ).map((definition) => ({
    reportCode: definition.reportCode,
    name: definition.name,
    description: definition.description,
    supportedFilters: { fields: definition.supportedFilterFields },
    supportedFormats: definition.supportedFormats,
    generatorService: definition.generatorService,
    isActive: true,
  }));
  if (newDefinitions.length > 0) await repository.insert(newDefinitions);
  context.log(
    'ScheduledReportDefinitions',
    `Created ${newDefinitions.length} new scheduled report definition(s) (${REGISTERED_REPORT_DEFINITIONS.length - newDefinitions.length} already existed, left unchanged)`,
  );
}
