import {
  ExecutionContext,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { AuthGuard } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { DataSource } from 'typeorm';
import { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { createAppDataSourceOptions } from '../../../database/typeorm-options';
import { AddEmployeeFamilyContacts1798790000000 } from '../../../database/migrations/1798790000000-AddEmployeeFamilyContacts';
import { SecurityEventsService } from '../../security/security-events.service';
import { CompanyUserBranchAccess } from '../branches/entities/company-user-branch-access.entity';
import { Branch } from '../branches/entities/branch.entity';
import { CompanyUserDepartmentAccess } from '../departments/entities/company-user-department-access.entity';
import { Department } from '../departments/entities/department.entity';
import { HrAccessService } from '../shared/hr-access.service';
import {
  HrProfileRecordChangesController,
  MyProfileRecordsController,
} from './employee-profile-records.controller';
import { EmployeeProfileRecordsService } from './employee-profile-records.service';
import { EmployeesService } from './employees.service';
import { EmployeeContact } from './entities/employee-contact.entity';
import { EmployeeProfileRecordChange } from './entities/employee-profile-record-change.entity';
import { EmployeeRelative } from './entities/employee-relative.entity';
import { Employee } from './entities/employee.entity';
import {
  EmployeeFamilyContactsController,
  FamilyContactPolicyController,
  MyFamilyContactsController,
} from './family-contacts.controller';
import { FamilyContactsService } from './family-contacts.service';
import { FAMILY_CONTACT_PERMISSIONS as permissions } from './family-contact-permissions';

const url = process.env.FAMILY_CONTACT_TEST_DATABASE_URL;
const describePostgres = url ? describe : describe.skip;

describePostgres('Family & Contacts in PostgreSQL', () => {
  let database: DataSource;
  let app: INestApplication;
  let service: FamilyContactsService;
  let employeeId: number;
  let companyId: number;
  const actors: Record<string, AuthenticatedUser> = {};
  const id = randomUUID().slice(0, 8);
  const admin = (key: string) => ({ 'x-fixture-actor': key });
  const mine = '/me/family-contacts';
  const hr = () => `/employees/${employeeId}/family-contacts`;
  const all: string[] = [
    'data_scope:company',
    'self_service_requests:final_approve',
    ...Object.values(permissions),
  ];

  async function company(suffix: string) {
    const [row] = await database.query(
      'INSERT INTO companies(name, slug) VALUES ($1, $1) RETURNING id',
      [`family-${id}-${suffix}`],
    );
    return row.id as number;
  }

  async function actor(
    key: string,
    tenant: number,
    grants: string[],
    employee = false,
  ) {
    const handle = `fc-${id}-${key}`;
    const [user] = await database.query(
      `INSERT INTO users(user_no, first_name, last_name, phone, email, password)
      VALUES ($1, 'Family', 'Fixture', $2, $3, 'fixture') RETURNING id`,
      [
        handle.slice(0, 20),
        `+2557${String(Math.random()).slice(2, 10)}`,
        `${handle}@example.test`,
      ],
    );
    const [membership] = await database.query(
      'INSERT INTO company_users(company_id, user_id) VALUES ($1, $2) RETURNING id',
      [tenant, user.id],
    );
    const [person] = employee
      ? await database.query(
          `INSERT INTO employees(company_id, company_user_id, employee_no, first_name, last_name, gender, employment_status, version)
      VALUES ($1, $2, $3, 'Family', 'Fixture', 'female', 'active', 1) RETURNING id`,
          [tenant, membership.id, handle.slice(0, 20)],
        )
      : [];
    return (actors[key] = {
      id: user.id,
      email: `${handle}@example.test`,
      scope: 'company',
      userType: 'COMPANY_USER',
      roles: employee ? ['EMPLOYEE'] : ['HR_ADMIN'],
      permissions: grants,
      companyId: tenant,
      companyMembershipId: membership.id,
      employeeId: person?.id,
    });
  }

  beforeAll(async () => {
    const target = new URL(url!);
    if (
      !['127.0.0.1', 'localhost'].includes(target.hostname) ||
      !target.pathname.includes('family_contacts')
    ) {
      throw new Error(
        'Use a disposable local family_contacts database for these tests.',
      );
    }
    database = new DataSource({
      ...createAppDataSourceOptions({ NODE_ENV: 'test' }),
      type: 'postgres',
      url,
      host: undefined,
      port: undefined,
      username: undefined,
      password: undefined,
      database: undefined,
    });
    await database.initialize();
    await database.runMigrations();
    const access = new HrAccessService(
      database.getRepository(CompanyUserBranchAccess),
      database.getRepository(Branch),
      database.getRepository(CompanyUserDepartmentAccess),
      database.getRepository(Department),
      database.getRepository(Employee),
    );
    service = new FamilyContactsService(database, access, new EventEmitter2());
    const contacts = database.getRepository(EmployeeContact);
    const profile = new EmployeeProfileRecordsService(
      database.getRepository(EmployeeProfileRecordChange),
      database.getRepository(Employee),
      database,
      {
        addContact: async (_companyId, targetEmployeeId, dto) =>
          contacts.save(
            contacts.create({ ...dto, employee_id: targetEmployeeId }),
          ),
      } as EmployeesService,
      service,
      access,
    );

    companyId = await company('a');
    employeeId = (await actor('employee', companyId, ['data_scope:self'], true))
      .employeeId!;
    await actor('reviewer', companyId, all);
    await actor('manager', companyId, ['data_scope:company', 'employees:read']);
    await actor('scoped', companyId, ['data_scope:self', permissions.read]);
    const otherId = await company('b');
    await actor('other-reviewer', otherId, all);
    await actor('other-employee', otherId, ['data_scope:self'], true);

    const module = await Test.createTestingModule({
      controllers: [
        EmployeeFamilyContactsController,
        MyFamilyContactsController,
        FamilyContactPolicyController,
        HrProfileRecordChangesController,
        MyProfileRecordsController,
      ],
      providers: [
        { provide: FamilyContactsService, useValue: service },
        { provide: EmployeeProfileRecordsService, useValue: profile },
        {
          provide: SecurityEventsService,
          useValue: { logBestEffort: jest.fn() },
        },
      ],
    })
      .overrideGuard(AuthGuard('jwt'))
      .useValue({
        canActivate(context: ExecutionContext) {
          const req = context.switchToHttp().getRequest();
          req.user = actors[req.headers['x-fixture-actor']];
          return Boolean(req.user);
        },
      })
      .compile();
    app = module.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        transform: true,
        whitelist: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();
  }, 90_000);

  afterAll(async () => {
    await app?.close();
    if (database?.isInitialized) await database.destroy();
  });

  it('keeps legacy IDs, archives and flags and restores the original schema on a dry run', async () => {
    const runner = database.createQueryRunner();
    await runner.startTransaction();
    try {
      const schema = `migration_fixture_${id.toLowerCase()}`;
      await runner.query(`CREATE SCHEMA ${schema}`);
      await runner.query(`SET LOCAL search_path TO ${schema}, public`);
      await runner.query(`CREATE TABLE companies(id integer PRIMARY KEY, metadata json);
        CREATE TABLE employees(id integer PRIMARY KEY);
        CREATE TABLE employee_documents(id integer PRIMARY KEY);
        CREATE TABLE permissions(id serial PRIMARY KEY, name varchar, display_name varchar, description text, scope varchar, is_system_generated boolean);
        CREATE TABLE roles(id integer PRIMARY KEY, name varchar, company_id integer, is_system_generated boolean);
        CREATE TABLE permission_role("rolesId" integer, "permissionsId" integer);
        CREATE TABLE employee_relatives(id serial PRIMARY KEY, employee_id integer, full_name varchar(150), relationship varchar(100), phone varchar(30), is_primary boolean, is_emergency_contact boolean, updated_at timestamp DEFAULT now());
        INSERT INTO employee_relatives(id, employee_id, full_name, relationship, phone, is_primary, is_emergency_contact) VALUES
          (11, 1, 'Sample One', 'spouse', '+255762650393', true, true),
          (12, 1, 'Sample Two', 'emergency_contact', NULL, true, true),
          (13, 1, 'Sample One', '[ARCHIVED_RELATIVE]sister', NULL, false, false)`);
      const migration = new AddEmployeeFamilyContacts1798790000000();
      await migration.up(runner);
      expect(
        await runner.query(
          'SELECT id, is_relative, is_next_of_kin, emergency_priority, review_required, archived_at IS NOT NULL AS archived FROM employee_relatives ORDER BY id',
        ),
      ).toEqual([
        {
          id: 11,
          is_relative: true,
          is_next_of_kin: false,
          emergency_priority: 1,
          review_required: true,
          archived: false,
        },
        {
          id: 12,
          is_relative: false,
          is_next_of_kin: false,
          emergency_priority: 2,
          review_required: true,
          archived: false,
        },
        {
          id: 13,
          is_relative: true,
          is_next_of_kin: false,
          emergency_priority: null,
          review_required: false,
          archived: true,
        },
      ]);
      await migration.down(runner);
      expect(
        await runner.query(
          'SELECT id, relationship FROM employee_relatives ORDER BY id',
        ),
      ).toEqual([
        { id: 11, relationship: 'spouse' },
        { id: 12, relationship: 'emergency_contact' },
        { id: 13, relationship: '[ARCHIVED_RELATIVE]sister' },
      ]);
    } finally {
      await runner.rollbackTransaction();
      await runner.release();
    }
  });

  it('manages designations, switches primary and priorities, enforces minima and preserves archived records', async () => {
    const api = request(app.getHttpServer());
    await api
      .post(hr())
      .set(admin('reviewer'))
      .send({ full_name: 'No Designation', relationship: 'sister' })
      .expect(400);
    await api
      .post(hr())
      .set(admin('reviewer'))
      .send({
        full_name: 'No Phone',
        relationship: 'friend',
        designations: ['emergency_contact'],
        emergency_priority: 1,
      })
      .expect(400);
    const spouse = (
      await api
        .post(hr())
        .set(admin('reviewer'))
        .send({
          full_name: 'Fixture Spouse',
          relationship: 'spouse',
          phone: '+255762650393',
          designations: ['relative'],
        })
        .expect(201)
    ).body.contact;
    const dual = (
      await api
        .patch(`${hr()}/${spouse.id}`)
        .set(admin('reviewer'))
        .send({
          designations: ['relative', 'next_of_kin', 'emergency_contact'],
          is_primary_next_of_kin: true,
          emergency_priority: 1,
        })
        .expect(200)
    ).body.contact;
    expect(dual.id).toBe(spouse.id);
    expect(
      (await api.get(hr()).set(admin('reviewer')).expect(200)).body.requirements
        .complete,
    ).toBe(true);
    await api
      .post(hr())
      .set(admin('reviewer'))
      .send({
        full_name: 'fixture spouse',
        relationship: 'spouse',
        phone: '+255762650393',
        designations: ['relative'],
      })
      .expect(409);
    const friend = (
      await api
        .post(hr())
        .set(admin('reviewer'))
        .send({
          full_name: 'Fixture Friend',
          relationship: 'friend',
          phone: '+255762650394',
          designations: ['emergency_contact'],
          emergency_priority: 2,
        })
        .expect(201)
    ).body.contact;
    await api
      .patch(`${hr()}/${friend.id}`)
      .set(admin('reviewer'))
      .send({
        designations: ['next_of_kin', 'emergency_contact'],
        is_primary_next_of_kin: true,
        emergency_priority: 1,
      })
      .expect(200);
    const list = (await api.get(hr()).set(admin('reviewer')).expect(200)).body
      .contacts;
    expect(
      list.map(
        ({
          id: rowId,
          emergency_priority: priority,
          is_primary_next_of_kin: primary,
        }) => [rowId, priority, primary],
      ),
    ).toEqual([
      [friend.id, 1, true],
      [spouse.id, 2, false],
    ]);
    await api.delete(`${hr()}/${friend.id}`).set(admin('reviewer')).expect(400);
    await api
      .patch(`${hr()}/${spouse.id}`)
      .set(admin('reviewer'))
      .send({ designations: ['relative'] })
      .expect(200);
    expect(
      (await api.get(hr()).set(admin('reviewer')).expect(200)).body.requirements
        .complete,
    ).toBe(true);
    await database.getRepository(Employee).update(employeeId, {
      metadata: {
        family_contact_exception: {
          reason: 'Untrusted profile data',
          expires_at: '2099-01-01',
        },
      },
    });
    await api.delete(`${hr()}/${friend.id}`).set(admin('reviewer')).expect(400);
    await api
      .post(`${hr()}/exception`)
      .set(admin('reviewer'))
      .send({
        reason: 'Fixture exception',
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      })
      .expect(201);
    await api.delete(`${hr()}/${friend.id}`).set(admin('reviewer')).expect(200);
    expect(
      (
        await database
          .getRepository(EmployeeRelative)
          .findOneByOrFail({ id: friend.id })
      ).archived_at,
    ).toBeInstanceOf(Date);
    await api.get(`${hr()}/history`).set(admin('reviewer')).expect(200);
    await api.get(hr()).set(admin('manager')).expect(403);
    await api.get(hr()).set(admin('scoped')).expect(403);
    await api.get(hr()).set(admin('other-reviewer')).expect(404);
  });

  it('queues a contact for an in-scope HR reviewer before applying it', async () => {
    const owner = await actor(
      'owner',
      companyId,
      ['data_scope:self', 'self_service_requests:final_approve'],
      true,
    );
    await actor('limited', companyId, [
      'data_scope:self',
      'self_service_requests:final_approve',
    ]);
    const contacts = database.getRepository(EmployeeContact);
    const payload = {
      contact_type: 'personal',
      email: 'new-contact@example.test',
    };
    await request(app.getHttpServer())
      .post('/me/profile-records/contact')
      .set(admin('owner'))
      .send({ data: { ...payload, is_verified: true } })
      .expect(400);
    const submitted = await request(app.getHttpServer())
      .post('/me/profile-records/contact')
      .set(admin('owner'))
      .send({ data: payload })
      .expect(201);
    expect(submitted.body.status).toBe('PENDING_HR');
    expect(await contacts.countBy({ employee_id: owner.employeeId })).toBe(0);

    const queue = '/hr/profile-record-changes';
    const list = await request(app.getHttpServer())
      .get(queue)
      .query({ employee_id: owner.employeeId, status: 'PENDING_HR' })
      .set(admin('reviewer'))
      .expect(200);
    expect(list.body.map((row: { id: number }) => row.id)).toEqual([
      submitted.body.id,
    ]);
    await request(app.getHttpServer())
      .get(queue)
      .query({ employee_id: employeeId, status: 'PENDING_HR' })
      .set(admin('reviewer'))
      .expect(200, []);

    const decision = `${queue}/${submitted.body.id}`;
    await request(app.getHttpServer())
      .post(`${decision}/approve`)
      .set(admin('owner'))
      .expect(403);
    await request(app.getHttpServer())
      .post(`${decision}/approve`)
      .set(admin('limited'))
      .expect(404);
    await request(app.getHttpServer())
      .post(`${decision}/reject`)
      .set(admin('limited'))
      .send({ comment: 'Out of scope' })
      .expect(404);
    await request(app.getHttpServer())
      .post(`${decision}/approve`)
      .set(admin('reviewer'))
      .expect(201);
    await request(app.getHttpServer())
      .post(`${decision}/approve`)
      .set(admin('reviewer'))
      .expect(409);
    expect(await contacts.findBy({ employee_id: owner.employeeId })).toEqual([
      expect.objectContaining({ email: payload.email, is_verified: false }),
    ]);
  });

  it.each([
    {
      type: 'family contact',
      path: '/me/profile-records/relative',
      data: {
        full_name: 'Fixture Sibling',
        relationship: 'sister',
        designations: ['relative'],
      },
    },
    {
      type: 'personal contact',
      path: '/me/profile-records/contact',
      data: { contact_type: 'personal', email: 'fixture@example.test' },
    },
  ])(
    'lets HR approve their own $type request',
    async ({ type, path, data }) => {
      const key = type.replace(' ', '-');
      const tenant = await company(key);
      const reviewer = await actor(key, tenant, all, true);
      reviewer.roles = ['COMPANY_ADMIN'];
      const api = request(app.getHttpServer());
      const { body: pending } = await api
        .post(path)
        .set(admin(key))
        .send({ data })
        .expect(201);
      expect(pending.status).toBe('PENDING_HR');
      const reviewPath = `/hr/profile-record-changes/${pending.id}/approve`;
      await api.post(reviewPath).set(admin(key)).send({}).expect(403);

      reviewer.roles = ['HR_OFFICER'];
      await api
        .get('/hr/profile-record-changes?status=PENDING_HR')
        .set(admin(key))
        .expect(200)
        .expect(({ body }) =>
          expect(body).toContainEqual(
            expect.objectContaining({
              id: pending.id,
              requires_different_reviewer: false,
            }),
          ),
        );
      await api
        .post(reviewPath)
        .set(admin(key))
        .send({})
        .expect(201)
        .expect(({ body }) =>
          expect(body).toMatchObject({
            status: 'APPLIED',
            reviewed_by_user_id: reviewer.id,
          }),
        );
    },
  );

  it('reuses the HR queue, leaves pending changes separate and supports independent company policies', async () => {
    const api = request(app.getHttpServer());
    const data = {
      full_name: 'Fixture Sibling',
      relationship: 'sister',
      designations: ['relative'],
    };
    const pending = (
      await api.post(mine).set(admin('employee')).send(data).expect(201)
    ).body;
    expect(pending.status).toBe('PENDING_HR');
    expect(
      (
        await api.get(mine).set(admin('employee')).expect(200)
      ).body.contacts.some((row) => row.full_name === data.full_name),
    ).toBe(false);
    expect(
      (
        await api
          .get('/hr/profile-record-changes?status=PENDING_HR')
          .set(admin('other-reviewer'))
          .expect(200)
      ).body,
    ).toEqual([]);
    await api
      .post(`/hr/profile-record-changes/${pending.change.id}/approve`)
      .set(admin('other-reviewer'))
      .send({})
      .expect(404);
    const decisions = await Promise.all(
      ['approve', 'reject'].map((decision) =>
        api
          .post(`/hr/profile-record-changes/${pending.change.id}/${decision}`)
          .set(admin('reviewer'))
          .send({ comment: 'Fixture decision' }),
      ),
    );
    expect(decisions.map((result) => result.status).sort()).toEqual([201, 409]);
    const resolved = (await api.get(mine).set(admin('employee')).expect(200))
      .body;
    const applied =
      resolved.changes.find((item) => item.id === pending.change.id).status ===
      'APPLIED';
    expect(
      resolved.contacts.some((row) => row.full_name === data.full_name),
    ).toBe(applied);
    const rejected = (
      await api
        .post(mine)
        .set(admin('employee'))
        .send({ ...data, full_name: 'Fixture Returned' })
        .expect(201)
    ).body.change;
    await api
      .post(`/hr/profile-record-changes/${rejected.id}/reject`)
      .set(admin('reviewer'))
      .send({ comment: 'Verify the relationship.' })
      .expect(201);
    const afterRejection = (
      await api.get(mine).set(admin('employee')).expect(200)
    ).body;
    expect(
      afterRejection.contacts.some(
        (row) => row.full_name === 'Fixture Returned',
      ),
    ).toBe(false);
    expect(
      afterRejection.changes.find((change) => change.id === rejected.id),
    ).toMatchObject({
      status: 'REJECTED',
      review_comment: 'Verify the relationship.',
    });
    await api
      .patch('/hr/family-contact-policy')
      .set(admin('reviewer'))
      .send({
        minimum_emergency_contacts: 2,
        allow_multiple_emergency_contacts: false,
      })
      .expect(400);
    await api
      .patch('/hr/family-contact-policy')
      .set(admin('reviewer'))
      .send({
        require_hr_approval: false,
        minimum_next_of_kin: 0,
        minimum_emergency_contacts: 0,
      })
      .expect(200);
    await api
      .post(mine)
      .set(admin('employee'))
      .send({ ...data, full_name: 'Another Fixture' })
      .expect(201)
      .expect(({ body }) => expect(body.status).toBe('APPLIED'));
    await api
      .get(mine)
      .set(admin('other-employee'))
      .expect(200)
      .expect(({ body }) => {
        expect(body.contacts).toEqual([]);
        expect(body.policy.require_hr_approval).toBe(true);
        expect(body.policy.minimum_next_of_kin).toBe(1);
      });
    await api
      .patch('/hr/family-contact-policy')
      .set(admin('reviewer'))
      .send({ allow_self_service: false })
      .expect(200);
    await api
      .post(mine)
      .set(admin('employee'))
      .send({ ...data, full_name: 'Disabled Fixture' })
      .expect(403);
    await api
      .post('/me/profile-records/relative')
      .set(admin('employee'))
      .send({ data: { full_name: 'Bypass Fixture', relationship: 'aunt' } })
      .expect(403);
    expect(await service.summary(companyId, employeeId)).toMatchObject({
      complete: true,
    });
  });
});
