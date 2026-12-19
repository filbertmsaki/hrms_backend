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
import { EmployeeIdentification } from '../src/modules/hr/employees/entities/employee-identification.entity';
import { EmploymentStatusEnum } from '../src/modules/hr/employees/enums/employment-status.enum';
import { IdentificationTypeEnum } from '../src/modules/hr/employees/enums/identification-type.enum';
import { EmployeeTaxDetails } from '../src/modules/hr/employees/entities/employee-tax-details.entity';
import { EmployeeCompensationVersion } from '../src/modules/hr/employee-movements/entities/employee-compensation-version.entity';
import {
  EmployeePayrollEnrollment,
  EmployeeStatutoryMembership,
} from '../src/modules/hr/payroll/entities/employee-payroll-enrollment.entities';
import {
  PayrollCalendar,
  PayrollPeriod,
} from '../src/modules/hr/payroll/entities/payroll-calendar.entities';
import type {
  OpeningObligationBatchDto,
  OpeningObligationLineDto,
} from '../src/modules/hr/payroll/opening-balances/opening-obligation.dto';
import {
  EmployeePayrollEnrollmentStatusEnum,
  PayrollPeriodStatusEnum,
} from '../src/modules/hr/payroll/payroll.enums';
import { PayrollArrearsService } from '../src/modules/hr/payroll/services/payroll-arrears.service';
import { PayrollMoney } from '../src/modules/hr/payroll/services/payroll-money.util';
import { generateMonthlyPeriods } from '../src/modules/hr/payroll/services/payroll-period-generator';
import { NotificationSourcesService } from '../src/modules/notifications/automation/notification-sources.service';
import { Permission } from '../src/modules/permissions/entities/permission.entity';
import { User } from '../src/modules/users/entities/user.entity';
import { createE2eApp } from './helpers/create-e2e-app';

