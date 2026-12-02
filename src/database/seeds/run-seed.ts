import { DataSource } from 'typeorm';
import { Company } from '../../modules/companies/entities/company.entity';
import { provisionDefaultAvatarsForCompany } from '../../modules/hr/default-avatars/default-avatar-library';
import { COMPANY_SEED_PACKS, CompanySeedKey } from './companies';
import { inSeedTransaction } from './seed-context';
import { seedSystem } from './system.seed';

/**
 * Seed targets:
 *   system            global data shared by every company
 *   company <key>     one registered company pack (default templates + its own data)
 *   all (default)     system, then every registered company pack, in one transaction
 *   avatars           repair default avatar records and files for active companies
 * Add --dry-run to roll every change back after reporting what would happen.
 */
export type SeedTarget =
  | { kind: 'system' }
  | { kind: 'company'; key: CompanySeedKey }
  | { kind: 'all' }
  | { kind: 'avatars' };

export async function runSeeds(
  dataSource: DataSource,
  target: SeedTarget,
  options: { dryRun?: boolean } = {},
): Promise<void> {
  if (target.kind === 'avatars') {
    await inSeedTransaction(
      dataSource,
      'Default avatar repair',
      options,
      async (manager, context) => {
        const companies = await manager
          .getRepository(Company)
          .find({ where: { status: 'active' }, select: ['id'] });
        let created = 0;
        let existing = 0;
        for (const company of companies) {
          const result = await provisionDefaultAvatarsForCompany(
            manager,
            company.id,
            { writeFiles: !context.dryRun },
          );
          created += result.created;
          existing += result.existing;
        }
        context.log(
          'DefaultAvatars',
          `Created ${created} new default avatars (${existing} already existed, left unchanged) for ${companies.length} active compan${companies.length === 1 ? 'y' : 'ies'}`,
        );
      },
    );
    return;
  }
  if (target.kind === 'system') {
    await inSeedTransaction(dataSource, 'System seed', options, seedSystem);
    return;
  }
  if (target.kind === 'company') {
    await inSeedTransaction(
      dataSource,
      `Company seed "${target.key}"`,
      options,
      COMPANY_SEED_PACKS[target.key],
    );
    return;
  }
  // all: one transaction, so companies see the system data even in a dry run
  // and a failure anywhere leaves the database unchanged.
  await inSeedTransaction(
    dataSource,
    'System and company seed',
    options,
    async (manager, context) => {
      await seedSystem(manager, context);
      for (const key of Object.keys(COMPANY_SEED_PACKS) as CompanySeedKey[]) {
        await COMPANY_SEED_PACKS[key](manager, context);
      }
    },
  );
}

function parseTarget(args: string[]): {
  target: SeedTarget;
  dryRun: boolean;
} {
  const dryRun = args.includes('--dry-run');
  const [command = 'all', key, ...rest] = args.filter((a) => a !== '--dry-run');
  const unknownFlag = args.find((a) => a.startsWith('--') && a !== '--dry-run');
  if (unknownFlag) throw new Error(`Unknown option: ${unknownFlag}`);
  if (command === 'system' || command === 'all' || command === 'avatars') {
    if (key) throw new Error(`"${command}" takes no arguments.`);
    return { target: { kind: command }, dryRun };
  }
  if (command === 'company') {
    if (!key || rest.length || !(key in COMPANY_SEED_PACKS)) {
      throw new Error(
        `Usage: seed:company -- <${Object.keys(COMPANY_SEED_PACKS).join('|')}>`,
      );
    }
    return { target: { kind: 'company', key: key as CompanySeedKey }, dryRun };
  }
  throw new Error(
    `Unknown seed target "${command}". Use system, company, all or avatars.`,
  );
}

if (require.main === module) {
  void (async () => {
    const { target, dryRun } = parseTarget(process.argv.slice(2));
    // Loaded lazily: data-source applies the command env files on import,
    // which the application (main.ts imports runSeeds) must not do.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { AppDataSource } = require('../data-source') as {
      AppDataSource: DataSource;
    };
    await AppDataSource.initialize();
    try {
      await runSeeds(AppDataSource, target, { dryRun });
    } finally {
      await AppDataSource.destroy();
    }
  })().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
