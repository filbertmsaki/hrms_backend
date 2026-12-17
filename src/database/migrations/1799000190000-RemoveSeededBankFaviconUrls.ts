import type { MigrationInterface, QueryRunner } from 'typeorm';
import { initialBanks } from '../migration-helpers/company-bank-directory-1797900205000';

export class RemoveSeededBankFaviconUrls1799000190000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(
      'UPDATE company_banks SET logo_url = NULL WHERE logo_url = ANY($1::text[])',
      [initialBanks.map(({ logo_url }) => logo_url)],
    );
  }

  async down(): Promise<void> {
    // Restoring the defaults could overwrite an administrator's logo removal.
  }
}
