import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource, In } from 'typeorm';
import { hashPassword } from '../src/common/utils/hash.util';
import { Company } from '../src/modules/companies/entities/company.entity';
import { CompanyUser } from '../src/modules/companies/entities/company-user.entity';
import { CompanyUserPermission } from '../src/modules/companies/entities/company-user-permission.entity';
import { Organization } from '../src/modules/companies/entities/organization.entity';
import { provisionPayroll } from '../src/modules/companies/templates/payroll';
import { Employee } from '../src/modules/hr/employees/entities/employee.entity';
import { EmploymentStatusEnum } from '../src/modules/hr/employees/enums/employment-status.enum';
import { EmployeeImportService } from '../src/modules/hr/employees/import/employee-import.service';
import {
  PayrollCalendar,
  PayrollPeriod,
} from '../src/modules/hr/payroll/entities/payroll-calendar.entities';
import { PayrollRun } from '../src/modules/hr/payroll/entities/payroll-run.entity';
import { PayrollPeriodStatusEnum } from '../src/modules/hr/payroll/payroll.enums';
import { OrganizationReportSchedules } from '../src/modules/organization-portfolio/organization-report-schedules.service';
import { Permission } from '../src/modules/permissions/entities/permission.entity';
import { User } from '../src/modules/users/entities/user.entity';
import { createE2eApp } from './helpers/create-e2e-app';

