process.env.DB_HOST = process.env.DB_HOST ?? 'localhost';
process.env.DB_PORT = process.env.DB_PORT ?? '5432';
process.env.DB_USERNAME = process.env.DB_USERNAME ?? 'postgres';
process.env.DB_PASSWORD = process.env.DB_PASSWORD ?? 'postgres';
process.env.DB_NAME = process.env.DB_NAME ?? 'hrms_test_db';

import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource, In } from 'typeorm';
import type { AuthenticatedUser } from '../src/common/interfaces/authenticated-user.interface';
import { hashPassword } from '../src/common/utils/hash.util';
import { Company } from '../src/modules/companies/entities/company.entity';
import { CompanyUser } from '../src/modules/companies/entities/company-user.entity';
import { CompanyUserPermission } from '../src/modules/companies/entities/company-user-permission.entity';
import { Employee } from '../src/modules/hr/employees/entities/employee.entity';
import { EmployeeNumberSequence } from '../src/modules/hr/employees/entities/employee-number-sequence.entity';
import { EmployeeNumberService } from '../src/modules/hr/employees/employee-number.service';
import { EmploymentStatusEnum } from '../src/modules/hr/employees/enums/employment-status.enum';
import { EmployeeImportService } from '../src/modules/hr/employees/import/employee-import.service';
import { EmployeeImportActivationModeEnum } from '../src/modules/hr/employees/import/enums/employee-import-activation-mode.enum';
import { EmployeeImportExecutionModeEnum } from '../src/modules/hr/employees/import/dto/employee-import-confirm.dto';
import { EmployeeImportModeEnum } from '../src/modules/hr/employees/import/enums/employee-import-mode.enum';
import { Permission } from '../src/modules/permissions/entities/permission.entity';
import { User } from '../src/modules/users/entities/user.entity';
import { createE2eApp } from './helpers/create-e2e-app';

