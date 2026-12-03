import { SeedStep } from '../seed-context';
import { seedAlliance } from './alliance/alliance.seed';

/**
 * Registered company packs, keyed by the name used on the command line
 * (`npm run seed:company:built -- <key>`). A pack runs the shared company
 * initialization with its own overrides and then adds its own data; adding a
 * company never changes the system seed or another company's pack.
 */
export const COMPANY_SEED_PACKS = {
  alliance: seedAlliance,
} satisfies Record<string, SeedStep>;

export type CompanySeedKey = keyof typeof COMPANY_SEED_PACKS;
