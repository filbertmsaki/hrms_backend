import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource, In } from 'typeorm';
import { hashPassword } from '../src/common/utils/hash.util';
import { AnalyticsOperationalReportService } from '../src/modules/analytics/services/analytics-core.services';
import { Company } from '../src/modules/companies/entities/company.entity';
import { CompanyUser } from '../src/modules/companies/entities/company-user.entity';
import { CompanyUserRole } from '../src/modules/companies/entities/company-user-role.entity';
import { provisionPayroll } from '../src/modules/companies/templates/payroll';
import { Department } from '../src/modules/hr/departments/entities/department.entity';
import { Employee } from '../src/modules/hr/employees/entities/employee.entity';
import { EmploymentStatusEnum } from '../src/modules/hr/employees/enums/employment-status.enum';
import {
  PayrollCalendar,
  PayrollPeriod,
} from '../src/modules/hr/payroll/entities/payroll-calendar.entities';
import {
  PayrollRun,
  type PayrollRunResult,
} from '../src/modules/hr/payroll/entities/payroll-run.entity';
import {
  PayrollFrequencyEnum,
  PayrollPeriodStatusEnum,
} from '../src/modules/hr/payroll/payroll.enums';
import { Permission } from '../src/modules/permissions/entities/permission.entity';
import { Role } from '../src/modules/roles/entities/role.entity';
import { User } from '../src/modules/users/entities/user.entity';
import { createE2eApp } from './helpers/create-e2e-app';