describe('Employee number sequence (e2e, real Postgres)', () => {
  let app: INestApplication;
  let dataSource: DataSource;

  let companyId: number;
  let userId: number;
  let companyUserId: number;
  let createdEmployeeIds: number[] = [];
  let createdUserEmails: string[] = [];
  const password = 'EmployeeNumbers!2026';
  let email: string;

  beforeAll(async () => {
    app = await createE2eApp();
    dataSource = app.get(DataSource);
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(async () => {
    if (companyId) {
      await dataSource.query(
        'DELETE FROM employee_import_number_changes WHERE company_id=$1',
        [companyId],
      );
      await dataSource.query(
        'DELETE FROM employee_import_batches WHERE company_id=$1',
        [companyId],
      );
    }
    if (createdEmployeeIds.length > 0) {
      await dataSource
        .getRepository(Employee)
        .delete({ id: In(createdEmployeeIds) });
    }

    if (companyUserId) {
      await dataSource.query(
        'DELETE FROM company_user_permissions WHERE company_user_id = $1',
        [companyUserId],
      );
    }

    if (companyId) {
      await dataSource
        .getRepository(EmployeeNumberSequence)
        .delete({ company_id: companyId });
      await dataSource.query(
        'DELETE FROM employee_number_prefixes WHERE company_id=$1',
        [companyId],
      );
      await dataSource.query(
        'DELETE FROM company_users WHERE company_id = $1',
        [companyId],
      );
      await dataSource.query(
        'DELETE FROM department_positions WHERE company_id=$1',
        [companyId],
      );
      await dataSource.query('DELETE FROM positions WHERE company_id=$1', [
        companyId,
      ]);
      await dataSource.query('DELETE FROM departments WHERE company_id=$1', [
        companyId,
      ]);
      await dataSource.query('DELETE FROM branches WHERE company_id=$1', [
        companyId,
      ]);
    }

    if (createdUserEmails.length > 0) {
      await dataSource.query('DELETE FROM users WHERE email = ANY($1)', [
        createdUserEmails,
      ]);
    }

    if (userId) {
      await dataSource.query('DELETE FROM users WHERE id = $1', [userId]);
    }

    if (companyId) {
      await dataSource.query('DELETE FROM companies WHERE id = $1', [
        companyId,
      ]);
    }

    createdEmployeeIds = [];
    createdUserEmails = [];
  });

  beforeEach(async () => {
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;
    email = `employee.numbering.${suffix}@example.com`;

    const company = await dataSource.getRepository(Company).save(
      dataSource.getRepository(Company).create({
        name: `E2E Employee Number Co ${suffix}`,
        slug: `e2e-employee-number-${suffix}`,
        status: 'active',
      }),
    );
    companyId = company.id;

    const user = await dataSource.getRepository(User).save(
      dataSource.getRepository(User).create({
        user_no: `E2E-EN-${suffix}`.slice(0, 20),
        first_name: 'Number',
        last_name: 'Admin',
        phone: `+2554${suffix}`.slice(0, 20),
        email,
        password: await hashPassword(password),
        status: 'active',
        user_type: 'COMPANY_USER',
        is_email_verified: true,
        auth_token_version: 1,
      }),
    );
    userId = user.id;
    createdUserEmails.push(email);

    const membership = await dataSource.getRepository(CompanyUser).save(
      dataSource.getRepository(CompanyUser).create({
        company_id: companyId,
        user_id: userId,
        status: 'active',
        is_default: true,
      }),
    );
    companyUserId = membership.id;

    const requiredPermissionNames = [
      'employee_numbering:read',
      'employee_numbering:update',
      'employee_movements:intercompany-review',
      'employees:create',
      'employees:read',
      'data_scope:company',
    ];
    const requiredPermissions = await dataSource
      .getRepository(Permission)
      .find({
        where: requiredPermissionNames.map((name) => ({ name })),
      });

    for (const permission of requiredPermissions) {
      await dataSource.getRepository(CompanyUserPermission).save(
        dataSource.getRepository(CompanyUserPermission).create({
          company_user_id: companyUserId,
          permission_id: permission.id,
          scope_type: 'company',
        }),
      );
    }
  });

  async function login(): Promise<string> {
    const response = await request(app.getHttpServer() as App)
      .post('/api/auth/login')
      .send({ email, password })
      .expect(201);

    return response.body.access_token as string;
  }

  async function createEmployee(
    token: string,
    input: {
      firstName: string;
      lastName: string;
      emailAddress: string;
      phone: string;
    },
  ): Promise<{ id: number; employee_no: string }> {
    createdUserEmails.push(input.emailAddress);

    const response = await request(app.getHttpServer() as App)
      .post('/api/employees')
      .set('Authorization', `Bearer ${token}`)
      .send({
        first_name: input.firstName,
        last_name: input.lastName,
        gender: 'female',
        contacts: [
          {
            contact_type: 'work',
            email: input.emailAddress,
            phone_number: input.phone,
            is_primary: true,
          },
        ],
        onboarding: {
          auto_start: false,
        },
      });

    if (response.status !== 201) {
      throw new Error(
        `Employee creation failed with ${response.status}: ${JSON.stringify(response.body)}`,
      );
    }

    createdEmployeeIds.push(response.body.id as number);
    return response.body as { id: number; employee_no: string };
  }

  it('allocates concurrent registrations, retains the sequence on prefix changes and grows past four digits', async () => {
    const token = await login();
    const api = request(app.getHttpServer() as App);
    await api
      .get('/api/employee-numbering')
      .set('Authorization', `Bearer ${token}`)
      .expect(200)
      .expect(({ body }) =>
        expect(body).toMatchObject({
          prefix: null,
          next_number: '1',
          preview: null,
        }),
      );
    await api
      .get('/api/employee-numbering')
      .query({ prefix: 'sample' })
      .set('Authorization', `Bearer ${token}`)
      .expect(200)
      .expect(({ body }) =>
        expect(body).toMatchObject({
          prefix: null,
          next_number: '1',
          preview: 'SAMPLE-0001',
        }),
      );
    expect(
      await dataSource
        .getRepository(EmployeeNumberSequence)
        .existsBy({ company_id: companyId }),
    ).toBe(false);
    await api
      .get('/api/employee-numbering')
      .query({ prefix: 'invalid prefix' })
      .set('Authorization', `Bearer ${token}`)
      .expect(400);
    await api
      .put('/api/employee-numbering')
      .set('Authorization', `Bearer ${token}`)
      .send({ prefix: 'Test /' })
      .expect(400);
    await api
      .post('/api/employees')
      .set('Authorization', `Bearer ${token}`)
      .send({
        first_name: 'Number',
        last_name: 'Required',
        gender: 'female',
        contacts: [
          {
            contact_type: 'work',
            email: 'unconfigured.fixture@example.com',
            phone_number: '+255712000000',
            is_primary: true,
          },
        ],
      })
      .expect(400)
      .expect(({ body }) =>
        expect(body.message).toContain('Employee Number Prefix'),
      );
    await api
      .put('/api/employee-numbering')
      .set('Authorization', `Bearer ${token}`)
      .send({ prefix: 'sample' })
      .expect(200);

    const [firstEmployee, secondEmployee] = await Promise.all([
      createEmployee(token, {
        firstName: 'Amina',
        lastName: 'One',
        emailAddress: `amina.one.${Date.now()}@example.com`,
        phone: '+255712000001',
      }),
      createEmployee(token, {
        firstName: 'Neema',
        lastName: 'Two',
        emailAddress: `neema.two.${Date.now()}@example.com`,
        phone: '+255712000002',
      }),
    ]);
    expect(
      [firstEmployee.employee_no, secondEmployee.employee_no].sort(),
    ).toEqual(['SAMPLE-0001', 'SAMPLE-0002']);
    await api
      .put('/api/employee-numbering')
      .set('Authorization', `Bearer ${token}`)
      .send({ prefix: 'future' })
      .expect(200)
      .expect(({ body }) =>
        expect(body).toMatchObject({
          prefix: 'FUTURE',
          next_number: '3',
          preview: 'FUTURE-0003',
        }),
      );
    expect(
      (
        await dataSource
          .getRepository(Employee)
          .findOneByOrFail({ id: firstEmployee.id })
      ).employee_no,
    ).toBe(firstEmployee.employee_no);
    await dataSource.query(
      'INSERT INTO employee_number_history (company_id,employee_id,previous_number,employee_number) VALUES ($1,$2,$3,$4)',
      [companyId, firstEmployee.id, 'SOURCE/001', firstEmployee.employee_no],
    );
    await api
      .get('/api/employees/by-number/SOURCE%2F001')
      .set('Authorization', `Bearer ${token}`)
      .expect(200)
      .expect(({ body }) =>
        expect(body).toMatchObject({
          id: firstEmployee.id,
          employee_no: firstEmployee.employee_no,
        }),
      );
    await dataSource.getRepository(Employee).update(firstEmployee.id, {
      employment_status: EmploymentStatusEnum.TERMINATED,
    });
    await dataSource.getRepository(Employee).delete(secondEmployee.id);
    const numbering = app.get(EmployeeNumberService);
    await expect(
      dataSource.transaction(async (manager) => {
        expect(await numbering.allocateNext(companyId, manager)).toBe(
          'FUTURE-0003',
        );
        throw new Error('Rollback registration');
      }),
    ).rejects.toThrow('Rollback registration');
    await api
      .get('/api/employee-numbering')
      .set('Authorization', `Bearer ${token}`)
      .expect(200)
      .expect(({ body }) =>
        expect(body).toMatchObject({ prefix: 'FUTURE', next_number: '3' }),
      );
    await dataSource
      .getRepository(EmployeeNumberSequence)
      .update({ company_id: companyId }, { next_number: '9999' });
    const numbers = await dataSource.transaction(async (manager) => [
      await numbering.allocateNext(companyId, manager),
      await numbering.allocateNext(companyId, manager),
    ]);
    expect(numbers).toEqual(['FUTURE-9999', 'FUTURE-10000']);
    await api
      .get('/api/employee-numbering')
      .query({ prefix: 'draft' })
      .set('Authorization', `Bearer ${token}`)
      .expect(200)
      .expect(({ body }) =>
        expect(body).toMatchObject({
          prefix: 'FUTURE',
          next_number: '10001',
          preview: 'DRAFT-10001',
        }),
      );
    const other = await dataSource.getRepository(Company).save({
      name: `Separate sequence ${companyId}`,
      slug: `separate-number-${companyId}`,
      status: 'active',
    });
    try {
      await expect(
        dataSource.transaction((manager) =>
          numbering.allocateNext(other.id, manager),
        ),
      ).rejects.toThrow('Employee Number Prefix');
      await dataSource.query(
        'INSERT INTO employee_number_prefixes (company_id,prefix) VALUES ($1,$2)',
        [other.id, 'OTHER'],
      );
      await dataSource
        .getRepository(EmployeeNumberSequence)
        .insert({ company_id: other.id, prefix: 'OTHER' });
      await expect(
        dataSource.transaction((manager) =>
          numbering.allocateNext(other.id, manager),
        ),
      ).resolves.toBe('OTHER-0001');
      await expect(
        dataSource.query(
          'INSERT INTO employee_number_prefixes (company_id,prefix) VALUES ($1,$2)',
          [other.id, 'SAMPLE'],
        ),
      ).rejects.toThrow('duplicate key');
    } finally {
      await dataSource
        .getRepository(EmployeeNumberSequence)
        .delete({ company_id: other.id });
      await dataSource.query(
        'DELETE FROM employee_number_prefixes WHERE company_id=$1',
        [other.id],
      );
      await dataSource.getRepository(Company).delete(other.id);
    }
  });

  it('imports an exchange atomically and keeps exact employee and user numbers on retry', async () => {
    const token = await login();
    const prefix = `SWAP${companyId}`;
    await request(app.getHttpServer() as App)
      .put('/api/employee-numbering')
      .set('Authorization', `Bearer ${token}`)
      .send({ prefix })
      .expect(200);
    const firstEmail = `first.swap.${companyId}@example.com`;
    const secondEmail = `second.swap.${companyId}@example.com`;
    const first = await createEmployee(token, {
      firstName: 'First',
      lastName: 'Fixture',
      emailAddress: firstEmail,
      phone: '+255765400001',
    });
    const second = await createEmployee(token, {
      firstName: 'Second',
      lastName: 'Fixture',
      emailAddress: secondEmail,
      phone: '+255765400002',
    });
    const users = dataSource.getRepository(User);
    const oldUser = await users.findOneByOrFail({ email: firstEmail });
    const importer = app.get(EmployeeImportService);
    const actor: AuthenticatedUser = {
      id: userId,
      email,
      companyId,
      companyMembershipId: companyUserId,
      scope: 'company',
      userType: 'COMPANY_USER',
      roles: [],
      permissions: ['data_scope:company', 'employees:change-status'],
    };
    const preview = async (numbers: [string, string]) => {
      const buffer = Buffer.from(
        `First Name,Last Name,Gender,Email,Employee Number,Hire Date,Branch,Department,Position\nFirst,Fixture,Female,${firstEmail},${numbers[0]},,,,\nSecond,Fixture,Female,${secondEmail},${numbers[1]},,,,\n`,
      );
      return importer.previewImport(
        companyId,
        {
          originalname: 'employees.csv',
          mimetype: 'text/csv',
          size: buffer.length,
          buffer,
        },
        { import_mode: EmployeeImportModeEnum.UPDATE_EXISTING },
        actor,
      );
    };
    const confirm = (previewToken: string, rows?: number[]) =>
      importer.confirmImport(
        companyId,
        {
          preview_token: previewToken,
          execution_mode: EmployeeImportExecutionModeEnum.SYNC,
          row_ids: rows,
        },
        actor,
      );

    const exchange = await preview([second.employee_no, first.employee_no]);
    expect(exchange.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          rowNumber: 2,
          status: 'READY_FOR_IMPORT',
          numberChange: {
            previousEmployeeNumber: first.employee_no,
            previousUserNumber: oldUser.user_no,
            employeeNumber: second.employee_no,
          },
        }),
      ]),
    );
    await expect(
      confirm(String(exchange.previewToken), [Number(exchange.rows[0].rowId)]),
    ).rejects.toThrow('another employee or user');
    await expect(confirm(String(exchange.previewToken))).resolves.toMatchObject(
      { status: 'COMPLETED' },
    );
    await expect(
      dataSource.getRepository(Employee).findOneByOrFail({ id: first.id }),
    ).resolves.toMatchObject({ employee_no: second.employee_no });
    await expect(
      users.findOneByOrFail({ id: oldUser.id }),
    ).resolves.toMatchObject({
      email: firstEmail,
      user_no: second.employee_no,
    });

    const exactNumber = `nR/${companyId}-0007`;
    const exact = await preview([exactNumber, first.employee_no]);
    await expect(confirm(String(exact.previewToken))).resolves.toMatchObject({
      status: 'COMPLETED',
    });
    const replay = await preview([exactNumber, first.employee_no]);
    await expect(confirm(String(replay.previewToken))).resolves.toMatchObject({
      status: 'COMPLETED',
    });
    await expect(
      users.findOneByOrFail({ id: oldUser.id }),
    ).resolves.toMatchObject({ user_no: exactNumber });
    const changes = await dataSource.query<{ employee_number: string }[]>(
      'SELECT employee_number FROM employee_import_number_changes WHERE company_id=$1 ORDER BY id',
      [companyId],
    );
    expect(changes.map((change) => change.employee_number)).toEqual([
      second.employee_no,
      first.employee_no,
      exactNumber,
    ]);

    const [branch] = await dataSource.query<{ id: number }[]>(
      "INSERT INTO branches (company_id,name,code) VALUES ($1,'Import Branch','IMP') RETURNING id",
      [companyId],
    );
    const [department] = await dataSource.query<{ id: number }[]>(
      "INSERT INTO departments (company_id,name,code,branch_id) VALUES ($1,'Import Department','IMPD',$2) RETURNING id",
      [companyId, branch.id],
    );
    await dataSource.query(
      "INSERT INTO positions (company_id,name,code,department_id,branch_id) VALUES ($1,'Import Position','IMPP',$2,$3)",
      [companyId, department.id, branch.id],
    );
    const newEmail = `new.swap.${companyId}@example.com`;
    const newNumber = 'nEw/001234';
    createdUserEmails.push(newEmail);
    const source = Buffer.from(
      `First Name,Last Name,Gender,Email,Employee Number,Hire Date,Branch,Department,Position\nNew,Fixture,Female,${newEmail},${newNumber},01/01/2020,IMP,IMPD,IMPP\n`,
    );
    const newEmployee = await importer.previewImport(
      companyId,
      {
        originalname: 'new.csv',
        mimetype: 'text/csv',
        size: source.length,
        buffer: source,
      },
      {
        import_mode: EmployeeImportModeEnum.CREATE_OR_UPDATE,
        activation_mode: EmployeeImportActivationModeEnum.MIGRATE_AS_ACTIVE,
      },
      actor,
    );
    expect(newEmployee.rows[0]).toMatchObject({
      status: 'READY_FOR_IMPORT',
      employeeNumber: newNumber,
    });
    const created = await confirm(String(newEmployee.previewToken));
    const employee = await dataSource
      .getRepository(Employee)
      .findOneBy({ company_id: companyId, employee_no: newNumber });
    if (employee) createdEmployeeIds.push(employee.id);
    const creationErrors =
      'rows' in created ? created.rows.flatMap((row) => row.errors ?? []) : [];
    expect(creationErrors).toEqual([]);
    expect(created).toMatchObject({ status: 'COMPLETED', createdEmployees: 1 });
    await expect(
      users.findOneByOrFail({ email: newEmail }),
    ).resolves.toMatchObject({ user_no: newNumber });
    expect(employee).not.toBeNull();
    await expect(
      dataSource.transaction((manager) =>
        app.get(EmployeeNumberService).allocateNext(companyId, manager),
      ),
    ).resolves.toBe(`${prefix}-1235`);
  }, 60000);

  it('assigns a receiving-company number during an intercompany handoff', async () => {
    const token = await login();
    const api = request(app.getHttpServer() as App);
    await api
      .put('/api/employee-numbering')
      .set('Authorization', `Bearer ${token}`)
      .send({ prefix: 'RECEIVE' })
      .expect(200);
    const origin = await dataSource.getRepository(Company).save({
      name: `Origin ${companyId}`,
      slug: `number-origin-${companyId}`,
      status: 'active',
    });
    const [group] = await dataSource.query<{ id: number }[]>(
      `INSERT INTO organizations(name,slug) VALUES ($1,$1) RETURNING id`,
      [`number-transfer-${companyId}`],
    );
    const companies = dataSource.getRepository(Company);
    const receivingCompany = await companies.findOneByOrFail({ id: companyId });
    const legal = {
      legal_name: 'Fixture Employer',
      registration_number: 'FIXTURE',
    };
    await companies.update(origin.id, {
      organization_id: group.id,
      metadata: { legal },
    });
    await companies.update(companyId, {
      organization_id: group.id,
      metadata: { ...receivingCompany.metadata, legal },
    });
    const employeeEmail = `number.transfer.${companyId}@example.com`;
    const person = await dataSource.getRepository(User).save({
      user_no: `NUMBER-XFER-${companyId}`,
      phone: `+255766${String(companyId).padStart(6, '0')}`,
      email: employeeEmail,
      first_name: 'Transfer',
      last_name: 'Fixture',
      password: await hashPassword(password),
      status: 'active',
      user_type: 'COMPANY_USER',
      is_email_verified: true,
    });
    createdUserEmails.push(employeeEmail);
    const membershipRepository = dataSource.getRepository(CompanyUser);
    const [source] = await membershipRepository.save([
      { company_id: origin.id, user_id: person.id, status: 'active' },
      { company_id: companyId, user_id: person.id, status: 'active' },
    ]);
    const original = await dataSource.getRepository(Employee).save({
      company_id: origin.id,
      company_user_id: source.id,
      employee_no: 'ORIGIN-0042',
      first_name: person.first_name,
      last_name: person.last_name,
      gender: 'female',
      employment_status: EmploymentStatusEnum.ACTIVE,
    });
    const [{ id }] = await dataSource.query<{ id: number }[]>(
      `INSERT INTO intercompany_employment_handoffs (source_company_id,receiving_company_id,source_employee_id,
        mode,status,effective_date,source_employer_reference,requested_by_user_id, organization_id, reason, source_issuer)
       VALUES ($1,$2,$3,'SAME_EMPLOYER','SOURCE_APPROVED',current_date,'FIXTURE',$4,$5,'Placement',$6::jsonb) RETURNING id`,
      [
        origin.id,
        companyId,
        original.id,
        person.id,
        group.id,
        JSON.stringify({ legal }),
      ],
    );
    try {
      const response = await api
        .post(`/api/intercompany-employment-handoffs/${id}/decisions`)
        .set('Authorization', `Bearer ${token}`)
        .send({
          action: 'ACCEPT_RECEIVING',
          register_receiving_employee: true,
          legal_employer_reference: 'FIXTURE',
          evidence_reference: 'Verified transfer',
        })
        .expect(201);
      const receivingId = response.body.employee_id as number;
      createdEmployeeIds.push(receivingId);
      await expect(
        dataSource.getRepository(Employee).findOneByOrFail({ id: receivingId }),
      ).resolves.toMatchObject({
        employee_no: 'RECEIVE-0001',
        company_id: companyId,
        employment_status: EmploymentStatusEnum.ONBOARDING,
      });
      await expect(
        dataSource.getRepository(Employee).findOneByOrFail({ id: original.id }),
      ).resolves.toMatchObject({
        employee_no: 'ORIGIN-0042',
        company_id: origin.id,
      });
    } finally {
      await dataSource.query(
        'DELETE FROM intercompany_employment_handoffs WHERE id=$1',
        [id],
      );
      await dataSource.getRepository(Employee).delete(original.id);
      await membershipRepository.delete(source.id);
      await companies.delete(origin.id);
      await companies.update(companyId, {
        organization_id: receivingCompany.organization_id,
        metadata: receivingCompany.metadata,
      });
      await dataSource.query('DELETE FROM organizations WHERE id = $1', [
        group.id,
      ]);
    }
  });
});
