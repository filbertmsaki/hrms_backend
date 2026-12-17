import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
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
  type PayrollRunResult,
} from '../src/modules/hr/payroll/entities/payroll-run.entity';
import { PublishedPayslip } from '../src/modules/hr/payroll/entities/published-payslip.entity';
import {
  PayrollPeriodStatusEnum,
  StatutorySchemeTypeEnum,
} from '../src/modules/hr/payroll/payroll.enums';
import { generateMonthlyPeriods } from '../src/modules/hr/payroll/services/payroll-period-generator';
import type { StatutoryLine } from '../src/modules/hr/payroll/services/statutory-calculator';
import { Permission } from '../src/modules/permissions/entities/permission.entity';
import { Role } from '../src/modules/roles/entities/role.entity';
import { User } from '../src/modules/users/entities/user.entity';
import { createE2eApp } from './helpers/create-e2e-app';

describe('Payroll ledger and ERP handoff (real Postgres)', () => {
  let app: INestApplication;
  let db: DataSource;
  let companyId: number | undefined;
  const users: number[] = [];
  const suffix = String(Date.now());
  const password = 'SyntheticLedger!2026';
  const month = '2026-11-01';
  const nextMonth = '2026-12-01';
  const path = '/api/payroll/ledger';
  const call = () => request(app.getHttpServer() as App);

  beforeAll(async () => {
    app = await createE2eApp();
    db = app.get(DataSource);
  });

  afterAll(async () => {
    if (db?.isInitialized && companyId) {
      await db.transaction(async (manager) => {
        await manager.query(
          'UPDATE payroll_ledger_drafts SET reverses_id=NULL WHERE company_id=$1',
          [companyId],
        );
        await manager.query(
          'ALTER TABLE payroll_ledger_lines DISABLE TRIGGER payroll_ledger_line_immutable',
        );
        await manager.query(
          'ALTER TABLE payroll_ledger_journals DISABLE TRIGGER payroll_ledger_journal_immutable',
        );
        for (const name of [
          'payroll_ledger_erp_deliveries',
          'payroll_ledger_erp_destinations',
          'payroll_ledger_lines',
          'payroll_ledger_journals',
          'payroll_ledger_drafts',
          'payroll_ledger_issues',
          'payroll_ledger_periods',
          'payroll_ledger_settings',
          'payroll_settlement_entries',
          'payroll_statutory_corrections',
          'published_payslips',
          'payroll_runs',
        ])
          await manager.query('DELETE FROM ' + name + ' WHERE company_id=$1', [
            companyId,
          ]);
        await manager.query(
          'ALTER TABLE payroll_ledger_lines ENABLE TRIGGER payroll_ledger_line_immutable',
        );
        await manager.query(
          'ALTER TABLE payroll_ledger_journals ENABLE TRIGGER payroll_ledger_journal_immutable',
        );
      });
      await db.getRepository(Company).delete(companyId);
      if (users.length) await db.getRepository(User).delete({ id: In(users) });
    }
    await app?.close();
  });

  async function member(
    company: number,
    name: string,
    encoded: string,
    grants: string[],
  ) {
    const email = 'ledger-' + suffix + '-' + name + '@example.test';
    const user = await db.getRepository(User).save({
      email,
      password: encoded,
      user_no: 'pl' + suffix.slice(-10) + users.length,
      first_name: 'Accounting',
      last_name: name,
      phone: '+2557' + suffix.slice(-8) + users.length,
      status: 'active',
      user_type: 'COMPANY_USER',
      is_email_verified: true,
      auth_token_version: 1,
    });
    users.push(user.id);
    const actor = await db.getRepository(CompanyUser).save({
      company_id: company,
      user_id: user.id,
      status: 'active',
      is_default: true,
    });
    const permissions = await db
      .getRepository(Permission)
      .findBy({ name: In(grants) });
    expect(permissions).toHaveLength(grants.length);
    const role = await db.getRepository(Role).save({
      name: 'LEDGER_' + name.toUpperCase(),
      display_name: name,
      company_id: company,
      default_scope_type: 'company',
      permissions,
    });
    await db.getRepository(CompanyUserRole).save({
      company_user_id: actor.id,
      role_id: role.id,
      scope_type: 'company',
    });
    const login = await call()
      .post('/api/auth/login')
      .send({ email, password })
      .expect(201);
    return { id: actor.id, auth: 'Bearer ' + login.body.access_token };
  }

  it('posts accruals and actual cash, reconciles balances and exports an acknowledged ERP journal', async () => {
    const company = await db.getRepository(Company).save({
      name: 'Synthetic payroll ledger',
      slug: 'ledger-' + suffix,
      status: 'active',
    });
    companyId = company.id;
    await provisionPayroll(db.manager, company, {
      mode: 'active',
      log: () => undefined,
    });
    const encoded = await hashPassword(password);
    const maker = await member(company.id, 'maker', encoded, [
      'payroll:accounting',
      'payroll:runs-approve',
      'payroll:config',
    ]);
    const reviewer = await member(company.id, 'review', encoded, [
      'payroll:runs-approve',
    ]);
    const treasury = await member(company.id, 'treasury', encoded, [
      'payroll:payments-confirm',
      'payroll:runs-read',
    ]);
    const post = (
      endpoint: string,
      auth: string,
      body: Record<string, unknown> = {},
    ) => call().post(endpoint).set('Authorization', auth).send(body);
    const get = (endpoint: string, auth = maker.auth) =>
      call().get(endpoint).set('Authorization', auth);
    await post(path + '/periods', reviewer.auth, { month_start: month }).expect(
      403,
    );
    await post(path + '/periods', maker.auth, { month_start: month }).expect(
      201,
    );
    const [equity] = await db.query(
      'INSERT INTO payroll_gl_accounts(company_id,code,name,account_type,version) VALUES($1,$2,$3,$4,1) RETURNING id',
      [company.id, 'OPENING_EQUITY', 'Opening equity', 'EQUITY'],
    );
    const codes: { id: number; code: string }[] = await db.query(
      'SELECT id,code FROM payroll_gl_accounts WHERE company_id=$1',
      [company.id],
    );
    const accounts = new Map(codes.map(({ id, code }) => [code, id]));
    const bank = accounts.get('BANK')!;
    const payable = accounts.get('SALARY_PAYABLE')!;
    const tax = accounts.get('PAYE_PAYABLE')!;
    const pension = accounts.get('NSSF_PAYABLE')!;
    const opening = (
      await post(path + '/drafts', maker.auth, {
        reference: 'OPENING-NOV',
        kind: 'OPENING',
        posting_on: month,
        currency: 'TZS',
        description: 'Opening payroll bank balance',
        evidence: 'Independent fixture balance confirmation',
        lines: [
          { account_id: bank, debit: '2000000.00', credit: '0' },
          { account_id: equity.id, debit: '0', credit: '2000000.00' },
        ],
      }).expect(201)
    ).body;
    const approve = (id: number, auth = reviewer.auth) =>
      post(path + '/drafts/' + id + '/decision', auth, {
        expected_version: 1,
        action: 'POST',
        evidence: 'Compared balances with the synthetic register',
      });
    await approve(opening.id, maker.auth).expect(403);
    await approve(opening.id).expect(201);
    await post(path + '/drafts', maker.auth, {
      reference: 'UNBALANCED',
      kind: 'ADJUSTMENT',
      posting_on: month,
      currency: 'TZS',
      description: 'Broken fixture',
      evidence: 'Fixture',
      lines: [
        { account_id: bank, debit: '2', credit: '0' },
        { account_id: equity.id, debit: '0', credit: '1' },
      ],
    }).expect(400);

    const calendar = await db
      .getRepository(PayrollCalendar)
      .findOneByOrFail({ companyId: company.id });
    const [dates] = generateMonthlyPeriods({
      startDate: month,
      endDate: '2026-11-30',
      paymentDay: 25,
      cutoffDay: 20,
    });
    const period = await db.getRepository(PayrollPeriod).save({
      ...dates,
      code: 'GL-FIXTURE',
      sequence: 802,
      calendarId: calendar.id,
      companyId: company.id,
      status: PayrollPeriodStatusEnum.LOCKED,
    });
    const worker = await db.getRepository(Employee).save({
      company_id: company.id,
      employee_no: 'LEDGER-1',
      first_name: 'Test',
      last_name: 'Worker',
      gender: 'female',
      hire_date: month,
      employment_status: EmploymentStatusEnum.ACTIVE,
    });
    const lines = [
      {
        code: 'BASIC',
        category: 'BASIC',
        label: 'Salary',
        amount: '1000000.00',
      },
      { code: 'PAYE', category: 'PAYE', label: 'PAYE', amount: '150000.00' },
      {
        code: 'NSSF_EE',
        category: 'PENSION',
        label: 'Employee pension',
        amount: '50000.00',
      },
      {
        code: 'NSSF_ER',
        category: 'EMPLOYER_CONTRIBUTION',
        label: 'Employer pension',
        amount: '100000.00',
      },
    ] as PayrollRunResult['lines'];
    const journal = [
      {
        componentCode: 'BASIC',
        amount: lines[0].amount,
        debitAccountId: accounts.get('SALARY_EXPENSE')!,
        creditAccountId: payable,
      },
      {
        componentCode: 'PAYE',
        amount: lines[1].amount,
        debitAccountId: payable,
        creditAccountId: tax,
      },
      {
        componentCode: 'NSSF_EE',
        amount: lines[2].amount,
        debitAccountId: payable,
        creditAccountId: pension,
      },
      {
        componentCode: 'NSSF_ER',
        amount: lines[3].amount,
        debitAccountId:
          accounts.get('EMPLOYER_STATUTORY_EXPENSE') ??
          accounts.get('SALARY_EXPENSE')!,
        creditAccountId: pension,
      },
    ];
    const result: PayrollRunResult = {
      employeeId: worker.id,
      enrollmentId: 1,
      compensationVersionId: 1,
      compensationVersionIds: [1],
      currency: 'TZS',
      basicSalary: '1000000.00',
      grossSalary: '1000000.00',
      totalDeductions: '200000.00',
      netSalary: '800000.00',
      employerContributions: '100000.00',
      lines,
      journal,
      recoveries: [],
      accountingDimensions: {
        costCentre: 'PAYROLL',
        branch: 'Fixture office',
        department: 'Shared services',
      },
      report: {
        identity: {
          number: worker.employee_no,
          name: 'Test Worker',
          hireDate: month,
          exitDate: null,
          exitReason: null,
        },
        taxableIncome: '1000000.00',
        statutory: [
          {
            scheme_code: 'PAYE',
            scheme_name: 'PAYE',
            scheme_type: StatutorySchemeTypeEnum.INCOME_TAX,
            version_id: null,
            employee_amount: '150000.00',
            employer_amount: '0.00',
            employee_component_code: 'PAYE',
            generates_liability: true,
          } as StatutoryLine,
        ],
        components: {},
        corrections: [],
      },
    };
    const runs = db.getRepository(PayrollRun);
    const run = await runs.save({
      companyId: company.id,
      periodId: period.id,
      preparedBy: maker.id,
      status: 'LOCKED',
      results: [result],
      fingerprint: 'synthetic-ledger-snapshot',
    });
    await db.query(
      `
      INSERT INTO payroll_statutory_corrections(company_id,employee_id,source_run_id,scheme_code,jurisdiction,currency,
        prior_employee,prior_employer,corrected_employee,corrected_employer,reference,authority_reference,reason,
        status,prepared_by,reviewed_by,filing_reference,filed_on,reconciliation_reference,reconciled_on,paye_calculation)
      VALUES($1,$2,$3,'PAYE','TANZANIA_MAINLAND','TZS',150000,0,150000,0,'PAYE-REPORT-ONLY','FIXTURE-AUTHORITY',
        'Evidence correction without a change in tax','RECONCILED',$4,$5,'FIXTURE-FILING','2026-11-28',
        'FIXTURE-RECONCILIATION','2026-11-28','{"adjustments":[{}]}'::jsonb)
    `,
      [company.id, worker.id, run.id, maker.id, reviewer.id],
    );
    const slip = await db.getRepository(PublishedPayslip).save({
      companyId: company.id,
      employeeId: worker.id,
      payrollRunId: run.id,
      reference: 'LEDGER-NOV',
      approvalReference: 'SYNTHETIC',
      period: '2026-11',
      currency: 'TZS',
      basicSalary: result.basicSalary,
      grossSalary: result.grossSalary,
      netSalary: result.netSalary,
      totalDeductions: result.totalDeductions,
      employerContributions: result.employerContributions,
      lines,
      paymentStatus: 'PENDING',
    });
    run.results[0].publishedPayslipId = slip.id;
    await runs.save(run);
    expect(
      (await post(path + '/sync', maker.auth).expect(201)).body.posted,
    ).toBe(1);
    expect(
      (await post(path + '/sync', maker.auth).expect(201)).body.posted,
    ).toBe(0);
    const paymentPath =
      '/api/payroll/runs/periods/' + period.id + '/settlements';
    const payment = (
      reference: string,
      amount: string,
      target = 'salary:' + worker.id,
      extra = {},
    ) =>
      post(paymentPath, treasury.auth, {
        target,
        currency: 'TZS',
        kind: 'SETTLEMENT',
        amount,
        date: '2026-11-25',
        reference,
        evidence: 'Verified synthetic bank evidence',
        ...extra,
      });
    await payment('SALARY-PART-1', '500000.00').expect(201);
    await payment('PAYE-NOV', '150000.00', 'statutory:PAYE:0').expect(201);
    await payment('SALARY-PART-2', '300000.00').expect(201);
    const [cash] = await db.query(
      'SELECT id FROM payroll_settlement_entries WHERE company_id=$1 AND reference=$2',
      [company.id, 'SALARY-PART-2'],
    );
    await payment('RETURN-PART-2', '0', 'salary:' + worker.id, {
      kind: 'REVERSAL',
      date: '2026-11-27',
      reverses_id: cash.id,
    }).expect(201);
    const workspace = (await get(path + '?month=' + month).expect(200)).body;
    const balances = new Map(
      workspace.balances.map((row: { code: string; closing: string }) => [
        row.code,
        row.closing,
      ]),
    );
    expect(balances.get('SALARY_PAYABLE')).toBe('-300000.00');
    expect(balances.get('PAYE_PAYABLE')).toBe('0.00');
    expect(balances.get('NSSF_PAYABLE')).toBe('-150000.00');
    expect(balances.get('BANK')).toBe('1350000.00');
    expect(workspace.pending).toEqual([]);
    const accrual = workspace.journals.find(
      ({ source_kind }: { source_kind: string }) => source_kind === 'RUN',
    );
    expect(accrual).toMatchObject({
      total: '1300000.00',
      source_key: String(run.id),
    });
    const accrualLines = (
      await get(path + '/journals/' + accrual.id).expect(200)
    ).body.lines;
    expect(accrualLines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          account_code: 'SALARY_EXPENSE',
          debit: '1000000.00',
          cost_centre: 'PAYROLL',
        }),
      ]),
    );
    const destination = (
      await post(path + '/erp/destinations', maker.auth, {
        code: 'FIXTURE_ERP',
        label: 'Synthetic finance system',
        account_map: Object.fromEntries(
          codes.map(({ code }) => [code, 'EXT-' + code]),
        ),
        cost_centre_map: { PAYROLL: 'COST-12' },
      }).expect(201)
    ).body;
    const queue = () =>
      post(path + '/erp/deliveries', maker.auth, {
        journal_id: accrual.id,
        destination_id: destination.id,
      });
    const delivery = (await queue().expect(201)).body;
    expect((await queue().expect(201)).body.id).toBe(delivery.id);
    const deliveryPath = path + '/erp/deliveries/' + delivery.id;
    const firstFile = await get(deliveryPath + '/file').expect(200);
    expect(firstFile.body).toMatchObject({
      journal_key: 'HRMS-' + company.id + '-' + accrual.id,
      lines: expect.arrayContaining([
        expect.objectContaining({
          account: 'EXT-SALARY_EXPENSE',
          cost_centre: 'COST-12',
        }),
      ]),
    });
    await post(deliveryPath + '/outcome', maker.auth, {
      status: 'FAILED',
      evidence: 'Synthetic ERP rejection',
    }).expect(201);
    expect((await get(deliveryPath + '/file').expect(200)).body).toEqual(
      firstFile.body,
    );
    await post(deliveryPath + '/outcome', maker.auth, {
      status: 'ACKNOWLEDGED',
      external_reference: 'ERP-FIXTURE-345',
      evidence: 'Verified synthetic ERP acknowledgement',
    }).expect(201);
    await post(path + '/periods/' + month + '/close', reviewer.auth, {
      evidence: 'Reconciled November fixture manifest',
    }).expect(201);
    await post(path + '/periods', maker.auth, {
      month_start: nextMonth,
    }).expect(201);
    await payment('LATE-PRIOR-MONTH', '100000.00', 'salary:' + worker.id, {
      date: '2026-11-29',
    }).expect(201);
    const afterClose = (await get(path + '?month=' + nextMonth).expect(200))
      .body;
    expect(afterClose.pending).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          reference: 'LATE-PRIOR-MONTH',
          reason: 'Source date falls in a closed accounting period',
        }),
      ]),
    );
    const [lateSource] = afterClose.pending;
    const lateDraft = {
      reference: 'DEC-POST-NOV',
      kind: 'SOURCE',
      posting_on: nextMonth,
      currency: 'TZS',
      description: 'Late statement receipt',
      evidence: 'Reviewed December reconciliation',
      linked_kind: lateSource.source_kind,
      linked_key: lateSource.source_key,
      lines: [
        { account_id: payable, debit: '100000.00', credit: '0.00' },
        { account_id: bank, debit: '0.00', credit: '100000.00' },
      ],
    };
    await post(path + '/drafts', maker.auth, {
      ...lateDraft,
      lines: [
        { account_id: payable, debit: '1.00', credit: '0.00' },
        { account_id: bank, debit: '0.00', credit: '1.00' },
      ],
    }).expect(400);
    const datedDraft = (
      await post(path + '/drafts', maker.auth, lateDraft).expect(201)
    ).body;
    await approve(datedDraft.id).expect(201);
    const after = (await get(path + '?month=' + nextMonth).expect(200)).body;
    expect(after.pending).toEqual([]);
    const lateJournal = after.journals.find(
      (journal: { reference: string }) =>
        journal.reference === 'LATE-PRIOR-MONTH',
    );
    expect(lateJournal).toMatchObject({
      posting_on: nextMonth,
      source_on: '2026-11-29',
    });
    await payment('LATE-BANK-RETURN', '0', 'salary:' + worker.id, {
      kind: 'REVERSAL',
      date: '2026-11-30',
      reverses_id: Number(lateSource.source_key),
    }).expect(201);
    const lateReturn = (await get(path + '?month=' + nextMonth).expect(200))
      .body.pending[0];
    expect(lateReturn).toMatchObject({
      reference: 'LATE-BANK-RETURN',
      reverses_journal_id: lateJournal.id,
    });
    const returnDraft = (
      await post(path + '/drafts', maker.auth, {
        ...lateDraft,
        reference: 'DEC-RETURN-NOV',
        description: 'Late bank return',
        lines: undefined,
        linked_kind: lateReturn.source_kind,
        linked_key: lateReturn.source_key,
      }).expect(201)
    ).body;
    const returnPosting = (await approve(returnDraft.id).expect(201)).body;
    const reversal = (
      await get(path + '/journals/' + returnPosting.journal_id).expect(200)
    ).body;
    expect(reversal).toMatchObject({
      posting_on: nextMonth,
      source_on: '2026-11-30',
      reverses_id: lateJournal.id,
      lines: expect.arrayContaining([
        expect.objectContaining({
          account_id: bank,
          debit: '100000.00',
          credit: '0.00',
        }),
        expect.objectContaining({
          account_id: payable,
          debit: '0.00',
          credit: '100000.00',
        }),
      ]),
    });
  }, 180_000);
});
