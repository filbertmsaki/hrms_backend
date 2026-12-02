import { DataSource, EntityManager } from 'typeorm';

export interface SeedContext {
  /** True when every change will be rolled back; skip side effects outside the database. */
  dryRun: boolean;
  log: (scope: string, message: string) => void;
}

export type SeedStep = (
  manager: EntityManager,
  context: SeedContext,
) => Promise<void>;

const SEED_LOCK_KEY = [1213353299, 2];
const DRY_RUN_ROLLBACK = new Error('SEED_DRY_RUN_ROLLBACK');

/**
 * Runs one seed target in a single transaction behind a PostgreSQL advisory
 * lock: a failure leaves no partial data and two seed runs cannot interleave.
 * With dryRun the transaction is always rolled back.
 */
export async function inSeedTransaction(
  dataSource: DataSource,
  label: string,
  options: { dryRun?: boolean },
  step: SeedStep,
): Promise<void> {
  const context: SeedContext = {
    dryRun: options.dryRun === true,
    log: (scope, message) => console.log(`[Seeder][${scope}] ${message}`),
  };
  try {
    await dataSource.transaction(async (manager) => {
      const rows: Array<{ locked: boolean }> = await manager.query(
        'SELECT pg_try_advisory_xact_lock($1, $2) AS locked',
        SEED_LOCK_KEY,
      );
      if (!rows[0]?.locked) {
        throw new Error('Another seed run is in progress; retry later.');
      }
      await step(manager, context);
      if (context.dryRun) throw DRY_RUN_ROLLBACK;
    });
    console.log(`[Seeder] ${label} completed.`);
  } catch (error) {
    if (error === DRY_RUN_ROLLBACK) {
      console.log(`[Seeder] ${label} dry run finished; changes rolled back.`);
      return;
    }
    console.error(`[Seeder] ${label} failed; changes rolled back.`);
    throw error;
  }
}

const INSECURE_PASSWORDS = new Set(['Owner123!', 'Admin123!']);

/** First non-empty value among the environment keys. */
export function envValue(keys: string[]): string | undefined {
  return keys.map((key) => process.env[key]?.trim()).find((value) => value);
}

/** A secure password from the environment; call only when an account is created. */
export function requireSecurePassword(keys: string[]): string {
  const value = envValue(keys);
  if (!value || INSECURE_PASSWORDS.has(value)) {
    throw new Error(
      `Seeder configuration requires a secure value for ${keys.join(' or ')}.`,
    );
  }
  return value;
}
