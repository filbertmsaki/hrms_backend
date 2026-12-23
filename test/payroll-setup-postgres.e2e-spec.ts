import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource, In } from 'typeorm';
import { hashPassword } from '../src/common/utils/hash.util';
import { Company } from '../src/modules/companies/entities/company.entity';
import { CompanyUserRole } from '../src/modules/companies/entities/company-user-role.entity';
import { CompanyUser } from '../src/modules/companies/entities/company-user.entity';
import { CompanyUserPermission } from '../src/modules/companies/entities/company-user-permission.entity';
import { SalaryComponent } from '../src/modules/hr/payroll/entities/salary-component.entity';
import {
  resolveEarningRules,
  splitRecurringEarnings,
} from '../src/modules/hr/payroll/services/payroll-earning-rules';
import { calculatePayrollProration } from '../src/modules/hr/payroll/services/payroll-proration';
import {
  PayrollProrationMethodEnum,
  StructureLineApplicabilityEnum,
} from '../src/modules/hr/payroll/payroll.enums';
import {
  EmployeeCompensationVersion,
  EmployeeCompensationVersionStatusEnum,
} from '../src/modules/hr/employee-movements/entities/employee-compensation-version.entity';
import { EmployeeMovement } from '../src/modules/hr/employee-movements/entities/employee-movement.entity';
import { EmployeeMovementChange } from '../src/modules/hr/employee-movements/entities/employee-movement-change.entity';
import { EmployeeMovementFieldEnum } from '../src/modules/hr/employee-movements/enums/employee-movement-field.enum';
import { EmployeeMovementStatusEnum } from '../src/modules/hr/employee-movements/enums/employee-movement-status.enum';
import { EmployeeMovementTypeEnum } from '../src/modules/hr/employee-movements/enums/employee-movement-type.enum';
import { Employee } from '../src/modules/hr/employees/entities/employee.entity';
import { provisionPayroll } from '../src/modules/companies/templates/payroll';
import { Permission } from '../src/modules/permissions/entities/permission.entity';
import { COMPANY_ROLE_SEEDS } from '../src/modules/roles/company-role-catalog';
import { Role } from '../src/modules/roles/entities/role.entity';
import { provisionRoleCatalog } from '../src/modules/roles/provision-role-catalog';
import { User } from '../src/modules/users/entities/user.entity';
import { createE2eApp } from './helpers/create-e2e-app';
import {
  gradeOn,
  loadGradeCatalog,
} from '../src/modules/hr/payroll/services/payroll-grade-timeline';
import { Position } from '../src/modules/hr/positions/entities/position.entity';
import { EmployeeGrade } from '../src/modules/hr/grades/entities/employee-grade.entity';
import {
  loadPayrollPolicyTimeline,
  payrollPolicyOn,
} from '../src/modules/hr/payroll/services/payroll-policy-timeline';
import { loadPayrollOvertimeSources } from '../src/modules/hr/payroll/services/payroll-overtime-sources';

type Scheme = {
  id: number;
  code: string;
  isActive: boolean;
  version: number;
  versions: Array<{ id: number; status: string; version: number }>;
  current_version_id: number | null;
};
type Structure = { id: number; code: string; status: string; version: number };

/**
 * Payroll → Setup against real Postgres: the seeded company configuration,
 * approval of statutory versions and salary structures,
 * optimistic locking, and the setup status that gates employee enrollment.
 */
