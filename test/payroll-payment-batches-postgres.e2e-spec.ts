import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { createHash } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource, In } from 'typeorm';
import { isEncryptedField } from '../src/common/crypto/field-encryption';
import { hashPassword } from '../src/common/utils/hash.util';
import { CompanyUserRole } from '../src/modules/companies/entities/company-user-role.entity';
import { CompanyUser } from '../src/modules/companies/entities/company-user.entity';
import { Company } from '../src/modules/companies/entities/company.entity';
import { provisionPayroll } from '../src/modules/companies/templates/payroll';
import { EmployeeBankAccount } from '../src/modules/hr/employees/entities/employee-bank-account.entity';
import { Employee } from '../src/modules/hr/employees/entities/employee.entity';
import { EmploymentStatusEnum } from '../src/modules/hr/employees/enums/employment-status.enum';
import { EmployeePayrollEnrollment } from '../src/modules/hr/payroll/entities/employee-payroll-enrollment.entities';
import {
  PayrollCalendar,
  PayrollPeriod,
} from '../src/modules/hr/payroll/entities/payroll-calendar.entities';
import {
  PayrollRun,
  type PayrollRunResult,
} from '../src/modules/hr/payroll/entities/payroll-run.entity';
import { PublishedPayslip } from '../src/modules/hr/payroll/entities/published-payslip.entity';
import {
  EmployeePayrollEnrollmentStatusEnum,
  PayrollPeriodStatusEnum,
} from '../src/modules/hr/payroll/payroll.enums';
import { generateMonthlyPeriods } from '../src/modules/hr/payroll/services/payroll-period-generator';
import { payrollBusinessDate } from '../src/modules/hr/payroll/services/payroll-setup.helpers';
import { NotificationAutomationService } from '../src/modules/notifications/automation/notification-automation.service';
import { NotificationAutomationSettingsService } from '../src/modules/notifications/automation/notification-automation-settings.service';
import { NotificationChannelEnum } from '../src/modules/notifications/enums/notification-channel.enum';
import { Permission } from '../src/modules/permissions/entities/permission.entity';
import { Role } from '../src/modules/roles/entities/role.entity';
import { User } from '../src/modules/users/entities/user.entity';
import { createE2eApp } from './helpers/create-e2e-app';

