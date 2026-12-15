import 'reflect-metadata';
import { DataSource, EntityManager, type QueryRunner } from 'typeorm';
import { AppDataSource } from '../src/database/data-source';
import type { AuthenticatedUser } from '../src/common/interfaces/authenticated-user.interface';
import { Company } from '../src/modules/companies/entities/company.entity';
import { CompanyUser } from '../src/modules/companies/entities/company-user.entity';
import { provisionPayroll } from '../src/modules/companies/templates/payroll';
import { User } from '../src/modules/users/entities/user.entity';
import { Employee } from '../src/modules/hr/employees/entities/employee.entity';
import { EmploymentStatusEnum } from '../src/modules/hr/employees/enums/employment-status.enum';
import {
  EmployeeCompensationVersion,
  EmployeeCompensationVersionStatusEnum,
} from '../src/modules/hr/employee-movements/entities/employee-compensation-version.entity';
import {
  PayrollCalendar,
  PayrollPeriod,
} from '../src/modules/hr/payroll/entities/payroll-calendar.entities';
import {
  PayrollRun,
  type PayrollRunResult,
} from '../src/modules/hr/payroll/entities/payroll-run.entity';
import {
  PublishedPayslip,
  PublishedPayslipPaymentStatus,
} from '../src/modules/hr/payroll/entities/published-payslip.entity';
import { PayrollAuditLog } from '../src/modules/hr/payroll/entities/payroll-audit-log.entity';
import { Document } from '../src/modules/hr/documents/entities/document.entity';
import { DocumentEntityTypeEnum } from '../src/modules/hr/documents/enums/document-entity-type.enum';
import {
  PayrollPeriodStatusEnum,
  PayrollProrationMethodEnum,
} from '../src/modules/hr/payroll/payroll.enums';
import { PayrollArrearsService } from '../src/modules/hr/payroll/services/payroll-arrears.service';
import { PayrollAuditService } from '../src/modules/hr/payroll/services/payroll-audit.service';
import { EmployeeDeductionsService } from '../src/modules/hr/payroll/services/employee-deductions.service';
import { generateMonthlyPeriods } from '../src/modules/hr/payroll/services/payroll-period-generator';
import { buildPayrollRunReport } from '../src/modules/hr/payroll/services/payroll-run-report';
import { Workbook } from 'exceljs';

const database = new DataSource({
  ...AppDataSource.options,
  migrations: [],
  migrationsRun: false,
});

