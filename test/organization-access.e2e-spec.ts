import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { Workbook } from 'exceljs';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource, IsNull } from 'typeorm';
import { hashPassword } from '../src/common/utils/hash.util';
import { Company } from '../src/modules/companies/entities/company.entity';
import { CompanyUserPermission } from '../src/modules/companies/entities/company-user-permission.entity';
import { CompanyUser } from '../src/modules/companies/entities/company-user.entity';
import { Organization } from '../src/modules/companies/entities/organization.entity';
import { Role } from '../src/modules/roles/entities/role.entity';
import { Employee } from '../src/modules/hr/employees/entities/employee.entity';
import { EmploymentStatusEnum } from '../src/modules/hr/employees/enums/employment-status.enum';
import { Permission } from '../src/modules/permissions/entities/permission.entity';
import { User } from '../src/modules/users/entities/user.entity';
import { createE2eApp } from './helpers/create-e2e-app';

describe('Organization access and company session isolation (PostgreSQL)', () => {
  let app: INestApplication;
  let db: DataSource;
  let group: Organization;
  let foreign: Organization;
  let companyA: Company;
  let companyB: Company;
  let companyC: Company;
  let administrator: User;
  let centralHr: User;
  let multiCompanyUser: User;
  let outsideMember: User;
  let owner: User;
  const companyIds: number[] = [];
  const organizationIds: number[] = [];
  const userIds: number[] = [];
  const password = 'OrganizationTest!2026';
  let loginIp = 1;

  const api = () => request(app.getHttpServer() as App);
  const bearer = (access: string) => 'Bearer ' + access;

  beforeAll(async () => {
    app = await createE2eApp();
    db = app.get(DataSource);
    const key = randomUUID().slice(0, 8);
    const organizations = db.getRepository(Organization);
    group = await organizations.save({
      name: 'Group fixture',
      slug: 'org-group-' + key,
    });
    organizationIds.push(group.id);
    foreign = await organizations.save({
      name: 'Outside fixture',
      slug: 'org-outside-' + key,
    });
    organizationIds.push(foreign.id);

    const companies = db.getRepository(Company);
    for (const [label, organization] of [
      ['a', group],
      ['b', group],
      ['c', foreign],
    ] as const) {
      const company = await companies.save({
        name: 'Organization company ' + label,
        slug: 'org-company-' + label + '-' + key,
        organization_id: organization.id,
      });
      companyIds.push(company.id);
      if (label === 'a') companyA = company;
      else if (label === 'b') companyB = company;
      else companyC = company;
    }

    const users = db.getRepository(User);
    const memberships = db.getRepository(CompanyUser);
    const platformRole = await db
      .getRepository(Role)
      .findOneByOrFail({ name: 'SUPER_ADMIN', company_id: IsNull() });
    const hashedPassword = await hashPassword(password);
    async function createUser(
      label: string,
      companies: Company[],
      platform = false,
    ) {
      const user = await users.save({
        user_no: ('ORG-' + label + '-' + key).slice(0, 20),
        first_name: 'Organization',
        last_name: label,
        email: 'organization-' + label + '-' + key + '@example.test',
        phone:
          '+2559' +
          (Number.parseInt(key.slice(0, 6), 16) % 10_000_000)
            .toString()
            .padStart(7, '0') +
          userIds.length,
        password: hashedPassword,
        status: 'active',
        user_type: platform ? 'OWNER' : 'COMPANY_USER',
        is_email_verified: true,
        auth_token_version: 1,
        ...(platform ? { roles: [platformRole] } : {}),
      });
      userIds.push(user.id);
      await memberships.save(
        companies.map((company, index) => ({
          company_id: company.id,
          user_id: user.id,
          status: 'active',
          is_default: index === 0,
        })),
      );
      return user;
    }
    owner = await createUser('owner', [], true);
    administrator = await createUser('administrator', [companyA]);
    centralHr = await createUser('hr', [companyA]);
    multiCompanyUser = await createUser('switcher', [companyA, companyB]);
    outsideMember = await createUser('outside', [companyC]);
  }, 120_000);

  afterAll(async () => {
    if (!db?.isInitialized) return;
    try {
      for (const table of [
        'payroll_approval_workflows',
        'leave_requests',
        'leave_types',
        'attendance_daily_summaries',
        'offboarding_requests',
        'employees',
      ]) {
        await db.query(
          `DELETE FROM ${table} WHERE company_id = ANY($1::int[])`,
          [companyIds],
        );
      }
      await db.query(
        'DELETE FROM security_events WHERE actor_user_id = ANY($1::int[]) OR target_user_id = ANY($1::int[])',
        [userIds],
      );
      await db.query(
        'DELETE FROM organization_appointments WHERE organization_id = ANY($1::int[])',
        [organizationIds],
      );
      await db.query(
        'DELETE FROM company_users WHERE user_id = ANY($1::int[])',
        [userIds],
      );
      await db.query('DELETE FROM users WHERE id = ANY($1::int[])', [userIds]);
      await db.query('DELETE FROM companies WHERE id = ANY($1::int[])', [
        companyIds,
      ]);
      await db.query('DELETE FROM organizations WHERE id = ANY($1::int[])', [
        organizationIds,
      ]);
    } finally {
      await app.close();
    }
  }, 120_000);

  async function login(user: User) {
    const response = await api()
      .post('/api/auth/login')
      .set('X-Forwarded-For', `10.0.1.${loginIp++}`)
      .send({ email: user.email, password })
      .expect(201);
    return {
      access: response.body.access_token as string,
      refresh: response.body.refresh_token as string,
      companyId: response.body.company?.id as number | undefined,
    };
  }

  it('publishes approved issuer details and starts the session in the named company', async () => {
    const publicBrand = (company: Company) =>
      `/api/auth/sign-in-brand/${company.slug}`;
    const originalMetadata = companyB.metadata;
    await api().get(publicBrand(companyB)).expect(404);
    try {
      await db.getRepository(Company).update(companyB.id, {
        metadata: {
          ...originalMetadata,
          legal: { legal_name: 'East Services Limited', tin: 'PRIVATE-TIN' },
        },
      });
      const brandPath = `/api/companies/${companyB.id}/sign-in-branding`;
      const platform = await login(owner);
      const regular = await login(multiCompanyUser);
      const read = await api()
        .get(brandPath)
        .set('Authorization', bearer(platform.access))
        .expect(200);
      const branding = {
        version: read.body.version,
        enabled: true,
        logo_url: '/uploads/companies/east.png',
        support_email: 'hr-east@example.test',
        reason: 'Approved sign-in brand',
      };
      const publish = (payload: object, token = platform.access) =>
        api()
          .patch(brandPath)
          .set('Authorization', bearer(token))
          .send(payload);
      await publish(branding, regular.access).expect(403);
      await publish({
        ...branding,
        logo_url: '//outside.example.test/east.png',
      }).expect(400);
      await publish(branding).expect(200);
      await publish(branding).expect(409);
      const response = await api()
        .get(publicBrand(companyB))
        .expect('Cache-Control', 'private, no-store')
        .expect(200);
      expect(response.body).toEqual({
        name: companyB.name,
        legalName: 'East Services Limited',
        logoUrl: '/uploads/companies/east.png',
        supportEmail: 'hr-east@example.test',
      });
      await api()
        .post('/api/auth/login')
        .set('X-Forwarded-For', '10.0.4.1')
        .send({
          email: outsideMember.email,
          password,
          company_slug: companyB.slug,
        })
        .expect(403);
      const loginResult = await api()
        .post('/api/auth/login')
        .set('X-Forwarded-For', '10.0.4.2')
        .send({
          email: multiCompanyUser.email,
          password,
          company_slug: companyB.slug,
        })
        .expect(201);
      expect(loginResult.body.company.id).toBe(companyB.id);
      const session = await api()
        .get('/api/auth/session')
        .set('Authorization', bearer(loginResult.body.access_token as string))
        .expect(200);
      expect(session.body.companyId).toBe(companyB.id);
    } finally {
      await db
        .getRepository(Company)
        .update(companyB.id, { metadata: originalMetadata ?? null });
    }
  });

  it('limits organization appointments by company and preserves independent company permissions', async () => {
    const platform = await login(owner);
    const admin = await login(administrator);
    const hr = await login(centralHr);
    const path = '/api/organizations/' + group.id;
    await api()
      .get('/api/organizations')
      .set('Authorization', bearer(hr.access))
      .expect(200, []);
    await api()
      .post(path + '/appointments')
      .set('Authorization', bearer(platform.access))
      .send({
        user_id: administrator.id,
        role: 'ORGANIZATION_ADMIN',
        all_companies: true,
        reason: 'Approved appointment',
      })
      .expect(201);
    await api()
      .post(path + '/appointments')
      .set('Authorization', bearer(admin.access))
      .send({
        user_id: centralHr.id,
        role: 'ORGANIZATION_ADMIN',
        all_companies: true,
        reason: 'Attempted promotion',
      })
      .expect(403);
    const scope = {
      user_id: centralHr.id,
      role: 'CENTRAL_HR',
      all_companies: false,
      reason: 'Approved reading scope',
    };
    await api()
      .post(path + '/appointments')
      .set('Authorization', bearer(admin.access))
      .send({
        ...scope,
        company_ids: [companyC.id],
      })
      .expect(400);
    const grant = await api()
      .post(path + '/appointments')
      .set('Authorization', bearer(admin.access))
      .send({
        ...scope,
        company_ids: [companyB.id],
      })
      .expect(201);
    const appointmentId = grant.body.id as number;

    await api()
      .get('/api/organizations')
      .set('Authorization', bearer(hr.access))
      .expect(200, [
        {
          id: group.id,
          name: group.name,
          canManageAppointments: false,
          canUseCentralHr: true,
          canViewWorkforceReport: false,
        },
      ]);
    await api()
      .get(path + '/companies')
      .set('Authorization', bearer(hr.access))
      .expect(200, [
        {
          id: companyB.id,
          name: companyB.name,
          slug: companyB.slug,
          canEnter: false,
        },
      ]);
    await api()
      .get('/api/organizations/' + foreign.id + '/companies')
      .set('Authorization', bearer(hr.access))
      .expect(403);
    await api()
      .get(path + '/appointments')
      .set('Authorization', bearer(hr.access))
      .expect(403);
    await api()
      .post('/api/auth/switch-company')
      .set('Authorization', bearer(hr.access))
      .send({ company_id: companyB.id })
      .expect(401);
    await api()
      .get('/api/payroll/runs/periods/1')
      .set('Authorization', bearer(hr.access))
      .expect(403);
    await api()
      .get('/api/profile-photos/' + companyB.id + '/employee-1-avatar.webp')
      .set('Authorization', bearer(hr.access))
      .expect(404);

    await api()
      .post(path + '/appointments/' + appointmentId + '/revoke')
      .set('Authorization', bearer(admin.access))
      .send({ reason: 'Appointment ended' })
      .expect(201);
    await api()
      .get(path + '/companies')
      .set('Authorization', bearer(hr.access))
      .expect(403);
    await api()
      .get('/api/auth/session')
      .set('Authorization', bearer(hr.access))
      .expect(200);
    const audit = await db.query(
      `SELECT event_type, company_id FROM security_events
       WHERE resource_type = 'organization_appointment' AND resource_id = $1 ORDER BY id`,
      [String(appointmentId)],
    );
    expect(audit).toEqual([
      { event_type: 'ORGANIZATION_APPOINTMENT_GRANTED', company_id: null },
      { event_type: 'ORGANIZATION_APPOINTMENT_REVOKED', company_id: null },
    ]);
  });

  it('switches one session, rejects stale credentials after switching back, and saves preferences explicitly', async () => {
    const deviceOne = await login(multiCompanyUser);
    const deviceTwo = await login(multiCompanyUser);
    const switchToB = await api()
      .post('/api/auth/switch-company')
      .set('Authorization', bearer(deviceOne.access))
      .send({ company_id: companyB.id })
      .expect(201);
    const accessB = switchToB.body.access_token as string;
    const fallback = await login(multiCompanyUser);
    expect(fallback.companyId).toBe(companyA.id);
    await api()
      .get('/api/auth/session')
      .set('Authorization', bearer(deviceTwo.access))
      .expect(200);
    const switchBack = await api()
      .post('/api/auth/switch-company')
      .set('Authorization', bearer(accessB))
      .send({ company_id: companyA.id })
      .expect(201);
    const newAccess = switchBack.body.access_token as string;

    await api()
      .get('/api/auth/session')
      .set('Authorization', bearer(deviceOne.access))
      .expect(401);
    await api()
      .post('/api/auth/refresh')
      .send({ refresh_token: switchToB.body.refresh_token })
      .expect(401);
    await api()
      .get('/api/auth/session')
      .set('Authorization', bearer(newAccess))
      .expect(200);
    await api()
      .patch('/api/auth/company-preference')
      .set('Authorization', bearer(newAccess))
      .send({ company_id: companyB.id })
      .expect(200, { company_id: companyB.id });
    const choices = await api()
      .get('/api/auth/companies')
      .set('Authorization', bearer(newAccess))
      .expect(200);
    expect(choices.body).toEqual([
      { id: companyB.id, name: companyB.name, is_default: true },
      { id: companyA.id, name: companyA.name, is_default: false },
    ]);
    await api()
      .patch('/api/auth/company-preference')
      .set('Authorization', bearer(newAccess))
      .send({ company_id: companyC.id })
      .expect(404);
    expect((await login(multiCompanyUser)).companyId).toBe(companyB.id);
    const stillA = await api()
      .get('/api/auth/session')
      .set('Authorization', bearer(newAccess))
      .expect(200);
    expect(stillA.body.companyId).toBe(companyA.id);
  });

  it('reconciles two employers and reauthorizes report filters and every export', async () => {
    const aMember = await db.getRepository(CompanyUser).findOneByOrFail({
      company_id: companyA.id,
      user_id: multiCompanyUser.id,
    });
    const permission = await db.getRepository(Permission).findOneByOrFail({
      name: 'dashboard:management',
    });
    await db.getRepository(CompanyUserPermission).save({
      company_user_id: aMember.id,
      permission_id: permission.id,
      scope_type: 'company',
    });
    await db
      .getRepository(CompanyUser)
      .update(
        { user_id: multiCompanyUser.id, company_id: companyB.id },
        { is_default: false },
      );
    await db
      .getRepository(CompanyUser)
      .update(
        { user_id: multiCompanyUser.id, company_id: companyA.id },
        { is_default: true },
      );
    const platform = await login(owner);
    const reporter = await login(multiCompanyUser);
    const restricted = await login(centralHr);
    expect(reporter.companyId).toBe(companyA.id);
    const orgPath = '/api/organizations/' + group.id;
    const reportPath = orgPath + '/workforce-report';
    const period = { date_from: '2026-11-01', date_to: '2026-11-30' };
    const get = (
      path: string,
      access = reporter.access,
      query: Record<string, string> = period,
    ) => api().get(path).set('Authorization', bearer(access)).query(query);
    const grant = (user: User, companyIds?: number[]) =>
      api()
        .post(orgPath + '/appointments')
        .set('Authorization', bearer(platform.access))
        .send({
          user_id: user.id,
          role: 'CENTRAL_HR',
          all_companies: !companyIds,
          ...(companyIds && { company_ids: companyIds }),
          reason: 'Workforce pilot fixture',
        });
    await grant(multiCompanyUser).expect(201);
    const bAppointment = (await grant(centralHr, [companyB.id]).expect(201))
      .body.id;
    await get(reportPath).expect(403);
    await get(reportPath + '/export/csv').expect(403);
    await db.getRepository(Organization).update(group.id, {
      metadata: { workforceReportingEnabled: true },
    });
    await get(reportPath, platform.access).expect(403);
    expect((await get('/api/organizations').expect(200)).body).toContainEqual({
      id: group.id,
      name: group.name,
      canManageAppointments: false,
      canUseCentralHr: true,
      canViewWorkforceReport: true,
    });
    await db.getRepository(Company).update(companyB.id, {
      metadata: { legal: { legal_name: '=Fixture, second company' } },
    });
    const employee = (
      company: Company,
      number: string,
      hire: string,
      exit?: string,
    ) =>
      db.getRepository(Employee).save({
        company_id: company.id,
        employee_no: number,
        first_name: 'Hidden',
        last_name: 'Worker',
        gender: 'female',
        hire_date: hire,
        employment_status: exit
          ? EmploymentStatusEnum.RESIGNED
          : EmploymentStatusEnum.ACTIVE,
        exit_date: exit ?? null,
      });
    const a = await employee(companyA, 'HR-001', '2026-11-01');
    const former = await employee(
      companyA,
      'HR-002',
      '2026-10-01',
      '2026-11-19',
    );
    const b = await employee(companyB, 'HR-001', '2026-10-01');
    await employee(companyB, 'HR-002', '2026-12-01');
    const c = await employee(companyC, 'HR-001', '2026-11-02');
    await db.query(
      `INSERT INTO offboarding_requests
        (company_id,employee_id,offboarding_code,title,offboarding_type,reason,last_working_date,status,version,completed_at)
       VALUES ($1,$2,'EXIT-1','Fixture exit','resignation','Hidden reason','2026-11-19','completed',1,now())`,
      [companyA.id, former.id],
    );
    for (const worker of [a, b, c]) {
      await db.query(
        `INSERT INTO attendance_daily_summaries
           (company_id,employee_id,attendance_date,schedule_source,attendance_status,primary_status)
         VALUES ($1,$2,'2026-11-03','FIXTURE','PRESENT','PRESENT')`,
        [worker.company_id, worker.id],
      );
    }
    const [leaveType] = await db.query(
      "INSERT INTO leave_types (company_id,name,code) VALUES ($1,'Hidden leave type','EXAMPLE') RETURNING id",
      [companyA.id],
    );
    await db.query(
      `INSERT INTO leave_requests
         (company_id,employee_id,leave_type_id,leave_no,start_date,end_date,total_days,reason,created_by_company_user_id,version,status)
       VALUES ($1,$2,$3,'LEAVE-1','2026-10-31','2026-11-01',2,'Hidden reason',$4,1,'approved')`,
      [companyA.id, a.id, leaveType.id, aMember.id],
    );

    const { body } = await get(reportPath)
      .expect(200)
      .expect('Cache-Control', 'private, no-store');
    expect(body.rows).toEqual([
      expect.objectContaining({
        id: companyA.id,
        canEnter: true,
        closingHeadcount: 1,
        joiners: 1,
        completedExits: 1,
        attendanceDays: 1,
        presentDays: 1,
        approvedLeaveRequests: 1,
      }),
      expect.objectContaining({
        id: companyB.id,
        canEnter: true,
        closingHeadcount: 1,
        joiners: 0,
        completedExits: 0,
        attendanceDays: 1,
        presentDays: 1,
        approvedLeaveRequests: 0,
      }),
    ]);
    expect(body.totals).toEqual({
      closingHeadcount: 2,
      joiners: 1,
      completedExits: 1,
      attendanceDays: 2,
      presentDays: 2,
      approvedLeaveRequests: 1,
    });
    expect(JSON.stringify(body)).not.toContain('Hidden');
    const { body: company } = await get('/api/dashboards/management').expect(
      200,
    );
    expect(company.workforce).toMatchObject({
      attrition_closing_headcount: body.rows[0].closingHeadcount,
      joiners: body.rows[0].joiners,
      exits: body.rows[0].completedExits,
    });
    const bOnly = { ...period, company_ids: String(companyB.id) };
    const mixed = {
      ...period,
      company_ids: [companyA.id, companyB.id].join(','),
    };
    const { body: scoped } = await get(reportPath, restricted.access).expect(
      200,
    );
    expect(scoped.availableCompanies).toEqual([
      { id: companyB.id, name: companyB.name },
    ]);
    expect(scoped.rows).toEqual([{ ...body.rows[1], canEnter: false }]);
    await get(reportPath, restricted.access, mixed).expect(403);
    await get(reportPath + '/export/xlsx', restricted.access, mixed).expect(
      403,
    );
    await get(reportPath, reporter.access, {
      ...period,
      company_ids: String(companyC.id),
    }).expect(403);
    await get(reportPath, reporter.access, {
      ...period,
      date_to: '2026-11-00',
    }).expect(400);
    await get(reportPath, reporter.access, {
      ...period,
      date_to: '2026-10-31',
    }).expect(400);
    await get(reportPath, reporter.access, {
      ...period,
      company_ids: `${companyA.id},${companyA.id}`,
    }).expect(400);
    const { body: filtered } = await get(
      reportPath,
      reporter.access,
      bOnly,
    ).expect(200);
    expect(filtered.rows).toEqual([body.rows[1]]);

    const csv = await get(reportPath + '/export/csv', reporter.access, bOnly)
      .expect(200)
      .expect('Content-Type', /text\/csv/);
    expect(csv.text).toContain('"\'=Fixture, second company",1,0,0,1,1,0');
    expect(csv.text).not.toContain(companyA.name);
    expect(csv.text).not.toContain(companyC.name);
    const binary = (path: string) =>
      get(path, reporter.access, mixed)
        .buffer(true)
        .parse((stream, callback) => {
          const chunks: Buffer[] = [];
          stream.on('data', (chunk: Buffer) => chunks.push(chunk));
          stream.on('end', () => callback(null, Buffer.concat(chunks)));
          stream.on('error', callback);
        })
        .expect(200);
    const xlsx = await binary(reportPath + '/export/xlsx').expect(
      'Content-Type',
      /spreadsheetml/,
    );
    const workbook = new Workbook();
    await workbook.xlsx.load(xlsx.body as never);
    expect(
      Object.values(workbook.getWorksheet('Workforce')?.lastRow?.values ?? []),
    ).toEqual(['Selected companies total', 2, 1, 1, 2, 2, 1]);
    const pdf = await binary(reportPath + '/export/pdf').expect(
      'Content-Type',
      'application/pdf',
    );
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    const companies = db.getRepository(Company);
    await companies.update(companyB.id, { status: 'inactive' });
    try {
      await api()
        .post('/api/auth/switch-company')
        .set('Authorization', bearer(reporter.access))
        .send({ company_id: companyB.id })
        .expect(401);
      const { body: staged } = await get(reportPath).expect(200);
      expect(staged.rows).toEqual([body.rows[0]]);
      await get(reportPath + '/export/csv', reporter.access, bOnly).expect(403);
    } finally {
      await companies.update(companyB.id, { status: 'active' });
    }
    await api()
      .post(orgPath + '/appointments/' + bAppointment + '/revoke')
      .set('Authorization', bearer(platform.access))
      .send({ reason: 'Pilot access revoked' })
      .expect(201);
    await get(reportPath + '/export/csv', restricted.access, bOnly).expect(403);
    await get(reportPath, restricted.access, bOnly).expect(403);
    await get(reportPath, restricted.access, {
      ...period,
      company_ids: String(companyA.id),
    }).expect(403);
  }, 120_000);

  it('manages the parent profile, affiliated companies and scoped Central HR from an organization appointment', async () => {
    const platform = await login(owner);
    const admin = await login(multiCompanyUser);
    const hr = await login(centralHr);
    const path = `/api/organizations/${group.id}`;
    const outsidePath = `/api/organizations/${foreign.id}`;
    const get = (endpoint: string, token = admin.access) =>
      api().get(endpoint).set('Authorization', bearer(token));
    const post = (endpoint: string, payload: object, token = admin.access) =>
      api().post(endpoint).set('Authorization', bearer(token)).send(payload);
    const save = (endpoint: string, payload: object, token = admin.access) =>
      api().patch(endpoint).set('Authorization', bearer(token)).send(payload);

    await get(path + '/profile').expect(403);
    const { body: administratorAppointment } = await post(
      path + '/appointments',
      {
        user_id: multiCompanyUser.id,
        role: 'ORGANIZATION_ADMIN',
        all_companies: true,
        reason: 'Fixture organization owner approval',
      },
      platform.access,
    ).expect(201);

    await db.getRepository(Organization).update(group.id, {
      metadata: {
        workforceReportingEnabled: true,
        profile: { importedReference: 'fixture-only' },
      },
    });
    const { body: original } = await get(path + '/profile')
      .expect(200)
      .expect('Cache-Control', 'private, no-store');
    const { body: directory } = await get(path + '/companies').expect(200);
    expect(directory.map(({ id }: { id: number }) => id)).toEqual([
      companyA.id,
      companyB.id,
    ]);
    const update = {
      version: original.version as string,
      name: 'Updated group name',
      legal_name: 'Example Group Limited',
      registration_number: 'FIXTURE-01',
      contact_email: 'group@example.test',
      contact_phone: '+255700000001',
      address: 'Example head office',
    };
    await get(outsidePath + '/profile').expect(403);
    await save(outsidePath + '/profile', update).expect(403);
    await save(path + '/profile', {
      ...update,
      metadata: { workforceReportingEnabled: false },
    }).expect(400);
    const { body: updated } = await save(path + '/profile', update).expect(200);
    expect(updated).toMatchObject({
      name: update.name,
      legal_name: update.legal_name,
      slug: group.slug,
    });
    expect(updated.version).not.toBe(original.version);
    await save(path + '/profile', {
      ...update,
      name: 'Stale overwrite',
    }).expect(409);
    expect(
      (await db.getRepository(Organization).findOneByOrFail({ id: group.id }))
        .metadata,
    ).toMatchObject({
      workforceReportingEnabled: true,
      profile: {
        importedReference: 'fixture-only',
        legal_name: update.legal_name,
      },
    });
    const pause = {
      version: updated.version,
      enabled: false,
      reason: 'Pause for pilot review',
    };
    await save(path + '/workforce-settings', pause, hr.access).expect(403);
    await save(outsidePath + '/workforce-settings', pause).expect(403);
    const paused = await save(path + '/workforce-settings', pause).expect(200);
    expect(paused.body.workforce_reporting_enabled).toBe(false);
    await save(path + '/workforce-settings', {
      ...pause,
      enabled: true,
    }).expect(409);
    await save(path + '/workforce-settings', {
      version: paused.body.version,
      enabled: true,
      reason: 'Approval recorded',
    }).expect(200);

    await get(path + '/appointment-candidates')
      .query({ search: outsideMember.email })
      .expect(200, []);
    await get(path + '/appointment-candidates')
      .query({ search: multiCompanyUser.email })
      .expect(200, []);
    const candidates = await get(path + '/appointment-candidates')
      .query({ search: centralHr.email })
      .expect(200);
    expect(candidates.body).toEqual([
      { id: centralHr.id, name: 'Organization hr', email: centralHr.email },
    ]);
    const centralGrant = {
      user_id: centralHr.id,
      role: 'CENTRAL_HR',
      all_companies: false,
      reason: 'Workforce pilot fixture',
      company_ids: [companyA.id, companyB.id],
    };
    await post(path + '/appointments', {
      ...centralGrant,
      company_ids: [companyA.id, companyC.id],
    }).expect(400);
    await post(path + '/appointments', {
      ...centralGrant,
      user_id: outsideMember.id,
    }).expect(404);
    const { body: appointment } = await post(
      path + '/appointments',
      centralGrant,
    ).expect(201);
    const { body: history } = await get(path + '/appointments').expect(200);
    expect(history).toContainEqual(
      expect.objectContaining({
        id: appointment.id,
        user_name: 'Organization hr',
      }),
    );
    await get(path + '/profile', hr.access).expect(403);
    await save(path + '/profile', update, hr.access).expect(403);
    await get(path + '/appointment-candidates', hr.access)
      .query({ search: 'Organization' })
      .expect(403);
    await post(outsidePath + `/appointments/${appointment.id}/revoke`, {
      reason: 'Outside scope',
    }).expect(403);

    const provision = {
      company_name: `Provisioned fixture ${group.id}`,
      company_slug: `provisioned-${group.slug}`,
      admin_first_name: 'Local',
      admin_last_name: 'Administrator',
      admin_email: `provisioned-${group.slug}@example.test`,
      admin_phone: '+25577' + String(1_000_000 + (group.id % 8_000_000)),
      admin_password: password,
    };
    await post(outsidePath + '/companies', provision).expect(403);
    await post(path + '/companies', provision, hr.access).expect(403);
    await post('/api/companies', provision).expect(403);
    await post(path + '/companies', {
      ...provision,
      organization_id: foreign.id,
    }).expect(400);
    await post(path + '/companies', {
      ...provision,
      metadata: { modules: {} },
    }).expect(400);
    await post(path + '/companies', {
      ...provision,
      admin_email: multiCompanyUser.email.toUpperCase(),
    }).expect(409);
    const { body: company } = await post(path + '/companies', provision).expect(
      201,
    );
    companyIds.push(company.id as number);
    const firstAdmin = await db
      .getRepository(User)
      .findOneByOrFail({ email: provision.admin_email });
    userIds.push(firstAdmin.id);
    expect(Object.keys(company).sort()).toEqual(['id', 'name', 'slug']);
    expect(
      await db
        .getRepository(Company)
        .findOneByOrFail({ id: company.id as number }),
    ).toMatchObject({ organization_id: group.id });
    const firstMemberships = await db.query(
      `SELECT membership.company_id, role.name FROM company_users membership
         JOIN company_user_roles assignment ON assignment.company_user_id = membership.id
         JOIN roles role ON role.id = assignment.role_id AND role.company_id = membership.company_id
        WHERE membership.user_id = $1 AND membership.status = 'active'`,
      [firstAdmin.id],
    );
    expect(firstMemberships).toEqual([
      { company_id: company.id, name: 'COMPANY_ADMIN' },
    ]);
    expect(
      await db.getRepository(CompanyUser).existsBy({
        user_id: multiCompanyUser.id,
        company_id: company.id as number,
      }),
    ).toBe(false);
    expect(
      await db.query(
        'SELECT status FROM payroll_settings WHERE company_id = $1',
        [company.id],
      ),
    ).toEqual([{ status: 'DRAFT' }]);
    const { body: restrictedRoster } = await get(
      path + '/companies',
      hr.access,
    ).expect(200);
    expect(restrictedRoster.map(({ id }: { id: number }) => id)).toEqual([
      companyA.id,
      companyB.id,
    ]);
    await post(path + '/companies', provision).expect(409);
    expect(
      await db.getRepository(Company).countBy({ slug: provision.company_slug }),
    ).toBe(1);
    expect(
      await db.getRepository(Company).findOneByOrFail({ id: companyC.id }),
    ).toMatchObject({ organization_id: foreign.id });

    await post(path + `/appointments/${appointment.id}/revoke`, {
      reason: 'Pilot fixture ended',
    }).expect(201);
    await get(path + '/companies', hr.access).expect(403);
    const events = await db.query(
      `SELECT event_type, company_id, actor_user_id, new_values, metadata
       FROM security_events WHERE actor_user_id = $1 AND event_type IN
         ('ORGANIZATION_PROFILE_UPDATED', 'ORGANIZATION_COMPANY_PROVISIONED') ORDER BY id`,
      [multiCompanyUser.id],
    );
    expect(events).toMatchObject([
      {
        event_type: 'ORGANIZATION_PROFILE_UPDATED',
        company_id: null,
        metadata: {
          changedFields: expect.arrayContaining(['name', 'legal_name']),
        },
      },
      {
        event_type: 'ORGANIZATION_COMPANY_PROVISIONED',
        company_id: company.id,
        new_values: { organization_id: group.id },
      },
    ]);
    expect(JSON.stringify(events)).not.toContain(password);
    await post(
      path + `/appointments/${administratorAppointment.id}/revoke`,
      { reason: 'Fixture admin access ended' },
      platform.access,
    ).expect(201);
    await get(path + '/profile').expect(403);
    await post(path + '/companies', provision).expect(403);
  }, 240_000);
});
