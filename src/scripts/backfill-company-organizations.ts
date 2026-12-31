import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { DataSource, type DataSourceOptions } from 'typeorm';
import { loadCommandEnv } from '../database/load-command-env';
import { createBaseTypeOrmOptionsFromEnv } from '../database/typeorm-options';
import { SecurityEventOutcome } from '../modules/security/enums/security-event-outcome.enum';
import { SecurityEventType } from '../modules/security/enums/security-event-type.enum';

type CompanyReference = { id: number; slug: string };

type OrganizationManifest = {
  target: { host: string; port: number; database: string };
  approvalReference: string;
  organizations: {
    name: string;
    slug: string;
    companies: CompanyReference[];
  }[];
};

type StoredCompany = CompanyReference & { organization_id: number | null };
type StoredOrganization = { id: number; name: string; slug: string };
type OrganizationBackfillResult = {
  organizationId: number | null;
  slug: string;
  action: 'existing' | 'create' | 'created';
  companies: (CompanyReference & {
    action: 'already_linked' | 'link' | 'linked';
  })[];
};

function object(value: unknown, label: string, keys: string[]) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(label + ' must be an object.');
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!keys.includes(key))
      throw new Error('Unknown field ' + label + '.' + key);
  }
  return record;
}

function text(value: unknown, label: string, maxLength = 120): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.trim() !== value ||
    value.includes('\0') ||
    value.length > maxLength
  ) {
    throw new Error(
      label +
        ' must be nonempty, trimmed text of at most ' +
        maxLength +
        ' characters.',
    );
  }
  return value;
}

function positiveInteger(value: unknown, label: string, max: number): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > max
  ) {
    throw new Error(label + ' must be an integer between 1 and ' + max + '.');
  }
  return value;
}

function items(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(label + ' must be a nonempty array.');
  }
  return value;
}

export function parseOrganizationManifest(
  value: unknown,
): OrganizationManifest {
  const manifest = object(value, 'manifest', [
    'target',
    'approvalReference',
    'organizations',
  ]);
  const target = object(manifest.target, 'target', [
    'host',
    'port',
    'database',
  ]);
  const orgSlugs = new Set<string>();
  const companyIds = new Set<number>();
  const companySlugs = new Set<string>();

  return {
    target: {
      host: text(target.host, 'target.host', 255),
      port: positiveInteger(target.port, 'target.port', 65_535),
      database: text(target.database, 'target.database', 63),
    },
    approvalReference: text(manifest.approvalReference, 'approvalReference'),
    organizations: items(manifest.organizations, 'organizations').map(
      (entry, index) => {
        const label = 'organizations[' + index + ']';
        const organization = object(entry, label, [
          'name',
          'slug',
          'companies',
        ]);
        const slug = text(organization.slug, label + '.slug');
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
          throw new Error(
            label +
              '.slug must use lowercase letters, digits, and single hyphens.',
          );
        }
        if (orgSlugs.has(slug))
          throw new Error('Duplicate organization slug ' + slug + '.');
        orgSlugs.add(slug);

        return {
          name: text(organization.name, label + '.name'),
          slug,
          companies: items(organization.companies, label + '.companies').map(
            (entry, index) => {
              const companyLabel = label + '.companies[' + index + ']';
              const company = object(entry, companyLabel, ['id', 'slug']);
              const id = positiveInteger(
                company.id,
                companyLabel + '.id',
                2_147_483_647,
              );
              const slug = text(company.slug, companyLabel + '.slug');
              if (companyIds.has(id) || companySlugs.has(slug)) {
                throw new Error(
                  'Duplicate company reference ' + id + ' (' + slug + ').',
                );
              }
              companyIds.add(id);
              companySlugs.add(slug);
              return { id, slug };
            },
          ),
        };
      },
    ),
  };
}

