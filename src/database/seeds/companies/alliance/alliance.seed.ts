import { EntityManager } from 'typeorm';
import { hashPassword } from '../../../../common/utils/hash.util';
import { normalizeCompanyMetadata } from '../../../../common/utils/company-modules.util';
import {
  CompanyTemplateOverrides,
  initializeCompany,
} from '../../../../modules/companies/company-initialization';
import { CompanyUserRole } from '../../../../modules/companies/entities/company-user-role.entity';
import { CompanyUser } from '../../../../modules/companies/entities/company-user.entity';
import { Company } from '../../../../modules/companies/entities/company.entity';
import { TemplateCompany } from '../../../../modules/companies/templates/template-types';
import { Role } from '../../../../modules/roles/entities/role.entity';
import { User } from '../../../../modules/users/entities/user.entity';
import {
  envValue,
  requireSecurePassword,
  SeedContext,
} from '../../seed-context';
import {
  seedAccessOrganization,
  seedAllAccessGroup,
  seedHqDevice,
} from './access-control';
import {
  ALLIANCE_COMPANY_NAME,
  ALLIANCE_COMPANY_SLUG,
  seedBranches,
  seedDepartmentPositions,
  seedDepartments,
  seedPositions,
} from './organization';

/** Where Alliance differs from the default company templates. */
const ALLIANCE_OVERRIDES: CompanyTemplateOverrides = {
  attendance: {
    policyName: 'Alliance Standard Attendance Policy',
    timetableDescription:
      'Standard Alliance Company schedule: Mon–Fri 08:15–17:15, Saturday 09:00–13:00, Sunday off.',
  },
  // A private insurer: NSSF applies, PSSSF does not.
  payroll: { employerSector: 'PRIVATE' },
};