describe('Payroll setup (e2e, real Postgres)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let companyId: number;
  const userIds: number[] = [];
  const membershipIds = new Map<string, number>();
  const password = 'PayrollSetup!2026';
  let maker: string;
  let checker: string;
  let hrAdmin: string;
  let soloHr: string;
  let otherPreparer: string;

  beforeAll(async () => {
    app = await createE2eApp();
    dataSource = app.get(DataSource);
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;
    const company = await dataSource.getRepository(Company).save({
      name: `E2E Payroll Setup ${suffix}`,
      slug: `e2e-payroll-setup-${suffix}`,
      status: 'active',
    });
    companyId = company.id;
    await provisionPayroll(dataSource.manager, company, {
      mode: 'active',
      overrides: { payroll: { employerSector: 'PRIVATE' } },
      log: () => undefined,
    });

    const roles = dataSource.getRepository(Role);
    await provisionRoleCatalog(
      roles,
      dataSource.getRepository(Permission),
      COMPANY_ROLE_SEEDS.filter((role) => role.name === 'HR_ADMIN'),
      companyId,
    );
    const hrAdminRole = await roles.findOneByOrFail({
      name: 'HR_ADMIN',
      company_id: companyId,
    });
    const login = async (
      label: string,
      permissionNames: string[],
      roleId?: number,
    ) => {
      const email = `payroll.setup.${label}.${suffix}@example.com`;
      const user = await dataSource.getRepository(User).save({
        user_no: `E2E-PS-${label}-${suffix}`.slice(0, 20),
        first_name: 'Payroll',
        last_name: label,
        phone: `+2557${label.length}${suffix}`.slice(0, 20),
        email,
        password: await hashPassword(password),
        status: 'active',
        user_type: 'COMPANY_USER',
        is_email_verified: true,
        auth_token_version: 1,
      });
      userIds.push(user.id);
      const membership = await dataSource.getRepository(CompanyUser).save({
        company_id: companyId,
        user_id: user.id,
        status: 'active',
        is_default: true,
      });
      membershipIds.set(label, membership.id);
      if (roleId) {
        await dataSource.getRepository(CompanyUserRole).save({
          company_user_id: membership.id,
          role_id: roleId,
        });
      }
      const permissions = await dataSource
        .getRepository(Permission)
        .findBy({ name: In(permissionNames) });
      expect(permissions).toHaveLength(permissionNames.length);
      await dataSource.getRepository(CompanyUserPermission).save(
        permissions.map((permission) => ({
          company_user_id: membership.id,
          permission_id: permission.id,
        })),
      );
      const response = await request(app.getHttpServer() as App)
        .post('/api/auth/login')
        .send({ email, password })
        .expect(201);
      return 'Bearer ' + (response.body.access_token as string);
    };
    maker = await login('maker', [
      'payroll:config',
      'payroll:config-read',
      'data_scope:company',
    ]);
    checker = await login('checker', [
      'payroll:config-read',
      'payroll:statutory-approve',
      'payroll:structure-approve',
    ]);
    hrAdmin = await login('hr', [], hrAdminRole.id);
    soloHr = await login('solohr', [
      'payroll:config',
      'payroll:config-read',
      'payroll:statutory-approve',
      'payroll:structure-approve',
    ]);
    otherPreparer = await login('otherprep', [
      'payroll:config',
      'payroll:config-read',
    ]);
  });

  afterAll(async () => {
    if (dataSource?.isInitialized && companyId) {
      for (const table of [
        'payroll_approval_levels',
        'payroll_approval_workflows',
        'payroll_accounting_mappings',
        'payroll_gl_accounts',
        'payroll_policies',
        'salary_structure_lines',
        'salary_structures',
        'salary_grades',
        'salary_components',
        'statutory_tax_bands',
        'statutory_scheme_versions',
        'statutory_schemes',
        'payroll_periods',
        'payroll_calendars',
        'payroll_settings',
        'payroll_audit_logs',
      ])
        await dataSource.query(`DELETE FROM "${table}" WHERE company_id = $1`, [
          companyId,
        ]);
      await dataSource.query(
        'DELETE FROM company_user_permissions WHERE company_user_id IN (SELECT id FROM company_users WHERE company_id = $1)',
        [companyId],
      );
      await dataSource.query(
        'DELETE FROM company_users WHERE company_id = $1',
        [companyId],
      );
      if (userIds.length)
        await dataSource.query('DELETE FROM users WHERE id = ANY($1)', [
          userIds,
        ]);
      await dataSource.query('DELETE FROM companies WHERE id = $1', [
        companyId,
      ]);
    }
    await app?.close();
  });

  const api = (path: string) => '/api/payroll/setup' + path;
  const http = () => request(app.getHttpServer() as App);
  const step = (
    body: { steps: Array<{ key: string; complete: boolean }> },
    key: string,
  ) => body.steps.find((item) => item.key === key);

  const previousWeekday = (year: number, month: number, day: number) => {
    const date = new Date(Date.UTC(year, month - 1, day));
    while ([0, 6].includes(date.getUTCDay())) {
      date.setUTCDate(date.getUTCDate() - 1);
    }
    return date.toISOString().slice(0, 10);
  };

  it('carries two frozen overtime types across calendars once even when Attendance missed the handoff', async () => {
    const runner = dataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    try {
      await runner.query(`
        CREATE TEMP TABLE payroll_periods (id int,company_id int,calendar_id int,status text,start_date date,end_date date);
        CREATE TEMP TABLE payroll_runs (company_id int,period_id int,status text,results jsonb);
        CREATE TEMP TABLE employee_payroll_enrollments (id int,company_id int,calendar_id int,employee_id int,status text,effective_from date,effective_to date);
        CREATE TEMP TABLE attendance_periods (id int,company_id int,status text,snapshot_version int,locked_at timestamptz);
        CREATE TEMP TABLE attendance_period_snapshots (period_id int,employee_id int,attendance_date date,version int,result jsonb);
        CREATE TEMP TABLE attendance_payroll_inputs (attendance_period_id int,employee_id int,attendance_date date,payroll_period_id int,reference_data jsonb);
        CREATE TEMP TABLE payroll_overtime_requests (id int,company_id int,employee_id int,work_date date,status text,requested_minutes int,pay_kind text,historical_period_id int);
        INSERT INTO payroll_periods VALUES (10,1,4,'CLOSED','2099-01-16','2099-02-15'),(11,1,5,'OPEN','2099-02-01','2099-02-28');
        INSERT INTO employee_payroll_enrollments VALUES (1,1,4,7,'ENDED','2099-01-01','2099-01-31');
        INSERT INTO attendance_periods VALUES (3,1,'LOCKED',1,now());
        INSERT INTO attendance_period_snapshots VALUES (3,7,'2099-01-20',1,
          '{"approved_overtime_minutes":90,"payroll_metrics":{"night_work_minutes":20},"overtime_requests":[
            {"id":70,"kind":"ORDINARY","minutes":60,"nightMinutes":0},{"id":71,"kind":"CALL_OUT","minutes":30,"nightMinutes":20}]}');
        INSERT INTO payroll_overtime_requests VALUES
           (70,1,7,'2099-01-20','APPROVED',60,'ORDINARY',NULL),(71,1,7,'2099-01-20','APPROVED',30,'CALL_OUT',NULL),
           (72,1,7,'2099-01-05','APPROVED',25,'ORDINARY',NULL),(73,1,7,'2099-01-24','APPROVED',45,'ORDINARY',10);
         INSERT INTO payroll_runs VALUES
           (1,10,'LOCKED','[{"employeeId":7,"proration":{"payableFrom":"2099-01-06","payableTo":"2099-01-31"}}]');
      `);
      const first = await loadPayrollOvertimeSources(
        runner.manager,
        1,
        7,
        11,
        '2099-01-25',
        '2099-02-28',
      );
      expect(first).toEqual([
        expect.objectContaining({
          id: 70,
          payKind: 'ORDINARY',
          requestedMinutes: 60,
          sourcePeriodId: 10,
          awaitingHandoff: false,
        }),
        expect.objectContaining({
          id: 71,
          payKind: 'CALL_OUT',
          requestedMinutes: 30,
          sourcePeriodId: 10,
          metrics: expect.objectContaining({
            approved_night_overtime_minutes: 20,
          }),
        }),
      ]);
      const recalculated = await loadPayrollOvertimeSources(
        runner.manager,
        1,
        7,
        10,
        '2099-01-01',
        '2099-01-31',
      );
      expect(recalculated.map(({ id }) => id)).toEqual([70, 71]);
      await runner.query(
        `INSERT INTO payroll_runs VALUES (1,11,'LOCKED','[{"employeeId":7,"overtimeSources":[{"requestId":70}]}]')`,
      );
      const second = await loadPayrollOvertimeSources(
        runner.manager,
        1,
        7,
        12,
        '2099-03-01',
        '2099-03-31',
      );
      expect(second.map(({ id }) => id)).toEqual([71]);
    } finally {
      await runner.rollbackTransaction();
      await runner.release();
    }
  });

  it('seeds the Tanzania Mainland configuration with statutory items awaiting approval', async () => {
    const settings = await http()
      .get(api('/settings'))
      .set('Authorization', maker)
      .expect(200);
    expect(settings.body.configured).toBe(true);
    expect(settings.body.settings).toMatchObject({
      countryCode: 'TZ',
      jurisdictionCode: 'TZ_MAINLAND',
      currency: 'TZS',
      paymentDay: 25,
      cutoffDay: 20,
      prorationMethod: 'CALENDAR_DAYS',
      status: 'ACTIVE',
    });

    const calendars = await http()
      .get(api('/calendars'))
      .set('Authorization', maker)
      .expect(200);
    const calendar = (
      calendars.body as Array<{ id: number; startDate: string }>
    )[0];
    expect(calendar).toMatchObject({
      code: 'MONTHLY',
      status: 'ACTIVE',
      nonWorkingDayRule: 'PREVIOUS_WORKING_DAY',
    });
    const year = Number(calendar.startDate.slice(0, 4));
    expect(year).toBe(new Date().getFullYear());
    const periods = await http()
      .get(api(`/calendars/${calendar.id}/periods`))
      .set('Authorization', maker)
      .expect(200);
    expect(periods.body).toHaveLength(12);
    expect(periods.body[1]).toMatchObject({
      sequence: 2,
      cutoffDate: previousWeekday(year, 2, 20),
      paymentDate: previousWeekday(year, 2, 25),
      status: 'SCHEDULED',
    });

    const status = await http()
      .get(api('/status'))
      .set('Authorization', maker)
      .expect(200);
    expect(status.body.complete).toBe(false);
    expect(step(status.body, 'general')?.complete).toBe(true);
    expect(step(status.body, 'statutory')?.complete).toBe(false);
    expect(step(status.body, 'structures')?.complete).toBe(false);

    // The checker can read but not change configuration.
    await http()
      .put(api('/settings'))
      .set('Authorization', checker)
      .send({})
      .expect(403);
  });

  it('keeps a proposed earning rule out of payroll until independent approval and its effective date', async () => {
    const component = await dataSource
      .getRepository(SalaryComponent)
      .findOneByOrFail({ companyId, code: 'HOUSE' });
    const proposed = await http()
      .put(api(`/components/${component.id}`))
      .set('Authorization', maker)
      .send({
        expected_version: component.version,
        effective_from: '2099-01-01',
        code: 'HOUSE',
        name: 'Housing allowance',
        category: 'EARNING',
        calculation_method: 'PERCENTAGE',
        calculation_base: 'BASIC',
        default_percentage: '25',
        frequency: 'MONTHLY',
        include_in_gross: true,
        include_in_paye: true,
        include_in_pension: true,
        include_in_sdl: true,
        include_in_wcf: true,
        prorate: true,
        show_on_payslip: false,
        allow_employee_override: true,
      })
      .expect(200);
    const pending = proposed.body.pendingRule as { id: number };
    expect(proposed.body).toMatchObject({
      showOnPayslip: true,
      pendingRule: { status: 'PENDING' },
    });
    const approve = api(
      `/components/${component.id}/rules/${pending.id}/approve`,
    );
    await http().post(approve).set('Authorization', maker).expect(403);
    await http().post(approve).set('Authorization', otherPreparer).expect(201);
    await http()
      .get(api(`/components/${component.id}/rules`))
      .set('Authorization', checker)
      .expect(200);
    const [before] = await resolveEarningRules(
      dataSource.manager,
      [component],
      '2098-12-31',
    );
    const [after] = await resolveEarningRules(
      dataSource.manager,
      [component],
      '2099-01-01',
    );
    expect(before.showOnPayslip).toBe(true);
    expect(after).toMatchObject({
      earningRuleId: pending.id,
      defaultPercentage: '25',
      showOnPayslip: false,
    });
  });

  it('lets HR Admin approve its own earning rule and starts recurring pay mid-period', async () => {
    const created = await http()
      .post(api('/components'))
      .set('Authorization', hrAdmin)
      .send({
        effective_from: '2099-02-15',
        code: 'SHIFT_SUPPORT',
        name: 'Shift support',
        category: 'EARNING',
        calculation_method: 'FIXED_AMOUNT',
        default_amount: '28000',
        frequency: 'MONTHLY',
        include_in_gross: true,
        include_in_paye: true,
        include_in_pension: true,
        include_in_sdl: true,
        include_in_wcf: true,
        allow_employee_override: true,
        prorate: true,
        show_on_payslip: true,
      })
      .expect(201);
    expect(created.body).toMatchObject({
      status: 'INACTIVE',
      pendingRule: { status: 'PENDING' },
    });
    const route = api(
      `/components/${created.body.id}/rules/${created.body.pendingRule.id}/approve`,
    );
    const reviewed = await http()
      .post(route)
      .set('Authorization', hrAdmin)
      .expect(201);
    expect(reviewed.body).toMatchObject({
      status: 'APPROVED',
      reviewedBy: membershipIds.get('hr'),
    });
    const component = await dataSource
      .getRepository(SalaryComponent)
      .findOneByOrFail({ id: created.body.id });
    const [before] = await resolveEarningRules(
      dataSource.manager,
      [component],
      '2099-02-01',
    );
    const [after] = await resolveEarningRules(
      dataSource.manager,
      [component],
      '2099-02-15',
    );
    expect(before.status).toBe('INACTIVE');
    expect(after.status).toBe('ACTIVE');
    const period = calculatePayrollProration(
      { startDate: '2099-02-01', endDate: '2099-02-28' },
      { from: '2099-02-01', to: '2099-02-28' },
      null,
      [
        {
          effectiveFrom: '2099-02-01',
          effectiveTo: null,
          baseSalary: '1000000',
        } as EmployeeCompensationVersion,
      ],
      PayrollProrationMethodEnum.CALENDAR_DAYS,
    );
    const lines = await splitRecurringEarnings(
      dataSource.manager,
      [
        {
          component: before,
          calculationMethod: component.calculationMethod,
          amount: null,
          percentage: null,
          calculationBase: null,
          displayOrder: 1,
          applicability: StructureLineApplicabilityEnum.ALWAYS,
        },
      ],
      period,
    );
    expect(lines).toEqual([
      expect.objectContaining({
        component: expect.objectContaining({
          earningRuleId: created.body.pendingRule.id,
        }),
        payableDates: {
          from: '2099-02-15',
          to: '2099-02-28',
          days: 14,
          totalDays: 28,
        },
      }),
    ]);
  });

  it('requires verification and lets HR Admin approve statutory rules, including its own', async () => {
    const { body: settings } = await http()
      .get(api('/settings'))
      .set('Authorization', hrAdmin)
      .expect(200);
    expect(settings.settings.allowSelfApproval).toBe(false);

    const list = async () =>
      (
        await http()
          .get(api('/statutory/schemes'))
          .set('Authorization', maker)
          .expect(200)
      ).body as Scheme[];
    const schemes = await list();
    expect(schemes.map((scheme) => scheme.code).sort()).toEqual(
      [
        'HESLB',
        'NHIF',
        'NSSF',
        'PAYE',
        'PAYE_NONRES',
        'PAYE_SECONDARY',
        'PSSSF',
        'SDL',
        'WCF',
      ].sort(),
    );
    const paye = schemes.find((scheme) => scheme.code === 'PAYE')!;
    const draft = paye.versions[0];
    expect(draft.status).toBe('DRAFT');

    // A scheme cannot be switched on before a version is approved.
    await http()
      .patch(api(`/statutory/schemes/${paye.id}`))
      .set('Authorization', maker)
      .send({ is_active: true })
      .expect(400);

    await http()
      .post(api(`/statutory/versions/${draft.id}/submit`))
      .set('Authorization', maker)
      .expect(201);
    // The maker cannot approve (no permission); the checker must verify rates.
    await http()
      .post(api(`/statutory/versions/${draft.id}/approve`))
      .set('Authorization', maker)
      .send({ rates_verified: true })
      .expect(403);
    await http()
      .post(api(`/statutory/versions/${draft.id}/approve`))
      .set('Authorization', hrAdmin)
      .send({ rates_verified: false })
      .expect(400);
    await http()
      .post(api(`/statutory/versions/${draft.id}/approve`))
      .set('Authorization', hrAdmin)
      .send({ rates_verified: true, note: 'Checked against TRA rates' })
      .expect(201);

    for (const scheme of schemes) {
      if (scheme.code !== 'PAYE') {
        const id = scheme.versions[0].id;
        const approver = scheme.code === 'PSSSF' ? hrAdmin : checker;
        const preparer = scheme.code === 'PSSSF' ? hrAdmin : maker;
        await http()
          .post(api(`/statutory/versions/${id}/submit`))
          .set('Authorization', scheme.code === 'NSSF' ? soloHr : preparer)
          .expect(201);
        if (scheme.code === 'NSSF') {
          await http()
            .post(api(`/statutory/versions/${id}/approve`))
            .set('Authorization', soloHr)
            .send({ rates_verified: true })
            .expect(403);
        }
        await http()
          .post(api(`/statutory/versions/${id}/approve`))
          .set('Authorization', approver)
          .send({ rates_verified: true })
          .expect(201);
      }
      const current = (await list()).find((item) => item.id === scheme.id)!;
      await http()
        .patch(api(`/statutory/schemes/${scheme.id}`))
        .set('Authorization', maker)
        .send({ is_active: true, expected_version: current.version })
        .expect(200);
    }

    // A stale optimistic-lock version is refused.
    await http()
      .patch(api(`/statutory/schemes/${paye.id}`))
      .set('Authorization', maker)
      .send({ name: 'Pay As You Earn', expected_version: 0 })
      .expect(409);

    // 2.3M gross with NSSF: 230,000 pension first, PAYE on 2,070,000.
    const preview = await http()
      .post(api('/statutory/preview'))
      .set('Authorization', maker)
      .send({ gross: '2300000', basic: '2300000', memberships: ['NSSF'] })
      .expect(201);
    expect(preview.body.taxable_income).toBe('2070000.00');
    const lines = preview.body.lines as Array<{
      scheme_code: string;
      employee_amount: string;
    }>;
    expect(
      lines.find((line) => line.scheme_code === 'PAYE')?.employee_amount,
    ).toBe('449000.00');
    expect(
      lines.find((line) => line.scheme_code === 'NSSF')?.employee_amount,
    ).toBe('230000.00');
  });

  it('reviews dated pay scales and both kinds of grade mapping', async () => {
    const body = {
      code: 'STEP_E2E',
      name: 'Step scale',
      currency: 'TZS',
      minimum_amount: '1000000',
      midpoint_amount: '1500000',
      maximum_amount: '2500000',
      steps: ['1000000', '1200000'],
      progression_months: 12,
    };
    await http()
      .post(api('/grades'))
      .set('Authorization', maker)
      .send({ ...body, steps: ['1200000', '1000000'] })
      .expect(400);
    const grade = (
      await http()
        .post(api('/grades'))
        .set('Authorization', maker)
        .send(body)
        .expect(201)
    ).body;
    const future = '2099-02-01';
    const changes = {
      ...body,
      steps: ['1100000', '1300000'],
      effective_from: future,
    };
    const impact = await http()
      .post(api(`/grades/${grade.id}/impact`))
      .set('Authorization', maker)
      .send(changes)
      .expect(201);
    expect(impact.body).toMatchObject({ affectedCount: 0, structures: [] });
    const version = (
      await http()
        .put(api(`/grades/${grade.id}`))
        .set('Authorization', soloHr)
        .send(changes)
        .expect(200)
    ).body;
    await http()
      .post(api(`/grades/versions/${version.id}/review`))
      .set('Authorization', soloHr)
      .send({ approve: true })
      .expect(403);
    await http()
      .post(api(`/grades/versions/${version.id}/review`))
      .set('Authorization', checker)
      .send({ approve: true })
      .expect(201);
    const catalog = await loadGradeCatalog(dataSource.manager, companyId);
    expect(gradeOn(catalog, grade.id, '2099-01-31')?.steps).toEqual([
      '1000000.00',
      '1200000.00',
    ]);
    expect(gradeOn(catalog, grade.id, future)?.steps).toEqual([
      '1100000.00',
      '1300000.00',
    ]);
    const position = await dataSource
      .getRepository(Position)
      .save({ company_id: companyId, name: 'Step position' });
    const employmentGrade = await dataSource.getRepository(EmployeeGrade).save({
      company_id: companyId,
      name: 'Employment scale',
      code: 'STEP_HR',
    });
    for (const [target, id, extra] of [
      [
        'positions',
        position.id,
        { expected_updated_at: position.updated_at.toISOString() },
      ],
      ['employment-grades', employmentGrade.id, {}],
    ] as const) {
      const mapped = (
        await http()
          .put(api(`/grades/${target}/${id}`))
          .set('Authorization', hrAdmin)
          .send({ salary_grade_id: grade.id, effective_from: future, ...extra })
          .expect(200)
      ).body;
      expect(mapped).toMatchObject({ state: 'PENDING', gradeId: grade.id });
      await http()
        .post(api(`/grades/mappings/${mapped.id}/review`))
        .set('Authorization', maker)
        .send({ approve: true })
        .expect(403);
      await http()
        .post(api(`/grades/mappings/${mapped.id}/review`))
        .set('Authorization', hrAdmin)
        .send({ approve: true })
        .expect(201);
    }
    await http()
      .post(api(`/grades/${grade.id}/deactivate`))
      .set('Authorization', maker)
      .expect(409);

    const employeeRepo = dataSource.getRepository(Employee);
    const compensationRepo = dataSource.getRepository(
      EmployeeCompensationVersion,
    );
    const movementRepo = dataSource.getRepository(EmployeeMovement);
    const [assigned, futurePosition, futureGrade, unapproved] =
      await employeeRepo.save(
        ['ASSIGNED', 'POSITION', 'GRADE', 'DRAFT'].map((label) => ({
          company_id: companyId,
          employee_no: `GRADE-${label}`,
          first_name: 'Grade',
          last_name: label,
          primary_position_id: label === 'ASSIGNED' ? position.id : null,
          gender: 'male',
          hire_date: future,
        })),
      );
    try {
      const salaries = await compensationRepo.save(
        [assigned, futurePosition, futureGrade, unapproved].map((employee) => ({
          companyId,
          employeeId: employee.id,
          baseSalary: '1100000.00',
          currency: 'TZS',
          effectiveFrom: future,
          status: EmployeeCompensationVersionStatusEnum.ACTIVE,
          ...(employee.id === assigned.id && {
            salaryStepNumber: 1,
            salaryStepGradeId: grade.id,
            salaryStepSince: future,
          }),
        })),
      );
      const positionDate = '2099-03-10';
      const gradeDate = '2099-03-20';
      for (const scenario of [
        {
          employee: futurePosition,
          date: positionDate,
          field: EmployeeMovementFieldEnum.POSITION,
          targetId: position.id,
        },
        {
          employee: futureGrade,
          date: gradeDate,
          field: EmployeeMovementFieldEnum.GRADE,
          targetId: employmentGrade.id,
        },
        {
          employee: unapproved,
          date: gradeDate,
          field: EmployeeMovementFieldEnum.POSITION,
          targetId: position.id,
        },
      ]) {
        const movement = await movementRepo.save({
          companyId,
          employeeId: scenario.employee.id,
          movementNo: `GRADE-${scenario.employee.id}`,
          effectiveDate: scenario.date,
          status:
            scenario.employee.id === unapproved.id
              ? EmployeeMovementStatusEnum.DRAFT
              : EmployeeMovementStatusEnum.SCHEDULED,
          title: 'Grade impact fixture',
          reason: 'Dated employee assignment',
          movementType: EmployeeMovementTypeEnum.COMPOSITE,
          currentSnapshot: {},
          proposedSnapshot: {},
          snapshotHash: 'grade-impact-fixture',
        });
        await dataSource.getRepository(EmployeeMovementChange).save({
          movementId: movement.id,
          field: scenario.field,
          newReferenceId: scenario.targetId,
        });
      }
      const revisionDate = '2099-03-01';
      const nextScale = {
        ...changes,
        steps: ['1150000', '1350000'],
        effective_from: revisionDate,
      };
      const preview = await http()
        .post(api(`/grades/${grade.id}/impact`))
        .set('Authorization', maker)
        .send(nextScale)
        .expect(201);
      expect(preview.body).toMatchObject({
        affectedCount: 3,
        requiresReview: true,
      });
      expect(preview.body.employees).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            employeeId: assigned.id,
            date: revisionDate,
            problem: expect.stringContaining(
              'differs from the revised step rate',
            ),
          }),
          expect.objectContaining({
            employeeId: futurePosition.id,
            date: positionDate,
            problem: null,
          }),
          expect.objectContaining({
            employeeId: futureGrade.id,
            date: gradeDate,
            problem: null,
          }),
        ]),
      );
      const proposal = await http()
        .put(api(`/grades/${grade.id}`))
        .set('Authorization', hrAdmin)
        .send(nextScale)
        .expect(200);
      const review = (acknowledge_impact: boolean) =>
        http()
          .post(api(`/grades/versions/${proposal.body.id}/review`))
          .set('Authorization', hrAdmin)
          .send({ approve: true, acknowledge_impact });
      await review(false).expect(409);
      await review(true).expect(201);
      expect(
        await compensationRepo.findOneByOrFail({ id: salaries[0].id }),
      ).toMatchObject({ baseSalary: '1100000.00', salaryStepNumber: 1 });
    } finally {
      await movementRepo.delete({ companyId });
      await compensationRepo.delete({ companyId });
      await employeeRepo.delete([
        assigned.id,
        futurePosition.id,
        futureGrade.id,
        unapproved.id,
      ]);
    }
  });

  it('lets HR Admin approve its own structure and previews the effective version', async () => {
    const structures = (
      await http()
        .get(api('/salary-structures'))
        .set('Authorization', maker)
        .expect(200)
    ).body as Structure[];
    expect(structures).toHaveLength(7);
    const str003 = structures.find((item) => item.code === 'STR003')!;
    expect(str003.status).toBe('DRAFT');

    const preview = await http()
      .get(api(`/salary-structures/${str003.id}/preview`))
      .query({ basic: '2000000' })
      .set('Authorization', maker)
      .expect(200);
    // Basic 2M + housing 20% + transport, meal, communication, responsibility.
    expect(preview.body.gross_pay).toBe('2800000.00');

    await http()
      .post(api(`/salary-structures/${str003.id}/submit`))
      .set('Authorization', soloHr)
      .expect(201);
    const ownPending = await http()
      .get(api(`/salary-structures/${str003.id}`))
      .set('Authorization', soloHr)
      .expect(200);
    expect(ownPending.body.can_approve).toBe(false);
    const otherPending = await http()
      .get(api(`/salary-structures/${str003.id}`))
      .set('Authorization', otherPreparer)
      .expect(200);
    expect(otherPending.body.can_approve).toBe(false);
    await http()
      .post(api(`/salary-structures/${str003.id}/approve`))
      .set('Authorization', otherPreparer)
      .expect(403);
    await http()
      .post(api(`/salary-structures/${str003.id}/approve`))
      .set('Authorization', soloHr)
      .expect(403);
    await http()
      .post(api(`/salary-structures/${str003.id}/approve`))
      .set('Authorization', checker)
      .expect(201);
    const approved = await http()
      .get(api(`/salary-structures/${str003.id}`))
      .set('Authorization', maker)
      .expect(200);
    expect(approved.body).toMatchObject({ code: 'STR003', status: 'ACTIVE' });

    // A new version copies the lines into a draft that starts later.
    const targetDate = approved.body.effectiveFrom as string;
    const midyear = `${targetDate.slice(0, 4)}-07-01`;
    const next = await http()
      .post(api(`/salary-structures/${str003.id}/versions`))
      .set('Authorization', hrAdmin)
      .send({ effective_from: midyear, change_reason: 'Mid-year review' })
      .expect(201);
    const draft = await http()
      .get(api(`/salary-structures/${next.body.id}`))
      .set('Authorization', maker)
      .expect(200);
    expect(draft.body).toMatchObject({
      code: 'STR003',
      versionNumber: 2,
      status: 'DRAFT',
      minimumBasic: '1500000.00',
    });
    expect(draft.body.lines).toHaveLength(approved.body.lines.length);

    await http()
      .post(api(`/salary-structures/${next.body.id}/submit`))
      .set('Authorization', hrAdmin)
      .expect(201);
    const pendingAsHrAdmin = await http()
      .get(api(`/salary-structures/${next.body.id}`))
      .set('Authorization', hrAdmin)
      .expect(200);
    expect(pendingAsHrAdmin.body.can_approve).toBe(true);
    await http()
      .post(api(`/salary-structures/${next.body.id}/approve`))
      .set('Authorization', hrAdmin)
      .expect(201);
    const dated = await http()
      .get(api(`/salary-structures/${str003.id}/preview`))
      .query({ basic: '2000000', as_of: midyear })
      .set('Authorization', maker)
      .expect(200);
    expect(dated.body).toMatchObject({
      as_of: midyear,
      structure_version_number: 2,
      gross_pay: '2800000.00',
    });
    const impact = await http()
      .get(api(`/salary-structures/${str003.id}/retirement-impact`))
      .set('Authorization', maker)
      .expect(200);
    expect(impact.body.employees_requiring_reassignment).toEqual([]);
    await http()
      .post(api(`/salary-structures/${str003.id}/retire`))
      .set('Authorization', maker)
      .send({ last_active_date: impact.body.last_active_date })
      .expect(201);
    const historical = await http()
      .get(api(`/salary-structures/${str003.id}/preview`))
      .query({ basic: '2000000', as_of: targetDate })
      .set('Authorization', maker)
      .expect(200);
    expect(historical.body).toMatchObject({
      structure_version_number: 1,
      gross_pay: '2800000.00',
    });

    const status = await http()
      .get(api('/status'))
      .query({ target_date: midyear })
      .set('Authorization', maker)
      .expect(200);
    expect(step(status.body, 'statutory')?.complete).toBe(true);
    expect(step(status.body, 'structures')?.complete).toBe(true);

    const audit = await http()
      .get(api('/audit'))
      .set('Authorization', maker)
      .expect(200);
    expect(audit.body.length).toBeGreaterThan(0);
  });

  it('requires setup to cover the selected date and appends periods without regenerating existing months', async () => {
    const calendars = await http()
      .get(api('/calendars'))
      .set('Authorization', maker)
      .expect(200);
    const calendar = calendars.body[0] as {
      id: number;
      endDate: string;
      version: number;
      cutoffDay: number;
      paymentDay: number;
      inheritCompanyDays: boolean;
    };
    expect(calendar.inheritCompanyDays).toBe(true);
    const year = Number(calendar.endDate.slice(0, 4)) + 1;
    const target_date = `${year}-01-01`;
    const periodsPath = api(`/calendars/${calendar.id}/periods`);
    const previous = await http()
      .get(periodsPath)
      .set('Authorization', maker)
      .expect(200);
    const status = () =>
      http()
        .get(api('/status'))
        .query({ target_date })
        .set('Authorization', maker)
        .expect(200);
    const initial = await status();
    expect(initial.body.target_date).toBe(target_date);
    expect(step(initial.body, 'calendars')?.complete).toBe(false);

    const extension = await http()
      .post(api(`/calendars/${calendar.id}/extend`))
      .set('Authorization', maker)
      .send({
        end_date: `${year}-12-31`,
        expected_version: calendar.version,
      })
      .expect(201);
    const extended = await http()
      .get(periodsPath)
      .set('Authorization', maker)
      .expect(200);
    expect(extended.body.slice(0, 12)).toEqual(previous.body);
    expect(extended.body).toHaveLength(24);
    expect(extended.body[12]).toMatchObject({
      sequence: 13,
      startDate: target_date,
      cutoffDate: previousWeekday(year, 1, calendar.cutoffDay),
      paymentDate: previousWeekday(year, 1, calendar.paymentDay),
      status: 'SCHEDULED',
    });
    await http()
      .post(api(`/calendars/${calendar.id}/recalculate-dates`))
      .set('Authorization', maker)
      .send({ expected_version: extension.body.version })
      .expect(201, { updated: 0 });
    await http()
      .get(periodsPath)
      .set('Authorization', maker)
      .expect(200, extended.body);
    expect(step((await status()).body, 'calendars')?.complete).toBe(true);
    await http()
      .post(api(`/calendars/${calendar.id}/extend`))
      .set('Authorization', maker)
      .send({
        end_date: `${year + 1}-12-31`,
        expected_version: calendar.version,
      })
      .expect(409);
  });

  it('keeps manual dates and period IDs during date-only edits, then resets to the new defaults', async () => {
    const create = await http()
      .post(api('/calendars'))
      .set('Authorization', maker)
      .send({
        code: 'MANUAL-DATES',
        name: 'Date override calendar',
        frequency: 'MONTHLY',
        start_date: '2027-01-01',
        end_date: '2027-03-31',
        payment_day: 25,
        cutoff_day: 20,
        non_working_day_rule: 'NO_ADJUSTMENT',
      })
      .expect(201);
    const calendar = create.body as { id: number; version: number };
    const calendarPath = api(`/calendars/${calendar.id}`);
    const periods = () =>
      http()
        .get(`${calendarPath}/periods`)
        .set('Authorization', maker)
        .expect(200);
    const original = (await periods()).body as Array<{
      id: number;
      version: number;
    }>;
    const firstPath = `${calendarPath}/periods/${original[0].id}/dates`;
    const manual = {
      payment_date: '2027-01-26',
      cutoff_date: '2027-01-19',
      expected_version: original[0].version,
    };
    await http()
      .patch(firstPath)
      .set('Authorization', maker)
      .send({ ...manual, reason: '   ' })
      .expect(400);
    await http()
      .patch(firstPath)
      .set('Authorization', maker)
      .send({ ...manual, reason: 'Confirmed with Finance' })
      .expect(200);
    const edited = await http()
      .patch(calendarPath)
      .set('Authorization', maker)
      .send({
        expected_version: calendar.version,
        payment_day: 27,
        cutoff_day: 21,
      })
      .expect(200);
    const changed = (await periods()).body as Array<{
      id: number;
      version: number;
    }>;
    expect(changed.map(({ id }) => id)).toEqual(original.map(({ id }) => id));
    expect(changed[0]).toMatchObject({
      paymentDate: '2027-01-26',
      cutoffDate: '2027-01-19',
      datesOverridden: true,
      overrideReason: 'Confirmed with Finance',
    });
    expect(changed[1]).toMatchObject({
      paymentDate: '2027-02-27',
      cutoffDate: '2027-02-21',
      datesOverridden: false,
    });
    await http()
      .patch(calendarPath)
      .set('Authorization', maker)
      .send({ expected_version: edited.body.version, end_date: '2027-04-30' })
      .expect(400);
    const reset = await http()
      .patch(firstPath)
      .set('Authorization', maker)
      .send({ reset: true, expected_version: changed[0].version })
      .expect(200);
    expect(reset.body).toMatchObject({
      id: original[0].id,
      paymentDate: '2027-01-27',
      cutoffDate: '2027-01-21',
      datesOverridden: false,
      overrideReason: null,
    });
  });

  it('reports enrollment assignment conflicts without blocking unrelated payroll setup', async () => {
    const calendars = await http()
      .get(api('/calendars'))
      .set('Authorization', maker)
      .expect(200);
    const defaultCalendar = (
      calendars.body as Array<{ isDefault: boolean; startDate: string }>
    ).find(({ isDefault }) => isDefault)!;
    const target_date = defaultCalendar.startDate;
    const level = {
      approver_type: 'USER',
      company_user_id: membershipIds.get('checker'),
    };
    const workflow = (levels: Array<typeof level & { name: string }>) =>
      http()
        .put(api('/approval-workflows/EMPLOYEE_ENROLLMENT'))
        .set('Authorization', maker)
        .send({
          name: 'Independent enrollment review',
          is_active: true,
          levels,
        })
        .expect(200);
    const status = () =>
      http()
        .get(api('/status'))
        .query({ target_date })
        .set('Authorization', maker)
        .expect(200);
    const singleApprover = [{ ...level, name: 'Final approval' }];
    await workflow(singleApprover);
    const baseline = (await status()).body;
    await workflow([
      { ...level, name: 'HR review' },
      { ...level, name: 'Finance review' },
    ]);
    const withConflict = (await status()).body;
    expect(step(withConflict, 'accounting')).toMatchObject({
      complete: true,
      warnings: expect.arrayContaining([
        'The enrollment approval chain needs a different person for each level.',
      ]),
    });
    expect(withConflict.complete).toBe(baseline.complete);
    expect(withConflict.completed_steps).toBe(baseline.completed_steps);
    expect(step(withConflict, 'policies')).toMatchObject({ complete: true });
    await workflow(singleApprover);
    const restored = (await status()).body;
    expect(restored.steps).toEqual(baseline.steps);
  });

  it('deletes unused approved statutory versions and schemes while protecting linked schemes', async () => {
    const create = await http()
      .post(api('/statutory/schemes'))
      .set('Authorization', maker)
      .send({ code: 'E2E_DELETE', name: 'Delete test', scheme_type: 'PENSION' })
      .expect(201);
    const schemeId = create.body.id as number;
    const version = await http()
      .post(api(`/statutory/schemes/${schemeId}/versions`))
      .set('Authorization', maker)
      .send({
        effective_from: '2026-07-01',
        calculation_method: 'PERCENTAGE',
        calculation_base: 'BASIC',
        employee_rate: '1',
        contribution_frequency: 'MONTHLY',
        applicability: 'ALL_EMPLOYEES',
        deduct_before_paye: false,
        membership_number_required: false,
        generates_liability: true,
      })
      .expect(201);
    await http()
      .post(api(`/statutory/versions/${version.body.id}/submit`))
      .set('Authorization', maker)
      .expect(201);
    await http()
      .post(api(`/statutory/versions/${version.body.id}/approve`))
      .set('Authorization', checker)
      .send({ rates_verified: true })
      .expect(201);
    await http()
      .delete(api(`/statutory/versions/${version.body.id}`))
      .set('Authorization', maker)
      .expect(200);
    const schemes = (
      await http()
        .get(api('/statutory/schemes'))
        .set('Authorization', maker)
        .expect(200)
    ).body as Scheme[];
    expect(schemes.find((scheme) => scheme.id === schemeId)?.isActive).toBe(
      false,
    );
    const paye = schemes.find((scheme) => scheme.code === 'PAYE')!;
    await http()
      .delete(api(`/statutory/schemes/${paye.id}`))
      .set('Authorization', maker)
      .expect(400);
    await http()
      .delete(api(`/statutory/schemes/${schemeId}`))
      .set('Authorization', maker)
      .expect(200);
  });
  it('applies company schedule settings to inherited periods and preserves a manual date', async () => {
    const headers = { Authorization: maker };
    const created = await http()
      .post(api('/calendars'))
      .set(headers)
      .send({
        code: 'GENERAL-INHERITED',
        name: 'Inherited date rules',
        frequency: 'MONTHLY',
        start_date: '2028-01-01',
        end_date: '2028-02-29',
        payment_day: 30,
        cutoff_day: 28,
        non_working_day_rule: 'NO_ADJUSTMENT',
        inherit_company_days: true,
      })
      .expect(201);
    const periods = api(`/calendars/${created.body.id}/periods`);
    const before = (await http().get(periods).set(headers).expect(200)).body;
    await http()
      .patch(`${periods}/${before[0].id}/dates`)
      .set(headers)
      .send({
        expected_version: before[0].version,
        payment_date: '2028-01-26',
        cutoff_date: '2028-01-19',
        reason: 'Approved January payment schedule',
      })
      .expect(200);
    const current = (
      await http().get(api('/settings')).set(headers).expect(200)
    ).body.settings;
    await http()
      .put(api('/settings'))
      .set(headers)
      .send({
        expected_version: current.version,
        country_code: current.countryCode,
        jurisdiction_code: current.jurisdictionCode,
        currency: current.currency,
        payroll_frequency: 'MONTHLY',
        financial_year_start_month: 7,
        opening_period_start: '2028-02-01',
        run_reference_format: 'PAY-{period}-{run}',
        processing_lead_days: 2,
        payment_day: 27,
        cutoff_day: 21,
        proration_method: current.prorationMethod,
        decimal_precision: 1,
        rounding_mode: 'HALF_EVEN',
        payment_method: current.paymentMethod,
        negative_net_salary_policy: 'REVIEW',
        payroll_approval_required: current.payrollApprovalRequired,
        salary_structure_approval_required:
          current.salaryStructureApprovalRequired,
        automatic_employee_enrollment: current.automaticEmployeeEnrollment,
      })
      .expect(200);
    const after = (await http().get(periods).set(headers).expect(200)).body;
    expect(after[0]).toMatchObject({
      id: before[0].id,
      paymentDate: '2028-01-26',
      beforeOpeningPeriod: true,
    });
    expect(after[1]).toMatchObject({
      id: before[1].id,
      paymentDate: '2028-02-27',
      cutoffDate: '2028-02-21',
      processingDate: '2028-02-25',
      beforeOpeningPeriod: false,
      financialYear: { year: 2027 },
      taxYear: { year: 2028 },
    });
  });

  it('creates editable Zanzibar drafts and accounting links once, only for a Zanzibar company', async () => {
    const preset = (authorization: string) =>
      http()
        .post(api('/statutory/presets/zanzibar'))
        .set('Authorization', authorization);
    await preset(maker).expect(400);
    await dataSource.query(
      "UPDATE payroll_settings SET jurisdiction_code='TZ_ZANZIBAR' WHERE company_id=$1",
      [companyId],
    );
    await preset(checker).expect(403);
    expect((await preset(maker).expect(201)).body.created).toEqual([
      'ZSSF',
      'ZHSF',
      'SDL_ZNZ',
    ]);
    expect((await preset(maker).expect(201)).body.created).toEqual([]);
    const rows = await dataSource.query(
      `SELECT s.code, s.is_active, v.status, v.calculation_base, v.employee_rate,
        v.employer_rate, v.remittance_due_rule, m.credit_account_id
      FROM statutory_schemes s JOIN statutory_scheme_versions v ON v.scheme_id=s.id
      JOIN salary_components c ON c.company_id=s.company_id AND c.code=s.employer_component_code
      JOIN payroll_accounting_mappings m ON m.company_id=s.company_id AND m.component_id=c.id
      WHERE s.company_id=$1 AND s.jurisdiction_code='TZ_ZANZIBAR' ORDER BY s.code`,
      [companyId],
    );
    expect(rows).toEqual([
      expect.objectContaining({
        code: 'SDL_ZNZ',
        is_active: false,
        status: 'DRAFT',
        credit_account_id: expect.any(Number),
      }),
      expect.objectContaining({
        code: 'ZHSF',
        status: 'DRAFT',
        calculation_base: 'CONSOLIDATED_SALARY',
        employee_rate: expect.stringMatching(/^3\.50*$/),
        remittance_due_rule: {
          type: 'NEXT_MONTH_DAY',
          basis: 'PERIOD_END',
          days: 14,
        },
      }),
      expect.objectContaining({
        code: 'ZSSF',
        status: 'DRAFT',
        calculation_base: 'BASIC',
        employer_rate: expect.stringMatching(/^14(?:\.0+)?$/),
        remittance_due_rule: {
          type: 'NEXT_MONTH_DAY',
          basis: 'PAYMENT_DATE',
          days: 15,
        },
      }),
    ]);
  });

  it('keeps each effective payroll policy, including the cutover to an inactive treatment', async () => {
    const policies = await http()
      .get(api('/policies'))
      .set('Authorization', maker)
      .expect(200);
    const original = policies.body.find(
      (entry: { definition: { key: string } }) =>
        entry.definition.key === 'OVERTIME',
    ).policy;
    const revised = await http()
      .put(api('/policies/OVERTIME'))
      .set('Authorization', maker)
      .send({
        treatment: 'NOT_PAID',
        effective_from: '2099-01-01',
        expected_version: original.version,
      })
      .expect(200);
    await http()
      .put(api('/policies/OVERTIME'))
      .set('Authorization', maker)
      .send({
        treatment: 'NOT_PAID',
        effective_from: '2099-06-01',
        expected_version: revised.body.version,
        is_active: false,
      })
      .expect(200);
    const history = await loadPayrollPolicyTimeline(
      dataSource.manager,
      companyId,
      ['OVERTIME'],
      '2099-06-01',
    );
    expect(payrollPolicyOn(history, 'OVERTIME', '2098-12-31')?.treatment).toBe(
      original.treatment,
    );
    expect(payrollPolicyOn(history, 'OVERTIME', '2099-05-31')?.treatment).toBe(
      'NOT_PAID',
    );
    expect(payrollPolicyOn(history, 'OVERTIME', '2099-06-01')).toBeNull();
  });
});
