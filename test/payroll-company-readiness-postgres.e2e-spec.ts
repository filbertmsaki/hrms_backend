import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource, In } from 'typeorm';
import { hashPassword } from '../src/common/utils/hash.util';
import { CompanyUserRole } from '../src/modules/companies/entities/company-user-role.entity';
import { CompanyUser } from '../src/modules/companies/entities/company-user.entity';
import { Company } from '../src/modules/companies/entities/company.entity';
import { Organization } from '../src/modules/companies/entities/organization.entity';
import { provisionPayroll } from '../src/modules/companies/templates/payroll';
import {
  EmployeeCompensationVersion,
  EmployeeCompensationVersionStatusEnum,
} from '../src/modules/hr/employee-movements/entities/employee-compensation-version.entity';
import { EmployeeBankAccount } from '../src/modules/hr/employees/entities/employee-bank-account.entity';
import { EmployeeIdentification } from '../src/modules/hr/employees/entities/employee-identification.entity';
import { EmployeeTaxDetails } from '../src/modules/hr/employees/entities/employee-tax-details.entity';
import { Employee } from '../src/modules/hr/employees/entities/employee.entity';
import { EmploymentStatusEnum } from '../src/modules/hr/employees/enums/employment-status.enum';
import { IdentificationTypeEnum } from '../src/modules/hr/employees/enums/identification-type.enum';
import { EmployeeStatutoryMembership } from '../src/modules/hr/payroll/entities/employee-payroll-enrollment.entities';
import {
  PayrollApprovalLevel,
  PayrollApprovalWorkflow,
} from '../src/modules/hr/payroll/entities/payroll-approval.entities';
import {
  PayrollCalendar,
  PayrollPeriod,
} from '../src/modules/hr/payroll/entities/payroll-calendar.entities';
import { PayrollPolicy } from '../src/modules/hr/payroll/entities/payroll-policy.entity';
import {
  PublishedPayslip,
  PublishedPayslipPaymentStatus,
} from '../src/modules/hr/payroll/entities/published-payslip.entity';
import { PayrollSettings } from '../src/modules/hr/payroll/entities/payroll-settings.entity';
import { SalaryGrade } from '../src/modules/hr/payroll/entities/salary-grade.entity';
import { SalaryStructure } from '../src/modules/hr/payroll/entities/salary-structure.entities';
import {
  StatutoryScheme,
  StatutorySchemeVersion,
  StatutoryTaxBand,
} from '../src/modules/hr/payroll/entities/statutory.entities';
import {
  PayrollApprovalWorkflowTypeEnum,
  PayrollApproverTypeEnum,
  PayrollFrequencyEnum,
  PayrollPeriodStatusEnum,
  SalaryStructureStatusEnum,
  StatutoryVersionStatusEnum,
} from '../src/modules/hr/payroll/payroll.enums';
import {
  generateFixedDayPeriods,
  generateMonthlyPeriods,
} from '../src/modules/hr/payroll/services/payroll-period-generator';
import * as payrollDates from '../src/modules/hr/payroll/services/payroll-setup.helpers';
import { Permission } from '../src/modules/permissions/entities/permission.entity';
import { Role } from '../src/modules/roles/entities/role.entity';
import { User } from '../src/modules/users/entities/user.entity';
import { createE2eApp } from './helpers/create-e2e-app';