export async function backfillCompanyOrganizations(
  dataSource: DataSource,
  manifest: OrganizationManifest,
  apply: boolean,
) {
  const { target, approvalReference } = manifest;
  assertTarget(dataSource.options, target);

  return dataSource.transaction(
    apply ? 'READ COMMITTED' : 'REPEATABLE READ',
    async (manager) => {
      if (!apply) await manager.query('SET TRANSACTION READ ONLY');
      const [connection] = await manager.query<
        { database: string; schema: string }[]
      >('SELECT current_database() AS database, current_schema() AS schema');
      if (connection.database !== target.database) {
        throw new Error(
          'Connected to a different database than the manifest target.',
        );
      }

      if (apply) {
        await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
          'hrms:organization:backfill',
        ]);
      }

      const lock = apply ? ' FOR UPDATE' : '';
      const organizations = await manager.query<StoredOrganization[]>(
        'SELECT id, name, slug FROM organizations WHERE slug = ANY($1::text[]) ORDER BY slug' +
          lock,
        [manifest.organizations.map(({ slug }) => slug)],
      );
      const companyRows = await manager.query<StoredCompany[]>(
        'SELECT id, slug, organization_id FROM companies WHERE id = ANY($1::int[]) ORDER BY id' +
          lock,
        [
          manifest.organizations.flatMap(({ companies }) =>
            companies.map(({ id }) => id),
          ),
        ],
      );
      const existing = new Map(
        organizations.map((organization) => [organization.slug, organization]),
      );
      const companies = new Map(
        companyRows.map((company) => [company.id, company]),
      );
      const plans = manifest.organizations.map(
        ({ name, slug, companies: references }) => {
          const organization = existing.get(slug);
          if (organization && organization.name !== name) {
            throw new Error(
              'Organization ' + slug + ' exists with a different name.',
            );
          }
          const members = references.map(({ id, slug: expectedSlug }) => {
            const company = companies.get(id);
            if (!company || company.slug !== expectedSlug) {
              throw new Error(
                'Company ' +
                  id +
                  ' does not match the approved slug ' +
                  expectedSlug +
                  '.',
              );
            }
            if (
              company.organization_id !== null &&
              company.organization_id !== organization?.id
            ) {
              throw new Error(
                'Company ' +
                  expectedSlug +
                  ' already belongs to another organization.',
              );
            }
            return company;
          });

          return { organization, name, slug, members };
        },
      );

      const results: OrganizationBackfillResult[] = [];
      for (const { organization, name, slug, members } of plans) {
        let organizationId = organization?.id ?? null;
        const pending = members.filter(
          ({ organization_id }) => organization_id === null,
        );

        if (apply) {
          if (organizationId === null) {
            const [created] = await manager.query<{ id: number }[]>(
              'INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING id',
              [name, slug],
            );
            organizationId = created.id;
          }
          if (pending.length > 0) {
            const audited = await manager.query<{ company_id: number }[]>(
              `
              WITH linked AS (
                UPDATE companies SET organization_id = $1
                WHERE id = ANY($2::int[]) AND organization_id IS NULL
                RETURNING id
              )
              INSERT INTO security_events (
                event_type, outcome, company_id, resource_type, resource_id,
                reason, old_values, new_values, metadata
              )
              SELECT $3, $4, id, 'company', id::text, $5,
                '{"organization_id":null}'::jsonb,
                jsonb_build_object('organization_id', $1::int),
                jsonb_build_object('source', 'organization_backfill', 'database_role', current_user::text)
              FROM linked
              RETURNING company_id
            `,
              [
                organizationId,
                pending.map(({ id }) => id),
                SecurityEventType.COMPANY_ORGANIZATION_LINKED,
                SecurityEventOutcome.SUCCESS,
                approvalReference,
              ],
            );
            if (audited.length !== pending.length) {
              throw new Error(
                'Company assignments changed while applying the manifest for ' +
                  slug +
                  '.',
              );
            }
          }
        }

        results.push({
          organizationId,
          slug,
          action: organization ? 'existing' : apply ? 'created' : 'create',
          companies: members.map(({ id, slug, organization_id }) => ({
            id,
            slug,
            action:
              organization_id !== null
                ? 'already_linked'
                : apply
                  ? 'linked'
                  : 'link',
          })),
        });
      }

      return {
        mode: apply ? 'apply' : 'preview',
        target,
        schema: connection.schema,
        approvalReference,
        organizations: results,
      };
    },
  );
}

function assertTarget(
  options: DataSourceOptions,
  target: OrganizationManifest['target'],
): asserts options is Extract<DataSourceOptions, { type: 'postgres' }> {
  if (
    options.type !== 'postgres' ||
    options.host !== target.host ||
    options.port !== target.port ||
    options.database !== target.database
  ) {
    throw new Error(
      'Manifest target does not match the configured PostgreSQL host, port, and database.',
    );
  }
}

async function main() {
  const { values } = parseArgs({
    options: { manifest: { type: 'string' }, apply: { type: 'boolean' } },
  });
  if (!values.manifest) {
    throw new Error(
      'Usage: npm run organization:backfill -- --manifest <file.json> [--apply]',
    );
  }
  const raw = (await readFile(values.manifest, 'utf8')).replace(/^\uFEFF/, '');
  const manifest = parseOrganizationManifest(JSON.parse(raw) as unknown);
  const options = createBaseTypeOrmOptionsFromEnv(loadCommandEnv());
  assertTarget(options, manifest.target);
  const dataSource = new DataSource({
    ...options,
    logging: false,
    installExtensions: false,
  });
  await dataSource.initialize();
  try {
    console.log(
      JSON.stringify(
        await backfillCompanyOrganizations(
          dataSource,
          manifest,
          values.apply === true,
        ),
        null,
        2,
      ),
    );
  } finally {
    await dataSource.destroy();
  }
}

if (require.main === module) {
  void main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