function positiveInteger(value: string | undefined, fallback: number): number {
  const parsed = Number.parseInt(value?.trim() ?? '', 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Alliance Insurance Corporation Limited: company profile, the default
 * templates (active, with Alliance overrides), administrator access,
 * organization structure and access control. Runs inside the caller's
 * transaction.
 */
export async function seedAlliance(
  manager: EntityManager,
  context: SeedContext,
): Promise<void> {
  const company = await seedCompanyProfile(manager, context);
  await initializeCompany(manager, company, {
    mode: 'active',
    jurisdiction: 'TZ-MAINLAND',
    overrides: ALLIANCE_OVERRIDES,
    employeeNumbering: {
      prefix: process.env.EMPLOYEE_NUMBER_DEFAULT_PREFIX ?? '',
      padding: positiveInteger(process.env.EMPLOYEE_NUMBER_DEFAULT_PADDING, 5),
      nextNumber: positiveInteger(
        process.env.EMPLOYEE_NUMBER_DEFAULT_NEXT_NUMBER,
        1,
      ),
    },
    dryRun: context.dryRun,
    log: context.log,
  });
  await seedCompanyAdmin(manager, company, context);
  await seedPlatformOwnerAccess(manager, company, context);

  await seedBranches(manager, company, context);
  await seedDepartments(manager, company, context);
  await seedPositions(manager, company, context);
  await seedDepartmentPositions(manager, company, context);

  const deviceId = await seedHqDevice(manager, company, context);
  const org = await seedAccessOrganization(manager, company, context);
  await seedAllAccessGroup(manager, company, context, deviceId, org);
}

async function seedCompanyProfile(
  manager: EntityManager,
  context: SeedContext,
): Promise<TemplateCompany> {
  const repo = manager.getRepository(Company);
  const existing = await repo.findOne({
    where: { slug: ALLIANCE_COMPANY_SLUG },
  });
  if (existing) {
    context.log(
      'Company',
      `Company already exists: ${existing.name} (${existing.slug}); left unchanged`,
    );
    return existing;
  }
  const company = await repo.save(
    repo.create({
      name: envValue(['DEFAULT_COMPANY_NAME']) ?? ALLIANCE_COMPANY_NAME,
      slug: ALLIANCE_COMPANY_SLUG,
      status: 'active',
      metadata: normalizeCompanyMetadata({
        seeded: true,
        source: '004-company',
        timezone: 'Africa/Dar_es_Salaam',
      }),
    }),
  );
  context.log('Company', `Created company: ${company.name} (${company.slug})`);
  return company;
}

async function companyAdminRole(
  manager: EntityManager,
  company: TemplateCompany,
): Promise<Role> {
  const role = await manager.getRepository(Role).findOne({
    where: { name: 'COMPANY_ADMIN', company_id: company.id },
  });
  if (!role) {
    throw new Error(`COMPANY_ADMIN role not found for company ${company.id}.`);
  }
  return role;
}

/** The first Alliance administrator, from COMPANY_ADMIN_* variables. */
async function seedCompanyAdmin(
  manager: EntityManager,
  company: TemplateCompany,
  context: SeedContext,
): Promise<void> {
  const userRepo = manager.getRepository(User);
  const companyUserRepo = manager.getRepository(CompanyUser);
  const companyUserRoleRepo = manager.getRepository(CompanyUserRole);
  const adminRole = await companyAdminRole(manager, company);

  const email = envValue(['COMPANY_ADMIN_EMAIL']) ?? 'admin@alliance.co.tz';
  const phone = envValue(['COMPANY_ADMIN_PHONE']) ?? '+255700000002';
  let user =
    (await userRepo.findOne({ where: { email } })) ??
    (await userRepo.findOne({ where: { phone } }));
  if (!user) {
    user = await userRepo.save(
      userRepo.create({
        user_no: envValue(['COMPANY_ADMIN_USER_NO']) ?? 'ADM-00001',
        first_name: envValue(['COMPANY_ADMIN_FIRST_NAME']) ?? 'System',
        last_name: envValue(['COMPANY_ADMIN_LAST_NAME']) ?? 'Administrator',
        email,
        phone,
        password: await hashPassword(
          requireSecurePassword(['COMPANY_ADMIN_PASSWORD']),
        ),
        user_type: 'COMPANY_USER',
        status: 'active',
        is_email_verified: true,
      }),
    );
  }

  let companyUser = await companyUserRepo.findOne({
    where: { company_id: company.id, user_id: user.id },
  });
  if (!companyUser) {
    companyUser = await companyUserRepo.save(
      companyUserRepo.create({
        company_id: company.id,
        user_id: user.id,
        status: 'active',
        is_default: true,
      }),
    );
  }
  const assigned = await companyUserRoleRepo.findOne({
    where: { company_user_id: companyUser.id, role_id: adminRole.id },
  });
  if (!assigned) {
    await companyUserRoleRepo.save(
      companyUserRoleRepo.create({
        company_user_id: companyUser.id,
        role_id: adminRole.id,
      }),
    );
  }
  context.log(
    'CompanyAdmin',
    `Ensured company admin: ${email} for company "${company.name}" (created if missing, left unchanged if already existed)`,
  );
}

/**
 * Gives every active platform owner an active Alliance membership with the
 * COMPANY_ADMIN role. Reactivates an inactive membership and makes Alliance
 * the default company for owners who had no other active membership.
 */
async function seedPlatformOwnerAccess(
  manager: EntityManager,
  company: TemplateCompany,
  context: SeedContext,
): Promise<void> {
  const companyUserRepo = manager.getRepository(CompanyUser);
  const companyUserRoleRepo = manager.getRepository(CompanyUserRole);
  const adminRole = await companyAdminRole(manager, company);
  const owners = await manager.getRepository(User).find({
    where: { user_type: 'OWNER', status: 'active' },
    select: ['id', 'email'],
  });

  let changes = 0;
  for (const owner of owners) {
    const activeMembershipCount = await companyUserRepo.count({
      where: { user_id: owner.id, status: 'active' },
    });
    let membership = await companyUserRepo.findOne({
      where: { company_id: company.id, user_id: owner.id },
    });
    if (!membership) {
      membership = await companyUserRepo.save(
        companyUserRepo.create({
          company_id: company.id,
          user_id: owner.id,
          status: 'active',
          is_default: activeMembershipCount === 0,
        }),
      );
      changes += 1;
    } else if (membership.status !== 'active') {
      membership.status = 'active';
      if (activeMembershipCount === 0) membership.is_default = true;
      membership = await companyUserRepo.save(membership);
      changes += 1;
    }
    if (membership.is_default) {
      await companyUserRepo.update(
        { user_id: owner.id, status: 'active' },
        { is_default: false },
      );
      membership.is_default = true;
      membership = await companyUserRepo.save(membership);
    }
    const assigned = await companyUserRoleRepo.findOne({
      where: { company_user_id: membership.id, role_id: adminRole.id },
    });
    if (!assigned) {
      await companyUserRoleRepo.save(
        companyUserRoleRepo.create({
          company_user_id: membership.id,
          role_id: adminRole.id,
        }),
      );
      changes += 1;
    }
  }
  context.log(
    'PlatformOwnerCompanyAccess',
    `Ensured company access for ${owners.length} platform owner(s) in "${company.name}" (${changes} change(s) applied)`,
  );
}
