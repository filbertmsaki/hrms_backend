import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { createBaseTypeOrmOptionsFromEnv } from '../src/database/typeorm-options';
import {
  backfillCompanyOrganizations,
  parseOrganizationManifest,
} from '../src/scripts/backfill-company-organizations';

describe('Company organization backfill (PostgreSQL)', () => {
  const options = createBaseTypeOrmOptionsFromEnv();
  if (options.type !== 'postgres') throw new Error('PostgreSQL is required.');
  const source = new DataSource({ ...options, installExtensions: false });
  const target = {
    host: options.host,
    port: options.port,
    database: options.database,
  };

  let prefix: string;
  let companies: { id: number; slug: string }[] = [];

  beforeAll(async () => {
    await source.initialize();
  });

  beforeEach(async () => {
    prefix = 'organization-backfill-' + randomUUID();
    companies = [];
    companies = await source.query<{ id: number; slug: string }[]>(
      `INSERT INTO companies (name, slug, metadata)
       SELECT suffix, $1 || suffix, '{"timezone":"Africa/Dar_es_Salaam"}'::json
       FROM unnest(ARRAY['-a', '-b', '-c', '-unlisted']) AS fixture(suffix)
       ORDER BY suffix
       RETURNING id, slug`,
      [prefix],
    );
  });

  afterEach(async () => {
    if (!source.isInitialized || companies.length === 0) return;
    const companyIds = companies.map(({ id }) => id);
    await source.query(
      'DELETE FROM security_events WHERE company_id = ANY($1::int[])',
      [companyIds],
    );
    await source.query('DELETE FROM companies WHERE id = ANY($1::int[])', [
      companyIds,
    ]);
    await source.query(
      'DELETE FROM organizations WHERE slug = ANY($1::text[])',
      [[prefix + '-group', prefix + '-other', prefix + '-conflict']],
    );
  });

  afterAll(async () => {
    if (source.isInitialized) await source.destroy();
  });

  function manifestInput() {
    const [a, b, c] = companies.map(({ id, slug }) => ({ id, slug }));
    return {
      target,
      approvalReference: 'fixture-approval',
      organizations: [
        { name: 'Group', slug: prefix + '-group', companies: [a, b] },
        { name: 'Other group', slug: prefix + '-other', companies: [c] },
      ],
    };
  }

  function companySnapshot() {
    return source.query<
      { id: number; organization_id: number | null; record: unknown }[]
    >(
      "SELECT id, organization_id, to_jsonb(company) - 'organization_id' AS record FROM companies company WHERE id = ANY($1::int[]) ORDER BY id",
      [companies.map(({ id }) => id)],
    );
  }

  it('previews without writes, links companies once, and preserves the existing company records', async () => {
    const manifest = parseOrganizationManifest(manifestInput());
    const before = await companySnapshot();
    const preview = await backfillCompanyOrganizations(source, manifest, false);
    expect(preview.mode).toBe('preview');
    expect(
      preview.organizations.map(({ action, organizationId }) => [
        action,
        organizationId,
      ]),
    ).toEqual([
      ['create', null],
      ['create', null],
    ]);
    expect(await companySnapshot()).toEqual(before);

    const applied = await Promise.all([
      backfillCompanyOrganizations(source, manifest, true),
      backfillCompanyOrganizations(source, manifest, true),
    ]);
    expect(
      applied
        .flatMap(({ organizations }) =>
          organizations.map(({ action }) => action),
        )
        .sort(),
    ).toEqual(['created', 'created', 'existing', 'existing']);

    const after = await companySnapshot();
    expect(after.map(({ record }) => record)).toEqual(
      before.map(({ record }) => record),
    );
    expect(after[0].organization_id).toBeGreaterThan(0);
    expect(after[1].organization_id).toBe(after[0].organization_id);
    expect(after[2].organization_id).toBeGreaterThan(0);
    expect(after[2].organization_id).not.toBe(after[0].organization_id);
    expect(after[3].organization_id).toBeNull();

    const events = await source.query(
      'SELECT company_id, reason, old_values, new_values FROM security_events WHERE event_type = $1 AND company_id = ANY($2::int[]) ORDER BY company_id',
      ['COMPANY_ORGANIZATION_LINKED', companies.map(({ id }) => id)],
    );
    expect(events).toEqual(
      after.slice(0, 3).map(({ id, organization_id }) => ({
        company_id: id,
        reason: 'fixture-approval',
        old_values: { organization_id: null },
        new_values: { organization_id },
      })),
    );
  });

  it('rejects stale company references and attempts to move a linked company', async () => {
    const input = manifestInput();
    const before = await companySnapshot();
    const stale = parseOrganizationManifest({
      ...input,
      organizations: [
        input.organizations[0],
        {
          ...input.organizations[1],
          companies: [{ id: companies[2].id, slug: 'stale-company-slug' }],
        },
      ],
    });
    await expect(
      backfillCompanyOrganizations(source, stale, true),
    ).rejects.toThrow('does not match the approved slug');
    expect(await companySnapshot()).toEqual(before);
    expect(
      await source.query(
        'SELECT id FROM organizations WHERE slug = ANY($1::text[])',
        [input.organizations.map(({ slug }) => slug)],
      ),
    ).toEqual([]);

    await backfillCompanyOrganizations(
      source,
      parseOrganizationManifest(input),
      true,
    );
    const established = await companySnapshot();
    const conflict = parseOrganizationManifest({
      ...input,
      organizations: [
        {
          name: 'Conflict',
          slug: prefix + '-conflict',
          companies: [{ id: companies[0].id, slug: companies[0].slug }],
        },
      ],
    });
    await expect(
      backfillCompanyOrganizations(source, conflict, true),
    ).rejects.toThrow('already belongs to another organization');
    expect(await companySnapshot()).toEqual(established);
  });

  it('rejects duplicate company references and a manifest for a different target', async () => {
    const input = manifestInput();
    expect(() =>
      parseOrganizationManifest({
        ...input,
        organizations: [
          input.organizations[0],
          {
            ...input.organizations[1],
            companies: [input.organizations[0].companies[0]],
          },
        ],
      }),
    ).toThrow('Duplicate company reference');

    const wrongTarget = parseOrganizationManifest({
      ...input,
      target: { ...target, database: 'another_database' },
    });
    await expect(
      backfillCompanyOrganizations(source, wrongTarget, true),
    ).rejects.toThrow('Manifest target does not match');
  });
});