describe('Payroll arrears and recovery ledger (Postgres)', () => {
  let runner: QueryRunner;
  let manager: EntityManager;
  let arrears: PayrollArrearsService;
  let recovery: EmployeeDeductionsService;
  let company: Company;
  let employee: Employee;
  let periods: PayrollPeriod[];
  let preparer: AuthenticatedUser;
  let approver: AuthenticatedUser;
  let self: AuthenticatedUser;
  let memberCount = 0;
  const fixture = `adj-${Date.now()}`;

  const access = {
    ensureActorCompanyId: ({ companyId }: AuthenticatedUser) => companyId!,
    ensureActorMembershipId: ({ companyMembershipId }: AuthenticatedUser) =>
      companyMembershipId!,
    getAccessibleEmployeeIds: (actor: AuthenticatedUser) =>
      actor.employeeId ? [actor.employeeId] : null,
    assertCanAccessEmployee: (actor: AuthenticatedUser, target: Employee) => {
      if (
        actor.companyId !== target.company_id ||
        (actor.employeeId && target.id !== actor.employeeId)
      )
        throw new Error('Forbidden employee scope');
    },
  };

  beforeAll(async () => {
    await database.initialize();
    runner = database.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    manager = runner.manager;
    const db = {
      manager,
      query: manager.query.bind(manager),
      getRepository: manager.getRepository.bind(manager),
      transaction: (operation: (value: EntityManager) => unknown) =>
        operation(manager),
    } as unknown as DataSource;
    const audit = new PayrollAuditService(
      manager.getRepository(PayrollAuditLog),
      access as never,
    );
    const notifications = { createAndPush: jest.fn() };
    recovery = new EmployeeDeductionsService(
      db,
      access as never,
      audit,
      notifications as never,
      {} as never,
    );
    arrears = new PayrollArrearsService(
      db,
      access as never,
      audit,
      notifications as never,
      recovery,
    );
    company = await manager
      .getRepository(Company)
      .save({ name: fixture, slug: fixture, status: 'active' });
    await provisionPayroll(manager, company, {
      mode: 'active',
      log: () => undefined,
    });
    preparer = await actor('preparer', [
      'payroll:arrears-read',
      'payroll:arrears-prepare',
      'payroll:arrears-generate',
      'payroll:deductions-prepare',
      'payroll:config',
    ]);
    approver = await actor('approver', [
      'payroll:arrears-read',
      'payroll:arrears-approve',
      'payroll:deductions-adjust',
      'payroll:deductions-read',
    ]);
    self = await actor('employee', ['payroll:payslips-self']);
    employee = await manager.getRepository(Employee).save({
      company_id: company.id,
      company_user_id: self.companyMembershipId,
      first_name: 'Payroll',
      last_name: 'Fixture',
      employee_no: 'FIXTURE-1',
      gender: 'male',
      hire_date: '2026-01-01',
      employment_status: EmploymentStatusEnum.ACTIVE,
    });
    self.employeeId = employee.id;
    const calendar = await manager
      .getRepository(PayrollCalendar)
      .findOneByOrFail({ companyId: company.id });
    await manager
      .getRepository(PayrollPeriod)
      .delete({ companyId: company.id });
    periods = await manager.getRepository(PayrollPeriod).save(
      generateMonthlyPeriods({
        startDate: '2026-01-01',
        endDate: '2026-07-31',
        cutoffDay: 20,
        paymentDay: 25,
      }).map((period, index) => ({
        ...period,
        companyId: company.id,
        calendarId: calendar.id,
        status:
          index < 3
            ? PayrollPeriodStatusEnum.CLOSED
            : PayrollPeriodStatusEnum.OPEN,
      })),
    );
    await arrears.createPolicy(preparer, {
      effective_from: '2026-01-01',
      automatic_salary: true,
      automatic_recovery: true,
      treatment_reference: 'Fixture statutory treatment',
    });
    for (const [index, period] of periods.slice(0, 3).entries()) {
      await createRun(
        period,
        {
          ...result(),
          proration: {
            method: PayrollProrationMethodEnum.CALENDAR_DAYS,
            periodStart: period.startDate,
            periodEnd: period.endDate,
            payableFrom: period.startDate,
            payableTo: period.endDate,
            hireDate: '2026-01-01',
            monthlyBasicSalary: '1500000.00',
            periodDays: index === 1 ? 28 : 31,
            eligibleDays: index === 1 ? 28 : 31,
            divisor: index === 1 ? 28 : 31,
            percentage: '100.00',
          },
        },
        true,
      );
    }
  });

  afterAll(async () => {
    if (runner?.isTransactionActive) await runner.rollbackTransaction();
    await runner?.release();
    if (database.isInitialized) await database.destroy();
  });

  let savepoint = false;
  beforeEach(async () => {
    await manager.query('SAVEPOINT adjustment_test');
    savepoint = true;
  });
  afterEach(async () => {
    if (!savepoint) return;
    await manager.query('ROLLBACK TO SAVEPOINT adjustment_test');
    await manager.query('RELEASE SAVEPOINT adjustment_test');
    savepoint = false;
  });

  async function actor(
    label: string,
    permissions: string[],
  ): Promise<AuthenticatedUser> {
    const user = await manager.getRepository(User).save({
      email: `${fixture}-${label}@example.test`,
      first_name: label,
      last_name: 'Fixture',
      user_no: `${fixture.slice(-8)}-${label}`,
      password: 'Fixture-User-Password',
      phone: `+2557${fixture.slice(-7)}${memberCount++}`,
      status: 'active',
      user_type: 'COMPANY_USER',
    });
    const member = await manager.getRepository(CompanyUser).save({
      company_id: company.id,
      user_id: user.id,
      status: 'active',
    });
    return {
      id: user.id,
      email: user.email,
      scope: 'company',
      userType: 'COMPANY_USER',
      roles: [],
      companyId: company.id,
      companyMembershipId: member.id,
      permissions,
    };
  }

  function result(): PayrollRunResult {
    return {
      employeeId: employee.id,
      enrollmentId: 1,
      compensationVersionId: 1,
      compensationVersionIds: [1],
      currency: 'TZS',
      basicSalary: '1500000.00',
      grossSalary: '1500000.00',
      totalDeductions: '300000.00',
      netSalary: '1200000.00',
      employerContributions: '0.00',
      lines: [
        {
          code: 'BASIC',
          category: 'BASIC',
          amount: '1500000.00',
          label: 'Basic salary',
        },
      ],
      journal: [],
      recoveries: [],
    };
  }

  async function createRun(
    period: PayrollPeriod,
    row: PayrollRunResult,
    paid = false,
  ) {
    const run = await manager.getRepository(PayrollRun).save({
      companyId: company.id,
      periodId: period.id,
      fingerprint: 'fixture',
      status: 'LOCKED',
      preparedBy: preparer.companyMembershipId,
      results: [row],
    });
    const slip = await manager.getRepository(PublishedPayslip).save({
      companyId: company.id,
      employeeId: employee.id,
      reference: `RUN-${run.id}-${employee.id}`,
      approvalReference: 'fixture',
      period: period.startDate.slice(0, 7),
      currency: row.currency,
      grossSalary: row.grossSalary,
      basicSalary: row.basicSalary,
      netSalary: row.netSalary,
      totalDeductions: row.totalDeductions,
      employerContributions: row.employerContributions,
      lines: row.lines,
      paymentStatus: paid
        ? PublishedPayslipPaymentStatus.PAID
        : PublishedPayslipPaymentStatus.PENDING,
      paymentDate: paid ? period.paymentDate : null,
      paymentReference: paid ? `FIXTURE-${run.id}` : null,
      publishedByCompanyUserId: approver.companyMembershipId,
    });
    return { run, slip };
  }

  it('generates TZS 900,000 over three months and reconciles only confirmed payments', async () => {
    const version = await manager
      .getRepository(EmployeeCompensationVersion)
      .save({
        companyId: company.id,
        employeeId: employee.id,
        baseSalary: '1800000.00',
        currency: 'TZS',
        effectiveFrom: '2026-01-01',
        status: EmployeeCompensationVersionStatusEnum.ACTIVE,
        approvedByCompanyUserId: approver.companyMembershipId,
      });
    const input = {
      compensation_id: version.id,
      start_period_id: periods[3].id,
      component_code: 'ARREARS',
    };
    const proposal = await arrears.generate(preparer, input);
    expect(proposal.created.map(({ amount }) => amount)).toEqual([
      '300000.00',
      '300000.00',
      '300000.00',
    ]);
    expect((await arrears.generate(preparer, input)).created).toEqual([]);
    expect(await arrears.list(self, {}, true)).toEqual([]);
    const first = proposal.created[0];
    await expect(
      arrears.decide(preparer, first.id, {
        action: 'APPROVE',
        expected_version: 1,
        reason: 'Fixture',
      }),
    ).rejects.toMatchObject({ status: 403 });
    for (const row of proposal.created)
      await arrears.decide(approver, row.id, {
        action: 'APPROVE',
        expected_version: 1,
        reason: 'Verified historical entitlement',
      });
    const lines = await arrears.due(manager, periods[3], employee.id, 'TZS');
    expect(lines).toEqual(
      await arrears.due(manager, periods[3], employee.id, 'TZS'),
    );
    expect(lines).toHaveLength(3);
    const posted = {
      ...result(),
      arrears: lines,
      grossSalary: '2400000.00',
      netSalary: '2100000.00',
      lines: [
        ...result().lines,
        {
          category: 'ARREARS' as const,
          code: 'ARREARS',
          label: 'Salary arrears',
          amount: '900000.00',
        },
      ],
    };
    const { run, slip } = await createRun(periods[3], posted);
    await arrears.post(manager, run);
    expect(await arrears.due(manager, periods[4], employee.id, 'TZS')).toEqual(
      [],
    );
    expect(await arrears.list(self, { search: 'January' }, true)).toHaveLength(
      1,
    );
    expect(await arrears.list(self, { search: '%' }, true)).toEqual([]);
    expect((await arrears.list(self, {}, true))[0]).toMatchObject({
      posted: '300000.00',
      settled: '0',
      outstanding: '300000.00',
    });
    await manager.getRepository(PublishedPayslip).update(slip.id, {
      paymentStatus: PublishedPayslipPaymentStatus.PAID,
      paymentDate: periods[3].paymentDate,
    });
    expect((await arrears.list(self, {}, true))[0]).toMatchObject({
      settled: '300000.00',
      outstanding: '0.00',
    });
    await manager.getRepository(PublishedPayslip).update(slip.id, {
      paymentStatus: PublishedPayslipPaymentStatus.PENDING,
      paymentDate: null,
    });
    expect((await arrears.list(self, {}, true))[0]).toMatchObject({
      settled: '0',
      outstanding: '300000.00',
    });
    expect(await arrears.due(manager, periods[4], employee.id, 'TZS')).toEqual(
      [],
    );
    expect(
      await arrears.list({ ...preparer, companyId: company.id + 100000 }, {}),
    ).toEqual([]);

    const report = new Workbook();
    await report.xlsx.load(
      await buildPayrollRunReport(periods[3], run, {
        printedBy: 'Payroll Fixture',
        balances: [],
        payslips: [],
        context: null,
        previous: null,
      }),
    );
    const register = report.getWorksheet('Payroll Report')!;
    const column = register.getRow(5).values as string[];
    expect(
      register.getRow(6).getCell(column.indexOf('Total Arrears')).value,
    ).toBe(900000);
    expect(register.getRow(6).getCell(column.indexOf('Gross Pay')).value).toBe(
      2400000,
    );
    expect(
      report.getWorksheet('Arrears Details')?.getRow(9).getCell(8).value,
    ).toBe(900000);
  });

  it('keeps manual arrears and proposed recovery separate and caps the final installment', async () => {
    const document = await manager.getRepository(Document).save({
      company_id: company.id,
      entity_type: DocumentEntityTypeEnum.EMPLOYEE,
      entity_id: employee.id,
      title: 'Fixture corrected payroll',
      file_name: 'fixture.pdf',
      original_file_name: 'fixture.pdf',
      file_path: 'fixture.pdf',
      is_verified: true,
    });
    const input = {
      employee_id: employee.id,
      source_period_id: periods[0].id,
      start_period_id: periods[3].id,
      source_module: 'PAYROLL' as const,
      source_reference: 'CORRECTION-JAN',
      earning_code: 'BASIC',
      component_code: 'ARREARS',
      corrected: '1500100.01',
      installment: '70.00',
      reason: 'Reviewed January calculation',
      evidence_id: document.id,
    };
    const draft = await arrears.create(preparer, input);
    await expect(arrears.create(preparer, input)).rejects.toMatchObject({
      status: 409,
    });
    await arrears.decide(preparer, draft.id, {
      action: 'SUBMIT',
      expected_version: 1,
      reason: 'Submit',
    });
    await arrears.decide(approver, draft.id, {
      action: 'APPROVE',
      expected_version: 2,
      reason: 'Verified',
    });
    const first = await arrears.due(manager, periods[3], employee.id, 'TZS');
    expect(first[0].amount).toBe('70.00');
    const { run } = await createRun(
      periods[3],
      { ...result(), arrears: first },
      true,
    );
    await arrears.post(manager, run);
    expect(
      (await arrears.due(manager, periods[4], employee.id, 'TZS'))[0].amount,
    ).toBe('30.01');

    const partial = await manager
      .getRepository(EmployeeCompensationVersion)
      .save({
        companyId: company.id,
        employeeId: employee.id,
        baseSalary: '1810000.00',
        currency: 'TZS',
        effectiveFrom: '2026-03-16',
        effectiveTo: '2026-03-31',
        status: EmployeeCompensationVersionStatusEnum.SUPERSEDED,
        approvedByCompanyUserId: approver.companyMembershipId,
      });
    const midMonth = await arrears.generate(preparer, {
      compensation_id: partial.id,
      start_period_id: periods[4].id,
      component_code: 'ARREARS',
    });
    expect(midMonth.created.map(({ amount }) => amount)).toEqual(['160000.00']);

    const [policy] = await manager.query<{ id: number }[]>(
      `
      INSERT INTO payroll_deduction_categories
       (company_id,code,name,description,component_code,authority_reference,effective_from,status,
        calculation,period_maximum,aggregate_percent,protected_net,priority,
        requires_document,requires_consent,carry_forward,prepared_by,legal_basis)
      VALUES ($1,'CALCULATION_ERROR','Salary overpayment','Fixture','OVERPAYMENT','Fixture notice','2026-01-01',
        'APPROVED','FIXED',1000000,100,0,1,true,true,true,$2,'WRITTEN_DEBT') RETURNING id
    `,
      [company.id, preparer.companyMembershipId],
    );
    const version = await manager
      .getRepository(EmployeeCompensationVersion)
      .save({
        companyId: company.id,
        employeeId: employee.id,
        baseSalary: '1400000.00',
        currency: 'TZS',
        effectiveFrom: '2026-02-01',
        effectiveTo: '2026-02-28',
        status: EmployeeCompensationVersionStatusEnum.SUPERSEDED,
        approvedByCompanyUserId: approver.companyMembershipId,
      });
    const detection = {
      compensation_id: version.id,
      start_period_id: periods[4].id,
      component_code: 'ARREARS',
      recovery_category_id: policy.id,
    };
    const {
      recovery_proposals: [proposal],
    } = await arrears.generate(preparer, detection);
    expect(proposal).toBeDefined();
    expect(
      (await arrears.generate(preparer, detection)).recovery_proposals,
    ).toEqual([]);
    const pay = {
      currency: 'TZS',
      gross: '1500000.00',
      net: '900000.00',
      componentCodes: [],
      payableThrough: periods[4].endDate,
    };
    expect(
      await recovery.applications(manager, periods[4], employee.id, pay),
    ).toEqual([]);
    await expect(
      recovery.decide(preparer, proposal, 'submit', {
        expected_version: 1,
        reason: 'Missing consent',
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('aggregates loss and damage deductions separately and offsets direct repayments and reversals', async () => {
    const [ordinary] = await manager.query<{ id: number }[]>(
      `
      INSERT INTO payroll_deduction_categories
       (company_id,code,name,description,component_code,authority_reference,effective_from,status,
        calculation,period_maximum,aggregate_percent,protected_net,priority,
        requires_document,requires_consent,carry_forward,prepared_by)
      VALUES ($1,'DEBT','Court debt','Fixture','OVERPAYMENT','Fixture award','2026-01-01','APPROVED',
        'FIXED',1000000,100,0,1,true,false,true,$2) RETURNING id
    `,
      [company.id, preparer.companyMembershipId],
    );
    const [loss] = await manager.query<{ id: number }[]>(
      `
      INSERT INTO payroll_deduction_categories
       (company_id,code,name,description,component_code,authority_reference,effective_from,status,
        calculation,period_maximum,aggregate_percent,protected_net,priority,requires_document,requires_consent,
        carry_forward,prepared_by,legal_basis,requires_acknowledgment,challenge_days)
      VALUES ($1,'LOSS','Loss','Fixture','OVERPAYMENT','Fixture written agreement','2026-01-01','APPROVED',
        'FIXED',1000000,25,0,2,true,true,true,$2,'LOSS_DAMAGE',true,2) RETURNING id
    `,
      [company.id, preparer.companyMembershipId],
    );
    const debts: number[] = [];
    for (const [index, categoryId] of [
      ordinary.id,
      loss.id,
      loss.id,
    ].entries()) {
      const [item] = await manager.query<{ id: number }[]>(
        `
        INSERT INTO payroll_employee_deductions
          (company_id,employee_id,category_id,initial_period_id,status,reference,reason,currency,
           amount,prepared_by,approved_by,notified_on)
        VALUES ($1,$2,$3,$4,'APPROVED',$5,'Fixture','TZS',$6,$7,$8,'2026-04-01') RETURNING id
      `,
        [
          company.id,
          employee.id,
          categoryId,
          periods[4].id,
          `FIXTURE-DEBT-${index}`,
          index === 0 ? '400000.00' : '150000.00',
          preparer.companyMembershipId,
          approver.companyMembershipId,
        ],
      );
      debts.push(item.id);
    }
    const pay = {
      currency: 'TZS',
      gross: '1000000.00',
      net: '900000.00',
      componentCodes: [],
      payableThrough: periods[4].endDate,
    };
    const installments = () =>
      recovery.applications(manager, periods[4], employee.id, pay);
    expect((await installments()).map(({ amount }) => amount)).toEqual([
      '400000.00',
      '150000.00',
      '100000.00',
    ]);
    const dto = {
      amount: '100000.00',
      reference: 'RECEIPT-01',
      paid_on: '2026-05-10',
      evidence: 'Bank confirmation',
    };
    const direct = await recovery.recordRepayment(approver, debts[0], dto);
    expect((await recovery.recordRepayment(approver, debts[0], dto)).id).toBe(
      direct.id,
    );
    expect((await installments())[0].amount).toBe('300000.00');
    await expect(
      recovery.recordRepayment(approver, debts[0], {
        ...dto,
        reference: 'RECEIPT-02',
        amount: '300000.01',
      }),
    ).rejects.toMatchObject({ status: 409 });
    await recovery.recordRepayment(approver, debts[0], {
      reference: 'REVERSAL-01',
      paid_on: '2026-05-12',
      evidence: 'Bank reversal',
      reverses_id: direct.id,
    });
    expect((await installments())[0].amount).toBe('400000.00');
    await recovery.reviseSchedule(approver, debts[0], {
      expected_version: 1,
      reason: 'Verified new repayment plan',
      installments: [{ period_id: periods[5].id, amount: '120000.01' }],
    });
    expect((await installments()).map(({ amount }) => amount)).toEqual([
      '150000.00',
      '100000.00',
    ]);
    expect(
      (await recovery.applications(manager, periods[5], employee.id, pay)).find(
        ({ deductionId }) => deductionId === debts[0],
      )?.amount,
    ).toBe('120000.01');
  });
});
