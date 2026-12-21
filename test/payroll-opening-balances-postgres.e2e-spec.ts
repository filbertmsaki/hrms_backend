import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource, In } from 'typeorm';
import { hashPassword } from '../src/common/utils/hash.util';
import { CompanyUserPermission } from '../src/modules/companies/entities/company-user-permission.entity';
import { CompanyUser } from '../src/modules/companies/entities/company-user.entity';
import { Company } from '../src/modules/companies/entities/company.entity';
import { provisionPayroll } from '../src/modules/companies/templates/payroll';
import { Employee } from '../src/modules/hr/employees/entities/employee.entity';
import { EmploymentStatusEnum } from '../src/modules/hr/employees/enums/employment-status.enum';
import { EmployeeFinanceProduct } from '../src/modules/hr/employee-finance/entities/employee-finance-product.entities';
import { EmployeeFinanceProductTypeEnum } from '../src/modules/hr/employee-finance/employee-finance.enums';
import { LeaveType } from '../src/modules/hr/leave/entities/leave-type.entity';
import { LeaveBalance } from '../src/modules/hr/leave/entities/leave-balance.entity';
import {
  PayrollCalendar,
  PayrollPeriod,
} from '../src/modules/hr/payroll/entities/payroll-calendar.entities';
import { PayrollPeriodStatusEnum } from '../src/modules/hr/payroll/payroll.enums';
import { OpeningBalanceImportService } from '../src/modules/hr/payroll/opening-balances/opening-balance-import.service';
import { openingBalanceBlocked } from '../src/modules/hr/payroll/opening-balances/opening-balance-workflow.service';
import { generateOpeningWorkbook } from '../src/modules/hr/payroll/opening-balances/opening-balance-workbook';
import { getYtd } from '../src/modules/hr/payroll/opening-balances/payroll-ytd';
import { generateMonthlyPeriods } from '../src/modules/hr/payroll/services/payroll-period-generator';
import { EnrollmentReadinessService } from '../src/modules/hr/payroll/services/enrollment-readiness.service';
import type { EmployeePayrollEnrollment } from '../src/modules/hr/payroll/entities/employee-payroll-enrollment.entities';
import { Permission } from '../src/modules/permissions/entities/permission.entity';
import { PermissionScope } from '../src/modules/permissions/enums/permission-scope.enum';
import { User } from '../src/modules/users/entities/user.entity';
import { createE2eApp } from './helpers/create-e2e-app';

