import { randomUUID } from 'node:crypto';
import { hash } from 'bcrypt';
import { INestApplication } from '@nestjs/common';
import { DataSource, In } from 'typeorm';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AuthenticatedUser } from '../src/common/interfaces/authenticated-user.interface';
import { CompaniesService } from '../src/modules/companies/companies.service';
import { Company } from '../src/modules/companies/entities/company.entity';
import { CompanyUser } from '../src/modules/companies/entities/company-user.entity';
import { CompanyUserRole } from '../src/modules/companies/entities/company-user-role.entity';
import { CompanyUserPermission } from '../src/modules/companies/entities/company-user-permission.entity';
import { CompanyUserPermissionDeny } from '../src/modules/companies/entities/company-user-permission-deny.entity';
import { EmployeesService } from '../src/modules/hr/employees/employees.service';
import { EmployeeAccountAccessService } from '../src/modules/hr/employees/employee-account-access.service';
import { HrAccessService } from '../src/modules/hr/shared/hr-access.service';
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
import { SecurityEventOutcome } from '../src/modules/security/enums/security-event-outcome.enum';
import { SecurityEventType } from '../src/modules/security/enums/security-event-type.enum';
import { User } from '../src/modules/users/entities/user.entity';
import { ReportAccessService } from '../src/modules/scheduled-reporting/services/report-access.service';
import { findHrAlertRecipients } from '../src/modules/hr/notifications/notification-recipient.util';
import { CompanyMembershipPermissionDenies1799000320000 } from '../src/database/migrations/1799000320000-CompanyMembershipPermissionDenies';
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
      reason: 'Remove expired acting assignment',
    };
    const preview = await access.editRoles(actor, employee.id, {
      ...proposal,
      preview: true,
    });
    expect(preview.lost).toContain('company_users:update');
    expect((await access.summary(actor, employee.id))?.roles).toHaveLength(1);
    await access.editRoles(actor, employee.id, proposal);
    await expect(
      access.editRoles(actor, employee.id, proposal),
    ).rejects.toMatchObject({ status: 409 });
    const refresh = await access.summary(actor, employee.id);
    await db
      .getRepository(Employee)
      .update(employee.id, { company_user_id: first.id });
    await expect(
      access.editRoles(actor, employee.id, {
        ...proposal,
        revision: refresh!.revision,
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('applies immediate and recursive reporting scopes to separate assigned permissions', async () => {
    const root = await db.getRepository(Employee).save({
      company_id: company.id,
      company_user_id: first.id,
      gender: 'female',
      employee_no: 'EMP-' + randomUUID(),
      first_name: 'Reporting',
      last_name: 'Manager',
    });
    await db
      .getRepository(Employee)
      .update(employee.id, { reports_to: root.id });
    const grandchild = await db.getRepository(Employee).save({
      company_id: company.id,
      reports_to: employee.id,
      gender: 'female',
      employee_no: 'EMP-' + randomUUID(),
      first_name: 'Indirect',
      last_name: 'Report',
    });
    const access = app.get(HrAccessService);
    const employeePermission = await db
      .getRepository(Permission)
      .findOneByOrFail({ name: 'employees:read' });
    const role = await db.getRepository(Role).save({
      name: 'REPORT_READER',
      display_name: 'Report reader',
      company_id: company.id,
      default_scope_type: 'team',
      permissions: [employeePermission],
    });
    const assignment = await db.getRepository(CompanyUserRole).save({
      company_user_id: first.id,
      role_id: role.id,
      scope_type: 'direct_reports',
    });
    const directGrant = await db.getRepository(CompanyUserPermission).save({
      company_user_id: first.id,
      permission_id: employeePermission.id,
      scope_type: 'direct_reports',
    });
    const session = async () => ({
      ...actor,
      ...(await companies.getMembershipContext(first.user_id, company.id)),
    });
    const direct = await session();
    await expect(access.getAccessibleEmployeeIds(direct)).resolves.toEqual([
      employee.id,
    ]);
    await expect(
      access.canAccessEmployeeWithPermission(
        direct,
        grandchild,
        'employees:read',
      ),
    ).resolves.toBe(false);
    await expect(
      access.canAccessEmployeeWithPermission(direct, root, 'employees:read'),
    ).resolves.toBe(false);
    await db
      .getRepository(CompanyUserRole)
      .update(assignment.id, { scope_type: 'team' });
    await db.getRepository(CompanyUserPermission).delete(directGrant.id);
    await expect(
      access.getAccessibleEmployeeIds(await session()),
    ).resolves.toEqual(
      expect.arrayContaining([root.id, employee.id, grandchild.id]),
    );
  });

  it('returns only authorized access history for the linked membership', async () => {
    const access = app.get(EmployeeAccountAccessService);
    actor.grants![0].permissions.push('employees:read');
    await expect(
      access.history(actor, employee.id, { page: 1, limit: 1 }),
    ).rejects.toMatchObject({ status: 403 });
    const events = app.get(SecurityEventsService);
    const shared = {
      actor,
      companyId: company.id,
      outcome: SecurityEventOutcome.SUCCESS,
    };
    await events.log({
      ...shared,
      targetCompanyUserId: second.id,
      eventType: SecurityEventType.ROLE_ASSIGNED,
      reason: 'Time-limited role',
      newValues: { role_id: adminRole.id },
    });
    await events.log({
      ...shared,
      targetCompanyUserId: second.id,
      eventType: SecurityEventType.ROLE_REVOKED,
      reason: 'Role no longer needed',
      oldValues: { role_id: adminRole.id },
    });
    await events.log({
      ...shared,
      targetCompanyUserId: second.id,
      eventType: SecurityEventType.EMPLOYEE_UPDATED,
      reason: 'General profile edit',
    });
    await events.log({
      ...shared,
      targetCompanyUserId: first.id,
      eventType: SecurityEventType.ROLE_ASSIGNED,
      reason: 'Another member',
    });
    actor.permissions.push('security_events:read');
    actor.grants![0].permissions.push('security_events:read');
    const result = await access.history(actor, employee.id, {
      page: 1,
      limit: 1,
    });
    expect(result.meta).toMatchObject({ totalItems: 2, hasNextPage: true });
    expect(result.data).toEqual([
      expect.objectContaining({
        reason: 'Role no longer needed',
        target_company_user_id: second.id,
        old_values: { role_id: adminRole.id },
      }),
    ]);
    expect(result.data[0]).not.toHaveProperty('ip_address');
    expect(
      (await access.history(actor, employee.id, { page: 2, limit: 1 })).data[0]
        .reason,
    ).toBe('Time-limited role');
    await db.transaction((manager) =>
      events.log(
        {
          ...shared,
          eventType: SecurityEventType.ROLE_PERMISSION_ASSIGNED,
          roleId: adminRole.id,
          newValues: { permission_name: 'roles:read' },
        },
        manager,
      ),
    );
    const latest = (
      await access.history(actor, employee.id, { page: 1, limit: 1 })
    ).data[0];
    expect(latest).toMatchObject({
      event_type: SecurityEventType.MEMBERSHIP_ROLE_CHANGED,
      target_company_user_id: second.id,
      new_values: { permission_name: 'roles:read', role_id: adminRole.id },
    });

    const permissions = db.getRepository(Permission);
    const readEmployee = await permissions.findOneByOrFail({
      name: 'employees:read',
    });
    await permissions
      .createQueryBuilder()
      .insert()
      .values({
        name: 'security_events:read',
        display_name: 'Read security events',
        scope: PermissionScope.COMPANY,
      })
      .orIgnore()
      .execute();
    const readHistory = await permissions.findOneByOrFail({
      name: 'security_events:read',
    });
    adminRole.permissions = [...adminRole.permissions, readEmployee];
    await db.getRepository(Role).save(adminRole);
    await assign(first);
    const admin = await db
      .getRepository(User)
      .findOneByOrFail({ id: first.user_id });
    const password = randomUUID();
    await db
      .getRepository(User)
      .update(admin.id, { password: await hash(password, 4) });
    const http = request(app.getHttpServer() as App);
    const login = await http
      .post('/api/auth/login')
      .send({ email: admin.email, password })
      .expect(201);
    const session = { Authorization: `Bearer ${login.body.access_token}` };
    const endpoint = `/api/employees/${employee.id}/account-access`;
    const summary = await http.get(endpoint).set(session).expect(200);
    expect(summary.body.account.can_view_history).toBe(false);
    await http.get(`${endpoint}/history`).set(session).expect(403);

    adminRole.permissions = [...adminRole.permissions, readHistory];
    await db.getRepository(Role).save(adminRole);
    const response = await http
      .get(`${endpoint}/history?page=1&limit=1`)
      .set(session)
      .expect(200);
    expect(response.body).toMatchObject({
      data: [
        {
          event_type: SecurityEventType.MEMBERSHIP_ROLE_CHANGED,
          target_company_user_id: second.id,
        },
      ],
      meta: { totalItems: 3, hasNextPage: true },
    });
  });

  it('enforces an audited block on the next request and during background authorization', async () => {
    const keys = [
      'employees:read',
      'scheduled_reports:run',
      'scheduled_reports:download',
      'hr_notifications:receive',
    ];
    await db
      .getRepository(Permission)
      .createQueryBuilder()
      .insert()
      .values(
        keys.map((name) => ({
          name,
          display_name: name,
          scope: PermissionScope.COMPANY,
        })),
      )
      .orIgnore()
      .execute();
    const all = await db.getRepository(Permission).findBy({ name: In(keys) });
    expect(all).toHaveLength(keys.length);
    const denied = all.find(({ name }) => name === keys[0])!;
    const notify = all.find(({ name }) => name === 'hr_notifications:receive')!;
    adminRole.permissions = [...adminRole.permissions, ...all];
    await db.getRepository(Role).save(adminRole);
    const fallback = await db.getRepository(Role).save({
      name: 'EMPLOYEE_VIEW',
      display_name: 'Employee View',
      company_id: company.id,
      default_scope_type: 'company',
      permissions: [denied],
    });
    await db
      .getRepository(CompanyUserRole)
      .save({ company_user_id: second.id, role_id: fallback.id });
    await db.getRepository(CompanyUserPermission).save({
      company_user_id: second.id,
      permission_id: denied.id,
      scope_type: 'self',
    });
    await assign(first);
    const account = await db
      .getRepository(User)
      .findOneByOrFail({ id: second.user_id });
    const password = randomUUID();
    await db
      .getRepository(User)
      .update(account.id, { password: await hash(password, 4) });
    const http = request(app.getHttpServer() as App);
    const login = await http
      .post('/api/auth/login')
      .send({ email: account.email, password })
      .expect(201);
    const session = { Authorization: `Bearer ${login.body.access_token}` };
    const profile = `/api/employees/${employee.id}`;
    await http.get(profile).set(session).expect(200);
    const reports = app.get(ReportAccessService);
    await expect(
      reports.requireMember(company.id, second.id, 'EMPLOYEE_DIRECTORY'),
    ).resolves.toBeTruthy();
    expect(await findHrAlertRecipients(db.manager, company.id)).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: second.id })]),
    );

    actor.grants![0].permissions.push(...keys);
    actor.permissions.push('hr_notifications:receive');
    const access = app.get(EmployeeAccountAccessService);
    const setBlock = async (permission: Permission, blocked: boolean) => {
      const { revision } = (await access.summary(actor, employee.id))!;
      return access.editBlock(actor, employee.id, permission.id, {
        membership_id: second.id,
        revision,
        blocked,
        reason: 'Limit employee access',
      });
    };
    await setBlock(denied, true);
    await setBlock(notify, true);
    await http.get(profile).set(session).expect(403);
    await expect(
      reports.requireMember(company.id, second.id, 'EMPLOYEE_DIRECTORY'),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      reports.requireMember(
        company.id,
        second.id,
        'EMPLOYEE_DIRECTORY',
        'download',
      ),
    ).rejects.toMatchObject({ status: 403 });
    expect(await findHrAlertRecipients(db.manager, company.id)).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: second.id })]),
    );

    const other = await db.getRepository(Company).save({
      name: 'Other test employer',
      slug: randomUUID(),
      status: 'active',
    });
    try {
      const membership = await db.getRepository(CompanyUser).save({
        company_id: other.id,
        user_id: second.user_id,
        status: 'active',
      });
      await db.getRepository(CompanyUserPermission).save({
        company_user_id: membership.id,
        permission_id: denied.id,
        scope_type: 'self',
      });
      expect(
        (await companies.getMembershipContext(second.user_id, other.id))
          .permissions,
      ).toContain(denied.name);
    } finally {
      await db.getRepository(Company).delete(other.id);
    }

    await db
      .getRepository(CompanyUserPermissionDeny)
      .update(
        { company_user_id: second.id, permission_id: denied.id },
        { expires_at: new Date(Date.now() - 1000) },
      );
    await http.get(profile).set(session).expect(200);
    await setBlock(denied, true);
    await http.get(profile).set(session).expect(403);
    await setBlock(denied, false);
    await http.get(profile).set(session).expect(200);
    const history = await db.query(
      `SELECT event_type, reason FROM security_events WHERE target_company_user_id = $1 AND permission_id = $2 AND event_type IN ($3, $4) ORDER BY id`,
      [
        second.id,
        denied.id,
        SecurityEventType.MEMBERSHIP_PERMISSION_BLOCKED,
        SecurityEventType.MEMBERSHIP_PERMISSION_UNBLOCKED,
      ],
    );
    expect(history.map(({ event_type }) => event_type)).toEqual([
      SecurityEventType.MEMBERSHIP_PERMISSION_BLOCKED,
      SecurityEventType.MEMBERSHIP_PERMISSION_BLOCKED,
      SecurityEventType.MEMBERSHIP_PERMISSION_UNBLOCKED,
    ]);
    expect(
      history.every(({ reason }) => reason === 'Limit employee access'),
    ).toBe(true);
  });

  it('refuses a block that would remove the last administrator and rolls back on audit failure', async () => {
    actor.grants![0].permissions.push('employees:read');
    const access = app.get(EmployeeAccountAccessService);
    const { revision } = (await access.summary(actor, employee.id))!;
    const permission = await db
      .getRepository(Permission)
      .findOneByOrFail({ name: 'company_users:update' });
    const change = {
      membership_id: second.id,
      revision,
      blocked: true,
      reason: 'Temporary access hold',
    };
    await expect(
      access.editBlock(actor, employee.id, permission.id, change),
    ).rejects.toThrow(/last.*administrator/i);
    await assign(first);
    jest
      .spyOn(app.get(SecurityEventsService), 'log')
      .mockRejectedValueOnce(new Error('write failed'));
    await expect(
      access.editBlock(actor, employee.id, permission.id, change),
    ).rejects.toThrow('write failed');
    expect(
      await db
        .getRepository(CompanyUserPermissionDeny)
        .existsBy({ company_user_id: second.id }),
    ).toBe(false);
  });

  it('refuses migration rollback while a permission block is active', async () => {
    const runner = db.createQueryRunner();
    await runner.startTransaction();
    try {
      await runner.manager.save(CompanyUserPermissionDeny, {
        company_user_id: second.id,
        permission_id: adminRole.permissions[0].id,
        denied_by: first.user_id,
        reason: 'Synthetic rollback test',
      });
      await expect(
        new CompanyMembershipPermissionDenies1799000320000().down(runner),
      ).rejects.toThrow(/blocks are active/);
      expect(
        await runner.manager.existsBy(CompanyUserPermissionDeny, {
          company_user_id: second.id,
        }),
      ).toBe(true);
    } finally {
      await runner.rollbackTransaction();
      await runner.release();
    }
  });

  it("blocks role revocation outside the editor's grants and preserves the last administrator", async () => {
    const updatePermission = await db
      .getRepository(Permission)
      .findOneByOrFail({ name: 'company_users:update' });
    await db.getRepository(CompanyUserPermission).save({
      company_user_id: first.id,
      permission_id: updatePermission.id,
      scope_type: 'company',
    });

    await expect(
      companies.revokeRole(company.id, second.user_id, adminRole.id, actor),
    ).rejects.toThrow('You may only delegate permissions available to you');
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
