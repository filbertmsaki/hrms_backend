import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource, IsNull } from 'typeorm';
import { hashPassword } from '../src/common/utils/hash.util';
import { Company } from '../src/modules/companies/entities/company.entity';
import { CompanyUser } from '../src/modules/companies/entities/company-user.entity';
import { CompanyUserPermission } from '../src/modules/companies/entities/company-user-permission.entity';
import { Organization } from '../src/modules/companies/entities/organization.entity';
import { Employee } from '../src/modules/hr/employees/entities/employee.entity';
import { EmploymentStatusEnum } from '../src/modules/hr/employees/enums/employment-status.enum';
import { Permission } from '../src/modules/permissions/entities/permission.entity';
import { Role } from '../src/modules/roles/entities/role.entity';
import { User } from '../src/modules/users/entities/user.entity';
import { createE2eApp } from './helpers/create-e2e-app';

describe('Central HR workspaces (PostgreSQL)', () => {
  let app: INestApplication;
  let db: DataSource;
  let organization: Organization;
  let outside: Organization;
  let a: Company;
  let b: Company;
  let c: Company;
  let operator: string;
  let administrator: string;
  let platform: string;
  let operatorUser: User;
  let grantId: number;
  let leaveId: number;
  const companyIds: number[] = [];
  const userIds: number[] = [];
  const organizationIds: number[] = [];
  const seed = randomUUID().slice(0, 8);
  const password = 'CentralHrFixtures!2026';
  const api = () => request(app.getHttpServer() as App);
  const auth = (token: string) => 'Bearer ' + token;

  async function insertId(sql: string, params: unknown[]) {
    const [{ id }] = await db.query<{ id: number }[]>(sql, params);
    return id;
  }

  async function localPermission(
    membership: CompanyUser,
    name: string,
    branchId?: number,
  ) {
    const permission = await db
      .getRepository(Permission)
      .findOneByOrFail({ name });
    await db.getRepository(CompanyUserPermission).save({
      company_user_id: membership.id,
      permission_id: permission.id,
      scope_type: branchId ? 'branch' : 'company',
      scope_ids: branchId ? [branchId] : null,
    });
  }

  async function login(user: User, octet: number): Promise<string> {
    const { body } = await api()
      .post('/api/auth/login')
      .set('X-Forwarded-For', `10.0.2.${octet}`)
      .send({ email: user.email, password })
      .expect(201);
    return body.access_token as string;
  }

  async function seedCompany(
    company: Company,
    member: CompanyUser,
    author: number,
    label: string,
  ) {
    const branch = await insertId(
      'INSERT INTO branches (company_id, name) VALUES ($1, $2) RETURNING id',
      [company.id, 'Public branch'],
    );
    const restrictedBranch = await insertId(
      'INSERT INTO branches (company_id, name) VALUES ($1, $2) RETURNING id',
      [company.id, 'Restricted branch'],
    );
    const createEmployee = (last: string, branchId: number) =>
      db.getRepository(Employee).save({
        company_id: company.id,
        employee_no: `${label}-${last}`,
        first_name: 'Fixture',
        last_name: last,
        gender: 'female',
        date_of_birth: '1990-01-01',
        primary_branch_id: branchId,
        employment_status: EmploymentStatusEnum.ACTIVE,
      });
    const employee = await createEmployee('Visible', branch);
    await createEmployee('Restricted', restrictedBranch);

    const definition = await insertId(
      `INSERT INTO phase1a_kpi_definitions (company_id, code, created_by) VALUES ($1, 'COVERAGE', $2) RETURNING id`,
      [company.id, author],
    );
    const version = await insertId(
      `INSERT INTO phase1a_kpi_definition_versions
      (company_id, definition_id, version, name, category, measurement_type, direction, frequency, created_by)
      VALUES ($1, $2, 1, 'Coverage', 'operations', 'numeric', 'higher', 'monthly', $3) RETURNING id`,
      [company.id, definition, author],
    );
    const period = await insertId(
      `INSERT INTO phase1a_kpi_periods (company_id, frequency, label, start_date, end_date, created_by)
      VALUES ($1, 'monthly', 'Fixture period', '2026-12-01', '2026-12-31', $2) RETURNING id`,
      [company.id, author],
    );
    await db.query(
      `INSERT INTO phase1a_kpi_assignments
      (company_id, definition_version_id, period_id, subject_type, subject_id, organization_snapshot, created_by)
      VALUES ($1, $2, $3, 'employee', $4, '{}'::jsonb, $5)`,
      [company.id, version, period, employee.id, author],
    );

    const position = await insertId(
      'INSERT INTO positions (company_id, name) VALUES ($1, $2) RETURNING id',
      [company.id, 'Fixture position'],
    );
    await db.query(
      `INSERT INTO recruitment_requests
      (company_id, position_id, manager_employee_id, vacancies, budget_amount, job_title, job_description, status, requested_by_company_user_id)
      VALUES ($1, $2, $3, 1, 100000, 'Fixture job', 'Fixture role', 'PENDING_HR', $4)`,
      [company.id, position, employee.id, author],
    );

    const provider = await insertId(
      `INSERT INTO training_providers (company_id, name) VALUES ($1, 'Fixture provider') RETURNING id`,
      [company.id],
    );
    const program = await insertId(
      `INSERT INTO training_program_versions
      (company_id, code, revision, title, category, objectives, provider_id, effective_from, minimum_attendance, created_by)
      VALUES ($1, 'ORIENTATION', 1, 'Orientation', 'Onboarding', 'Welcome to work', $2, '2026-12-01', 80, $3) RETURNING id`,
      [company.id, provider, author],
    );
    await db.query(
      `INSERT INTO training_sessions
      (company_id, program_id, starts_at, ends_at, delivery, venue, trainer, capacity, status, requested_by)
      VALUES ($1, $2, '2027-01-05T09:00Z', '2027-01-05T11:00Z', 'CLASSROOM', 'Fixture venue', 'Fixture trainer', 10, 'SCHEDULED', $3)`,
      [company.id, program, author],
    );

    const category = await insertId(
      `INSERT INTO engagement_category_versions
      (company_id, kind, code, revision, name, description, effective_from, policy, created_by)
      VALUES ($1, 'RECOGNITION', 'TEAMWORK', 1, 'Teamwork', 'Fixture category', '2026-12-01', '{}'::jsonb, $2) RETURNING id`,
      [company.id, author],
    );
    await db.query(
      `INSERT INTO engagement_cases
      (company_id, kind, category_id, title, reason, effective_date, visibility, status, requested_by)
      VALUES ($1, 'RECOGNITION', $2, 'Thank you', 'Private context', '2026-12-20', 'PRIVATE', 'REVIEWED', $3)`,
      [company.id, category, author],
    );

    const leaveType = await insertId(
      `INSERT INTO leave_types (company_id, name, code) VALUES ($1, 'Fixture Leave', 'FIXTURE') RETURNING id`,
      [company.id],
    );
    const leave = await insertId(
      `INSERT INTO leave_requests
      (company_id, employee_id, leave_type_id, leave_no, start_date, end_date, total_days, reason, created_by_company_user_id, version, status, current_approval_level)
      VALUES ($1, $2, $3, $5, '2027-01-07', '2027-01-07', 1, 'Sensitive leave detail', $4, 1, 'in_review', 1) RETURNING id`,
      [company.id, employee.id, leaveType, author, `FIXTURE-${label}`],
    );
    await db.query(
      `INSERT INTO leave_request_approvals (leave_request_id, approval_level, approver_company_user_id, status)
      VALUES ($1, 1, $2, 'pending')`,
      [leave, member.id],
    );
    await db.query(
      `INSERT INTO action_items
      (company_id, assignee_company_user_id, action_type, source_module, source_entity_type, source_entity_id, source_key, title, version)
      VALUES ($1, $2, 'APPROVAL', 'leave', 'LEAVE_REQUEST', $3, 'fixture-leave', 'Sensitive leave detail', 1),
      ($1, $2, 'APPROVAL', 'payroll', 'PAYROLL_RUN', '1', 'fixture-payroll', 'Private financial record', 1)`,
      [company.id, member.id, String(leave)],
    );
    return { branch, leave };
  }

  beforeAll(async () => {
    if (!process.env.DB_NAME?.endsWith('_e2e'))
      throw new Error('Use an isolated _e2e database');
    app = await createE2eApp();
    db = app.get(DataSource);
    async function createOrganization(label: string) {
      const created = await db
        .getRepository(Organization)
        .save({ name: 'Fixture ' + label, slug: `central-${label}-${seed}` });
      organizationIds.push(created.id);
      return created;
    }
    organization = await createOrganization('group');
    outside = await createOrganization('outside');
    async function company(label: string, parent: Organization) {
      const created = await db.getRepository(Company).save({
        name: `Central HR ${label}`,
        slug: `central-${label}-${seed}`,
        organization_id: parent.id,
      });
      companyIds.push(created.id);
      return created;
    }
    a = await company('A', organization);
    b = await company('B', organization);
    c = await company('C', outside);

    const hashed = await hashPassword(password);
    const platformRole = await db
      .getRepository(Role)
      .findOneByOrFail({ name: 'SUPER_ADMIN', company_id: IsNull() });
    async function createUser(label: string, isPlatform = false) {
      const person = await db.getRepository(User).save({
        user_no: `CH-${label}-${seed}`,
        first_name: 'Central',
        last_name: label,
        email: `${label}.${seed}@example.test`,
        phone: `+255${(Number.parseInt(seed, 16) % 90_000_000) + 10_000_000}${userIds.length}`,
        password: hashed,
        status: 'active',
        user_type: isPlatform ? 'OWNER' : 'COMPANY_USER',
        is_email_verified: true,
        ...(isPlatform ? { roles: [platformRole] } : {}),
      });
      userIds.push(person.id);
      return person;
    }
    const owner = await createUser('owner', true);
    const admin = await createUser('admin');
    operatorUser = await createUser('reviewer');
    const roleless = await createUser('requester');
    const memberships = db.getRepository(CompanyUser);
    await memberships.save({
      company_id: a.id,
      user_id: admin.id,
      status: 'active',
      is_default: true,
    });
    for (const company of [a, b, c]) {
      const member = await memberships.save({
        company_id: company.id,
        user_id: operatorUser.id,
        status: 'active',
        is_default: company.id === a.id,
      });
      const author = await memberships.save({
        company_id: company.id,
        user_id: roleless.id,
        status: 'active',
        is_default: company.id === a.id,
      });
      const seeded = await seedCompany(
        company,
        member,
        author.id,
        company.slug,
      );
      if (company.id === a.id) leaveId = seeded.leave;
      await localPermission(
        member,
        'employees:read',
        company.id === b.id ? seeded.branch : undefined,
      );
      for (const permission of [
        'kpi_analytics:company-read',
        'recruitment:manage',
        'training:manage',
        'engagement:read',
        'engagement:approve',
      ]) {
        await localPermission(member, permission);
      }
      if (company.id !== b.id)
        await localPermission(member, 'training:configure');
    }
    platform = await login(owner, 1);
    administrator = await login(admin, 2);
    operator = await login(operatorUser, 3);
    const appointments = `/api/organizations/${organization.id}/appointments`;
    await api()
      .post(appointments)
      .set('Authorization', auth(platform))
      .send({
        user_id: admin.id,
        role: 'ORGANIZATION_ADMIN',
        all_companies: true,
        reason: 'Fixture administrator',
      })
      .expect(201);
    const granted = await api()
      .post(appointments)
      .set('Authorization', auth(administrator))
      .send({
        user_id: operatorUser.id,
        role: 'CENTRAL_HR',
        all_companies: false,
        company_ids: [a.id, b.id],
        reason: 'Fixture two-company scope',
      })
      .expect(201);
    grantId = granted.body.id as number;
  }, 150_000);

  afterAll(async () => {
    if (!app) return;
    try {
      if (!db?.isInitialized) return;
      await db.query(
        'DELETE FROM company_hr_template_adoptions WHERE company_id = ANY($1::int[])',
        [companyIds],
      );
      await db.query(
        'DELETE FROM organization_hr_template_versions WHERE organization_id = ANY($1::int[])',
        [organizationIds],
      );
      await db.query(
        'DELETE FROM security_events WHERE actor_user_id = ANY($1::int[]) OR target_user_id = ANY($1::int[])',
        [userIds],
      );
      await db.query(
        'DELETE FROM organization_appointments WHERE organization_id = ANY($1::int[])',
        [organizationIds],
      );
      for (const table of [
        'action_items',
        'leave_requests',
        'leave_types',
        'recruitment_requests',
        'training_sessions',
        'training_program_versions',
        'training_providers',
        'engagement_cases',
        'engagement_category_versions',
        'phase1a_kpi_assignments',
        'phase1a_kpi_periods',
        'phase1a_kpi_definition_versions',
        'phase1a_kpi_definitions',
        'employees',
        'positions',
        'branches',
      ]) {
        await db.query(
          `DELETE FROM ${table} WHERE company_id = ANY($1::int[])`,
          [companyIds],
        );
      }
      await db.query('DELETE FROM companies WHERE id = ANY($1::int[])', [
        companyIds,
      ]);
      await db.query('DELETE FROM organizations WHERE id = ANY($1::int[])', [
        organizationIds,
      ]);
      await db.query('DELETE FROM users WHERE id = ANY($1::int[])', [userIds]);
    } finally {
      await app.close();
    }
  }, 120_000);

  it('limits directory reach, four metric families, and the approval inbox to the intersection of appointment and company grants', async () => {
    const path = `/api/organizations/${organization.id}/central-hr`;
    const get = (suffix = '', token = operator) =>
      api().get(`${path}${suffix}`).set('Authorization', auth(token));
    await get('', administrator).expect(403);
    await get('', platform).expect(403);
    await get(`/employees?company_id=${c.id}`).expect(403);
    await get(`/approvals?company_id=${c.id}`).expect(403);
    const { body: summary } = await get()
      .expect(200)
      .expect('Cache-Control', 'private, no-store');
    expect(summary.companies.map(({ id }: { id: number }) => id)).toEqual([
      a.id,
      b.id,
    ]);
    expect(summary.counts).toHaveLength(8);
    for (const area of ['kpi', 'recruitment', 'training', 'recognition']) {
      const filters = `?area=${area}&date_from=2000-01-01&date_to=2099-12-31`;
      const report = await get(`/report${filters}`).expect(200);
      expect(
        report.body.rows
          .map((row: { companyId: number }) => row.companyId)
          .sort(),
      ).toEqual([a.id, b.id].sort());
      expect(JSON.stringify(report.body)).not.toMatch(
        /Private financial record|Sensitive leave detail/,
      );
      await get(`/report${filters}&company_id=${c.id}`).expect(403);
    }
    expect(summary.counts).toEqual(
      expect.arrayContaining(
        ['kpi', 'recruitment', 'training', 'recognition'].flatMap((area) =>
          [a.id, b.id].map((companyId) =>
            expect.objectContaining({ companyId, area, count: 1 }),
          ),
        ),
      ),
    );
    const { body: directory } = await get('/employees?search=fixture').expect(
      200,
    );
    expect(directory.rows).toHaveLength(3);
    expect(
      directory.rows.map(
        ({ name, companyId }: { name: string; companyId: number }) => [
          name,
          companyId,
        ],
      ),
    ).toEqual([
      ['Fixture Restricted', a.id],
      ['Fixture Visible', a.id],
      ['Fixture Visible', b.id],
    ]);
    expect(JSON.stringify(directory)).not.toContain('1990-01-01');
    const { body: inbox } = await get('/approvals').expect(200);
    expect(inbox.rows).toHaveLength(6);
    expect(inbox.rows).toEqual(
      expect.arrayContaining(
        ['leave', 'recruitment', 'recognition'].flatMap((area) =>
          [a.id, b.id].map((companyId) =>
            expect.objectContaining({ companyId, area }),
          ),
        ),
      ),
    );
    expect(JSON.stringify(inbox)).not.toMatch(
      /Sensitive leave detail|Private financial record|Private context|100000/,
    );
    await db.query(
      `UPDATE leave_request_approvals SET status = 'approved' WHERE leave_request_id = $1`,
      [leaveId],
    );
    const { body: updated } = await get(`/approvals?company_id=${a.id}`).expect(
      200,
    );
    expect(
      updated.rows.map(({ area }: { area: string }) => area).sort(),
    ).toEqual(['recognition', 'recruitment']);
  });

  it('pins approved template versions, enforces local adoption grants, and rejects revoked organization access', async () => {
    const orgPath = `/api/organizations/${organization.id}`;
    const template = {
      area: 'training',
      code: 'ORIENTATION',
      title: 'Approved orientation',
      content: 'Confirm employee equipment and contacts.',
      approval_reference: 'FIXTURE-HR-2026',
    };
    const publish = (
      token: string,
      parent = orgPath,
      content = template.content,
    ) =>
      api()
        .post(`${parent}/hr-templates`)
        .set('Authorization', auth(token))
        .send({ ...template, content });
    const catalog = (id: number) =>
      api()
        .get(`${orgPath}/central-hr/templates`)
        .query({ company_id: id })
        .set('Authorization', auth(operator));
    const adopt = (
      id: number,
      version: number,
      revision: number,
      override?: string,
    ) =>
      api()
        .put(`${orgPath}/central-hr/companies/${id}/templates`)
        .set('Authorization', auth(operator))
        .send({
          version_id: version,
          revision,
          approval_reference: 'FIXTURE-EMPLOYER-A',
          content_override: override,
        });

    await publish(operator).expect(403);
    const first = (await publish(administrator).expect(201)).body;
    const external = (
      await publish(platform, `/api/organizations/${outside.id}`).expect(201)
    ).body;
    await adopt(c.id, first.id, 0).expect(403);
    await adopt(b.id, first.id, 0).expect(403);
    await adopt(a.id, external.id, 0).expect(404);
    await adopt(a.id, first.id, 0, 'Local approved checklist').expect(200, {
      version_id: first.id,
      revision: 1,
    });
    await adopt(a.id, first.id, 0).expect(409);
    const second = (
      await publish(administrator, orgPath, 'New shared checklist.').expect(201)
    ).body;
    const { body: selected } = await catalog(a.id).expect(200);
    expect(selected.templates).toMatchObject([{ id: second.id, version: 2 }]);
    expect(selected.adoptions).toMatchObject([
      {
        id: first.id,
        version: 1,
        content_override: 'Local approved checklist',
      },
    ]);
    const { body: peer } = await catalog(b.id).expect(200);
    expect(peer.adoptions).toEqual([]);
    await adopt(a.id, second.id, 1).expect(200, {
      version_id: second.id,
      revision: 2,
    });
    expect((await catalog(a.id).expect(200)).body.adoptions).toMatchObject([
      { id: second.id, content_override: null },
    ]);
    expect(
      await db.query(
        `SELECT event_type FROM security_events WHERE actor_user_id = $1 AND company_id = $2
      AND event_type = 'COMPANY_HR_TEMPLATE_ADOPTED' ORDER BY id`,
        [operatorUser.id, a.id],
      ),
    ).toHaveLength(2);
    await api()
      .post(`${orgPath}/appointments/${grantId}/revoke`)
      .set('Authorization', auth(administrator))
      .send({ reason: 'Fixture appointment finished' })
      .expect(201);
    await catalog(a.id).expect(403);
    await adopt(a.id, second.id, 2).expect(403);
  });
});