describe('Organization reporting and employee intake (PostgreSQL)', () => {
  let app: INestApplication;
  let db: DataSource;
  let group: Organization;
  let a: Company;
  let b: Company;
  let outside: Company;
  let owner: User;
  let recipient: User;
  let finance: User;
  let secondFinance: User;
  let localA: CompanyUser;
  let ownerToken: string;
  let recipientToken: string;
  let financeA: string;
  let financeB: string;
  const orgIds: number[] = [];
  const companyIds: number[] = [];
  const userIds: number[] = [];
  const seed = randomUUID().slice(0, 8);
  const password = 'PortfolioFixture!2026';
  const financeUrl = '/api/organization-reporting/finance-approval';
  const root = () => `/api/organizations/${group.id}/portfolio`;
  const api = () => request(app.getHttpServer() as App);
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const range = { date_from: '2026-11-01', date_to: '2026-11-30' };
  const approved = { active: true, approval_reference: 'FIN-2026-11' };

  async function user(label: string, hashed: string) {
    const person = await db.getRepository(User).save({
      user_no: `${label}-${seed}`,
      email: `${label}-${seed}@example.test`,
      first_name: 'Portfolio',
      last_name: label,
      password: hashed,
      status: 'active',
      user_type: 'COMPANY_USER',
      is_email_verified: true,
      phone: `+255${(parseInt(seed, 16) % 90_000_000) + 10_000_000}${userIds.length}`,
    });
    userIds.push(person.id);
    return person;
  }

  async function membership(person: User, company: Company, grants: string[]) {
    const member = await db.getRepository(CompanyUser).save({
      user_id: person.id,
      company_id: company.id,
      status: 'active',
      is_default: company.id === a.id,
    });
    const permissions = await db
      .getRepository(Permission)
      .findBy({ name: In(grants) });
    expect(permissions.map(({ name }) => name).sort()).toEqual(
      [...grants].sort(),
    );
    await db.getRepository(CompanyUserPermission).save(
      permissions.map(({ id }) => ({
        company_user_id: member.id,
        permission_id: id,
        scope_type: 'company',
      })),
    );
    return member;
  }

  async function login(person: User, companyId: number, octet: number) {
    const { body } = await api()
      .post('/api/auth/login')
      .set('X-Forwarded-For', `10.0.3.${octet}`)
      .send({ email: person.email, password })
      .expect(201);
    expect(body.company.id).toBe(companyId);
    return body.access_token as string;
  }

  async function seedRun(
    company: Company,
    member: CompanyUser,
    currencies: [string, string][],
  ) {
    await provisionPayroll(db.manager, company, {
      mode: 'active',
      log: () => undefined,
    });
    const calendar = await db
      .getRepository(PayrollCalendar)
      .findOneByOrFail({ companyId: company.id });
    const period = await db.getRepository(PayrollPeriod).save({
      companyId: company.id,
      calendarId: calendar.id,
      sequence: 810,
      code: 'GROUP-NOV',
      name: 'November fixture',
      startDate: range.date_from,
      endDate: range.date_to,
      cutoffDate: '2026-11-25',
      paymentDate: '2026-11-29',
      status: PayrollPeriodStatusEnum.LOCKED,
    });
    const results = await Promise.all(
      currencies.map(async ([currency, gross]) => {
        const employee = await db.getRepository(Employee).save({
          company_id: company.id,
          employee_no: `PAY-${currency}`,
          first_name: 'Private',
          last_name: 'Worker',
          gender: 'female',
          hire_date: '2024-01-01',
          employment_status: EmploymentStatusEnum.ACTIVE,
        });
        return {
          employeeId: employee.id,
          enrollmentId: 1,
          compensationVersionId: 1,
          currency,
          basicSalary: gross,
          grossSalary: gross,
          totalDeductions: '0.00',
          netSalary: gross,
          employerContributions: '0.00',
          lines: [],
          journal: [],
          recoveries: [],
        };
      }),
    );
    await db.getRepository(PayrollRun).save({
      companyId: company.id,
      periodId: period.id,
      preparedBy: member.id,
      status: 'LOCKED',
      results,
      fingerprint: seed,
    });
  }

  beforeAll(async () => {
    if (!process.env.DB_NAME?.endsWith('_e2e'))
      throw new Error('Use an isolated _e2e database');
    app = await createE2eApp();
    db = app.get(DataSource);
    async function makeOrg(label: string) {
      const row = await db.getRepository(Organization).save({
        name: label,
        slug: `${label.toLowerCase()}-${seed}`,
        metadata: { workforceReportingEnabled: true },
      });
      orgIds.push(row.id);
      return row;
    }
    group = await makeOrg('Portfolio');
    const other = await makeOrg('Outside');
    async function makeCompany(label: string, parent: Organization) {
      const row = await db.getRepository(Company).save({
        name: `Office ${label}`,
        slug: `office-${label.toLowerCase()}-${seed}`,
        organization_id: parent.id,
        status: 'active',
      });
      companyIds.push(row.id);
      return row;
    }
    a = await makeCompany('A', group);
    b = await makeCompany('B', group);
    outside = await makeCompany('C', other);
    const hashed = await hashPassword(password);
    owner = await user('owner', hashed);
    recipient = await user('recipient', hashed);
    finance = await user('finance', hashed);
    secondFinance = await user('finance-b', hashed);
    const report = [
      'analytics:reports',
      'analytics:exports',
      'payroll:runs-read',
      'payroll:runs-export',
    ];
    const local = [
      ...report,
      'payroll:workflow-manage',
      'employee_import:preview',
      'employee_import:read-history',
      'employee_import:execute',
    ];
    const ownerGrants = [
      ...report,
      'scheduled_reports:run',
      'scheduled_reports:download',
      'employee_import:preview',
      'employee_numbering:update',
      'attendance_processing:update',
      'leave_requests:hr_record_settings',
    ];
    for (const company of [a, b]) {
      await membership(owner, company, ownerGrants);
      await membership(recipient, company, [
        ...report,
        'scheduled_reports:download',
      ]);
      const member = await membership(
        company.id === a.id ? finance : secondFinance,
        company,
        local,
      );
      if (company.id === a.id) localA = member;
      await seedRun(
        company,
        member,
        company.id === a.id
          ? [
              ['TZS', '25.70'],
              ['USD', '3.05'],
            ]
          : [['TZS', '74.30']],
      );
    }
    for (const person of [owner, recipient]) {
      await db.query(
        `INSERT INTO organization_appointments (organization_id,user_id,role,all_companies,valid_from,reason)
        VALUES ($1,$2,'CENTRAL_HR',true,'2026-01-01','Portfolio fixture')`,
        [group.id, person.id],
      );
    }
    ownerToken = await login(owner, a.id, 1);
    recipientToken = await login(recipient, a.id, 2);
    financeA = await login(finance, a.id, 3);
    financeB = await login(secondFinance, b.id, 4);
  }, 150_000);

  afterAll(async () => {
    if (!app) return;
    try {
      if (!db?.isInitialized) return;
      await db.transaction(async (manager) => {
        await manager.query("SET LOCAL statement_timeout='90s'");
        for (const table of [
          'organization_report_deliveries',
          'organization_report_schedules',
          'organization_appointments',
        ]) {
          await manager.query(
            `DELETE FROM ${table} WHERE organization_id=ANY($1::int[])`,
            [orgIds],
          );
        }
        await manager.query(
          'DELETE FROM security_events WHERE actor_user_id=ANY($1::int[])',
          [userIds],
        );
        for (const table of ['employee_import_batches', 'payroll_runs']) {
          await manager.query(
            `DELETE FROM ${table} WHERE company_id=ANY($1::int[])`,
            [companyIds],
          );
        }
        if (companyIds.length)
          await manager.delete(Company, { id: In(companyIds) });
        if (userIds.length) await manager.delete(User, { id: In(userIds) });
        if (orgIds.length)
          await manager.delete(Organization, { id: In(orgIds) });
      });
    } finally {
      await app.close();
    }
  }, 150_000);

  it('reconciles the company register totals, requires every Finance approval, and prevents delivery after revocation', async () => {
    const filter = { ...range, company_ids: `${a.id},${b.id}` };
    const payroll = (token: string) =>
      api().get(`${root()}/payroll`).query(filter).set(auth(token));
    await api()
      .put(financeUrl)
      .set(auth(ownerToken))
      .send(approved)
      .expect(403);
    await api().put(financeUrl).set(auth(financeA)).send(approved).expect(200);
    await payroll(ownerToken).expect(403);
    await api().put(financeUrl).set(auth(financeB)).send(approved).expect(200);
    await payroll(financeA).expect(403);
    await api()
      .get(`${root()}/payroll`)
      .query({ ...range, company_ids: `${a.id},${outside.id}` })
      .set(auth(ownerToken))
      .expect(403);
    const report = await payroll(ownerToken).expect(200);
    expect(report.body.totals).toMatchObject([
      { currency: 'TZS', gross_pay: '100.00' },
      { currency: 'USD', gross_pay: '3.05' },
    ]);
    expect(report.body.rows).toHaveLength(3);
    expect(JSON.stringify(report.body)).not.toContain('Private Worker');
    for (const [company, token] of [
      [a, financeA],
      [b, financeB],
    ] as const) {
      const companyReport = await api()
        .post('/api/analytics/payroll-reporting/preview')
        .set(auth(token))
        .send({ ...range, company_ids: [company.id], view: 'REGISTER' })
        .expect(201);
      const localTotals = (
        companyReport.body.totals as {
          company_id: number | null;
          currency: string;
          gross_pay: string;
        }[]
      ).filter(({ company_id }) => company_id === company.id);
      expect(localTotals).toHaveLength(company.id === a.id ? 2 : 1);
      for (const row of localTotals) {
        const match = (
          report.body.rows as {
            company_id: number;
            currency: string;
            gross_pay: string;
          }[]
        ).find(
          (value) =>
            value.company_id === company.id && value.currency === row.currency,
        );
        expect(Number(match?.gross_pay)).toBe(Number(row.gross_pay));
      }
    }
    const csv = await api()
      .get(`${root()}/payroll/export`)
      .query(filter)
      .set(auth(ownerToken))
      .expect(200)
      .expect('Content-Type', /text\/csv/);
    expect(csv.text).toContain('100.00');
    for (const [format, contentType] of [
      ['xlsx', /spreadsheetml/],
      ['pdf', /application\/pdf/],
    ] as const) {
      await api()
        .get(`${root()}/payroll/export`)
        .query({ ...filter, format })
        .set(auth(ownerToken))
        .expect(200)
        .expect('Content-Type', contentType)
        .expect('Content-Disposition', new RegExp(`\\.${format}"$`));
    }

    const schedule = {
      title: 'Month-end portfolio',
      report_kind: 'PAYROLL',
      company_ids: [a.id, b.id],
      frequency: 'MONTHLY',
      execution_time: '08:00',
      timezone: 'Africa/Dar_es_Salaam',
      approval_reference: 'FIN-SCHEDULE-44',
    };
    await api()
      .post(`${root()}/schedules`)
      .set(auth(ownerToken))
      .send({ ...schedule, recipient_emails: [finance.email] })
      .expect(403);
    const saved = await api()
      .post(`${root()}/schedules`)
      .set(auth(ownerToken))
      .send({ ...schedule, recipient_emails: [recipient.email] })
      .expect(201);
    await db.query(
      `UPDATE organization_report_schedules SET next_run_at='2026-12-01T05:00:00Z' WHERE id=$1`,
      [saved.body.id],
    );
    const worker = app.get(OrganizationReportSchedules);
    const occurrence = new Date('2026-12-01T05:01:00Z');
    await worker.dispatch(occurrence);
    await worker.dispatch(occurrence);
    const deliveries = await api()
      .get(`${root()}/deliveries`)
      .set(auth(recipientToken))
      .expect(200);
    expect(deliveries.body).toHaveLength(1);
    expect(deliveries.body[0]).toMatchObject({
      period_from: range.date_from,
      period_to: range.date_to,
    });
    const download = `${root()}/deliveries/${deliveries.body[0].id}/download`;
    await api()
      .get(download)
      .set(auth(recipientToken))
      .expect(200)
      .expect('Cache-Control', 'private, no-store');
    await api()
      .get(download)
      .query({ format: 'xlsx' })
      .set(auth(recipientToken))
      .expect(200)
      .expect('Content-Type', /spreadsheetml/);
    await db.query(
      'UPDATE organization_appointments SET revoked_at=now() WHERE organization_id=$1 AND user_id=$2',
      [group.id, recipient.id],
    );
    await api().get(download).set(auth(recipientToken)).expect(403);
    await api()
      .get(download)
      .query({ format: 'pdf' })
      .set(auth(recipientToken))
      .expect(403);
    await api()
      .put(financeUrl)
      .set(auth(financeB))
      .send({ ...approved, active: false })
      .expect(200);
    await api().get(download).set(auth(ownerToken)).expect(403);
    await worker.dispatch(new Date('2027-01-01T05:01:00Z'));
    const [blocked] = await db.query<
      { active: boolean; snapshot: unknown; status: string }[]
    >(
      `SELECT s.active,d.snapshot,d.status
      FROM organization_report_schedules s JOIN organization_report_deliveries d ON d.schedule_id=s.id WHERE s.id=$1 ORDER BY d.id DESC LIMIT 1`,
      [saved.body.id],
    );
    expect(blocked).toEqual({
      active: false,
      snapshot: null,
      status: 'ACCESS_REVOKED',
    });
  }, 80_000);

  it('publishes company settings, checks the local grants and applies only a current preview across companies', async () => {
    const configuration = `${root()}/configuration`;
    const manage = `${configuration}/defaults/manage`;
    const update = {
      revision: 0,
      settings: {
        attendance_queue_retention_days: 42,
        allow_hr_own_leave: true,
      },
      approval_reference: 'UAT-OPERATIONS',
    };
    await api().put(manage).set(auth(ownerToken)).send(update).expect(403);
    await db.query(
      `INSERT INTO organization_appointments (organization_id,user_id,role,all_companies,valid_from,reason)
       VALUES ($1,$2,'ORGANIZATION_ADMIN',true,'2026-01-01','Configuration fixture')`,
      [group.id, finance.id],
    );
    await api().put(manage).set(auth(financeA)).send(update).expect(200);
    await api().put(manage).set(auth(financeA)).send(update).expect(409);
    const defaults = await api()
      .get(`${configuration}/defaults`)
      .set(auth(ownerToken))
      .expect(200);
    expect(defaults.body).toMatchObject({
      revision: 1,
      settings: update.settings,
    });

    const shared = (company: Company) => ({
      company_slug: company.slug,
      settings: update.settings,
    });
    const input = { rows: [shared(a), shared(b)], defaults_revision: 1 };
    const preview = () =>
      api()
        .post(`${configuration}/preview`)
        .set(auth(ownerToken))
        .send(input)
        .expect(201);
    const apply = (rows: object[]) =>
      api().post(`${configuration}/apply`).set(auth(ownerToken)).send({
        defaults_revision: 1,
        rows,
        approval_reference: 'UAT-ADOPTION',
      });
    await api()
      .post(`${configuration}/preview`)
      .set(auth(ownerToken))
      .send({ rows: [shared(outside)] })
      .expect(403);
    await api()
      .post(`${configuration}/preview`)
      .set(auth(financeA))
      .send(input)
      .expect(403);
    const reviewed = (body: {
      rows: { company_slug: string; settings: object; expected: object }[];
    }) =>
      body.rows.map(({ company_slug, settings, expected }) => ({
        company_slug,
        settings,
        expected,
      }));
    const initial = await preview();
    expect(initial.body.rows[0].expected).toEqual({
      attendance_queue_retention_days: 30,
      allow_hr_own_leave: false,
    });
    await db.query(
      'UPDATE companies SET metadata = \'{"attendance_cleanup":{"queueRetentionDays":34,"unmatchedLogs":true}}\'::json WHERE id=$1',
      [b.id],
    );
    await apply(reviewed(initial.body)).expect(409);
    const refreshed = await preview();
    expect(refreshed.body.rows[0].expected).toEqual(
      initial.body.rows[0].expected,
    );
    await apply(reviewed(refreshed.body))
      .expect(201)
      .expect({ changed_companies: 2 });
    const after = await preview();
    expect(
      after.body.rows.map((row: { expected: object }) => row.expected),
    ).toEqual([update.settings, update.settings]);
    const companyB = await db
      .getRepository(Company)
      .findOneByOrFail({ id: b.id });
    expect(companyB.metadata?.attendance_cleanup).toMatchObject({
      unmatchedLogs: true,
      queueRetentionDays: 42,
    });
  }, 80_000);

  it('routes a mixed CSV to independent previews, blocks foreign rows and rechecks the local confirmer at execution', async () => {
    const header =
      'company_slug,First Name,Last Name,Employee Number,Gender,Date of Birth,Nationality,Email,Phone Number,Hire Date,Branch,Department,Position';
    const row = (company: Company, label: string) =>
      `${company.slug},Casey,${label},EMP-${label},Female,14/02/1990,Tanzanian,casey-${label}@example.test,+255712345678,01/03/2021,HQ,HR,HRO`;
    const upload = (requestId: string, ...lines: string[]) =>
      api()
        .post(`${root()}/imports/preview`)
        .set(auth(ownerToken))
        .set('Idempotency-Key', requestId)
        .attach('file', Buffer.from([header, ...lines].join('\n')), {
          filename: 'group.csv',
          contentType: 'text/csv',
        });
    await api()
      .post('/api/employees/import/preview')
      .set(auth(financeA))
      .attach(
        'file',
        Buffer.from([header, row(a, 'A'), row(b, 'B')].join('\n')),
        { filename: 'group.csv', contentType: 'text/csv' },
      )
      .expect(400);
    await upload(randomUUID(), row(a, 'A'), row(outside, 'C')).expect(400);
    expect(
      (await api().get(`${root()}/imports`).set(auth(ownerToken)).expect(200))
        .body,
    ).toEqual([]);
    const key = randomUUID();
    const { body } = await upload(key, row(a, 'A'), row(b, 'B')).expect(201);
    expect(body.previews).toMatchObject([
      { company_id: a.id, rows: 1 },
      { company_id: b.id, rows: 1 },
    ]);
    expect(body.previews[0].batch_id).not.toEqual(body.previews[1].batch_id);
    const replay = await upload(key, row(a, 'A'), row(b, 'B')).expect(201);
    expect(replay.body).toEqual(body);
    await upload(key, row(a, 'Different')).expect(409);
    const batchId = body.previews[0].batch_id as string;
    await api()
      .get(`/api/employees/import/${batchId}/preview`)
      .set(auth(financeB))
      .expect(404);
    const preview = await api()
      .get(`/api/employees/import/${batchId}/preview`)
      .set(auth(financeA))
      .expect(200);
    expect(JSON.stringify(preview.body)).toContain('EMP-A');
    expect(JSON.stringify(preview.body)).not.toContain('EMP-B');
    const [batch] = await db.query<{ id: number }[]>(
      `WITH queued AS (
        UPDATE employee_import_batches SET status='QUEUED', confirmed_by_company_user_id=$2,
        metadata=metadata::jsonb || jsonb_build_object('requested_by',jsonb_build_object('id',$3::int)) WHERE batch_id=$1 RETURNING id
      ) SELECT id FROM queued`,
      [batchId, localA.id, finance.id],
    );
    await db
      .getRepository(CompanyUser)
      .update(localA.id, { status: 'inactive' });
    await app.get(EmployeeImportService).processQueuedBatch(
      {
        companyId: a.id,
        databaseBatchId: batch.id,
        batchId,
        requestedByUserId: finance.id,
        requestedByCompanyUserId: localA.id,
      },
      'portfolio-fixture',
    );
    const [result] = await db.query<{ status: string }[]>(
      'SELECT status FROM employee_import_batches WHERE id=$1',
      [batch.id],
    );
    expect(result.status).toBe('FAILED');
    expect(
      await db
        .getRepository(Employee)
        .countBy({ company_id: a.id, employee_no: 'EMP-A' }),
    ).toBe(0);
  }, 80_000);
});
