import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { Workbook, type Buffer as WorkbookBuffer } from 'exceljs';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource, In } from 'typeorm';
import { hashPassword } from '../src/common/utils/hash.util';
import { Company } from '../src/modules/companies/entities/company.entity';
import { CompanyUser } from '../src/modules/companies/entities/company-user.entity';
import { CompanyUserRole } from '../src/modules/companies/entities/company-user-role.entity';
import { provisionPayroll } from '../src/modules/companies/templates/payroll';
import { Employee } from '../src/modules/hr/employees/entities/employee.entity';
import { EmploymentStatusEnum } from '../src/modules/hr/employees/enums/employment-status.enum';
import {
  PayrollCalendar,
  PayrollPeriod,
} from '../src/modules/hr/payroll/entities/payroll-calendar.entities';
import {
  PayrollRun,
  PayrollRunResult,
} from '../src/modules/hr/payroll/entities/payroll-run.entity';
import { PublishedPayslip } from '../src/modules/hr/payroll/entities/published-payslip.entity';
import { PayrollPeriodStatusEnum } from '../src/modules/hr/payroll/payroll.enums';
import { generateMonthlyPeriods } from '../src/modules/hr/payroll/services/payroll-period-generator';
import { payrollBusinessDate } from '../src/modules/hr/payroll/services/payroll-setup.helpers';
import { PayrollWageAdjustmentsService } from '../src/modules/hr/payroll/services/payroll-wage-adjustments.service';
import { capturePriorPayroll } from '../src/modules/hr/payroll/services/final-settlement-correction';
import { Permission } from '../src/modules/permissions/entities/permission.entity';
import { Role } from '../src/modules/roles/entities/role.entity';
import { User } from '../src/modules/users/entities/user.entity';
import { createE2eApp } from './helpers/create-e2e-app';

