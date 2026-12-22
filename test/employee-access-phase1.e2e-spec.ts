import { randomUUID } from 'node:crypto';
import { hash } from 'bcrypt';
import { INestApplication } from '@nestjs/common';
import { DataSource, In } from 'typeorm';
import { AuthenticatedUser } from '../src/common/interfaces/authenticated-user.interface';
import { CompaniesService } from '../src/modules/companies/companies.service';
import { Company } from '../src/modules/companies/entities/company.entity';
import { CompanyUser } from '../src/modules/companies/entities/company-user.entity';
import { CompanyUserRole } from '../src/modules/companies/entities/company-user-role.entity';
import { EmployeesService } from '../src/modules/hr/employees/employees.service';
import { EmployeeAccountAccessService } from '../src/modules/hr/employees/employee-account-access.service';
import { Employee } from '../src/modules/hr/employees/entities/employee.entity';
import { EmployeePermanentDeletionService } from '../src/modules/hr/employees/employee-permanent-deletion.service';
import { EmploymentStatusEnum } from '../src/modules/hr/employees/enums/employment-status.enum';
import { EmployeeBankAccount } from '../src/modules/hr/employees/entities/employee-bank-account.entity';
import { EmployeeIdentification } from '../src/modules/hr/employees/entities/employee-identification.entity';
import { OffboardingRequest } from '../src/modules/hr/offboarding/entities/offboarding-request.entity';
import { OffboardingAccessOperationTypeEnum } from '../src/modules/hr/offboarding/enums/offboarding-access-operation-type.enum';
import { OffboardingAccessOperationExecutorService } from '../src/modules/hr/offboarding/services/offboarding-access-operation-executor.service';
import { Permission } from '../src/modules/permissions/entities/permission.entity';
import { PermissionScope } from '../src/modules/permissions/enums/permission-scope.enum';
import { Role } from '../src/modules/roles/entities/role.entity';
import { SecurityEventsService } from '../src/modules/security/security-events.service';
import { SecurityEventType } from '../src/modules/security/enums/security-event-type.enum';
import { User } from '../src/modules/users/entities/user.entity';
import { createE2eApp } from './helpers/create-e2e-app';