describe('Payroll reporting workspace (real Postgres)', () => {
  let app: INestApplication;
  let db: DataSource;
  let user: User;
  const companies: number[] = [];
  const runToken = String(Date.now());
  const password = 'ReportingFixture!2026';
  const path = '/api/analytics/payroll-reporting';
  const agent = () => request(app.getHttpServer() as App);

  beforeAll(async () => {
    app = await createE2eApp();
    db = app.get(DataSource);
  });

  afterAll(async () => {
    if (db?.isInitialized && companies.length) {
      for (const table of [
        'payroll_exit_settlement_payments',
        'payroll_exit_settlements',
        'payroll_exit_settlement_policies',
        'payroll_settlement_entries',
        'payroll_runs',
        'offboarding_requests',
        'analytics.analytics_saved_reports',
      ]) {
        await db.query(
          'DELETE FROM ' + table + ' WHERE company_id=ANY($1::int[])',
          [companies],
        );
      }
      await db.getRepository(Company).delete({ id: In(companies) });
      if (user) await db.getRepository(User).delete(user.id);
    }
    await app?.close();
  });

  async function createCompany(index: number, scope: 'company' | 'department') {
    const company = await db.getRepository(Company).save({
      name: 'Reporting fixture ' + index,
      slug: `reporting-${runToken}-${index}`,
      status: 'active',
    });
    companies.push(company.id);
    await provisionPayroll(db.manager, company, {
      mode: 'active',
      log: () => undefined,
    });
    const member = await db.getRepository(CompanyUser).save({
      company_id: company.id,
      user_id: user.id,
      status: 'active',
      is_default: index === 1,
    });
    const grants = [
      'analytics:reports',
      'analytics:exports',
      'payroll:runs-read',
      'payroll:runs-export',
    ];
    const permissions = await db
      .getRepository(Permission)
      .findBy({ name: In(grants) });
    expect(permissions).toHaveLength(grants.length);
    const role = await db.getRepository(Role).save({
      name: 'PAYROLL_REPORT_FIXTURE',
      display_name: 'Payroll report fixture',
      company_id: company.id,
      default_scope_type: scope,
      permissions,
    });
    await db.getRepository(CompanyUserRole).save({
      company_user_id: member.id,
      role_id: role.id,
      scope_type: scope,
    });
    return { company, member };
  }

  it('reconciles two authorized employers and preserves historical allocations, cash and off-cycle pay', async () => {
    user = await db.getRepository(User).save({
      email: `reporting-${runToken}@example.test`,
      password: await hashPassword(password),
      user_no: `rpt${runToken.slice(-10)}`,
      first_name: 'Finance',
      last_name: 'Fixture',
      status: 'active',
      user_type: 'COMPANY_USER',
      is_email_verified: true,
      phone: '+2557' + runToken.slice(-8),
      auth_token_version: 1,
    });
    const first = await createCompany(1, 'company');
    const second = await createCompany(2, 'company');
    const restricted = await createCompany(3, 'department');
    await db.query(
      'UPDATE payroll_settings SET financial_year_start_month=7 WHERE company_id=$1',
      [second.company.id],
    );
    const login = await agent()
      .post('/api/auth/login')
      .send({ email: user.email, password, company_id: first.company.id })
      .expect(201);
    const auth = 'Bearer ' + login.body.access_token;
    const get = (url: string) => agent().get(url).set('Authorization', auth);
    const post = (url: string, body: unknown) =>
      agent()
        .post(url)
        .set('Authorization', auth)
        .send(body as object);
    const month = '2026-11-01';
    const end = '2026-11-30';
    const [oldDepartment, newDepartment] = await db
      .getRepository(Department)
      .save([
        { company_id: first.company.id, code: 'OLD', name: 'Operations' },
        { company_id: first.company.id, code: 'NEW', name: 'Sales' },
      ]);

    const seedRun = async (
      { company, member }: typeof first,
      weekly: boolean,
    ) => {
      const calendar = await db
        .getRepository(PayrollCalendar)
        .findOneByOrFail({ companyId: company.id });
      if (weekly)
        await db
          .getRepository(PayrollCalendar)
          .update(calendar.id, { frequency: PayrollFrequencyEnum.WEEKLY });
      const period = await db.getRepository(PayrollPeriod).save({
        companyId: company.id,
        calendarId: calendar.id,
        sequence: 810,
        code: weekly ? 'REPORT-WEEK' : 'REPORT-MONTH',
        name: weekly ? 'Week fixture' : 'Month fixture',
        startDate: month,
        endDate: weekly ? '2026-11-07' : end,
        cutoffDate: '2026-11-05',
        paymentDate: '2026-11-07',
        status: PayrollPeriodStatusEnum.LOCKED,
      });
      const worker = await db.getRepository(Employee).save({
        company_id: company.id,
        employee_no: 'WORKER-1',
        first_name: 'Payroll',
        last_name: 'Fixture',
        gender: 'female',
        hire_date: month,
        employment_status: EmploymentStatusEnum.ACTIVE,
        ...(weekly ? {} : { primary_department_id: newDepartment.id }),
      });
      const snapshot: PayrollRunResult = {
        employeeId: worker.id,
        enrollmentId: 1,
        compensationVersionId: 1,
        compensationVersionIds: [1],
        currency: weekly ? 'USD' : 'TZS',
        basicSalary: '1000.00',
        grossSalary: '1000.00',
        totalDeductions: '100.00',
        netSalary: '900.00',
        employerContributions: '50.00',
        lines: weekly
          ? []
          : [
              {
                code: 'HOUSE',
                category: 'ARREARS',
                label: 'House allowance with arrears',
                amount: '400.00',
              },
            ],
        journal: [],
        recoveries: [],
        ...(!weekly && {
          arrears: [
            {
              arrearsId: 1,
              policyId: 1,
              sourcePeriodId: 1,
              sourcePeriod: '2026-10-01',
              sourceModule: 'PAYROLL',
              reference: 'ARREARS-FIXTURE',
              componentCode: 'HOUSE',
              componentName: 'House allowance',
              amount: '50.00',
              outstandingAfter: '0.00',
            },
          ],
        }),
        accountingDimensions: {
          branch: null,
          department: 'Operations',
          departmentId: weekly ? null : oldDepartment.id,
          costCentre: 'OPS',
        },
        ...(!weekly && {
          organizationalAllocations: [
            {
              from: month,
              to: '2026-11-15',
              branch: null,
              department: 'Operations',
              departmentId: oldDepartment.id,
              costCentre: 'OPS',
              gross: '600.00',
              employerContributions: '30.00',
            },
            {
              from: '2026-11-16',
              to: end,
              branch: null,
              department: 'Sales',
              departmentId: newDepartment.id,
              costCentre: 'SALES',
              gross: '400.00',
              employerContributions: '20.00',
            },
          ],
          wageAdjustment: {
            hold: { id: 1, amount: '200.00', reference: 'HOLD-FIXTURE' },
            releases: [],
            payable: '700.00',
          },
        }),
      };
      const run = await db.getRepository(PayrollRun).save({
        companyId: company.id,
        periodId: period.id,
        preparedBy: member.id,
        status: 'LOCKED',
        results: [snapshot],
        fingerprint: 'reporting-fixture',
      });
      return { run, period, worker, snapshot };
    };
    const monthly = await seedRun(first, false);
    await seedRun(second, true);

    const [receipt] = await db.query<{ id: number }[]>(
      `
      INSERT INTO payroll_settlement_entries(company_id,run_id,target,currency,amount,kind,settlement_date,reference,recorded_by)
      VALUES($1,$2,$3,'TZS',400,'SETTLEMENT','2026-11-20','SALARY-RECEIPT',$4) RETURNING id
    `,
      [
        first.company.id,
        monthly.run.id,
        'salary:' + monthly.worker.id,
        first.member.id,
      ],
    );
    await db.query(
      `
      INSERT INTO payroll_settlement_entries(company_id,run_id,target,currency,amount,kind,settlement_date,reference,reverses_id,recorded_by)
      VALUES($1,$2,$3,'TZS',-400,'REVERSAL','2026-11-21','SALARY-RETURN',$4,$5),
        ($1,$2,$3,'TZS',350,'SETTLEMENT','2026-11-22','SALARY-PARTIAL',NULL,$5)
    `,
      [
        first.company.id,
        monthly.run.id,
        'salary:' + monthly.worker.id,
        receipt.id,
        first.member.id,
      ],
    );
    const [exit] = await db.query<{ id: number }[]>(
      `
      INSERT INTO offboarding_requests(company_id,employee_id,offboarding_code,title,offboarding_type,reason,last_working_date,version)
      VALUES($1,$2,$3,'Reporting fixture exit','resignation','Synthetic exit','2026-11-25',1) RETURNING id
    `,
      [first.company.id, monthly.worker.id, 'RPT-' + runToken],
    );
    const [policy] = await db.query<{ id: number }[]>(
      `
      INSERT INTO payroll_exit_settlement_policies(company_id,effective_from,authority_reference,rules,prepared_by)
      VALUES($1,'2026-11-01','Synthetic policy','{}',$2) RETURNING id
    `,
      [first.company.id, first.member.id],
    );
    const [settlement] = await db.query<{ id: number }[]>(
      `
      INSERT INTO payroll_exit_settlements(company_id,case_id,employee_id,policy_id,period_id,revision,reference,route,status,
        exit_date,due_date,currency,net_amount,inputs,calculation,fingerprint,prepared_by,approved_at)
      VALUES($1,$2,$3,$4,$5,1,'REPORT-EXIT','INDEPENDENT','IN_PAYMENT','2026-11-25','2026-11-30','TZS',300,$6,$7,
        'synthetic-reporting-exit',$8,now()) RETURNING id
    `,
      [
        first.company.id,
        exit.id,
        monthly.worker.id,
        policy.id,
        monthly.period.id,
        {
          decision: {
            prior_payroll: { run_id: monthly.run.id, transferred: '100.00' },
          },
        },
        {
          employeeId: monthly.worker.id,
          currency: 'TZS',
          grossSalary: '200.00',
          netSalary: '300.00',
          accountingDimensions: monthly.snapshot.accountingDimensions,
        },
        first.member.id,
      ],
    );
    await db.query(
      `
      INSERT INTO payroll_exit_settlement_payments(company_id,settlement_id,kind,amount,paid_on,reference,evidence,recorded_by)
      VALUES($1,$2,'PAYMENT',150,'2026-11-26','EXIT-PARTIAL','Synthetic evidence',$3)
    `,
      [first.company.id, settlement.id, first.member.id],
    );

    const filters = {
      date_from: month,
      date_to: end,
      company_ids: [first.company.id, second.company.id],
      view: 'REGISTER',
    };
    const authorized = (await get(path + '/companies').expect(200)).body;
    expect(authorized.map(({ id }: { id: number }) => id)).toEqual(
      filters.company_ids,
    );
    expect(authorized[1].financial_year_start_month).toBe(7);
    await post(path + '/preview', {
      ...filters,
      company_ids: [restricted.company.id],
    }).expect(403);
    await post(path + '/export', {
      ...filters,
      company_ids: [restricted.company.id],
      format: 'CSV',
    }).expect(403);
    const register = (await post(path + '/preview', filters).expect(201)).body;
    expect(register.rows).toHaveLength(3);
    expect(register.totals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          company_id: null,
          currency: 'TZS',
          gross_pay: '1200.00',
          net_pay: '1100.00',
          confirmed_cash: '500.00',
          cash_difference: '600.00',
        }),
        expect.objectContaining({
          company_id: null,
          currency: 'USD',
          gross_pay: '1000.00',
          confirmed_cash: '0',
        }),
      ]),
    );
    expect(register.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source_kind: 'RUN',
          currency: 'TZS',
          department: 'Operations',
          wages_held: '200.00',
          arrears: '50.00',
          confirmed_cash: '350.00',
          principal_transferred: '100.00',
        }),
        expect.objectContaining({
          source_kind: 'EXIT',
          reference: 'REPORT-EXIT',
          net_pay: '200.00',
          cash_due: '300.00',
          confirmed_cash: '150.00',
        }),
      ]),
    );
    const custom = (
      await post('/api/analytics/reports/custom', {
        dataset_code: 'PAYROLL_RESULTS',
        dimensions: ['department'],
        measures: ['gross_pay'],
        date_from: month,
        date_to: end,
      }).expect(201)
    ).body;
    expect(custom.rows).toEqual([
      { currency: 'TZS', department: 'Operations', gross_pay: '800.00' },
      { currency: 'TZS', department: 'Sales', gross_pay: '400.00' },
    ]);
    const saved = (
      await post('/api/analytics/reports/saved', {
        dataset_code: 'PAYROLL_RESULTS',
        dimensions: ['source_kind'],
        measures: ['gross_pay'],
        name: 'Fictional off-cycle cost',
        date_from: '2026-11-25',
        date_to: '2026-11-25',
        filters: { currency: 'TZS' },
      }).expect(201)
    ).body;
    expect(
      (
        await post(`/api/analytics/reports/saved/${saved.id}/run`, {}).expect(
          201,
        )
      ).body.rows,
    ).toEqual([{ currency: 'TZS', source_kind: 'EXIT', gross_pay: '200.00' }]);
    const historical = (
      await get('/api/analytics/reports/operational/PAYROLL_REGISTER')
        .query({
          date_from: month,
          date_to: end,
          department_id: oldDepartment.id,
        })
        .expect(200)
    ).body;
    expect(historical.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          run_no: 'RUN-' + monthly.run.id,
          department: 'Operations',
        }),
      ]),
    );
    const scheduled = await app
      .get(AnalyticsOperationalReportService)
      .exportForCompany(first.company.id, 'PAYROLL_REGISTER', {
        date_from: month,
        date_to: end,
        output_format: 'CSV',
      });
    expect(scheduled.recordCount).toBe(2);
    expect(scheduled.buffer.toString()).toContain('REPORT-EXIT');
    const movements = (
      await post(path + '/preview', { ...filters, view: 'MOVEMENTS' }).expect(
        201,
      )
    ).body.rows;
    expect(movements).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          reference: 'SALARY-RETURN',
          cash_amount: '-400.00',
          original_source_key: String(receipt.id),
        }),
        expect.objectContaining({
          reference: 'EXIT-PARTIAL',
          cash_amount: '150.00',
        }),
      ]),
    );
    const csv = await post(path + '/export', {
      ...filters,
      format: 'CSV',
    }).expect(201);
    expect(csv.text).toContain('REPORT-EXIT');
    expect(csv.text).not.toContain('account_number');
    expect(csv.text).not.toContain('"tin"');
    await post(path + '/export', { ...filters, format: 'XLSX' })
      .expect('Content-Disposition', /payroll-register.*\.xlsx/)
      .expect(201);
  }, 180_000);
});