describe('Payroll wage holds and releases (real Postgres)', () => {
  let app: INestApplication;
  let db: DataSource;
  const companies: number[] = [];
  const users: number[] = [];
  const suffix = `wage-${Date.now()}`;
  const password = 'SyntheticWageFixture!2027';
  const call = () => request(app.getHttpServer() as App);
  const endpoint = (period: PayrollPeriod) =>
    `/api/payroll/runs/periods/${period.id}`;

  beforeAll(async () => {
    app = await createE2eApp();
    db = app.get(DataSource);
  });

  afterAll(async () => {
    if (db?.isInitialized && companies.length) {
      await db.transaction(async (manager) => {
        await manager.query(
          'ALTER TABLE payroll_wage_release_receipts DISABLE TRIGGER payroll_wage_release_receipt_immutable',
        );
        await manager.query(
          'DELETE FROM payroll_wage_release_receipts WHERE company_id=ANY($1::int[])',
          [companies],
        );
        await manager.query(
          'ALTER TABLE payroll_wage_release_receipts ENABLE TRIGGER payroll_wage_release_receipt_immutable',
        );
        await manager.query(
          'ALTER TABLE payroll_arrears_allocations DISABLE TRIGGER payroll_arrears_allocation_immutable',
        );
        await manager.query(
          'DELETE FROM payroll_arrears_allocations WHERE company_id=ANY($1::int[])',
          [companies],
        );
        await manager.query(
          'ALTER TABLE payroll_arrears_allocations ENABLE TRIGGER payroll_arrears_allocation_immutable',
        );
      });
      for (const table of [
        'payroll_wage_adjustments',
        'payroll_wage_hold_policies',
        'payroll_arrears',
        'payroll_arrears_policies',
        'payroll_settlement_entries',
        'published_payslips',
        'payroll_runs',
      ])
        await db.query(
          `DELETE FROM ${table} WHERE company_id = ANY($1::int[])`,
          [companies],
        );
      await db.getRepository(Company).delete({ id: In(companies) });
      if (users.length) await db.getRepository(User).delete({ id: In(users) });
    }
    await app?.close();
  });

  async function member(
    label: string,
    companyId: number,
    encoded: string,
    grants: string[],
    employeeId?: number,
  ) {
    const email = `${suffix}-${label}@example.test`;
    const user = await db.getRepository(User).save({
      email,
      password: encoded,
      user_no: `w${suffix.slice(-11)}${users.length}`,
      first_name: 'Payroll',
      last_name: label,
      phone: `+2557${suffix.slice(-8)}${users.length}`,
      status: 'active',
      user_type: 'COMPANY_USER',
      is_email_verified: true,
      auth_token_version: 1,
    });
    users.push(user.id);
    const membership = await db.getRepository(CompanyUser).save({
      company_id: companyId,
      user_id: user.id,
      status: 'active',
      is_default: true,
    });
    const permissions = await db
      .getRepository(Permission)
      .findBy({ name: In(grants) });
    expect(permissions).toHaveLength(grants.length);
    const role = await db.getRepository(Role).save({
      name: `WAGE_${label.toUpperCase()}`,
      display_name: label,
      company_id: companyId,
      default_scope_type: 'company',
      permissions,
    });
    await db.getRepository(CompanyUserRole).save({
      company_user_id: membership.id,
      role_id: role.id,
      scope_type: 'company',
    });
    if (employeeId)
      await db
        .getRepository(Employee)
        .update(
          { id: employeeId, company_id: companyId },
          { company_user_id: membership.id },
        );
    const response = await call()
      .post('/api/auth/login')
      .send({ email, password })
      .expect(201);
    return {
      membershipId: membership.id,
      authorization: `Bearer ${String(response.body.access_token)}`,
    };
  }

  it('reserves held net pay and reconciles releases only as confirmed salary payments arrive', async () => {
    const [company, outside] = await db.getRepository(Company).save([
      { name: 'Wage fixture', slug: suffix, status: 'active' },
      {
        name: 'Other wage fixture',
        slug: `${suffix}-outside`,
        status: 'active',
      },
    ]);
    companies.push(company.id, outside.id);
    await provisionPayroll(db.manager, company, {
      mode: 'active',
      log: () => undefined,
    });
    const encoded = await hashPassword(password);
    const maker = await member('maker', company.id, encoded, [
      'payroll:inputs',
      'payroll:inputs-approve',
      'payroll:runs-process',
    ]);
    const finance = await member('finance', company.id, encoded, [
      'payroll:inputs-approve',
      'payroll:runs-read',
      'payroll:runs-export',
    ]);
    const treasury = await member('treasury', company.id, encoded, [
      'payroll:payments-confirm',
      'payroll:workflow-manage',
    ]);
    const outsider = await member('outsider', outside.id, encoded, [
      'payroll:runs-read',
    ]);
    const employee = await db.getRepository(Employee).save({
      company_id: company.id,
      employee_no: 'WAGE-1',
      first_name: 'Fixture',
      last_name: 'Wages',
      gender: 'male',
      hire_date: '2025-11-01',
      employment_status: EmploymentStatusEnum.ACTIVE,
    });
    const self = await member(
      'employee',
      company.id,
      encoded,
      ['payroll:payslips-self'],
      employee.id,
    );
    const colleague = await db.getRepository(Employee).save({
      company_id: company.id,
      employee_no: 'WAGE-2',
      first_name: 'Other',
      last_name: 'Employee',
      gender: 'female',
      hire_date: '2025-11-01',
      employment_status: EmploymentStatusEnum.ACTIVE,
    });
    const otherSelf = await member(
      'colleague',
      company.id,
      encoded,
      ['payroll:payslips-self'],
      colleague.id,
    );
    const payslipDetail = (
      run: PayrollRun,
      authorization = self.authorization,
    ) =>
      call()
        .get(`/api/me/finance/payslips/${run.results[0].publishedPayslipId}`)
        .set('Authorization', authorization);
    const calendar = await db
      .getRepository(PayrollCalendar)
      .findOneByOrFail({ companyId: company.id });
    await db.getRepository(PayrollPeriod).delete({ companyId: company.id });
    const [october, november, december, january] = await db
      .getRepository(PayrollPeriod)
      .save(
        generateMonthlyPeriods({
          startDate: '2025-10-01',
          endDate: '2026-01-31',
          cutoffDay: 20,
          paymentDay: 25,
        }).map((period) => ({
          ...period,
          companyId: company.id,
          calendarId: calendar.id,
          status: PayrollPeriodStatusEnum.OPEN,
        })),
      );
    await db
      .getRepository(PayrollPeriod)
      .update(october.id, { status: PayrollPeriodStatusEnum.CLOSED });
    const syntheticLimit =
      (Date.parse(payrollBusinessDate()) - Date.parse(november.paymentDate)) /
      86400000;
    const policyPath = '/api/payroll/runs/wage-hold-policies';
    const rule = (
      await call()
        .post(policyPath)
        .set('Authorization', maker.authorization)
        .send({
          jurisdiction: 'TZ_MAINLAND',
          code: 'FIXTURE_ORDER',
          effective_from: '2025-11-01',
          authority_reference: 'Fictional authority for verified payment delay',
          max_percent: '50.00',
          max_days: syntheticLimit,
          evidence_required: false,
          allow_arrears: true,
        })
        .expect(201)
    ).body;
    const approvePolicy = (authorization: string) =>
      call()
        .post(policyPath + '/' + rule.id + '/approve')
        .set('Authorization', authorization);
    await approvePolicy(maker.authorization).expect(403);
    await approvePolicy(finance.authorization).expect(201);
    const [arrearsPolicy] = await db.query(
      `
      INSERT INTO payroll_arrears_policies
        (company_id,jurisdiction,effective_from,automatic_salary,treatment_reference,configured_by)
      VALUES ($1,'TZ_MAINLAND','2025-10-01',false,'Fixture treatment',$2) RETURNING id
    `,
      [company.id, maker.membershipId],
    );
    const [arrears] = await db.query(
      `
      INSERT INTO payroll_arrears (company_id,employee_id,source_period_id,start_period_id,source_module,
        source_reference,earning_code,component_code,currency,original,corrected,previously_adjusted,amount,
        reason,status,prepared_by,decided_by)
      VALUES ($1,$2,$3,$4,'COMPENSATION','FIXTURE-ARREARS','BASIC','ARREARS','TZS',
        0,200000,0,200000,'Synthetic arrears','APPROVED',$5,$6) RETURNING id
    `,
      [
        company.id,
        employee.id,
        october.id,
        november.id,
        maker.membershipId,
        finance.membershipId,
      ],
    );
    const list = (period: PayrollPeriod, authorization = maker.authorization) =>
      call()
        .get(`${endpoint(period)}/wage-adjustments`)
        .set('Authorization', authorization);
    const adjust = (
      period: PayrollPeriod,
      reference: string,
      value: string,
      sourceHold?: number,
      direct = false,
    ) =>
      call()
        .post(`${endpoint(period)}/wage-adjustments`)
        .set('Authorization', maker.authorization)
        .send({
          employee_id: employee.id,
          source_hold_id: sourceHold,
          ...(sourceHold
            ? { direct_release: direct }
            : {
                policy_id: rule.id,
                review_on: '2025-11-26',
                release_due_on: payrollBusinessDate(),
                protect_arrears: true,
              }),
          mode: 'AMOUNT',
          value,
          currency: 'TZS',
          reference,
          reason: 'Synthetic payroll hold or release',
          authority_reference: 'FIXTURE-AUTHORITY',
        });
    const approve = (
      period: PayrollPeriod,
      id: number,
      authorization = finance.authorization,
    ) =>
      call()
        .post(`${endpoint(period)}/wage-adjustments/${id}/decision`)
        .set('Authorization', authorization)
        .send({
          decision: 'APPROVED',
          reason: 'Reviewed synthetic authorization',
        });
    const post = (period: PayrollPeriod) =>
      db.transaction(async (manager) => {
        const wages = app.get(PayrollWageAdjustmentsService);
        const result: PayrollRunResult = {
          employeeId: employee.id,
          enrollmentId: 1,
          compensationVersionId: 1,
          compensationVersionIds: [1],
          currency: 'TZS',
          basicSalary: '1200000.00',
          grossSalary: '1200000.00',
          totalDeductions: '200000.00',
          netSalary: '1000000.00',
          employerContributions: '0.00',
          lines: [
            {
              category: 'BASIC',
              code: 'BASIC',
              label: 'Basic salary',
              amount: '1200000.00',
            },
            {
              category: 'PAYE',
              code: 'PAYE',
              label: 'Tax',
              amount: '200000.00',
            },
          ],
          recoveries: [],
          journal: [],
          ...(period.id === november.id && {
            arrears: [
              {
                arrearsId: arrears.id,
                policyId: arrearsPolicy.id,
                sourcePeriodId: october.id,
                sourcePeriod: october.name,
                sourceModule: 'COMPENSATION',
                reference: 'FIXTURE-ARREARS',
                componentCode: 'ARREARS',
                componentName: 'Salary arrears',
                amount: '200000.00',
                outstandingAfter: '0.00',
              },
            ],
          }),
        };
        await wages.apply(manager, period, [result]);
        const repository = manager.getRepository(PayrollRun);
        const run = await repository.save({
          companyId: company.id,
          periodId: period.id,
          results: [result],
          status: 'LOCKED',
          fingerprint: `fixture-${period.code}`,
          preparedBy: maker.membershipId,
        });
        const payslip = await manager.getRepository(PublishedPayslip).save({
          companyId: company.id,
          employeeId: employee.id,
          reference: `RUN-${run.id}-${employee.id}`,
          approvalReference: 'APPROVED-FIXTURE',
          period: period.startDate.slice(0, 7),
          currency: result.currency,
          basicSalary: result.basicSalary,
          grossSalary: result.grossSalary,
          netSalary: result.netSalary,
          totalDeductions: result.totalDeductions,
          employerContributions: result.employerContributions,
          lines: result.lines,
          paymentStatus: 'PENDING',
          wageAdjustment: result.wageAdjustment,
        });
        result.publishedPayslipId = payslip.id;
        await wages.post(manager, run);
        if (result.arrears?.length)
          await manager.query(
            `
            INSERT INTO payroll_arrears_allocations(company_id,arrears_id,run_id,policy_id,amount)
            VALUES ($1,$2,$3,$4,'200000.00')
          `,
            [company.id, arrears.id, run.id, arrearsPolicy.id],
          );
        await repository.save(run);
        await manager
          .getRepository(PayrollPeriod)
          .update(period.id, { status: PayrollPeriodStatusEnum.LOCKED });
        return run;
      });
    const payment = (
      period: PayrollPeriod,
      reference: string,
      amount: string,
    ) =>
      call()
        .post(`${endpoint(period)}/settlements`)
        .set('Authorization', treasury.authorization)
        .send({
          target: `salary:${employee.id}`,
          currency: 'TZS',
          kind: 'SETTLEMENT',
          amount,
          reference,
          date: period.paymentDate,
          evidence: 'Synthetic statement entry',
        });
    const balances = (period: PayrollPeriod) =>
      call()
        .get(`${endpoint(period)}/reconciliation`)
        .set('Authorization', treasury.authorization);
    const hold = (await adjust(november, 'NOV-HOLD', '400000.00').expect(201))
      .body as { id: number };
    await list(november, outsider.authorization).expect(404);
    await approve(november, hold.id, maker.authorization).expect(403);
    await approve(november, hold.id).expect(201);
    await expect(post(november)).rejects.toThrow('employee notice');
    await call()
      .post(endpoint(november) + '/wage-adjustments/' + hold.id + '/notice')
      .set('Authorization', finance.authorization)
      .send({
        delivered_on: '2025-11-24',
        reference: 'Fictional delivery receipt',
      })
      .expect(201);
    const original = await post(november);
    expect(original.results[0]).toMatchObject({
      netSalary: '1000000.00',
      totalDeductions: '200000.00',
      wageAdjustment: {
        payable: '600000.00',
        hold: {
          protectedArrears: '200000.00',
          releaseDueOn: payrollBusinessDate(),
        },
      },
    });
    const arrearsStatus = () =>
      db.query(
        'SELECT paid FROM payroll_arrears_allocation_status WHERE company_id=$1 AND arrears_id=$2',
        [company.id, arrears.id],
      );
    expect(await arrearsStatus()).toEqual([{ paid: false }]);
    await payment(november, 'NOV-PAYMENT', '600000.00').expect(201);
    expect(await arrearsStatus()).toEqual([{ paid: true }]);
    expect(
      (await payslipDetail(original).expect(200)).body.wagePayment,
    ).toEqual({
      confirmedPayroll: '600000.00',
      heldBalance: '400000.00',
      confirmedReleases: {},
    });
    await payslipDetail(original, otherSelf.authorization).expect(404);
    const slip = await db
      .getRepository(PublishedPayslip)
      .findOneByOrFail({ id: original.results[0].publishedPayslipId });
    expect(
      await capturePriorPayroll(
        db.manager,
        original,
        original.results[0],
        slip,
      ),
    ).toMatchObject({
      cash_paid: '600000.00',
      held_wages: '400000.00',
      transferred: '0.00',
    });
    await adjust(december, 'TOO-MUCH', '400000.01', hold.id).expect(409);
    const release = (
      await adjust(december, 'DEC-RELEASE', '250000.00', hold.id).expect(201)
    ).body as { id: number };
    await approve(december, release.id).expect(201);
    await adjust(january, 'DOUBLE-RESERVE', '250000.00', hold.id).expect(409);
    const decemberRun = await post(december);
    expect(decemberRun.results[0]).toMatchObject({
      netSalary: '1000000.00',
      totalDeductions: '200000.00',
      wageAdjustment: { payable: '1250000.00' },
    });
    await payment(december, 'DEC-SALARY', '1000000.00').expect(201);
    await call()
      .post(`${endpoint(december)}/settlements`)
      .set('Authorization', treasury.authorization)
      .send({
        target: `salary:${employee.id}`,
        currency: 'TZS',
        kind: 'FAILED',
        date: december.paymentDate,
        reference: 'DEC-FAILED',
        evidence: 'Synthetic failed transfer',
      })
      .expect(201);
    expect(
      (await payslipDetail(decemberRun).expect(200)).body.wagePayment,
    ).toEqual({
      confirmedPayroll: '1000000.00',
      heldBalance: null,
      confirmedReleases: { [release.id]: '0.00' },
    });
    expect((await list(december).expect(200)).body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: hold.id, outstanding: '400000.00' }),
      ]),
    );
    await payment(december, 'DEC-RELEASE', '250000.00').expect(201);
    expect(
      (await payslipDetail(decemberRun).expect(200)).body.wagePayment,
    ).toEqual({
      confirmedPayroll: '1250000.00',
      heldBalance: null,
      confirmedReleases: { [release.id]: '250000.00' },
    });
    expect(
      (await payment(december, 'DEC-RELEASE', '250000.00').expect(201)).body,
    ).toEqual({ recorded: false });
    expect((await list(december).expect(200)).body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: hold.id, outstanding: '150000.00' }),
      ]),
    );
    const reconciliation = (await balances(december).expect(200)).body as {
      balances: {
        target: string;
        history: { id: number; reference: string }[];
      }[];
    };
    const releasePayment = reconciliation.balances
      .find((row) => row.target === `salary:${employee.id}`)
      ?.history.find(({ reference }) => reference === 'DEC-RELEASE');
    await call()
      .post(`${endpoint(december)}/settlements`)
      .set('Authorization', treasury.authorization)
      .send({
        target: `salary:${employee.id}`,
        currency: 'TZS',
        kind: 'REVERSAL',
        reverses_id: releasePayment?.id,
        date: december.paymentDate,
        reference: 'DEC-REVERSAL',
        evidence: 'Synthetic returned transfer',
      })
      .expect(201);
    expect((await list(december).expect(200)).body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: hold.id, outstanding: '400000.00' }),
      ]),
    );
    await payment(december, 'DEC-REISSUE', '250000.00').expect(201);
    const finalRelease = (
      await adjust(january, 'JAN-RELEASE', '100000.00', hold.id).expect(201)
    ).body as { id: number };
    await approve(january, finalRelease.id).expect(201);
    for (const [period, run] of [
      [november, original],
      [december, decemberRun],
    ] as const) {
      await call()
        .post(`${endpoint(period)}/close`)
        .set('Authorization', treasury.authorization)
        .send({ expected_version: run.version })
        .expect(201);
    }
    const calculation = (
      await call()
        .post(`${endpoint(january)}/calculate`)
        .set('Authorization', maker.authorization)
        .send({ expected_version: 0 })
        .expect(201)
    ).body as PayrollRun;
    const releaseOnly = (
      await call()
        .post(`${endpoint(january)}/lock`)
        .set('Authorization', treasury.authorization)
        .send({ expected_version: calculation.version })
        .expect(201)
    ).body as PayrollRun;
    expect(releaseOnly.results[0]).toMatchObject({
      grossSalary: '0.00',
      netSalary: '0.00',
      totalDeductions: '0.00',
      wageAdjustment: {
        payable: '100000.00',
        releases: [
          { holdReference: 'NOV-HOLD', originalPeriod: november.name },
        ],
      },
    });
    await payment(january, 'JAN-PAYMENT', '100000.00').expect(201);
    expect(
      (await payslipDetail(releaseOnly).expect(200)).body.wagePayment,
    ).toEqual({
      confirmedPayroll: '100000.00',
      heldBalance: null,
      confirmedReleases: { [finalRelease.id]: '100000.00' },
    });
    await call()
      .get(
        `/api/me/finance/payslips/${releaseOnly.results[0].publishedPayslipId}/download`,
      )
      .set('Authorization', self.authorization)
      .expect('Content-Type', /application\/pdf/)
      .expect(200);
    await call()
      .post(`${endpoint(january)}/close`)
      .set('Authorization', treasury.authorization)
      .send({ expected_version: releaseOnly.version })
      .expect(201);
    const directRelease = (
      await adjust(
        november,
        'DIRECT-RELEASE',
        '50000.00',
        hold.id,
        true,
      ).expect(201)
    ).body;
    await approve(november, directRelease.id).expect(201);
    const directReceipt = (
      reference: string,
      extra = {},
      authorization = treasury.authorization,
    ) =>
      call()
        .post(
          endpoint(november) +
            '/wage-adjustments/' +
            directRelease.id +
            '/receipts',
        )
        .set('Authorization', authorization)
        .send({
          paid_on: payrollBusinessDate(),
          amount: '50000.00',
          reference,
          evidence: 'Synthetic Treasury receipt',
          ...extra,
        });
    await directReceipt('DIRECT-DENIED', {}, finance.authorization).expect(403);
    await directReceipt('DIRECT-FAILED', { failed: true }).expect(201);
    expect(
      (await directReceipt('DIRECT-RECEIPT').expect(201)).body.paid_amount,
    ).toBe('50000.00');
    await directReceipt('DIRECT-RECEIPT').expect(201);
    const activeReceipts = await db.query(
      'SELECT id FROM payroll_wage_release_receipts WHERE company_id=$1 AND reference=$2',
      [company.id, 'DIRECT-RECEIPT'],
    );
    expect(
      (
        await directReceipt('DIRECT-REVERSED', {
          reverses_id: activeReceipts[0].id,
        }).expect(201)
      ).body.paid_amount,
    ).toBe('0.00');
    expect(
      (await directReceipt('DIRECT-REISSUE').expect(201)).body.paid_amount,
    ).toBe('50000.00');
    const attributed = await db.query(
      'SELECT reference,amount::text,from_release FROM payroll_verified_wage_payments WHERE company_id=$1 AND run_id=$2 ORDER BY settlement_date,id',
      [company.id, original.id],
    );
    expect(attributed).toEqual([
      { reference: 'NOV-PAYMENT', amount: '600000.00', from_release: false },
      { reference: 'DEC-REISSUE', amount: '250000.00', from_release: true },
      { reference: 'JAN-PAYMENT', amount: '100000.00', from_release: true },
      { reference: 'DIRECT-REISSUE', amount: '50000.00', from_release: true },
    ]);
    expect(
      (await payslipDetail(original).expect(200)).body.wagePayment,
    ).toEqual({
      confirmedPayroll: '600000.00',
      heldBalance: '0.00',
      confirmedReleases: {},
    });
    expect((await list(january).expect(200)).body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: hold.id, outstanding: '0.00' }),
      ]),
    );
    expect(
      (await db.getRepository(PayrollRun).findOneByOrFail({ id: original.id }))
        .results,
    ).toEqual(original.results);
    const report = `${endpoint(january)}/wage-adjustments.xlsx`;
    await call()
      .get(report)
      .set('Authorization', maker.authorization)
      .expect(403);
    const download = await call()
      .get(report)
      .set('Authorization', finance.authorization)
      .buffer(true)
      .parse((response, done) => {
        const data: Buffer[] = [];
        response.on('data', (chunk: Buffer) => data.push(chunk));
        response.on('end', () => done(null, Buffer.concat(data)));
        response.on('error', done);
      })
      .expect(200);
    const book = new Workbook();
    await book.xlsx.load(download.body as WorkbookBuffer);
    expect(book.worksheets).toHaveLength(10);
    expect(
      book.getWorksheet('Fully Released Salary')?.getCell('I2').value,
    ).toBe(0);
    const reconciliationRow = book
      .getWorksheet('Hold Release Reconciliation')
      ?.getRow(2);
    expect(Object.values(reconciliationRow?.values ?? [])).toEqual([
      'TZS',
      400000,
      400000,
      0,
      400000,
      0,
    ]);
    const payments = book.getWorksheet('Release Payment History');
    expect(payments?.getCell('I2').value).toBe('FAILED');
    expect(payments?.getCell('K2').value).toBe(0);
    expect(payments?.getCell('K4').value).toBe(-250000);
  }, 180_000);
});