describe('Independent payroll readiness for two employers (real Postgres)', () => {
  let app: INestApplication;
  let db: DataSource;
  let organization: Organization;
  const companyIds: number[] = [];
  const userIds: number[] = [];
  const suffix = String(Date.now());
  const password = 'PayrollReplay!2026';
  const start = '2026-11-01';
  const enrollments = '/api/payroll/enrollments';
  const activation = '/api/payroll/activation';
  const payments = '/api/payroll/payments';
  const http = () => request(app.getHttpServer() as App);
  const post = (path: string, token: string, body: object = {}) =>
    http().post(path).set('Authorization', token).send(body);
  const get = (path: string, token: string) =>
    http().get(path).set('Authorization', token);
  const created = async (response: ReturnType<typeof post>) => {
    const { status, body } = await response;
    expect({
      status,
      ...(status !== 201 && {
        error: body.message,
        checks: body.validation?.checks?.filter(
          ({ severity, passed }: { severity: string; passed: boolean }) =>
            severity === 'ERROR' && !passed,
        ),
      }),
    }).toEqual({ status: 201 });
    return body;
  };

  beforeAll(async () => {
    process.env.FIELD_ENCRYPTION_KEYS =
      'fixture:' + Buffer.alloc(32, 17).toString('base64');
    process.env.FIELD_ENCRYPTION_ACTIVE_KEY = 'fixture';
    app = await createE2eApp();
    db = app.get(DataSource);
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    try {
      if (companyIds.length) {
        await db.transaction(async (manager) => {
          const immutableTables = {
            payroll_payment_batch_events:
              'payroll_payment_batch_event_immutable',
            payroll_ledger_lines: 'payroll_ledger_line_immutable',
            payroll_ledger_journals: 'payroll_ledger_journal_immutable',
          };
          for (const [table, trigger] of Object.entries(immutableTables))
            await manager.query(
              `ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`,
            );
          for (const table of [
            'payroll_payment_batch_events',
            'payroll_payment_batch_lines',
            'payroll_payment_batches',
            'payroll_funding_accounts',
            'payroll_ledger_lines',
            'payroll_ledger_journals',
            'payroll_ledger_issues',
            'payroll_ledger_periods',
            'payroll_ledger_settings',
            'payroll_settlement_entries',
            'published_payslips',
            'payroll_runs',
            'employee_payroll_enrollments',
            'payroll_approval_levels',
          ])
            await manager.query(
              `DELETE FROM ${table} WHERE company_id=ANY($1::int[])`,
              [companyIds],
            );
          await manager.getRepository(Company).delete({ id: In(companyIds) });
          for (const [table, trigger] of Object.entries(immutableTables))
            await manager.query(
              `ALTER TABLE ${table} ENABLE TRIGGER ${trigger}`,
            );
        });
      }
      if (userIds.length)
        await db.getRepository(User).delete({ id: In(userIds) });
      if (organization)
        await db.getRepository(Organization).delete(organization.id);
    } finally {
      await app?.close();
    }
  });

  async function actor(
    companyId: number,
    name: string,
    encoded: string,
    grants: string[],
  ) {
    const email = `payroll-replay-${suffix}-${companyId}-${name}@example.test`;
    const user = await db.getRepository(User).save({
      email,
      password: encoded,
      user_no: `pr-${suffix.slice(-7)}-${companyId}-${name}`,
      first_name: name,
      last_name: 'Fixture',
      phone: '+2557' + suffix.slice(-7) + userIds.length,
      status: 'active',
      user_type: 'COMPANY_USER',
      is_email_verified: true,
      auth_token_version: 1,
    });
    userIds.push(user.id);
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
      company_id: companyId,
      name: `PAYROLL_REPLAY_${name.toUpperCase()}`,
      display_name: name,
      default_scope_type: 'company',
      permissions,
    });
    await db.getRepository(CompanyUserRole).save({
      company_user_id: membership.id,
      role_id: role.id,
      scope_type: 'company',
    });
    const { body } = await http()
      .post('/api/auth/login')
      .send({ email, password, company_id: companyId })
      .expect(201);
    return { token: 'Bearer ' + body.access_token, id: membership.id };
  }

  async function employer(currency: 'TZS' | 'USD', encoded: string) {
    const weekly = currency === 'USD';
    const frequency = weekly
      ? PayrollFrequencyEnum.WEEKLY
      : PayrollFrequencyEnum.MONTHLY;
    const end = weekly ? '2026-11-07' : '2026-11-30';
    const company = await db.getRepository(Company).save({
      name: `Payroll readiness ${currency}`,
      slug: `payroll-replay-${suffix}-${currency.toLowerCase()}`,
      organization_id: organization.id,
      status: 'active',
      metadata: { legal: { address: 'Fixture address' } },
    });
    const companyId = company.id;
    companyIds.push(companyId);
    await db.query(
      "INSERT INTO leave_statutory_company_settings(company_id,default_jurisdiction_code) VALUES ($1,'TZ-MAINLAND')",
      [companyId],
    );
    await provisionPayroll(db.manager, company, {
      mode: 'active',
      log: () => undefined,
      overrides: { payroll: { employerSector: 'PRIVATE' } },
    });
    const maker = await actor(companyId, 'maker', encoded, [
      'payroll:profiles',
      'payroll:activate',
      'payroll:runs-process',
      'payroll:runs-approve',
      'payroll:runs-read',
    ]);
    const checker = await actor(companyId, 'checker', encoded, [
      'company_dashboard:read',
      'payroll:runs-approve',
      'payroll:runs-lock',
      'payroll:runs-close',
      'payroll:runs-read',
      'payroll:runs-export',
    ]);
    const treasury = await actor(companyId, 'treasury', encoded, [
      'payroll:payments-confirm',
      'payroll:runs-read',
    ]);
    for (const [workflowType, name] of [
      [PayrollApprovalWorkflowTypeEnum.EMPLOYEE_ENROLLMENT, 'Enrollment'],
      [PayrollApprovalWorkflowTypeEnum.PAYROLL_RUN, 'Approval'],
    ] as const) {
      const workflows = db.getRepository(PayrollApprovalWorkflow);
      const workflow =
        (await workflows.findOneBy({ companyId, workflowType })) ??
        (await workflows.save({
          companyId,
          workflowType,
          name,
          isActive: true,
        }));
      const levels = db.getRepository(PayrollApprovalLevel);
      await levels.delete({ workflowId: workflow.id });
      await workflows.update(workflow.id, { isActive: true });
      await levels.save({
        companyId,
        workflowId: workflow.id,
        levelOrder: 1,
        name,
        approverType: PayrollApproverTypeEnum.USER,
        companyUserId: checker.id,
      });
    }
    await db.query(
      'INSERT INTO payroll_ledger_settings(company_id,starts_on,configured_by) VALUES ($1,$2,$3)',
      [companyId, start, checker.id],
    );
    await db.query(
      'INSERT INTO payroll_ledger_periods(company_id,month_start,opened_by) VALUES ($1,$2,$3)',
      [companyId, start, checker.id],
    );
    await db.getRepository(PayrollSettings).update(
      { companyId },
      {
        currency,
        financialYearStartMonth: weekly ? 7 : 1,
      },
    );
    await db
      .getRepository(PayrollPolicy)
      .update({ companyId }, { effectiveFrom: start });
    if (weekly)
      await db.getRepository(SalaryGrade).update(
        { companyId, code: 'G01' },
        {
          currency,
          minimumAmount: '1000.00',
          midpointAmount: '3000.00',
          maximumAmount: '5000.00',
        },
      );
    const structures = db.getRepository(SalaryStructure);
    await structures.update(
      { companyId, code: 'STR001' },
      {
        effectiveFrom: start,
        status: SalaryStructureStatusEnum.ACTIVE,
        currency,
        frequency,
        ...(weekly && { minimumBasic: '1000.00', maximumBasic: '5000.00' }),
      },
    );
    const calendars = db.getRepository(PayrollCalendar);
    const calendar = await calendars.findOneByOrFail({ companyId });
    await calendars.update(calendar.id, {
      startDate: start,
      endDate: end,
      frequency,
    });
    const periods = db.getRepository(PayrollPeriod);
    await periods.delete({ companyId });
    const [dates] = weekly
      ? generateFixedDayPeriods({
          startDate: start,
          endDate: end,
          days: 7,
          paymentDay: 7,
          cutoffDay: 6,
        })
      : generateMonthlyPeriods({
          startDate: start,
          endDate: end,
          paymentDay: 30,
          cutoffDay: 27,
        });
    const period = await periods.save({
      ...dates,
      companyId,
      calendarId: calendar.id,
    });

    // Use a deliberately simple synthetic tax band to calculate expected amounts independently.
    const schemes = db.getRepository(StatutoryScheme);
    await schemes.update({ companyId }, { isActive: true });
    const versions = db.getRepository(StatutorySchemeVersion);
    await versions.update(
      { companyId },
      {
        effectiveFrom: start,
        status: StatutoryVersionStatusEnum.APPROVED,
        requiresVerification: false,
      },
    );
    const paye = await schemes.findOneByOrFail({ companyId, code: 'PAYE' });
    const payeVersion = await versions.findOneByOrFail({
      companyId,
      schemeId: paye.id,
    });
    const band = {
      lowerBound: '0.00',
      upperBound: null,
      fixedAmount: '0.00',
      rate: '10.00',
    };
    const bands = db.getRepository(StatutoryTaxBand);
    await bands.delete({ companyId, schemeVersionId: payeVersion.id });
    await bands.save({
      ...band,
      companyId,
      schemeVersionId: payeVersion.id,
      sequence: 1,
    });
    if (weekly) {
      await versions.update(
        { companyId },
        {
          payCycleRules: [
            { frequency, method: 'PER_PAY_RUN', baseCeiling: null, bands: [] },
          ],
        },
      );
      await versions.update(payeVersion.id, {
        payCycleRules: [
          {
            frequency,
            method: 'PER_PAY_RUN',
            baseCeiling: null,
            bands: [band],
          },
        ],
      });
    }

    const employee = await db.getRepository(Employee).save({
      company_id: companyId,
      employee_no: 'WORKER-01',
      first_name: currency,
      last_name: 'Fixture',
      gender: 'female',
      hire_date: start,
      employment_status: EmploymentStatusEnum.ACTIVE,
    });
    const accountNumber = weekly ? '000000000002' : '000000000001';
    const bank = await db.getRepository(EmployeeBankAccount).save({
      employee_id: employee.id,
      bank_name: 'Fixture Bank',
      bank_code: 'SIM',
      account_name: employee.first_name + ' Fixture',
      account_number: accountNumber,
      account_currency: currency,
      effective_from: start,
      is_primary: true,
      verification_status: 'VERIFIED',
      verified_at: new Date(),
      verified_by_company_user_id: checker.id,
    });
    await db.getRepository(EmployeeIdentification).save({
      employee_id: employee.id,
      identification_type: IdentificationTypeEnum.TAX_ID,
      identification_number: weekly ? '123456782' : '123456781',
      is_verified: true,
    });
    await db.getRepository(EmployeeTaxDetails).save({
      companyId,
      employeeId: employee.id,
      taxResidencyCode: 'RESIDENT',
      employmentTaxCategory: 'PRIMARY_EMPLOYMENT',
      effectiveFrom: start,
    });
    await db.getRepository(EmployeeStatutoryMembership).save({
      companyId,
      employeeId: employee.id,
      schemeCode: 'NSSF',
      membershipNumber: 'NSSF-' + currency,
      verificationReference: 'Synthetic evidence',
      verifiedAt: new Date(),
      verifiedByCompanyUserId: checker.id,
      effectiveFrom: start,
    });
    const salary = await db.getRepository(EmployeeCompensationVersion).save({
      companyId,
      employeeId: employee.id,
      baseSalary: weekly ? '3000.00' : '500000.00',
      currency,
      salaryStructureCode: 'STR001',
      effectiveFrom: start,
      status: EmployeeCompensationVersionStatusEnum.ACTIVE,
      approvedByCompanyUserId: checker.id,
    });
    const draft = (
      await post(enrollments, maker.token, {
        employee_id: employee.id,
        effective_from: start,
        compensation_version_id: salary.id,
      }).expect(201)
    ).body;
    await created(
      post(`${enrollments}/${draft.id}/submit`, maker.token, {
        expected_version: draft.version,
      }),
    );
    await created(post(`${enrollments}/${draft.id}/approve`, checker.token));
    const active = await created(
      post(`${activation}/enrollments/${draft.id}/activate`, maker.token),
    );
    expect(active.status).toBe('ACTIVE');
    await created(post(`${activation}/periods/${period.id}/open`, maker.token));
    return {
      companyId,
      currency,
      maker,
      checker,
      treasury,
      calendar,
      period,
      employee,
      bank,
      accountNumber,
      salary,
      enrollmentId: draft.id,
      path: '/api/payroll/runs/periods/' + period.id,
    };
  }

  it('calculates, seals, pays and closes each currency without sharing company data', async () => {
    const businessDate = jest
      .spyOn(payrollDates, 'payrollBusinessDate')
      .mockReturnValue('2026-11-30');
    organization = await db.getRepository(Organization).save({
      name: 'Payroll readiness fixtures',
      slug: 'payroll-replay-' + suffix,
      status: 'active',
    });
    const encoded = await hashPassword(password);
    const monthly = await employer('TZS', encoded);
    const weekly = await employer('USD', encoded);
    await post(weekly.path + '/calculate', monthly.maker.token, {
      expected_version: 0,
    }).expect(404);

    for (const [assignment, foreignId, constraint] of [
      [
        'employee_id=$1, bank_account_id=NULL, compensation_version_id=NULL',
        weekly.employee.id,
        'FK_payroll_enrollment_employee_owner',
      ],
      [
        'calendar_id=$1',
        weekly.calendar.id,
        'FK_payroll_enrollment_calendar_owner',
      ],
      [
        'bank_account_id=$1',
        weekly.bank.id,
        'FK_payroll_enrollment_bank_owner',
      ],
      [
        'compensation_version_id=$1',
        weekly.salary.id,
        'FK_payroll_enrollment_compensation_owner',
      ],
    ] as const)
      await expect(
        db.query(
          `UPDATE employee_payroll_enrollments SET ${assignment} WHERE id=$2`,
          [foreignId, monthly.enrollmentId],
        ),
      ).rejects.toMatchObject({ driverError: { code: '23503', constraint } });

    const calculate = ({ path, maker }: typeof monthly) =>
      post(path + '/calculate', maker.token, { expected_version: 0 });
    const [attempt, retry, usd] = await Promise.all([
      calculate(monthly),
      calculate(monthly),
      calculate(weekly),
    ]);
    expect([attempt, retry].map(({ status }) => status).sort()).toEqual([
      201, 409,
    ]);
    expect({
      status: usd.status,
      ...(usd.status !== 201 && { error: usd.body.message }),
    }).toEqual({ status: 201 });
    const tzs = attempt.status === 201 ? attempt.body : retry.body;
    await expect(
      db.query('UPDATE payroll_runs SET period_id=$1 WHERE id=$2', [
        weekly.period.id,
        tzs.id,
      ]),
    ).rejects.toMatchObject({
      driverError: { code: '23503', constraint: 'FK_payroll_run_period_owner' },
    });
    await expect(
      db.query(
        `INSERT INTO employee_payroll_period_inputs
           (company_id,employee_id,period_id,source_period_id,component_code,amount,reason,status,requested_by)
         VALUES ($1,$2,$3,$4,'BASIC',1,'Fixture with a foreign source period','DRAFT',$5)`,
        [
          monthly.companyId,
          monthly.employee.id,
          monthly.period.id,
          weekly.period.id,
          monthly.maker.id,
        ],
      ),
    ).rejects.toMatchObject({
      driverError: {
        code: '23503',
        constraint: 'FK_payroll_input_source_period_owner',
      },
    });

    const replay = [
      {
        fixture: monthly,
        run: tzs,
        gross: '500000.00',
        net: '405000.00',
        deductions: '95000.00',
        employerCosts: '52500.00',
        accrual: '647500.00',
        fiscalStart: '2026-01-01',
      },
      {
        fixture: weekly,
        run: usd.body,
        gross: '700.00',
        net: '567.00',
        deductions: '133.00',
        employerCosts: '73.50',
        accrual: '906.50',
        fiscalStart: '2026-07-01',
      },
    ];
    for (const {
      fixture,
      run,
      gross,
      net,
      deductions,
      employerCosts,
      accrual,
      fiscalStart,
    } of replay) {
      const {
        companyId,
        currency,
        path,
        employee,
        maker,
        checker,
        treasury,
        period,
      } = fixture;
      businessDate.mockReturnValue('2026-11-30');
      expect(run.results).toEqual([
        expect.objectContaining({
          employeeId: employee.id,
          currency,
          grossSalary: gross,
          netSalary: net,
          totalDeductions: deductions,
          employerContributions: employerCosts,
        }),
      ]);
      expect(run.reportContext.settings.financialYear.from).toBe(fiscalStart);
      const approval = { expected_version: run.version };
      await post(path + '/approve', maker.token, approval).expect(403);
      const approved = await created(
        post(path + '/approve', checker.token, approval),
      );
      const locked = await created(
        post(path + '/lock', checker.token, {
          expected_version: approved.version,
        }),
      );
      const close = () =>
        post(path + '/close', checker.token, {
          expected_version: locked.version,
        });
      await close().expect(409);

      const [cash] = await db.query(
        "SELECT id FROM payroll_gl_accounts WHERE company_id=$1 AND code='BANK'",
        [companyId],
      );
      const funding = await created(
        post(payments + '/funding-accounts', maker.token, {
          label: 'Synthetic operating account',
          bank_code: 'SIM',
          currency,
          account: '00000000123456',
          statement_source: 'FIXTURE FUNDING',
          gl_account_id: cash.id,
          max_batch_amount: '1000000.00',
          max_line_amount: '1000000.00',
          delimiter: ',',
          include_header: true,
          columns: [
            'LINE_REFERENCE',
            'BENEFICIARY_ACCOUNT',
            'BENEFICIARY_NAME',
            'BANK_CODE',
            'AMOUNT',
          ].map((field) => ({ field, label: field.toLowerCase() })),
        }),
      );
      await post(
        `${payments}/funding-accounts/${funding.id}/verify`,
        checker.token,
        {
          evidence: 'Synthetic bank layout acceptance',
        },
      ).expect(201);
      const valueDate = period.paymentDate;
      businessDate.mockReturnValue(valueDate);
      const batchFor = (reference: string) =>
        post(`${payments}/periods/${period.id}/batches`, maker.token, {
          funding_id: funding.id,
          employee_ids: [employee.id],
          reference,
          value_date: valueDate,
        });
      const batch = await created(batchFor('PAY-REPLAY'));
      expect((await batchFor('PAY-REPLAY').expect(201)).body.id).toBe(batch.id);
      await batchFor('DUPLICATE-SALARY').expect(409);
      const batchPath = `${payments}/batches/${batch.id}`;
      const decision = (
        action: string,
        expected_version: number,
        token: string,
      ) =>
        post(batchPath + '/decision', token, {
          action,
          expected_version,
          evidence: 'Fixture independent decision',
        });
      await decision('APPROVE', 1, maker.token).expect(403);
      await created(decision('APPROVE', 1, checker.token));
      await created(decision('RELEASE', 2, treasury.token));
      const other = fixture === monthly ? weekly : monthly;
      await get(batchPath + '/file', other.treasury.token).expect(404);
      const csv = (await get(batchPath + '/file', treasury.token).expect(200))
        .text;
      expect(csv).toContain(
        `PAY-REPLAY-0001,${fixture.accountNumber},${currency} Fixture,SIM,${net}`,
      );
      expect(csv).not.toContain(other.accountNumber);
      const [release] = await db.query(
        'SELECT file_hash FROM payroll_payment_batches WHERE company_id=$1 AND id=$2',
        [companyId, batch.id],
      );
      await post(batchPath + '/submitted', treasury.token, {
        bank_reference: 'UPLOAD-REPLAY',
        evidence: 'Synthetic upload receipt',
        file_hash: release.file_hash,
      }).expect(201);
      const results = () =>
        post(batchPath + '/results-import', treasury.token, {
          csv: [
            'line_reference,kind,paid_on,bank_reference,evidence,amount',
            `PAY-REPLAY-0001,CONFIRMED,${valueDate},RESULT-REPLAY,Synthetic result,${net}`,
          ].join('\n'),
        });
      expect((await created(results())).recorded).toBe(1);
      expect((await created(results())).recorded).toBe(0);
      await created(close());
      expect(
        (
          await db
            .getRepository(PayrollPeriod)
            .findOneByOrFail({ id: period.id })
        ).status,
      ).toBe(PayrollPeriodStatusEnum.CLOSED);

      const [settlement] = await db.query(
        `SELECT count(*)::int AS count, sum(amount)::text AS total
         FROM payroll_settlement_entries WHERE company_id=$1 AND run_id=$2 AND target=$3`,
        [companyId, run.id, 'salary:' + employee.id],
      );
      expect(settlement).toEqual({ count: 1, total: net });
      const payslip = await db.getRepository(PublishedPayslip).findOneByOrFail({
        companyId,
        payrollRunId: run.id,
        employeeId: employee.id,
      });
      expect(payslip).toMatchObject({
        currency,
        netSalary: net,
        paymentStatus: PublishedPayslipPaymentStatus.PAID,
      });
      await expect(
        db.query('UPDATE published_payslips SET employee_id=$1 WHERE id=$2', [
          other.employee.id,
          payslip.id,
        ]),
      ).rejects.toMatchObject({
        driverError: { code: '23503', constraint: 'FK_payslip_employee_owner' },
      });
      const journal = await db.query(
        `SELECT j.source_kind, j.currency, sum(l.debit)::text AS debit, sum(l.credit)::text AS credit
          FROM payroll_ledger_journals j JOIN payroll_ledger_lines l
            ON (l.company_id,l.journal_id)=(j.company_id,j.id)
          WHERE j.company_id=$1 GROUP BY j.id ORDER BY j.source_kind`,
        [companyId],
      );
      expect(journal).toEqual([
        { source_kind: 'RUN', currency, debit: accrual, credit: accrual },
        { source_kind: 'RUN_CASH', currency, debit: net, credit: net },
      ]);
      await get(path + '/report.xlsx', other.checker.token).expect(404);
      await get(path + '/report.xlsx', checker.token)
        .expect(200)
        .expect('Content-Type', /spreadsheetml/);
    }
  }, 120_000);
});