describe('Payroll cutover (real Postgres)', () => {
  let app: INestApplication;
  let db: DataSource;
  let company: Company;
  let other: Company;
  const users: number[] = [];
  const suffix = Date.now().toString();
  const password = 'OpeningObligationFixture!927';
  const root = '/api/opening-balances/obligations';
  const call = () => request(app.getHttpServer() as App);

  async function login(
    tenant: number,
    label: string,
    grants: string[],
    encoded: string,
  ) {
    const email = `cutover-${label}-${suffix}@example.test`;
    const person = await db.getRepository(User).save({
      email,
      user_no: `cut-${suffix.slice(-9)}-${label}`,
      first_name: 'OpeningObligation',
      last_name: label,
      phone: '+2557' + suffix.slice(-8) + users.length,
      password: encoded,
      status: 'active',
      user_type: 'COMPANY_USER',
      is_email_verified: true,
      auth_token_version: 1,
    });
    users.push(person.id);
    const member = await db.getRepository(CompanyUser).save({
      company_id: tenant,
      user_id: person.id,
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
    const result = await call()
      .post('/api/auth/login')
      .send({ email, password })
      .expect(201);
    return {
      id: member.id,
      token: `Bearer ${result.body.access_token as string}`,
    };
  }

  beforeAll(async () => {
    process.env.FIELD_ENCRYPTION_KEYS =
      'cutover-test:' + Buffer.alloc(32, 38).toString('base64');
    process.env.FIELD_ENCRYPTION_ACTIVE_KEY = 'cutover-test';
    app = await createE2eApp();
    db = app.get(DataSource);
    [company, other] = await db.getRepository(Company).save([
      {
        name: 'Fictional legacy payroll',
        slug: `cutover-${suffix}`,
        status: 'active',
      },
      {
        name: 'Fictional unrelated company',
        slug: `other-cutover-${suffix}`,
        status: 'active',
      },
    ]);
    await provisionPayroll(db.manager, company, {
      mode: 'active',
      log: () => undefined,
      overrides: { payroll: { employerSector: 'PRIVATE' } },
    });
  });

  afterAll(async () => {
    try {
      if (db?.isInitialized && company)
        await db.transaction(async (manager) => {
          for (const [table, trigger] of [
            [
              'payroll_opening_obligation_remittances',
              'payroll_cutover_remittance_immutable',
            ],
            [
              'payroll_wage_release_receipts',
              'payroll_wage_release_receipt_immutable',
            ],
            [
              'payroll_arrears_allocations',
              'payroll_arrears_allocation_immutable',
            ],
            ['payroll_ledger_lines', 'payroll_ledger_line_immutable'],
            ['payroll_ledger_journals', 'payroll_ledger_journal_immutable'],
          ]) {
            const [{ exists }] = await manager.query<{ exists: boolean }[]>(
              `SELECT EXISTS(SELECT 1 FROM pg_trigger WHERE tgrelid=$1::regclass AND tgname=$2)`,
              [table, trigger],
            );
            if (exists)
              await manager.query(
                `ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`,
              );
            await manager.query(`DELETE FROM ${table} WHERE company_id=$1`, [
              company.id,
            ]);
            if (exists)
              await manager.query(
                `ALTER TABLE ${table} ENABLE TRIGGER ${trigger}`,
              );
          }
          for (const table of [
            'payroll_deduction_allocations',
            'payroll_wage_adjustments',
            'payroll_arrears',
            'payroll_employee_deductions',
            'payroll_opening_obligation_lines',
            'payroll_opening_obligation_batches',
            'payroll_deduction_categories',
            'payroll_arrears_policies',
            'payroll_ledger_periods',
            'payroll_ledger_settings',
            'payroll_audit_logs',
            'published_payslips',
            'payroll_settlement_entries',
            'payroll_runs',
          ])
            await manager.query(`DELETE FROM ${table} WHERE company_id=$1`, [
              company.id,
            ]);
        });
      if (company)
        await db
          .getRepository(Company)
          .delete({ id: In([company.id, other.id]) });
      if (users.length) await db.getRepository(User).delete({ id: In(users) });
    } finally {
      await app?.close();
    }
  });

  it('validates, posts once, reconciles opening liabilities, and carries balances into the first pay period', async () => {
    const encoded = await hashPassword(password);
    const maker = await login(
      company.id,
      'maker',
      [
        'payroll:accounting',
        'payroll:runs-approve',
        'payroll:payslips',
        'payroll:runs-process',
        'payroll:inputs',
      ],
      encoded,
    );
    const reviewer = await login(
      company.id,
      'review',
      [
        'payroll:runs-approve',
        'payroll:payments-confirm',
        'payroll:workflow-manage',
        'payroll:inputs-approve',
      ],
      encoded,
    );
    const outsider = await login(
      other.id,
      'other',
      ['payroll:accounting', 'payroll:runs-approve'],
      encoded,
    );
    const viewer = await login(
      company.id,
      'self',
      ['payroll:payslips-self'],
      encoded,
    );
    const employee = await db.getRepository(Employee).save({
      company_id: company.id,
      company_user_id: viewer.id,
      employee_no: 'LEGACY-001',
      first_name: 'Sandra',
      last_name: 'Fictional',
      gender: 'female',
      hire_date: '2025-01-01',
      employment_status: EmploymentStatusEnum.ACTIVE,
    });
    await db.getRepository(EmployeeIdentification).save({
      employee_id: employee.id,
      identification_type: IdentificationTypeEnum.TAX_ID,
      identification_number: '999000777',
      is_verified: true,
    });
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
      companyId: company.id,
      calendarId: calendar.id,
      code: 'NOV-CUTOVER',
      sequence: 1,
      status: PayrollPeriodStatusEnum.OPEN,
    });
    await db.query(
      'UPDATE payroll_settings SET opening_period_start=NULL,payroll_approval_required=false WHERE company_id=$1',
      [company.id],
    );
    await db.query(
      `UPDATE payroll_approval_workflows SET is_active=false WHERE company_id=$1 AND workflow_type='PAYROLL_RUN'`,
      [company.id],
    );
    await db.query(
      `UPDATE salary_structures SET status='ACTIVE' WHERE (company_id,code)=($1,'STR001')`,
      [company.id],
    );
    await db.query(
      `UPDATE statutory_schemes SET is_active=true WHERE company_id=$1 AND code<>'PSSSF'`,
      [company.id],
    );
    await db.query(
      `UPDATE statutory_scheme_versions v SET status='APPROVED',requires_verification=false,approved_by_company_user_id=$2,approved_at=now()
      FROM statutory_schemes s WHERE (s.company_id,s.id)=(v.company_id,v.scheme_id) AND s.company_id=$1 AND s.is_active`,
      [company.id, reviewer.id],
    );
    const compensation = await db
      .getRepository(EmployeeCompensationVersion)
      .save({
        companyId: company.id,
        employeeId: employee.id,
        baseSalary: '475000.00',
        currency: 'TZS',
        salaryStructureCode: 'STR001',
        effectiveFrom: period.startDate,
      });
    await db.getRepository(EmployeePayrollEnrollment).save({
      companyId: company.id,
      employeeId: employee.id,
      calendarId: calendar.id,
      compensationVersionId: compensation.id,
      salaryStructureCode: 'STR001',
      paymentMethod: 'CASH',
      effectiveFrom: period.startDate,
      status: EmployeePayrollEnrollmentStatusEnum.ACTIVE,
    });
    await db.getRepository(EmployeeTaxDetails).save({
      companyId: company.id,
      employeeId: employee.id,
      taxResidencyCode: 'RESIDENT',
      employmentTaxCategory: 'PRIMARY_EMPLOYMENT',
      effectiveFrom: period.startDate,
    });
    await db.getRepository(EmployeeStatutoryMembership).save({
      companyId: company.id,
      employeeId: employee.id,
      schemeCode: 'NSSF',
      membershipNumber: 'NSSF-FICTIONAL-01',
      verifiedAt: new Date(),
      verificationReference: 'Fictional NSSF registration',
      verifiedByCompanyUserId: reviewer.id,
      effectiveFrom: period.startDate,
    });
    const accounts = new Map(
      (
        await db.query<{ id: number; code: string }[]>(
          'SELECT id,code FROM payroll_gl_accounts WHERE company_id=$1',
          [company.id],
        )
      ).map(({ code, id }) => [code, id]),
    );
    function account(code: string) {
      return accounts.get(code)!;
    }
    const [category] = await db.query<{ id: number }[]>(
      `INSERT INTO payroll_deduction_categories(company_id,code,name,description,
      component_code,authority_reference,effective_from,status,calculation,period_maximum,aggregate_percent,protected_net,
      priority,requires_document,requires_consent,carry_forward,prepared_by,approved_by)
      VALUES($1,'LEGACY','Legacy recovery','Fictional opening recovery','OVERPAYMENT','Fixture agreement','2026-01-01','APPROVED',
        'FIXED',1000,50,0,1,false,false,true,$2,$3) RETURNING id`,
      [company.id, maker.id, reviewer.id],
    );
    await db.query(
      `INSERT INTO payroll_arrears_policies(company_id,jurisdiction,effective_from,automatic_salary,treatment_reference,configured_by)
      VALUES($1,'TZ_MAINLAND','2026-01-01',true,'Fictional reference',$2)`,
      [company.id, reviewer.id],
    );
    await call()
      .post('/api/payroll/ledger/periods')
      .set('Authorization', maker.token)
      .send({ month_start: '2026-11-01' })
      .expect(201);

    const base = { currency: 'TZS', source_on: '2026-10-31' };
    const employeePeriod = {
      ...base,
      employee_id: employee.id,
      start_period_id: period.id,
      authority_reference: 'Synthetic signed case',
    };
    const ytd = {
      basic: '1000.00',
      taxable: '1000.00',
      paye: '100.00',
      employee_contributions: '50.00',
      employer_contributions: '50.00',
      deductions: '150.00',
      net: '850.00',
    };
    const historical = {
      ...base,
      kind: 'YTD',
      source_reference: 'LEGACY-OCT',
      coverage_from: '2026-10-01',
      amount: '1000.00',
      employee_id: employee.id,
      ytd,
    };
    const lines: OpeningObligationLineDto[] = [
      {
        ...base,
        kind: 'STATUTORY',
        source_reference: 'PAYE-OCT',
        amount: '100.00',
        due_on: '2026-11-08',
        scheme_code: 'PAYE',
        account_id: account('PAYE_PAYABLE'),
        authority_reference: 'Fictional statutory schedule',
      },
      {
        ...employeePeriod,
        kind: 'HOLD',
        source_reference: 'HOLD-OCT',
        amount: '50.00',
        due_on: '2026-11-30',
        account_id: account('SALARY_PAYABLE'),
      },
      {
        ...employeePeriod,
        kind: 'ARREARS',
        source_reference: 'ARREARS-OCT',
        amount: '25.00',
        earning_code: 'BASIC',
        component_code: 'ARREARS',
        account_id: account('SALARY_PAYABLE'),
      },
      {
        ...employeePeriod,
        kind: 'RECOVERY',
        source_reference: 'RECOVERY-OCT',
        amount: '10.00',
        installment: '5.00',
        category_id: category.id,
        account_id: account('OVERPAYMENT_RECEIVABLE'),
      },
      {
        ...base,
        kind: 'GL',
        source_reference: 'GL-DEBIT',
        amount: '10.00',
        side: 'DEBIT',
        account_id: account('OVERPAYMENT_RECEIVABLE'),
      },
      {
        ...base,
        kind: 'GL',
        source_reference: 'GL-BANK',
        amount: '165.00',
        side: 'DEBIT',
        account_id: account('BANK'),
      },
      {
        ...base,
        kind: 'GL',
        source_reference: 'GL-PAYE',
        amount: '100.00',
        side: 'CREDIT',
        account_id: account('PAYE_PAYABLE'),
      },
      {
        ...base,
        kind: 'GL',
        source_reference: 'GL-WAGES',
        amount: '75.00',
        side: 'CREDIT',
        account_id: account('SALARY_PAYABLE'),
      },
    ];
    const dto: OpeningObligationBatchDto = {
      reference: 'FIXTURE-NOV-CUTOVER',
      cutover_on: '2026-11-01',
      source_evidence: 'Fictional certified legacy register',
      lines,
      controls: [
        { kind: 'GL', currency: 'TZS', count: 4, amount: '175.00' },
        ...lines
          .filter((line) => line.kind !== 'GL')
          .map(({ kind, currency, amount }) => ({
            kind,
            currency,
            amount,
            count: 1,
          })),
      ],
    };
    await call()
      .get('/api/payroll/cutover')
      .set('Authorization', maker.token)
      .expect(404);
    await call()
      .post(`${root}/batches`)
      .set('Authorization', maker.token)
      .send({ ...dto, lines: [historical] })
      .expect(400);
    const controls = JSON.stringify([
      { kind: 'YTD', currency: 'TZS', count: 1, amount: '1000.00', ytd },
    ]);
    // Use the original view to reproduce posted historical YTD from the
    // preceding release. Obligations must leave its source row untouched.
    const [{ id: historyId }] = await db.query<{ id: number }[]>(
      `INSERT INTO payroll_cutover_batches(company_id,reference,cutover_on,source_evidence,payload_hash,controls,
        status,prepared_by,reviewed_by,review_evidence,reviewed_at)
       VALUES($1,'ARCHIVED-YTD',$2,'Archived register',repeat('0',64),$3,'POSTED',$4,$5,'Reviewed register',now())
       RETURNING id`,
      [company.id, dto.cutover_on, controls, maker.id, reviewer.id],
    );
    await db.query(
      `INSERT INTO payroll_cutover_lines(company_id,batch_id,source_reference,kind,currency,source_on,employee_id,amount,detail)
       VALUES($1,$2,$3,'YTD','TZS',$4,$5,$6,$7)`,
      [
        company.id,
        historyId,
        historical.source_reference,
        historical.source_on,
        employee.id,
        historical.amount,
        JSON.stringify(historical),
      ],
    );
    await db.query(
      `INSERT INTO payroll_audit_logs(company_id,actor_company_user_id,action,entity_type,entity_id,summary)
       VALUES($1,$2,'payroll.cutover.posted','PAYROLL_CUTOVER',$3,'{"source":"archived register"}')`,
      [company.id, reviewer.id, historyId],
    );
    await call()
      .get(`${root}/batches/${historyId}/evidence`)
      .set('Authorization', reviewer.token)
      .expect(200)
      .expect(({ body }) => {
        expect(body.batch).toMatchObject({
          id: historyId,
          has_historical_ytd: true,
        });
        expect(body.lines).toMatchObject([{ source: historical }]);
        expect(body.audit).toMatchObject([
          { action: 'payroll.cutover.posted' },
        ]);
      });
    const invalid = await call()
      .post(`${root}/validate`)
      .set('Authorization', maker.token)
      .send({ ...dto, controls: dto.controls.slice(1) })
      .expect(201);
    expect(invalid.body.issues).toEqual(
      expect.arrayContaining([expect.stringContaining('GL:TZS')]),
    );
    const valid = await call()
      .post(`${root}/validate`)
      .set('Authorization', maker.token)
      .send(dto)
      .expect(201);
    expect(valid.body.issues).toEqual([]);
    expect(
      await db.query(
        'SELECT count(*)::int AS n FROM payroll_opening_obligation_batches WHERE company_id=$1',
        [company.id],
      ),
    ).toEqual([{ n: 1 }]);
    const staged = (
      await call()
        .post(`${root}/batches`)
        .set('Authorization', maker.token)
        .send(dto)
        .expect(201)
    ).body;
    await call()
      .post(`${root}/batches`)
      .set('Authorization', maker.token)
      .send(dto)
      .expect(201, staged);
    await call()
      .get(`${root}/batches/${staged.id as number}`)
      .set('Authorization', outsider.token)
      .expect(404);
    const decide = `${root}/batches/${staged.id as number}/decision`;
    const review = {
      decision: 'POST',
      evidence: 'Fictional independent source and GL review',
    };
    await call()
      .post(decide)
      .set('Authorization', maker.token)
      .send(review)
      .expect(403);
    await call()
      .post(decide)
      .set('Authorization', reviewer.token)
      .send(review)
      .expect(201);
    await call()
      .post(decide)
      .set('Authorization', reviewer.token)
      .send(review)
      .expect(201, { id: staged.id, status: 'POSTED' });
    const duplicate = await call()
      .post(`${root}/validate`)
      .set('Authorization', maker.token)
      .send({ ...dto, reference: 'ANOTHER-OPENING' })
      .expect(201);
    expect(duplicate.body.issues).toContain(
      'This company already has posted opening obligations.',
    );
    await expect(
      db.query(
        'SELECT opening_period_start::text AS start FROM payroll_settings WHERE company_id=$1',
        [company.id],
      ),
    ).resolves.toEqual([{ start: period.startDate }]);
    const detailPath = `${root}/batches/${staged.id as number}`;
    const posted = (
      await call()
        .get(detailPath)
        .set('Authorization', reviewer.token)
        .expect(200)
    ).body;
    expect(posted.lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          detail: expect.objectContaining({ kind: 'HOLD' }),
          remaining: '50.00',
          target_id: expect.any(Number),
        }),
        expect.objectContaining({
          detail: expect.objectContaining({ kind: 'ARREARS' }),
          remaining: '25.00',
          target_id: expect.any(Number),
        }),
        expect.objectContaining({
          detail: expect.objectContaining({ kind: 'RECOVERY' }),
          remaining: '10.00',
          target_id: expect.any(Number),
        }),
      ]),
    );
    expect(
      await db.query(
        `SELECT count(*)::int AS n FROM payroll_ledger_journals WHERE company_id=$1 AND source_kind='OPENING'`,
        [company.id],
      ),
    ).toEqual([{ n: 1 }]);
    const due = await app
      .get(PayrollArrearsService)
      .due(db.manager, period, employee.id, 'TZS');
    expect(due).toMatchObject([
      { amount: '25.00', openingAccountId: account('SALARY_PAYABLE') },
    ]);

    const liability = posted.lines.find(
      (line: { detail: OpeningObligationLineDto }) =>
        line.detail.kind === 'STATUTORY',
    ).id as number;
    const reminders = app.get(NotificationSourcesService);
    await expect(
      reminders.read(company.id, 'hr.payroll.processing_due', {}),
    ).resolves.toContainEqual(
      expect.objectContaining({ source_id: String(period.id) }),
    );
    await expect(
      reminders.read(company.id, 'hr.payroll.statutory_remittance_due', {}),
    ).resolves.toContainEqual(
      expect.objectContaining({
        source_id: `OPENING:${staged.id as number}:${liability}`,
        due: '2026-11-08',
      }),
    );
    const payment = {
      reference: 'BANK-LEGACY-100',
      paid_on: '2026-11-08',
      evidence: 'Fictional statement evidence',
      amount: '100.00',
      bank_account_id: account('BANK'),
    };
    const remit = () =>
      call()
        .post(`${root}/liabilities/${liability}/remittances`)
        .set('Authorization', reviewer.token);
    const receipt = (await remit().send(payment).expect(201)).body;
    await remit().send(payment).expect(201, receipt);
    await expect(
      reminders.read(company.id, 'hr.payroll.statutory_remittance_due', {}),
    ).resolves.toEqual([]);
    await remit()
      .send({
        ...payment,
        reference: 'BANK-LEGACY-RETURN',
        paid_on: '2026-11-10',
        reverses_id: receipt.id,
      })
      .expect(201);
    const reconciled = (
      await call()
        .get(detailPath)
        .set('Authorization', reviewer.token)
        .expect(200)
    ).body;
    expect(
      reconciled.lines.find((line: { id: number }) => line.id === liability),
    ).toMatchObject({ remaining: '100.00' });
    await remit()
      .send({ ...payment, reference: 'BANK-PARTIAL', amount: '40.00' })
      .expect(201);
    await remit()
      .send({ ...payment, reference: 'BANK-EXCESS', amount: '60.01' })
      .expect(409);
    await call()
      .get(detailPath)
      .set('Authorization', reviewer.token)
      .expect(200)
      .expect(({ body }) => {
        expect(
          body.lines.find((line: { id: number }) => line.id === liability),
        ).toMatchObject({ remaining: '60.00' });
      });
    await expect(
      reminders.read(company.id, 'hr.payroll.statutory_remittance_due', {}),
    ).resolves.toContainEqual(
      expect.objectContaining({
        source_id: `OPENING:${staged.id as number}:${liability}`,
      }),
    );

    const publish = () =>
      call()
        .post('/api/payroll/payslips/published')
        .set('Authorization', maker.token);
    const slip = {
      employee_id: employee.id,
      period: '2026-11',
      currency: 'TZS',
      reference: 'HRMS-NOV',
      confirmed_approved: true,
      approval_reference: 'Independent first pay register',
      basic_salary: '1000.00',
      gross_salary: '1025.00',
      net_salary: '920.00',
      total_deductions: '105.00',
      employer_contributions: '0.00',
      payment_status: 'PENDING',
      lines: [
        {
          category: 'BASIC',
          code: 'BASIC',
          label: 'Basic pay',
          amount: '1000.00',
        },
        {
          category: 'ARREARS',
          code: 'ARREARS',
          label: 'Opening arrears paid',
          amount: '25.00',
        },
        { category: 'PAYE', code: 'PAYE', label: 'PAYE', amount: '100.00' },
        {
          category: 'OTHER_DEDUCTION',
          code: 'OVERPAYMENT',
          label: 'Recovery installment',
          amount: '5.00',
        },
      ],
    };
    await publish()
      .send({ ...slip, period: '2026-10' })
      .expect(409);
    await publish()
      .send({
        ...slip,
        period: '2026-09',
        reference: 'LEGACY-SEPTEMBER-ALREADY-IMPORTED',
        gross_salary: '500.00',
        basic_salary: '500.00',
        net_salary: '500.00',
        total_deductions: '0.00',
        lines: [
          {
            category: 'BASIC',
            code: 'BASIC',
            label: 'Approved September basic pay',
            amount: '500.00',
          },
        ],
      })
      .expect(201);
    const runPath = `/api/payroll/runs/periods/${period.id}`;
    const hold = posted.lines.find(
      (line: { detail: OpeningObligationLineDto }) =>
        line.detail.kind === 'HOLD',
    );
    const release = (
      await call()
        .post(`${runPath}/wage-adjustments`)
        .set('Authorization', maker.token)
        .send({
          source_hold_id: hold.target_id,
          employee_id: employee.id,
          mode: 'AMOUNT',
          value: '50.00',
          currency: 'TZS',
          reference: 'FIRST-RELEASE',
          reason: 'Fictional cutover wages now due',
          authority_reference: 'Fictional approved bank record',
        })
        .expect(201)
    ).body;
    await call()
      .post(`${runPath}/wage-adjustments/${release.id as number}/decision`)
      .set('Authorization', reviewer.token)
      .send({
        decision: 'APPROVED',
        reason: 'Independent review of the migrated hold',
      })
      .expect(201);
    const calculation = await call()
      .post(`${runPath}/calculate`)
      .set('Authorization', maker.token)
      .send({ expected_version: 0 });
    expect({
      status: calculation.status,
      message: calculation.body.message,
    }).toEqual({ status: 201, message: undefined });
    const result = calculation.body.results[0];
    expect(result).toMatchObject({
      grossSalary: '475025.00',
      arrears: [{ amount: '25.00' }],
      employeeDeductions: [{ amount: '5.00' }],
      wageAdjustment: { releases: [{ amount: '50.00' }] },
    });
    expect(result.journal).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ componentCode: 'ARREARS' }),
      ]),
    );
    const locked = (
      await call()
        .post(`${runPath}/lock`)
        .set('Authorization', reviewer.token)
        .send({ expected_version: calculation.body.version })
        .expect(201)
    ).body;
    await call()
      .post(`${runPath}/settlements`)
      .set('Authorization', reviewer.token)
      .send({
        target: `salary:${employee.id}`,
        currency: 'TZS',
        kind: 'SETTLEMENT',
        date: '2026-11-25',
        amount: result.wageAdjustment.payable,
        reference: 'FIRST-SALARY',
        evidence: 'Fictional verified salary receipt',
      })
      .expect(201);
    const afterPayroll = (
      await call()
        .get(detailPath)
        .set('Authorization', reviewer.token)
        .expect(200)
    ).body;
    expect(afterPayroll.lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          detail: expect.objectContaining({ kind: 'HOLD' }),
          remaining: '0.00',
        }),
        expect.objectContaining({
          detail: expect.objectContaining({ kind: 'ARREARS' }),
          remaining: '0.00',
        }),
        expect.objectContaining({
          detail: expect.objectContaining({ kind: 'RECOVERY' }),
          remaining: '5.00',
        }),
      ]),
    );
    const ledger = (
      await call()
        .get('/api/payroll/ledger?month=2026-11-01')
        .set('Authorization', maker.token)
        .expect(200)
    ).body;
    expect(ledger.journals).toEqual(
      expect.arrayContaining(
        ['OPENING', 'RUN', 'RUN_CASH', 'OPENING_REMITTANCE'].map(
          (source_kind) => expect.objectContaining({ source_kind }),
        ),
      ),
    );
    expect(
      PayrollMoney.add(
        ...ledger.balances.map((balance: { debit: string }) => balance.debit),
      ),
    ).toBe(
      PayrollMoney.add(
        ...ledger.balances.map((balance: { credit: string }) => balance.credit),
      ),
    );
    const ownPath = `/api/me/finance/payslips/${locked.results[0].publishedPayslipId as number}`;
    const paye = result.lines.find(
      (line: { category: string }) => line.category === 'PAYE',
    )?.amount;
    await call()
      .get(ownPath)
      .set('Authorization', viewer.token)
      .expect(200)
      .expect(({ body }) => {
        expect(body.ytd).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              basis: 'CALENDAR',
              openingEntries: 1,
              statements: 2,
              gross: '476525.00',
              net: PayrollMoney.add('1350.00', result.netSalary),
              paye: PayrollMoney.add('100.00', paye),
            }),
          ]),
        );
      });
    await call()
      .get(`${ownPath}/download`)
      .set('Authorization', viewer.token)
      .expect(200)
      .expect('Content-Type', /application\/pdf/);
    await call()
      .get('/api/me/finance/payroll/history?year=2026')
      .set('Authorization', viewer.token)
      .expect(200)
      .expect(({ body }) => {
        expect(body.opening).toMatchObject([
          { currency: 'TZS', entries: 1, gross: '1000.00', net: '850.00' },
        ]);
      });
  }, 180_000);
});
