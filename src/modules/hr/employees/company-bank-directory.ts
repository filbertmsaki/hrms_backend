import type { EntityManager } from 'typeorm';

/**
 * Banks offered in a new company's bank directory. This is the live catalog used
 * when a company is created or seeded; edit it here. Migration 1797900205000
 * keeps its own frozen copy in database/migration-helpers.
 */
export const DEFAULT_COMPANY_BANKS: readonly string[] = [
  'Absa Bank Tanzania Limited',
  'Access Bank Tanzania Limited',
  'Akiba Commercial Bank Plc',
  'Amana Bank Limited',
  'Azania Bank Limited',
  'Bank of Africa Tanzania Limited',
  'Bank of Baroda Tanzania Limited',
  'Bank of India Tanzania Limited',
  'China Dasheng Bank Limited',
  'Citibank Tanzania Limited',
  'Cooperative Bank of Tanzania Limited',
  'CRDB Bank Plc',
  'DCB Commercial Bank Plc',
  'Diamond Trust Bank Tanzania Plc',
  'Ecobank Tanzania Limited',
  'Equity Bank Tanzania Limited',
  'Exim Bank Tanzania Limited',
  'Guaranty Trust Bank Tanzania Limited',
  'Habib African Bank Limited',
  'I&M Bank Tanzania Limited',
  'International Commercial Bank Tanzania Limited',
  'KCB Bank Tanzania Limited',
  'Letshego Faidika Bank Tanzania Limited',
  'Mkombozi Commercial Bank Plc',
  'Mwalimu Commercial Bank Plc',
  'Mwanga Hakika Bank Limited',
  'National Bank of Commerce Limited',
  'NMB Bank Plc',
  'NCBA Bank Tanzania Limited',
  "People's Bank of Zanzibar Limited",
  'Stanbic Bank Tanzania Limited',
  'Standard Chartered Bank Tanzania Limited',
  'Tanzania Commercial Bank Plc',
  'United Bank for Africa Tanzania Limited',
];

export async function initializeCompanyBankDirectory(
  manager: EntityManager,
  companyId: number | null = null,
): Promise<void> {
  // Claim each directory once, even if an administrator subsequently removes every bank.
  await manager.query(
    `WITH initializing AS (
    UPDATE companies SET metadata = jsonb_set(COALESCE(NULLIF(metadata::jsonb, 'null'::jsonb), '{}'::jsonb), '{bank_directory_initialized}', 'true'::jsonb)::json
    WHERE ($1::integer IS NULL OR id = $1) AND status <> 'deleted'
      AND metadata->>'bank_directory_initialized' IS DISTINCT FROM 'true'
    RETURNING id
  )
  INSERT INTO company_banks (company_id, name)
  SELECT c.id, b.name FROM initializing c
  CROSS JOIN unnest($2::text[]) AS b(name)
  WHERE NOT EXISTS (SELECT 1 FROM company_banks existing
    WHERE existing.company_id = c.id AND lower(trim(existing.name)) = lower(b.name))
  ON CONFLICT (company_id, name) DO NOTHING`,
    [companyId, DEFAULT_COMPANY_BANKS],
  );
}