describe('Outgoing salary payment batches (real Postgres)', () => {
  let app: INestApplication;
  let db: DataSource;
  let companyId: number | undefined;
  const userIds: number[] = [];
  const suffix = Date.now().toString();
  const password = 'SyntheticPayrollBank!36';
  const root = '/api/payroll/payments';
  const call = () => request(app.getHttpServer() as App);

  beforeAll(async () => {
    process.env.FIELD_ENCRYPTION_KEYS =
      'fixture:' + Buffer.alloc(32, 17).toString('base64');
    process.env.FIELD_ENCRYPTION_ACTIVE_KEY = 'fixture';
    app = await createE2eApp();
    db = app.get(DataSource);
  });

  afterAll(async () => {
    if (db?.isInitialized && companyId) {
      await db.transaction(async (manager) => {
        await manager.query(
          'ALTER TABLE payroll_payment_batch_events DISABLE TRIGGER payroll_payment_batch_event_immutable',
        );
        await manager.query(
          'DELETE FROM payroll_payment_batch_events WHERE company_id=$1',
          [companyId],
        );
        await manager.query(
          'ALTER TABLE payroll_payment_batch_events ENABLE TRIGGER payroll_payment_batch_event_immutable',
        );
        for (const table of [
          'payroll_payment_batch_lines',
          'payroll_payment_batches',
          'payroll_funding_accounts',
          'payroll_settlement_entries',
          'payroll_statement_batches',
          'published_payslips',
          'payroll_runs',
        ])
          await manager.query('DELETE FROM ' + table + ' WHERE company_id=$1', [
            companyId,
          ]);
      });
      await db.getRepository(Company).delete(companyId);
      if (userIds.length)
        await db.getRepository(User).delete({ id: In(userIds) });
    }
    await app?.close();
  });

  async function actor(
    company: number,
    label: string,
    encoded: string,
    names: string[],
  ) {
    const email = 'bank-' + suffix + '-' + label + '@example.test';
    const user = await db.getRepository(User).save({
      email,
      password: encoded,
      user_no: 'bp' + suffix.slice(-10) + userIds.length,
      first_name: 'Fixture',
      last_name: label,
      phone: '+2557' + suffix.slice(-8) + userIds.length,
      status: 'active',
      user_type: 'COMPANY_USER',
      is_email_verified: true,
      auth_token_version: 1,
    });
    userIds.push(user.id);
    const member = await db.getRepository(CompanyUser).save({
      company_id: company,
      user_id: user.id,
      status: 'active',
      is_default: true,
    });
    const permissions = await db
      .getRepository(Permission)
      .findBy({ name: In(names) });
    expect(permissions).toHaveLength(names.length);
    const role = await db.getRepository(Role).save({
      name: 'FIXTURE_BANK_' + label.toUpperCase(),
      display_name: label,
      company_id: company,
      default_scope_type: 'company',
      permissions,
    });
    await db.getRepository(CompanyUserRole).save({
      company_user_id: member.id,
      role_id: role.id,
      scope_type: 'company',
    });
    const login = await call()
      .post('/api/auth/login')
      .send({ email, password })
      .expect(201);
    return {
      id: member.id,
      authorization: 'Bearer ' + String(login.body.access_token),
    };
  }

  it('reserves net bank salaries, releases one approved file and reconciles partial results, retries and returns', async () => {
    const company = await db.getRepository(Company).save({
      name: 'Synthetic employer',
      slug: 'pay-bank-' + suffix,
      status: 'active',
    });
    companyId = company.id;
    await provisionPayroll(db.manager, company, {
      mode: 'active',
      log: () => undefined,
    });
    const encoded = await hashPassword(password);
    const maker = await actor(company.id, 'maker', encoded, [
      'payroll:runs-process',
      'payroll:runs-approve',
      'payroll:payments-confirm',
    ]);
    const finance = await actor(company.id, 'finance', encoded, [
      'payroll:runs-approve',
      'payroll:runs-read',
      'payroll:runs-export',
    ]);
    const treasury = await actor(company.id, 'treasury', encoded, [
      'payroll:payments-confirm',
      'payroll:runs-read',
    ]);
    const [cash] = await db.query(
      'SELECT id FROM payroll_gl_accounts WHERE company_id=$1 AND code=$2',
      [company.id, 'BANK'],
    );
    const calendar = await db
      .getRepository(PayrollCalendar)
      .findOneByOrFail({ companyId: company.id });
    await db.getRepository(PayrollPeriod).delete({ companyId: company.id });
    const [dates] = generateMonthlyPeriods({
      startDate: '2026-11-01',
      endDate: '2026-11-30',
      paymentDay: 25,
      cutoffDay: 20,
    });
    const period = await db.getRepository(PayrollPeriod).save({
      ...dates,
      code: 'BANK-FIXTURE',
      sequence: 801,
      calendarId: calendar.id,
      companyId: company.id,
      status: PayrollPeriodStatusEnum.LOCKED,
    });

    const result = async (number: number, netSalary: string, hold?: string) => {
      const employee = await db.getRepository(Employee).save({
        company_id: company.id,
        employee_no: 'FIXTURE-PAY-' + number,
        first_name: 'Employee',
        last_name: String(number),
        gender: 'female',
        hire_date: period.startDate,
        employment_status: EmploymentStatusEnum.ACTIVE,
      });
      const bank = await db.getRepository(EmployeeBankAccount).save({
        employee_id: employee.id,
        account_name: 'Synthetic Beneficiary ' + number,
        account_number: '00000000200' + number,
        bank_code: 'SIM',
        bank_branch_code: '01',
        account_currency: 'TZS',
        verification_status: 'VERIFIED',
        verified_at: new Date(),
        verified_by_company_user_id: finance.id,
        is_primary: true,
      });
      const enrollment = await db
        .getRepository(EmployeePayrollEnrollment)
        .save({
          companyId: company.id,
          employeeId: employee.id,
          calendarId: calendar.id,
          paymentMethod: 'BANK_TRANSFER',
          salaryStructureCode: 'STR001',
          effectiveFrom: period.startDate,
          bankAccountId: bank.id,
          status: EmployeePayrollEnrollmentStatusEnum.ACTIVE,
        });
      const data: PayrollRunResult = {
        employeeId: employee.id,
        enrollmentId: enrollment.id,
        compensationVersionId: 1,
        compensationVersionIds: [1],
        currency: 'TZS',
        basicSalary: netSalary,
        grossSalary: netSalary,
        netSalary,
        totalDeductions: '0.00',
        employerContributions: '0.00',
        lines: [],
        journal: [],
        recoveries: [],
        report: {
          identity: {
            number: employee.employee_no!,
            name: 'Employee ' + number,
            hireDate: period.startDate,
            exitDate: null,
          },
          taxableIncome: '0.00',
          statutory: [],
          components: {},
          corrections: [],
        },
        ...(hold && {
          wageAdjustment: {
            hold: { id: 2147483647, amount: hold, reference: 'FIXTURE-HOLD' },
            releases: [],
            payable: '850.00',
          },
        }),
      };
      return { data, bank, employee };
    };
    const first = await result(1, '1000.00', '150.00');
    const second = await result(2, '500.00');
    const payroll = db.getRepository(PayrollRun);
    const run = await payroll.save({
      companyId: company.id,
      periodId: period.id,
      preparedBy: maker.id,
      status: 'LOCKED',
      fingerprint: 'synthetic-bank-payroll',
      results: [first.data, second.data],
    });
    for (const data of run.results) {
      const slip = await db.getRepository(PublishedPayslip).save({
        companyId: company.id,
        employeeId: data.employeeId,
        payrollRunId: run.id,
        reference: 'PAY-BANK-' + data.employeeId,
        approvalReference: 'SYNTHETIC',
        period: '2026-11',
        currency: data.currency,
        basicSalary: data.basicSalary,
        grossSalary: data.grossSalary,
        netSalary: data.netSalary,
        totalDeductions: data.totalDeductions,
        employerContributions: data.employerContributions,
        lines: data.lines,
        paymentStatus: 'PENDING',
        wageAdjustment: data.wageAdjustment,
      });
      data.publishedPayslipId = slip.id;
    }
    await payroll.save(run);
    const runPath = '/api/payroll/runs/periods/' + period.id;
    const valueDate = payrollBusinessDate();
    const manual = (reference: string) =>
      call()
        .post(runPath + '/settlements')
        .set('Authorization', treasury.authorization)
        .send({
          target: 'salary:' + first.employee.id,
          currency: 'TZS',
          kind: 'SETTLEMENT',
          amount: '100.00',
          date: valueDate,
          reference,
          evidence: 'Synthetic earlier transfer',
        });
    await manual('BEFORE-BATCH').expect(201);
    const funding = (
      await call()
        .post(root + '/funding-accounts')
        .set('Authorization', maker.authorization)
        .send({
          label: 'Synthetic operating account',
          bank_code: 'SIM',
          currency: 'TZS',
          account: '00000000123456',
          statement_source: 'FIXTURE FUNDING',
          gl_account_id: cash.id,
          max_batch_amount: '5000.00',
          max_line_amount: '2000.00',
          delimiter: ',',
          include_header: true,
          columns: [
            'LINE_REFERENCE',
            'BENEFICIARY_ACCOUNT',
            'BENEFICIARY_NAME',
            'BANK_CODE',
            'AMOUNT',
          ].map((field) => ({ field, label: field.toLowerCase() })),
        })
        .expect(201)
    ).body;
    const verify = (authorization: string) =>
      call()
        .post(root + '/funding-accounts/' + funding.id + '/verify')
        .set('Authorization', authorization)
        .send({ evidence: 'Synthetic bank layout acceptance' });
    await verify(maker.authorization).expect(403);
    await verify(finance.authorization).expect(201);
    const fundingList = await call()
      .get(root + '/funding-accounts')
      .set('Authorization', finance.authorization)
      .expect(200);
    expect(JSON.stringify(fundingList.body)).not.toContain('00000000123456');
    const create = (
      reference: string,
      employeeIds = [first.employee.id, second.employee.id],
    ) =>
      call()
        .post(root + '/periods/' + period.id + '/batches')
        .set('Authorization', maker.authorization)
        .send({
          funding_id: funding.id,
          employee_ids: employeeIds,
          reference,
          value_date: valueDate,
        });
    const decision = (
      id: number,
      action: string,
      version: number,
      auth: string,
    ) =>
      call()
        .post(root + '/batches/' + id + '/decision')
        .set('Authorization', auth)
        .send({
          action,
          expected_version: version,
          evidence: 'Synthetic independent decision',
        });
    const stale = (await create('STALE-DETAILS').expect(201)).body;
    await db
      .getRepository(EmployeeBankAccount)
      .update(second.bank.id, { account_number: '000000002099' });
    await decision(stale.id, 'APPROVE', 1, finance.authorization).expect(409);
    await decision(stale.id, 'CANCEL', 1, maker.authorization).expect(201);

    const loadBatch = async (id: number) => {
      const [row] = await db.query(
        'SELECT reference,file_hash,encrypted_file FROM payroll_payment_batches WHERE id=$1',
        [id],
      );
      return row as {
        reference: string;
        file_hash: string;
        encrypted_file: string;
      };
    };
    const release = async (id: number, reference: string) => {
      await decision(id, 'APPROVE', 1, maker.authorization).expect(403);
      await decision(id, 'APPROVE', 1, finance.authorization).expect(201);
      await decision(id, 'RELEASE', 2, maker.authorization).expect(403);
      await decision(id, 'RELEASE', 2, treasury.authorization).expect(201);
      const snapshot = await loadBatch(id);
      expect(isEncryptedField(snapshot.encrypted_file)).toBe(true);
      const file = await call()
        .get(root + '/batches/' + id + '/file')
        .set('Authorization', treasury.authorization)
        .expect(200);
      expect(createHash('sha256').update(file.text, 'utf8').digest('hex')).toBe(
        snapshot.file_hash,
      );
      const submit = () =>
        call()
          .post(root + '/batches/' + id + '/submitted')
          .set('Authorization', treasury.authorization)
          .send({
            bank_reference: reference,
            evidence: 'Fixture upload receipt',
            file_hash: snapshot.file_hash,
          });
      await submit().expect(201);
      await submit().expect(201);
      return file.text;
    };
    const batch = (await create('PAY-FIXTURE-1').expect(201)).body;
    expect((await create('PAY-FIXTURE-1').expect(201)).body.id).toBe(batch.id);
    await create('DOUBLE-SALARY').expect(409);
    await manual('RESERVED-BALANCE').expect(409);
    const csv = await release(batch.id, 'UPLOAD-FIXTURE-1');
    expect(csv).toContain(
      'PAY-FIXTURE-1-0001,000000002001,Synthetic Beneficiary 1,SIM,750.00',
    );
    expect(csv).toContain(
      'PAY-FIXTURE-1-0002,000000002099,Synthetic Beneficiary 2,SIM,500.00',
    );

    const record = (
      id: number,
      line_reference: string,
      kind: string,
      bank_reference: string,
      extra = {},
    ) =>
      call()
        .post(root + '/batches/' + id + '/results')
        .set('Authorization', treasury.authorization)
        .send({
          results: [
            {
              line_reference,
              kind,
              bank_reference,
              paid_on: valueDate,
              evidence: 'Synthetic bank result',
              ...extra,
            },
          ],
        });
    const imported = await call()
      .post(root + '/batches/' + batch.id + '/results-import')
      .set('Authorization', treasury.authorization)
      .send({
        csv: [
          'line_reference,kind,paid_on,bank_reference,evidence,amount',
          'PAY-FIXTURE-1-0002,CONFIRMED,' +
            valueDate +
            ',PARTIAL-SECOND,Synthetic result,200.00',
        ].join('\n'),
      })
      .expect(201);
    expect(imported.body.recorded).toBe(1);
    await create('PENDING-RETRY', [second.employee.id]).expect(409);
    await record(
      batch.id,
      'PAY-FIXTURE-1-0002',
      'REJECTED',
      'REJECTED-REST',
    ).expect(201);
    await call()
      .post(runPath + '/statements')
      .set('Authorization', treasury.authorization)
      .send({
        source: 'FIXTURE FUNDING',
        file_name: 'synthetic-statement.csv',
        csv:
          'payroll_number,currency,amount,payment_date,transaction_reference\nFIXTURE-PAY-1,TZS,750.00,' +
          valueDate +
          ',MATCHED-FIRST',
      })
      .expect(201);
    const [statement] = await db.query(
      'SELECT id FROM payroll_statement_batches WHERE company_id=$1 AND run_id=$2',
      [company.id, run.id],
    );
    const confirmation = () =>
      record(batch.id, 'PAY-FIXTURE-1-0001', 'CONFIRMED', 'MATCHED-FIRST', {
        amount: '750.00',
        statement_id: statement.id,
        line_number: 2,
      });
    expect((await confirmation().expect(201)).body.recorded).toBe(1);
    expect((await confirmation().expect(201)).body.recorded).toBe(0);
    const originalSlip = await db
      .getRepository(PublishedPayslip)
      .findOneByOrFail({ id: first.data.publishedPayslipId });
    expect(originalSlip.paymentStatus).toBe('PAID');

    const retry = (
      await create('RETRY-FIXTURE-2', [second.employee.id]).expect(201)
    ).body;
    expect(await release(retry.id, 'UPLOAD-FIXTURE-2')).toContain('SIM,300.00');
    await record(
      retry.id,
      'RETRY-FIXTURE-2-0001',
      'CONFIRMED',
      'RETRY-CONFIRMED',
      { amount: '300.00' },
    ).expect(201);
    await record(batch.id, 'PAY-FIXTURE-1-0001', 'RETURNED', 'RETURNED-FIRST', {
      original_reference: 'MATCHED-FIRST',
    }).expect(201);
    expect(
      (
        await record(
          batch.id,
          'PAY-FIXTURE-1-0001',
          'RETURNED',
          'RETURNED-FIRST',
          {
            original_reference: 'MATCHED-FIRST',
          },
        ).expect(201)
      ).body.recorded,
    ).toBe(0);
    const settings = app.get(NotificationAutomationSettingsService);
    const events = ['hr.payroll.bank_rejected', 'hr.payroll.bank_returned'];
    for (const code of events)
      await settings.save(company.id, treasury.id, code, {
        version: 0,
        enabled: true,
        audience: 'CUSTOM',
        companyMemberIds: [treasury.id],
        channels: [NotificationChannelEnum.IN_APP],
        slots: [{ offsetMinutes: 0 }],
      });
    const automation = app.get(NotificationAutomationService);
    await automation.run();
    await automation.run();
    const notices = await db.query(
      `SELECT event_key,action_url,receiver_company_user_id FROM notifications
      WHERE company_id=$1 AND event_key=ANY($2::text[]) ORDER BY event_key`,
      [company.id, events],
    );
    expect(notices).toEqual(
      events.map((event_key) => ({
        event_key,
        receiver_company_user_id: treasury.id,
        action_url: `/dashboard/payroll/activation?tab=periods&period=${period.id}`,
      })),
    );
    const workspace = await call()
      .get(root + '/periods/' + period.id)
      .set('Authorization', finance.authorization)
      .expect(200);
    expect(workspace.body.lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          line_reference: 'PAY-FIXTURE-1-0001',
          paid: '0.00',
          state: 'RETURNED',
        }),
        expect.objectContaining({
          line_reference: 'PAY-FIXTURE-1-0002',
          paid: '200.00',
          state: 'REJECTED',
        }),
        expect.objectContaining({
          line_reference: 'RETRY-FIXTURE-2-0001',
          paid: '300.00',
          state: 'PAID',
          retry_of: expect.any(Number),
        }),
      ]),
    );
    expect(workspace.body.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          bank_reference: 'MATCHED-FIRST',
          debit_account: 'SALARY_PAYABLE',
          credit_account: 'BANK',
        }),
        expect.objectContaining({
          bank_reference: 'RETURNED-FIRST',
          debit_account: 'BANK',
          credit_account: 'SALARY_PAYABLE',
        }),
      ]),
    );
    const report = await call()
      .get(root + '/periods/' + period.id + '/report.csv')
      .set('Authorization', finance.authorization)
      .expect(200);
    expect(report.text).toContain('RETRY-CONFIRMED');
    expect(report.text).not.toContain('000000002099');
  }, 180_000);
});