describe('Payroll opening balances v2 (real PostgreSQL)', () => {
  let app: INestApplication;
  let db: DataSource;
  const suffix = Date.now().toString();
  const root = '/api/opening-balances';
  const password = 'FictionalOpeningBalance!292';
  const call = () => request(app.getHttpServer() as App);

  beforeAll(async () => {
    process.env.FIELD_ENCRYPTION_KEYS =
      'ob-test:' + Buffer.alloc(32, 27).toString('base64');
    process.env.FIELD_ENCRYPTION_ACTIVE_KEY = 'ob-test';
    app = await createE2eApp();
    db = app.get(DataSource);
    const permissions = db.getRepository(Permission);
    if (!(await permissions.existsBy({ name: 'company_users:manage' })))
      await permissions.save({
        name: 'company_users:manage',
        display_name: 'Manage company users',
        scope: PermissionScope.COMPANY,
        is_system_generated: true,
      });
  });

  afterAll(async () => {
    await app?.close();
  });

  async function login(
    companyId: number,
    label: string,
    grants: string[],
    encoded: string,
  ) {
    const email = `ob-${suffix}-${label}@example.test`;
    const user = await db.getRepository(User).save({
      email,
      user_no: `ob-${suffix.slice(-7)}-${label}`,
      first_name: 'Fixture',
      last_name: label,
      phone: `+2557${suffix.slice(-7)}${label === 'maker' ? 1 : label === 'review' ? 2 : 3}`,
      password: encoded,
      status: 'active',
      user_type: 'COMPANY_USER',
      is_email_verified: true,
      auth_token_version: 1,
    });
    const member = await db.getRepository(CompanyUser).save({
      company_id: companyId,
      user_id: user.id,
      status: 'active',
      is_default: true,
    });
    const permissions = await db
      .getRepository(Permission)
      .findBy({ name: In(grants) });
    expect(permissions).toHaveLength(grants.length);
    await db.getRepository(CompanyUserPermission).save(
      permissions.map(({ id }) => ({
        company_user_id: member.id,
        permission_id: id,
        scope_type: 'company' as const,
      })),
    );
    const session = await call()
      .post('/api/auth/login')
      .send({ email, password })
      .expect(201);
    return {
      id: member.id,
      token: `Bearer ${session.body.access_token as string}`,
    };
  }

  it('imports once, enforces the approval guard, posts opening effects, and offsets the opening on reversal', async () => {
    const [company, other] = await db.getRepository(Company).save([
      {
        name: 'Opening balance test employer',
        slug: `ob-${suffix}`,
        status: 'active',
      },
      {
        name: 'Unrelated test employer',
        slug: `ob-other-${suffix}`,
        status: 'active',
      },
    ]);
    await provisionPayroll(db.manager, company, {
      mode: 'active',
      log: () => {},
      overrides: { payroll: { employerSector: 'PRIVATE' } },
    });
    const encoded = await hashPassword(password);
    const maker = await login(
      company.id,
      'maker',
      [
        'company_users:manage',
        'payroll:ob-prepare',
        'payroll:ob-approve',
        'payroll:runs-process',
      ],
      encoded,
    );
    const reviewer = await login(
      company.id,
      'review',
      ['payroll:ob-review', 'payroll:ob-approve'],
      encoded,
    );
    const outsider = await login(
      other.id,
      'other',
      ['payroll:ob-prepare'],
      encoded,
    );
    const employee = await db.getRepository(Employee).save({
      company_id: company.id,
      employee_no: 'OB-TEST-1',
      first_name: 'Sample',
      last_name: 'Employee',
      gender: 'female',
      hire_date: '2026-01-01',
      employment_status: EmploymentStatusEnum.ACTIVE,
    });
    const calendar = await db
      .getRepository(PayrollCalendar)
      .findOneByOrFail({ companyId: company.id });
    const [dates] = generateMonthlyPeriods({
      startDate: '2026-07-01',
      endDate: '2026-07-31',
      paymentDay: 25,
      cutoffDay: 20,
    });
    const period = await db.getRepository(PayrollPeriod).save({
      ...dates,
      companyId: company.id,
      calendarId: calendar.id,
      code: 'JUL-OPENING-TEST',
      sequence: 3000,
      status: PayrollPeriodStatusEnum.OPEN,
    });
    const leaveType = await db.getRepository(LeaveType).save({
      company_id: company.id,
      name: 'Annual Test',
      code: 'OB_TEST_ANNUAL',
    });
    const leaveBalance = await db.getRepository(LeaveBalance).save({
      company_id: company.id,
      employee_id: employee.id,
      leave_type_id: leaveType.id,
      fiscal_year: '2026',
    });
    await db.getRepository(EmployeeFinanceProduct).save({
      companyId: company.id,
      productType: EmployeeFinanceProductTypeEnum.STAFF_LOAN,
      code: 'OB_PRODUCT',
      name: 'Opening loan fixture',
      minimumAmount: '1.00',
      maximumTermMonths: 48,
      maximumInstallmentPercentage: '100.00',
      approvalConfiguration: {},
      eligibilityConfiguration: {},
      effectiveFrom: '2026-01-01',
      status: 'ACTIVE',
    });
    await db.query(
      'UPDATE payroll_settings SET opening_period_start=NULL WHERE company_id=$1',
      [company.id],
    );
    await call()
      .put(`${root}/settings`)
      .set('Authorization', maker.token)
      .send({
        enabled: true,
        periodId: period.id,
        reason: 'Fictional go-live test',
      })
      .expect(200);
    await call()
      .post(`/api/payroll/runs/periods/${period.id}/calculate`)
      .set('Authorization', maker.token)
      .send({ expected_version: 0 })
      .expect(409)
      .expect(({ body }) => expect(body.message).toMatch(/opening balances/i));
    const created = await call()
      .post(`${root}/batches`)
      .set('Authorization', maker.token)
      .send({
        payroll_year: 2026,
        go_live_period_id: period.id,
        cutoff_date: '2026-06-30',
        source: 'IMPORT',
      })
      .expect(201);
    const id: number = created.body.id;
    await call()
      .get(`${root}/batches/${id}`)
      .set('Authorization', outsider.token)
      .expect(404);
    const workbook = await generateOpeningWorkbook({
      year: 2026,
      cutoff: '2026-06-30',
      leave: [leaveType],
      data: [
        {
          employeeNo: employee.employee_no,
          ytd: {
            pension_fund: 'None',
            months_covered: 6,
            basic: '1200000',
            pension_employee: '0',
            paye: '0',
          },
          loans: [
            {
              loan_type: 'STAFF_LOAN',
              reference_no: 'STAFF-001',
              original_principal: '12000',
              outstanding_balance: '9000',
              monthly_installment: '3000',
              continue_deducting: true,
            },
          ],
          leave: [
            { leave_type_id: leaveType.id, earned_ytd: 10, taken_ytd: 2 },
          ],
        },
      ],
    });
    const upload = () =>
      call()
        .post(`${root}/import`)
        .set('Authorization', maker.token)
        .field('batchId', String(id))
        .attach('file', workbook, 'opening.xlsx');
    const first = await upload().expect(201);
    const retry = await upload().expect(201);
    const jobId: string = first.body.jobId;
    expect(retry.body.jobId).toBe(jobId);
    await app.get(OpeningBalanceImportService).processQueue();
    let snapshot = await call()
      .get(`${root}/import/${jobId}`)
      .set('Authorization', maker.token)
      .expect(200);
    for (
      let tries = 0;
      tries < 60 && ['QUEUED', 'VALIDATING'].includes(snapshot.body.status);
      tries++
    ) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      snapshot = await call()
        .get(`${root}/import/${jobId}`)
        .set('Authorization', maker.token)
        .expect(200);
    }
    expect(snapshot.body).toMatchObject({
      status: 'READY',
      summary: { valid: 1, errors: 0 },
    });
    expect(snapshot.body.issues).toEqual([]);
    for (let attempt = 0; attempt < 2; attempt++)
      await call()
        .post(`${root}/import/${jobId}/apply`)
        .set('Authorization', maker.token)
        .send({ mode: 'REPLACE', skipErrors: false })
        .expect(201)
        .expect(({ body }) => expect(body.saved).toBe(1));
    await call()
      .get(`${root}/batches/${id}/employees`)
      .set('Authorization', maker.token)
      .expect(200)
      .expect(({ body }) => expect(body.counts.loaded).toBe(1));
    await call()
      .post(`${root}/batches/${id}/submit`)
      .set('Authorization', maker.token)
      .send({})
      .expect(201);
    await call()
      .post(`${root}/batches/${id}/approve`)
      .set('Authorization', maker.token)
      .send({ confirm: true, comment: 'Self approval must fail' })
      .expect(403);
    const [filing] = await Promise.all([
      call()
        .get(`${root}/batches/${id}/reconciliation`)
        .set('Authorization', reviewer.token)
        .expect(200),
    ]);
    await call()
      .put(`${root}/batches/${id}/reconciliation`)
      .set('Authorization', reviewer.token)
      .send({
        reason: 'Fixture filing register',
        rows: filing.body.rows.map(
          (row: { field: string; loaded: string }) => ({
            field: row.field,
            filed_amount: row.loaded,
            evidence: 'Fictional signed register',
          }),
        ),
      })
      .expect(200);
    await call()
      .post(`${root}/batches/${id}/approve`)
      .set('Authorization', reviewer.token)
      .send({ confirm: true, comment: 'Independent fixture review' })
      .expect(201)
      .expect(({ body }) => expect(body.status).toBe('LOCKED'));
    await call()
      .put(`${root}/batches/${id}/employees/${employee.id}`)
      .set('Authorization', maker.token)
      .send({ reason: 'No locked edits' })
      .expect(409);
    const [loan] = await db.query(
      `
      SELECT a.outstanding_total,i.total_due,i.due_date::text FROM employee_finance_accounts a
      JOIN employee_finance_installments i ON (i.company_id,i.account_id,i.schedule_version)=(a.company_id,a.id,a.schedule_version)
      WHERE (a.company_id,a.employee_id)=($1,$2) ORDER BY i.due_date LIMIT 1`,
      [company.id, employee.id],
    );
    expect(loan).toMatchObject({
      outstanding_total: '9000.00',
      total_due: '3000.00',
      due_date: period.paymentDate,
    });
    expect(await openingBalanceBlocked(db.manager, company.id, period.id)).toBe(
      false,
    );
    const readiness = app.get(EnrollmentReadinessService);
    await db.query(
      "UPDATE salary_components SET status='ACTIVE' WHERE (company_id,code)=($1,'STAFF_LOAN')",
      [company.id],
    );
    const recoveries = await readiness['adjustments'](
      db.manager,
      {
        companyId: company.id,
        employeeId: employee.id,
      } as EmployeePayrollEnrollment,
      period.paymentDate,
      period,
      [],
      true,
    );
    expect(recoveries.lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'STAFF_LOAN',
          source: 'EMPLOYEE_FINANCE',
          amount: '3000.00',
        }),
      ]),
    );
    const [{ count: payslips }] = await db.query<{ count: number }[]>(
      'SELECT count(*)::int AS count FROM published_payslips WHERE company_id=$1',
      [company.id],
    );
    expect(payslips).toBe(0);
    expect(
      (
        await db
          .getRepository(LeaveBalance)
          .findOneByOrFail({ id: leaveBalance.id })
      ).adjusted_days,
    ).toBe('8.00');
    const [ytd] = await getYtd(db, company.id, employee.id, 2026, '2026-07-31');
    expect(ytd).toMatchObject({
      openingEntries: 1,
      gross: '1200000.00',
      net: '1200000.00',
    });
    await db.query(
      `INSERT INTO payroll_runs(company_id,period_id,status,results,fingerprint,prepared_by,locked_by,version)
       VALUES ($1,$2,'LOCKED',$3::jsonb,'opening-balance-ytd-fixture',$4,$5,1)`,
      [
        company.id,
        period.id,
        JSON.stringify([
          {
            employeeId: employee.id,
            currency: 'TZS',
            grossSalary: '1000000.35',
            netSalary: '900000.10',
            totalDeductions: '100000.25',
            employerContributions: '0.00',
            report: { taxableIncome: '1000000.35', statutory: [] },
            lines: [],
          },
        ]),
        maker.id,
        reviewer.id,
      ],
    );
    const [combined] = await getYtd(
      db,
      company.id,
      employee.id,
      2026,
      '2026-07-31',
    );
    expect(combined).toMatchObject({
      openingEntries: 1,
      statements: 1,
      gross: '2200000.35',
      net: '2100000.10',
    });
    await call()
      .post(`${root}/batches/${id}/reverse`)
      .set('Authorization', reviewer.token)
      .send({ confirm: true, comment: 'Reverse fictional opening amounts' })
      .expect(201);
    const [after] = await getYtd(
      db,
      company.id,
      employee.id,
      2026,
      '2026-07-31',
    );
    expect(after).toMatchObject({
      openingEntries: 0,
      statements: 1,
      gross: '1000000.35',
      net: '900000.10',
    });
    expect(
      (
        await db
          .getRepository(LeaveBalance)
          .findOneByOrFail({ id: leaveBalance.id })
      ).adjusted_days,
    ).toBe('0.00');
    const [reversedLoan] = await db.query(
      'SELECT outstanding_total FROM employee_finance_accounts WHERE (company_id,employee_id)=($1,$2)',
      [company.id, employee.id],
    );
    expect(reversedLoan.outstanding_total).toBe('0.00');
  });
});