describe('Employee access safeguards (PostgreSQL)', () => {
  let app: INestApplication;
  let db: DataSource;
  let companies: CompaniesService;
  let employees: EmployeesService;
  let company: Company;
  let adminRole: Role;
  let first: CompanyUser;
  let second: CompanyUser;
  let employee: Employee;
  let actor: AuthenticatedUser;
  let userIds: number[];

  beforeAll(async () => {
    app = await createE2eApp();
    db = app.get(DataSource);
    companies = app.get(CompaniesService);
    employees = app.get(EmployeesService);
  }, 180_000);

  afterAll(async () => {
    await app?.close();
  });

  async function member() {
    const suffix = randomUUID().slice(0, 12);
    const user = await db.getRepository(User).save({
      user_no: suffix,
      email: suffix + '@example.test',
      phone: suffix,
      first_name: 'Test',
      last_name: 'Member',
      status: 'active',
      password: await hash(randomUUID(), 4),
      user_type: 'COMPANY_USER',
      is_email_verified: true,
    });
    userIds.push(user.id);
    return db.getRepository(CompanyUser).save({
      user_id: user.id,
      company_id: company.id,
      status: 'active',
    });
  }

  async function assign(member: CompanyUser) {
    await db.getRepository(CompanyUserRole).save({
      company_user_id: member.id,
      role_id: adminRole.id,
    });
  }

  beforeEach(async () => {
    userIds = [];
    const suffix = randomUUID();
    company = await db.getRepository(Company).save({
      name: 'Access test ' + suffix,
      slug: 'access-test-' + suffix,
      status: 'active',
    });
    first = await member();
    second = await member();
    const keys = ['company_users:read', 'company_users:update', 'roles:read'];
    const permissionRepository = db.getRepository(Permission);
    for (const name of keys) {
      await permissionRepository
        .createQueryBuilder()
        .insert()
        .values({ name, display_name: name, scope: PermissionScope.COMPANY })
        .orIgnore()
        .execute();
    }
    const permissions = await permissionRepository.findBy({ name: In(keys) });
    adminRole = await db.getRepository(Role).save({
      name: 'COMPANY_ADMIN',
      display_name: 'Company Administrator',
      is_system_generated: true,
      company_id: company.id,
      default_scope_type: 'company',
      permissions,
    });
    await assign(second);
    employee = await db.getRepository(Employee).save({
      company_id: company.id,
      company_user_id: second.id,
      gender: 'female',
      employee_no: 'EMP-' + suffix,
      first_name: 'Test',
      last_name: 'Employee',
    });
    actor = {
      id: first.user_id,
      email: 'actor@example.test',
      userType: 'COMPANY_USER',
      companyId: company.id,
      companyMembershipId: first.id,
      scope: 'company',
      roles: [],
      permissions: [
        ...keys,
        'employees:read',
        'employees:update',
        'data_scope:company',
      ],
      grants: [
        {
          role: null,
          permissions: keys,
          scopes: ['company'],
          branchIds: null,
          departmentIds: null,
        },
      ],
    };
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    if (!db?.isInitialized || !company?.id) return;
    await db.getRepository(Employee).delete({ company_id: company.id });
    await db.getRepository(Company).delete(company.id);
    if (userIds.length) await db.getRepository(User).delete(userIds);
  });

  it('applies the company-wide and self-removal rules to standalone role revocation', async () => {
    const scoped = {
      ...actor,
      grants: (actor.grants ?? []).map((grant) => ({
        ...grant,
        scopes: ['self' as const],
      })),
    };
    await expect(
      companies.revokeRole(company.id, second.user_id, adminRole.id, scoped),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      companies.revokeRole(company.id, first.user_id, adminRole.id, actor),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('previews effective reach and rejects a stale role edit or a changed employee link', async () => {
    const access = app.get(EmployeeAccountAccessService);
    await assign(first);
    actor.grants![0].permissions.push('employees:read');
    const summary = await access.summary(actor, employee.id);
    const proposal = {
      membership_id: second.id,
      revision: summary!.revision,
      assignments: [],
      remove_role_ids: [adminRole.id],
    };
    const preview = await access.editRoles(actor, employee.id, { ...proposal, preview: true });
    expect(preview.lost).toContain('company_users:update');
    expect((await access.summary(actor, employee.id))?.roles).toHaveLength(1);
    await access.editRoles(actor, employee.id, proposal);
    await expect(access.editRoles(actor, employee.id, proposal)).rejects.toMatchObject({ status: 409 });
    const refresh = await access.summary(actor, employee.id);
    await db.getRepository(Employee).update(employee.id, { company_user_id: first.id });
    await expect(access.editRoles(actor, employee.id, {
      ...proposal, revision: refresh!.revision,
    })).rejects.toMatchObject({ status: 409 });
  });

  it('keeps the last administrator active and retains their role', async () => {
    await expect(
      companies.revokeRole(company.id, second.user_id, adminRole.id, actor),
    ).rejects.toThrow(/last.*administrator/i);
    await expect(
      companies.removeUserFromCompany(company.id, second.user_id, actor),
    ).rejects.toThrow(/last.*administrator/i);
    expect(
      await db
        .getRepository(CompanyUserRole)
        .existsBy({ company_user_id: second.id, role_id: adminRole.id }),
    ).toBe(true);
    expect(
      (await db.getRepository(CompanyUser).findOneByOrFail({ id: second.id }))
        .status,
    ).toBe('active');
  });

  it('protects the last administrator when an onboarding employee is permanently deleted', async () => {
    await db.getRepository(Employee).update(employee.id, {
      employment_status: EmploymentStatusEnum.ONBOARDING,
    });
    await expect(
      app
        .get(EmployeePermanentDeletionService)
        .deleteEmployee(company.id, employee.id, actor),
    ).rejects.toThrow(/last.*administrator/i);
    expect(await db.getRepository(Employee).existsBy({ id: employee.id })).toBe(
      true,
    );
  });

  it('requires a replacement before offboarding deactivates the last administrator', async () => {
    const executor = app.get(OffboardingAccessOperationExecutorService);
    const offboarding = {
      company_id: company.id,
      employee,
    } as OffboardingRequest;
    await expect(
      db.transaction((manager) =>
        executor.execute(
          OffboardingAccessOperationTypeEnum.DEACTIVATE_COMPANY_MEMBERSHIP,
          offboarding,
          manager,
        ),
      ),
    ).rejects.toThrow(/last.*administrator/i);
    expect(
      (await db.getRepository(CompanyUser).findOneByOrFail({ id: second.id }))
        .status,
    ).toBe('active');
  });

  it('rolls back revocation when the audit write fails', async () => {
    await assign(first);
    jest
      .spyOn(app.get(SecurityEventsService), 'log')
      .mockRejectedValueOnce(new Error('Audit write failed'));
    await expect(
      companies.revokeRole(company.id, second.user_id, adminRole.id, actor),
    ).rejects.toThrow('Audit write failed');
    expect(
      await db
        .getRepository(CompanyUserRole)
        .existsBy({ company_user_id: second.id, role_id: adminRole.id }),
    ).toBe(true);
  });

  it('rolls back both membership deactivation and unlink when the employee audit write fails', async () => {
    await assign(first);
    const events = app.get(SecurityEventsService);
    const persist = events.log.bind(events);
    jest.spyOn(events, 'log').mockImplementation((entry, manager) => {
      if (entry.eventType === SecurityEventType.EMPLOYEE_UPDATED)
        return Promise.reject(new Error('Employee audit write failed'));
      return persist(entry, manager);
    });
    await expect(
      employees.unlinkCompanyUser(
        company.id,
        employee.id,
        actor,
        undefined,
        true,
      ),
    ).rejects.toThrow('Employee audit write failed');
    expect(
      (await db.getRepository(CompanyUser).findOneByOrFail({ id: second.id }))
        .status,
    ).toBe('active');
    expect(
      (await db.getRepository(Employee).findOneByOrFail({ id: employee.id }))
        .company_user_id,
    ).toBe(second.id);
  });

  it('serializes competing deactivations and keeps one working administrator', async () => {
    await assign(first);
    await member();
    const secondActor = {
      ...actor,
      id: second.user_id,
      companyMembershipId: second.id,
    };
    const outcomes = await Promise.allSettled([
      companies.removeUserFromCompany(company.id, first.user_id, secondActor),
      companies.removeUserFromCompany(company.id, second.user_id, actor),
    ]);
    expect(
      outcomes.filter((outcome) => outcome.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      await db.getRepository(CompanyUser).countBy({
        id: In([first.id, second.id]),
        company_id: company.id,
        status: 'active',
      }),
    ).toBe(1);
  });

  it('masks sensitive reads and preserves masked values on edits', async () => {
    const bank = await db.getRepository(EmployeeBankAccount).save({
      employee_id: employee.id,
      account_number: '12348092',
    });
    const identification = await db.getRepository(EmployeeIdentification).save({
      employee_id: employee.id,
      identification_number: 'TEST8831',
    });
    const profile = await employees.findOne(company.id, employee.id, actor);
    expect(profile.bank_accounts[0].account_number).toMatch(/^[•*]+8092$/);
    expect(profile.identifications[0].identification_number).toMatch(
      /^[•*]+8831$/,
    );
    const sensitiveActor: AuthenticatedUser = {
      ...actor,
      permissions: [
        ...actor.permissions,
        'employee_bank_accounts:read-full',
        'employee_identifications:read-full',
      ],
      grants: [
        ...(actor.grants ?? []),
        {
          role: null,
          permissions: ['employee_bank_accounts:read-full'],
          scopes: ['company'],
          branchIds: null,
          departmentIds: null,
        },
        {
          role: null,
          permissions: ['employee_identifications:read-full'],
          scopes: ['self'],
          branchIds: null,
          departmentIds: null,
        },
      ],
    };
    const scopedProfile = await employees.findOne(
      company.id,
      employee.id,
      sensitiveActor,
    );
    expect(scopedProfile.bank_accounts[0].account_number).toBe(
      bank.account_number,
    );
    expect(scopedProfile.identifications[0].identification_number).toBe(
      profile.identifications[0].identification_number,
    );
    const bankMask = profile.bank_accounts[0].account_number ?? '';
    const idMask = profile.identifications[0].identification_number ?? '';
    await employees.updateBankAccount(
      company.id,
      employee.id,
      bank.id,
      { account_number: bankMask, account_name: 'Updated' },
      actor,
    );
    await employees.updateIdentification(
      company.id,
      employee.id,
      identification.id,
      { identification_number: idMask, issuing_authority: 'Updated' },
      actor,
    );
    expect(
      (
        await db
          .getRepository(EmployeeBankAccount)
          .findOneByOrFail({ id: bank.id })
      ).account_number,
    ).toBe(bank.account_number);
    expect(
      (
        await db
          .getRepository(EmployeeIdentification)
          .findOneByOrFail({ id: identification.id })
      ).identification_number,
    ).toBe(identification.identification_number);
    await expect(
      employees.updateIdentification(
        company.id,
        employee.id,
        identification.id,
        { identification_number: '••••9999' },
        actor,
      ),
    ).rejects.toMatchObject({ status: 400 });
  });
});
