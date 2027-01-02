import 'reflect-metadata';
import { DataSource, EntityManager, In, type QueryRunner } from 'typeorm';
import { AppDataSource } from '../src/database/data-source';
import type { AuthenticatedUser } from '../src/common/interfaces/authenticated-user.interface';
import { Company } from '../src/modules/companies/entities/company.entity';
import { CompanyUser } from '../src/modules/companies/entities/company-user.entity';
import { provisionPayroll } from '../src/modules/companies/templates/payroll';
import { User } from '../src/modules/users/entities/user.entity';
import { Employee } from '../src/modules/hr/employees/entities/employee.entity';
import { AttendanceDailySummary } from '../src/modules/hr/attendance/processing/entities/attendance-daily-summary.entity';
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
import { SalaryStructure } from '../src/modules/hr/payroll/entities/salary-structure.entities';
import { SalaryStructureResolver } from '../src/modules/hr/payroll/services/salary-structures.service';
import { Document } from '../src/modules/hr/documents/entities/document.entity';
import { DocumentEntityTypeEnum } from '../src/modules/hr/documents/enums/document-entity-type.enum';
import {
  PayrollPeriodStatusEnum,
  PayrollProrationMethodEnum,
  EmployeePayrollEnrollmentStatusEnum,
  SalaryStructureStatusEnum,
  StatutoryCalculationBaseEnum,
  StatutorySchemeTypeEnum,
} from '../src/modules/hr/payroll/payroll.enums';
import { PayrollArrearsService } from '../src/modules/hr/payroll/services/payroll-arrears.service';
import { PayrollAuditService } from '../src/modules/hr/payroll/services/payroll-audit.service';
import { EmployeeDeductionsService } from '../src/modules/hr/payroll/services/employee-deductions.service';
import { payrollBusinessDate } from '../src/modules/hr/payroll/services/payroll-setup.helpers';
import {
  deductionCashJournal,
  deductionPayableRegister,
} from '../src/modules/hr/payroll/services/payroll-deduction-cash';
import {
  deductionObligationLinks,
  deductionObligationOwners,
  overlappingDeductionObligations,
} from '../src/modules/hr/payroll/services/payroll-deduction-obligations';
import { generateMonthlyPeriods } from '../src/modules/hr/payroll/services/payroll-period-generator';
import { buildPayrollRunReport } from '../src/modules/hr/payroll/services/payroll-run-report';
import { loadPayrollAdjustmentReport } from '../src/modules/hr/payroll/services/payroll-adjustment-report';
import { PayrollStatutoryCorrectionsService } from '../src/modules/hr/payroll/services/payroll-statutory-corrections.service';
import { PayrollAdjustmentJobsService } from '../src/modules/hr/payroll/services/payroll-adjustment-jobs.service';
import { FinalSettlementPostingService } from '../src/modules/hr/payroll/services/final-settlement-posting.service';
import { PayrollRunService } from '../src/modules/hr/payroll/services/payroll-run.service';
import { EmployeePayrollEnrollment } from '../src/modules/hr/payroll/entities/employee-payroll-enrollment.entities';
import { PayrollOvertimeRequest } from '../src/modules/hr/payroll/entities/payroll-overtime-request.entity';
import { PayrollPolicy } from '../src/modules/hr/payroll/entities/payroll-policy.entity';
import {
  OVERTIME_HR_REVIEW,
  PayrollOvertimeRequestService,
} from '../src/modules/hr/payroll/services/payroll-overtime-request.service';
import { loadPayrollOvertimeSources } from '../src/modules/hr/payroll/services/payroll-overtime-sources';
import type { FinalSettlement } from '../src/modules/hr/payroll/services/final-settlement-source';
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
  let corrections: PayrollStatutoryCorrectionsService;
  let jobs: PayrollAdjustmentJobsService;
  let runs: PayrollRunService;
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
      transaction: (
        operation: string | ((value: EntityManager) => unknown),
        callback?: (value: EntityManager) => unknown,
      ) => (typeof operation === 'function' ? operation : callback!)(manager),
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
      {
        upload: (
          input: {
            companyId: number;
            entityId: number;
            title: string;
            uploadedByCompanyUserId: number;
          },
          transaction: EntityManager,
        ) =>
          transaction.getRepository(Document).save({
            company_id: input.companyId,
            entity_id: input.entityId,
            entity_type: DocumentEntityTypeEnum.EMPLOYEE,
            module: 'PAYROLL' as Document['module'],
            title: input.title,
            file_name: 'signed.pdf',
            original_file_name: 'signed.pdf',
            file_path: 'signed.pdf',
            uploaded_by_company_user_id: input.uploadedByCompanyUserId,
          }),
      } as never,
    );
    arrears = new PayrollArrearsService(
      db,
      access as never,
      audit,
      notifications as never,
      recovery,
      {} as never,
      new SalaryStructureResolver(db.getRepository(SalaryStructure)),
    );
    corrections = new PayrollStatutoryCorrectionsService(
      db,
      access as never,
      audit,
    );
    jobs = new PayrollAdjustmentJobsService(
      db,
      {
        getMembershipContext: () =>
          Promise.resolve({
            membershipId: preparer.companyMembershipId,
            roles: [],
            permissions: preparer.permissions,
            grants: [],
          }),
      } as never,
      access as never,
      arrears,
    );
    runs = new PayrollRunService(
      db,
      access as never,
      {} as never,
      audit,
      {} as never,
      {} as never,
      recovery,
      {} as never,
      {} as never,
      notifications as never,
      {} as never,
      arrears,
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
      'payroll:deductions-approve',
      'payroll:deductions-read',
      'payroll:payments-confirm',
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
        adjustments: await loadPayrollAdjustmentReport(
          manager,
          periods[3],
          new Date('2026-05-26T00:00:00Z'),
        ),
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
    expect(
      report.getWorksheet('Outstanding Arrears')?.getRow(9).getCell(14).value,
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
    const schedule = {
      expected_version: 3,
      reason: 'Split the unallocated balance',
      installments: [
        { period_id: periods[4].id, amount: '10.01' },
        { period_id: periods[6].id, amount: '20.00' },
      ],
    };
    await expect(
      arrears.reviseSchedule(preparer, draft.id, schedule),
    ).rejects.toMatchObject({ status: 403 });
    await arrears.reviseSchedule(approver, draft.id, schedule);
    await expect(
      arrears.reviseSchedule(approver, draft.id, schedule),
    ).rejects.toMatchObject({ status: 409 });
    expect(
      (await arrears.due(manager, periods[4], employee.id, 'TZS'))[0].amount,
    ).toBe('10.01');
    expect(await arrears.due(manager, periods[5], employee.id, 'TZS')).toEqual(
      [],
    );
    expect(
      (await arrears.due(manager, periods[6], employee.id, 'TZS'))[0].amount,
    ).toBe('20.00');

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
      (await recovery.applications(manager, periods[4], employee.id, pay))
        .applications,
    ).toEqual([]);
    await expect(
      recovery.decide(preparer, proposal, 'submit', {
        expected_version: 1,
        reason: 'Missing consent',
      }),
    ).rejects.toMatchObject({ status: 400 });
    await recovery.authorizeProposal(preparer, proposal, {
      expected_version: 1,
      amount: '80000.00',
      evidence_id: document.id,
    });
    await recovery.requestConsent(preparer, proposal, {
      expected_version: 2,
      reason: 'Verified debt terms',
    });
    expect(await recovery.mine(self)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: proposal,
          consent_received: false,
          status: 'DRAFT',
        }),
      ]),
    );
    await expect(
      recovery.uploadConsent(preparer, proposal, {
        expected_version: 3,
        file: {
          fileName: 'signed.pdf',
          fileSize: 1,
          mimeType: 'application/pdf',
          fileString: 'YQ==',
        },
      }),
    ).rejects.toMatchObject({ status: 404 });
    await recovery.uploadConsent(self, proposal, {
      expected_version: 3,
      file: {
        fileName: 'signed.pdf',
        fileSize: 1,
        mimeType: 'application/pdf',
        fileString: 'YQ==',
      },
    });
    await recovery.decide(preparer, proposal, 'submit', {
      expected_version: 4,
      reason: 'Signed consent attached',
    });
    expect(
      (await recovery.applications(manager, periods[4], employee.id, pay))
        .applications,
    ).toEqual([]);
  });

  it('reconciles a verified historical earning once per approved source reference', async () => {
    const document = await manager.getRepository(Document).save({
      company_id: company.id,
      entity_type: DocumentEntityTypeEnum.EMPLOYEE,
      entity_id: employee.id,
      title: 'Approved correction',
      file_name: 'fixture.pdf',
      original_file_name: 'fixture.pdf',
      file_path: 'fixture.pdf',
      is_verified: true,
    });
    const correction = {
      employee_id: employee.id,
      source_period_id: periods[0].id,
      start_period_id: periods[3].id,
      source_module: 'PAYROLL' as const,
      source_reference: 'VERIFIED-BASIC-01',
      earned_on: periods[0].startDate,
      earning_code: 'BASIC',
      component_code: 'ARREARS',
      corrected: '1500250.00',
      reason: 'Authorized historical earning correction',
      evidence_id: document.id,
    };
    const reconciled = await arrears.reconcileEarningSource(
      preparer,
      correction,
    );
    expect(reconciled).toMatchObject({
      arrears_id: expect.any(Number),
      recovery_id: null,
    });
    expect(await arrears.reconcileEarningSource(preparer, correction)).toEqual(
      reconciled,
    );
    await expect(
      arrears.reconcileEarningSource(preparer, {
        ...correction,
        earned_on: periods[0].endDate,
      }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      arrears.reconcileEarningSource(preparer, {
        ...correction,
        source_reference: 'OUTSIDE-ORIGINAL-PERIOD',
        earned_on: periods[1].startDate,
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(
      await manager.query(
        'SELECT earned_on::text, target_period_id FROM payroll_earning_source_corrections WHERE id=$1',
        [reconciled.id],
      ),
    ).toEqual([
      { earned_on: periods[0].startDate, target_period_id: periods[3].id },
    ]);
    await expect(
      arrears.reconcileEarningSource(preparer, {
        ...correction,
        corrected: '1500300.00',
      }),
    ).rejects.toMatchObject({ status: 409 });
    const [record] = await manager.query<{ amount: string; status: string }[]>(
      'SELECT amount, status FROM payroll_arrears WHERE company_id=$1 AND id=$2',
      [company.id, reconciled.arrears_id],
    );
    expect(record).toEqual({ amount: '250.00', status: 'SUBMITTED' });
    const [category] = await manager.query<{ id: number }[]>(
      `
      INSERT INTO payroll_deduction_categories
       (company_id,code,name,description,component_code,authority_reference,effective_from,status,
        calculation,period_maximum,aggregate_percent,protected_net,priority,
        requires_document,requires_consent,carry_forward,prepared_by,legal_basis)
      VALUES ($1,'SOURCE_CORRECTION','Earning overpayment','Fixture','OVERPAYMENT','Fixture notice','2026-01-01',
        'APPROVED','FIXED',1000000,100,0,1,true,true,true,$2,'WRITTEN_DEBT') RETURNING id
    `,
      [company.id, preparer.companyMembershipId],
    );
    const recoveryInput = {
      ...correction,
      source_period_id: periods[1].id,
      earned_on: periods[1].startDate,
      source_reference: 'VERIFIED-BASIC-02',
      corrected: '1499750.00',
      recovery_category_id: category.id,
    };
    const proposed = await arrears.reconcileEarningSource(
      preparer,
      recoveryInput,
    );
    expect(proposed).toMatchObject({
      arrears_id: null,
      recovery_id: expect.any(Number),
    });
    expect(
      await arrears.reconcileEarningSource(preparer, recoveryInput),
    ).toEqual(proposed);
    const [recoveryDraft] = await manager.query<
      { status: string; consent_received: boolean }[]
    >(
      'SELECT status, (consent_id IS NOT NULL) AS consent_received FROM payroll_employee_deductions WHERE company_id=$1 AND id=$2',
      [company.id, proposed.recovery_id],
    );
    expect(recoveryDraft).toEqual({ status: 'DRAFT', consent_received: false });
    await manager.query(
      `
      UPDATE published_payslips SET payment_status='PENDING', payment_date=NULL, payment_reference=NULL
      WHERE company_id=$1 AND employee_id=$2 AND period=$3`,
      [company.id, employee.id, periods[1].startDate.slice(0, 7)],
    );
    await expect(
      recovery.authorizeProposal(preparer, proposed.recovery_id!, {
        expected_version: 1,
        amount: '200.00',
        evidence_id: correction.evidence_id,
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('transfers a verified attendance correction to the next available payroll without replacing the snapshot', async () => {
    const original = periods[0];
    for (const period of periods.slice(3)) {
      await manager
        .getRepository(PayrollPeriod)
        .update(period.id, { status: PayrollPeriodStatusEnum.PROCESSING });
    }
    const [next] = generateMonthlyPeriods({
      startDate: '2090-01-01',
      endDate: '2090-01-31',
      cutoffDay: 20,
      paymentDay: 25,
    });
    const target = await manager.getRepository(PayrollPeriod).save({
      ...next,
      sequence: 99,
      companyId: company.id,
      calendarId: original.calendarId,
      status: PayrollPeriodStatusEnum.SCHEDULED,
    });
    const workDate = '2026-01-15';
    await manager.query(
      `WITH locked AS (
        INSERT INTO attendance_periods (company_id,start_date,end_date,status,snapshot_version,approved_by,approved_at,locked_at)
        VALUES ($1,$2,$2,'LOCKED',1,$5,now(),now()) RETURNING id
      ), snapshot AS (
        INSERT INTO attendance_period_snapshots (period_id,version,employee_id,attendance_date,result)
        SELECT id,1,$3,$2,'{"approved_overtime_minutes":0}'::jsonb FROM locked
        RETURNING period_id,version,employee_id,attendance_date,result
      ) INSERT INTO attendance_payroll_inputs
        (attendance_period_id,snapshot_version,payroll_period_id,employee_id,attendance_date,reference_data,imported_by)
        SELECT period_id,version,$4,employee_id,attendance_date,result,$5 FROM snapshot`,
      [
        company.id,
        workDate,
        employee.id,
        original.id,
        approver.companyMembershipId,
      ],
    );
    const document = await manager.getRepository(Document).save({
      company_id: company.id,
      entity_type: DocumentEntityTypeEnum.EMPLOYEE,
      entity_id: employee.id,
      title: 'Verified January overtime correction',
      file_name: 'fixture.pdf',
      original_file_name: 'fixture.pdf',
      file_path: 'fixture.pdf',
      is_verified: true,
    });
    const input = {
      employee_id: employee.id,
      source: 'ATTENDANCE' as const,
      work_date: workDate,
      earning_code: 'OVERTIME',
      corrected: '250.00',
      reason: 'Verified original period overtime entitlement',
      evidence_id: document.id,
    };
    const receipt = await arrears.reconcileHistoricalHrSource(preparer, input);
    expect(receipt).toMatchObject({
      arrears_id: expect.any(Number),
      recovery_id: null,
    });
    expect(await arrears.reconcileHistoricalHrSource(preparer, input)).toEqual(
      receipt,
    );
    const [adjustment] = await manager.query<{ target_period_id: number }[]>(
      'SELECT target_period_id FROM payroll_earning_source_corrections WHERE id=$1',
      [receipt.id],
    );
    expect(adjustment.target_period_id).toBe(target.id);
    const [frozen] = await manager.query<{ reference_data: unknown }[]>(
      'SELECT reference_data FROM attendance_payroll_inputs WHERE payroll_period_id=$1 AND employee_id=$2',
      [original.id, employee.id],
    );
    expect(frozen.reference_data).toEqual({ approved_overtime_minutes: 0 });

    const [leave] = await manager.query<{ id: number }[]>(
      `
      WITH kind AS (INSERT INTO leave_types (company_id,name,code) VALUES ($1,'Fixture annual leave','FIXTURE_ANNUAL') RETURNING id)
      INSERT INTO leave_requests (company_id,employee_id,leave_type_id,leave_no,start_date,end_date,total_days,reason,created_by_company_user_id,version,status)
      SELECT $1,$2,id,'SOURCE-LEAVE-01','2026-01-19','2026-01-19',1,'Fixture annual leave',$3,1,'approved' FROM kind
      RETURNING id`,
      [company.id, employee.id, approver.companyMembershipId],
    );
    await manager.query(
      `
      INSERT INTO salary_components (company_id,code,name,category,calculation_method,calculation_config,include_in_gross,version)
      VALUES ($1,'ANNUAL_FIXTURE','Fixture leave allowance','EARNING','POLICY_BASED',
        '{"leave_type_code":"FIXTURE_ANNUAL","annual_amount":"600"}'::jsonb,true,1)`,
      [company.id],
    );
    const leaveInput = {
      ...input,
      source: 'LEAVE' as const,
      work_date: undefined,
      leave_request_id: leave.id,
      earning_code: 'ANNUAL_FIXTURE',
      corrected: '600.00',
    };
    const leaveReceipt = await arrears.reconcileHistoricalHrSource(
      preparer,
      leaveInput,
    );
    expect(leaveReceipt).toMatchObject({
      arrears_id: expect.any(Number),
      recovery_id: null,
    });
    expect(
      await arrears.reconcileHistoricalHrSource(preparer, leaveInput),
    ).toEqual(leaveReceipt);
  });

  it('detects a fixed allowance from a replacement structure when basic salary stays the same', async () => {
    const original = periods[0];
    const target = periods[3];
    const originalStructure = await manager
      .getRepository(SalaryStructure)
      .findOneByOrFail({
        companyId: company.id,
        code: 'STR001',
      });
    await manager.getRepository(SalaryStructure).update(
      { companyId: company.id, code: In(['STR001', 'STR003']) },
      {
        status: SalaryStructureStatusEnum.ACTIVE,
        effectiveFrom: original.startDate,
      },
    );
    const originalSalary = await manager
      .getRepository(EmployeeCompensationVersion)
      .save({
        companyId: company.id,
        employeeId: employee.id,
        salaryStructureCode: originalStructure.code,
        effectiveFrom: '2025-01-01',
        effectiveTo: '2025-12-31',
        baseSalary: '1500000.00',
        currency: 'TZS',
        status: EmployeeCompensationVersionStatusEnum.SUPERSEDED,
      });
    const approvedSalary = await manager
      .getRepository(EmployeeCompensationVersion)
      .save({
        companyId: company.id,
        employeeId: employee.id,
        salaryStructureCode: 'STR003',
        effectiveFrom: original.startDate,
        effectiveTo: original.endDate,
        baseSalary: '1500000.00',
        currency: 'TZS',
        status: EmployeeCompensationVersionStatusEnum.ACTIVE,
        approvedByCompanyUserId: approver.companyMembershipId,
      });
    const locked = await manager.getRepository(PayrollRun).findOneByOrFail({
      companyId: company.id,
      periodId: original.id,
      status: 'LOCKED',
    });
    locked.results[0].compensationVersionIds = [originalSalary.id];
    locked.results[0].structureVersions = [
      {
        structureId: originalStructure.id,
        code: originalStructure.code,
        compensationVersionId: originalSalary.id,
        versionNumber: originalStructure.versionNumber,
        from: original.startDate,
        to: original.endDate,
      },
    ];
    await manager
      .getRepository(PayrollRun)
      .update(locked.id, { results: locked.results });
    await arrears.createPolicy(preparer, {
      effective_from: target.startDate,
      automatic_salary: true,
      treatment_reference: 'Fixture fixed allowance',
      component_treatments: [
        {
          earning_code: 'BASIC',
          component_code: 'ARREARS',
          authority_reference: 'Fixture salary',
        },
        {
          earning_code: 'TRANSPORT',
          component_code: 'ARREARS',
          authority_reference: 'Fixture transport',
        },
      ],
    });
    const input = {
      compensation_id: approvedSalary.id,
      start_period_id: target.id,
      component_code: 'ARREARS',
    };
    expect((await arrears.generate(preparer, input)).created).toEqual([
      expect.objectContaining({
        earning_code: 'TRANSPORT',
        original: '0.00',
        amount: '150000.00',
      }),
    ]);
    expect((await arrears.generate(preparer, input)).created).toEqual([]);
  });

  it('queues approved late overtime and generates one historical arrears case from frozen evidence', async () => {
    const original = periods[0];
    const target = periods[3];
    const workDate = '2026-01-16';
    const structure = await manager
      .getRepository(SalaryStructure)
      .findOneByOrFail({
        companyId: company.id,
        code: 'STR001',
      });
    await manager.getRepository(SalaryStructure).update(structure.id, {
      status: SalaryStructureStatusEnum.ACTIVE,
      effectiveFrom: original.startDate,
    });
    const salary = await manager
      .getRepository(EmployeeCompensationVersion)
      .save({
        companyId: company.id,
        employeeId: employee.id,
        salaryStructureCode: structure.code,
        effectiveFrom: original.startDate,
        baseSalary: '1500000.00',
        currency: 'TZS',
        status: EmployeeCompensationVersionStatusEnum.ACTIVE,
      });
    await manager.getRepository(EmployeePayrollEnrollment).save({
      companyId: company.id,
      employeeId: employee.id,
      calendarId: original.calendarId,
      paymentMethod: 'CASH',
      salaryStructureCode: structure.code,
      effectiveFrom: original.startDate,
      compensationVersionId: salary.id,
      status: EmployeePayrollEnrollmentStatusEnum.ACTIVE,
    });
    const source = await manager.getRepository(PayrollRun).findOneByOrFail({
      companyId: company.id,
      periodId: original.id,
      status: 'LOCKED',
    });
    source.results[0].structureVersions = [
      {
        structureId: structure.id,
        code: structure.code,
        compensationVersionId: salary.id,
        versionNumber: structure.versionNumber,
        from: original.startDate,
        to: original.endDate,
      },
    ];
    await manager
      .getRepository(PayrollRun)
      .update(source.id, { results: source.results });
    await arrears.createPolicy(preparer, {
      effective_from: target.startDate,
      automatic_salary: true,
      treatment_reference: 'Fixture historical overtime treatment',
      component_treatments: [
        {
          earning_code: 'OVERTIME',
          component_code: 'ARREARS',
          authority_reference: 'Fixture rule',
        },
      ],
    });
    const frozen = {
      overtime_minutes: 180,
      approved_overtime_minutes: 0,
      payroll_metrics: {
        holiday_work_minutes: 0,
        night_work_minutes: 0,
        rest_day_work_minutes: 0,
      },
    };
    await manager.getRepository(AttendanceDailySummary).save({
      companyId: company.id,
      employeeId: employee.id,
      attendanceDate: workDate,
      scheduleSource: 'PUBLISHED',
      attendanceStatus: 'PRESENT',
      workMinutes: 660,
      overtimeMinutes: 180,
      flags: { overtimeRequiresApproval: true },
    });
    await manager.query(
      `
      WITH locked AS (
        INSERT INTO attendance_periods (company_id,start_date,end_date,status,snapshot_version,approved_by,approved_at,locked_at)
        VALUES ($1,$2,$2,'LOCKED',1,$5,now(),now()) RETURNING id
      ), snapshot AS (
        INSERT INTO attendance_period_snapshots (period_id,version,employee_id,attendance_date,result)
        SELECT id,1,$3,$2,$6::jsonb FROM locked RETURNING period_id,version,employee_id,attendance_date,result
      ) INSERT INTO attendance_payroll_inputs
        (attendance_period_id,snapshot_version,payroll_period_id,employee_id,attendance_date,reference_data,imported_by)
        SELECT period_id,version,$4,employee_id,attendance_date,result,$5 FROM snapshot`,
      [
        company.id,
        workDate,
        employee.id,
        original.id,
        approver.companyMembershipId,
        JSON.stringify(frozen),
      ],
    );
    const request = await manager.getRepository(PayrollOvertimeRequest).save({
      companyId: company.id,
      employeeId: employee.id,
      workDate,
      requestedMinutes: 120,
      reason: 'Fixture late overtime',
      status: 'PENDING_HR',
    });
    const overtime = new PayrollOvertimeRequestService(
      access as never,
      new PayrollAuditService(
        manager.getRepository(PayrollAuditLog),
        access as never,
      ),
      manager.getRepository(PayrollOvertimeRequest),
      manager.getRepository(Employee),
      manager.getRepository(AttendanceDailySummary),
      manager.getRepository(PayrollPolicy),
    );
    const reviewed = await overtime.decideHr(
      {
        ...approver,
        permissions: [...approver.permissions, OVERTIME_HR_REVIEW],
      },
      request.id,
      true,
      {},
    );
    expect(reviewed).toMatchObject({
      status: 'APPROVED',
      historicalPeriodId: original.id,
    });
    expect(await arrears.historicalReview(preparer)).toEqual([
      expect.objectContaining({
        source: 'OVERTIME',
        requestId: request.id,
        periodId: original.id,
      }),
    ]);
    expect(
      await loadPayrollOvertimeSources(
        manager,
        company.id,
        employee.id,
        target.id,
        target.startDate,
        target.endDate,
      ),
    ).toEqual([]);
    await arrears.prepareClosedOvertimeCorrections(manager, preparer, target);
    await arrears.prepareClosedOvertimeCorrections(manager, preparer, target);
    const cases = await arrears.list(preparer, {});
    expect(cases).toEqual([
      expect.objectContaining({
        source_module: 'OVERTIME',
        status: 'SUBMITTED',
        amount: '23076.92',
      }),
    ]);
    await expect(arrears.historicalReview(preparer)).resolves.toEqual([]);
    await arrears.decide(approver, cases[0].id, {
      action: 'APPROVE',
      expected_version: 1,
      reason: 'Verified attendance',
    });
    expect(await arrears.due(manager, target, employee.id, 'TZS')).toEqual([
      expect.objectContaining({
        amount: '23076.92',
        sourcePeriodId: original.id,
      }),
    ]);
    expect(
      await manager.query(
        'SELECT result FROM attendance_period_snapshots WHERE employee_id=$1',
        [employee.id],
      ),
    ).toEqual([{ result: frozen }]);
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
           amount,prepared_by,approved_by,notified_on,loss_review)
        VALUES ($1,$2,$3,$4,'APPROVED',$5,'Fixture','TZS',$6,$7,$8,'2026-04-01',$9) RETURNING id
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
          index === 0
            ? null
            : JSON.stringify({
                actual_loss: '150000.00',
                findings: 'Fixture incident findings',
                calculation: 'Fixture replacement cost',
              }),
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
    const installments = async () =>
      (await recovery.applications(manager, periods[4], employee.id, pay))
        .applications;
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
    await expect(
      recovery.recordRepayment(approver, debts[0], dto),
    ).rejects.toMatchObject({ status: 409 });
    await manager.query(
      `INSERT INTO payroll_accounting_mappings
      (company_id,posting_event,debit_account_id,credit_account_id,version)
      SELECT $1,'RECOVERY_RECEIPT',debit.id,credit.id,1 FROM payroll_gl_accounts debit
      JOIN payroll_gl_accounts credit ON credit.company_id = debit.company_id
      WHERE debit.company_id = $1 AND debit.code = 'BANK' AND credit.code = 'OVERPAYMENT_RECEIVABLE'`,
      [company.id],
    );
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
    const journal = await manager.query<
      { reference: string; debit: string; credit: string }[]
    >(
      `
      SELECT r.reference, debit.code AS debit, credit.code AS credit FROM payroll_recovery_receipt_journal j
      JOIN payroll_recovery_repayments r ON (r.company_id,r.id) = (j.company_id,j.receipt_id)
      JOIN payroll_gl_accounts debit ON debit.id = j.debit_account_id
      JOIN payroll_gl_accounts credit ON credit.id = j.credit_account_id
      WHERE j.company_id = $1 ORDER BY j.receipt_id`,
      [company.id],
    );
    expect(journal).toEqual([
      {
        reference: 'RECEIPT-01',
        debit: 'BANK',
        credit: 'OVERPAYMENT_RECEIVABLE',
      },
      {
        reference: 'REVERSAL-01',
        debit: 'OVERPAYMENT_RECEIVABLE',
        credit: 'BANK',
      },
    ]);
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
      (
        await recovery.applications(manager, periods[5], employee.id, pay)
      ).applications.find(({ deductionId }) => deductionId === debts[0])
        ?.amount,
    ).toBe('120000.01');
    const report = await loadPayrollAdjustmentReport(
      manager,
      periods[4],
      new Date('2026-05-26T00:00:00Z'),
    );
    expect(report.recovery).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: debts[0], outstanding: '400000.00' }),
      ]),
    );
    expect(report.schedule).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: debts[0], target: '120000.01' }),
      ]),
    );
    expect(report.receipts.map(({ reference }) => reference)).toEqual([
      'RECEIPT-01',
      'REVERSAL-01',
    ]);
  });

  it('requires the assigned arrears reviewers and reconciles a historical statutory difference separately', async () => {
    const finalApprover = await actor('final', ['payroll:arrears-approve']);
    const [workflow] = await manager.query<{ id: number }[]>(
      `
      INSERT INTO payroll_approval_workflows (company_id,workflow_type,name,is_active,version)
      VALUES ($1,'ARREARS','Historical review',true,1) RETURNING id`,
      [company.id],
    );
    await manager.query(
      `INSERT INTO payroll_approval_levels (company_id,workflow_id,level_order,name,approver_type,company_user_id)
      VALUES ($1,$2,1,'Review','USER',$3),($1,$2,2,'Approval','USER',$4)`,
      [
        company.id,
        workflow.id,
        approver.companyMembershipId,
        finalApprover.companyMembershipId,
      ],
    );
    const [source] = await manager.query<{ id: number }[]>(
      'SELECT id FROM payroll_runs WHERE (company_id,period_id) = ($1,$2)',
      [company.id, periods[0].id],
    );
    const locked = await manager
      .getRepository(PayrollRun)
      .findOneByOrFail({ id: source.id, companyId: company.id });
    locked.results[0].report = {
      identity: {
        name: 'Fixture employee',
        number: employee.employee_no,
        hireDate: null,
        exitDate: null,
        exitReason: null,
      },
      taxableIncome: '1500000.00',
      components: {},
      corrections: [],
      statutory: [
        {
          scheme_code: 'PAYE',
          scheme_name: 'PAYE',
          scheme_type: StatutorySchemeTypeEnum.INCOME_TAX,
          version_id: null,
          version_number: null,
          calculation_base: StatutoryCalculationBaseEnum.TAXABLE_INCOME,
          base_amount: '1500000.00',
          employee_amount: '300000.00',
          employer_amount: '0.00',
          employee_component_code: 'PAYE',
          employer_component_code: null,
          deduct_before_paye: false,
          generates_liability: true,
        },
      ],
    };
    await manager
      .getRepository(PayrollRun)
      .update(locked.id, { results: locked.results });
    const document = await manager.getRepository(Document).save({
      company_id: company.id,
      entity_type: DocumentEntityTypeEnum.EMPLOYEE,
      entity_id: employee.id,
      title: 'Approved earning correction',
      file_name: 'fixture.pdf',
      original_file_name: 'fixture.pdf',
      file_path: 'fixture.pdf',
      is_verified: true,
    });
    const item = await arrears.create(preparer, {
      employee_id: employee.id,
      source_period_id: periods[0].id,
      start_period_id: periods[3].id,
      source_module: 'PAYROLL',
      source_reference: 'FIXTURE-WORKFLOW',
      earning_code: 'BASIC',
      component_code: 'ARREARS',
      corrected: '1510000.00',
      reason: 'Backdated entitlement',
      evidence_id: document.id,
    });
    await arrears.decide(preparer, item.id, {
      action: 'SUBMIT',
      expected_version: 1,
      reason: 'Submit',
    });
    await expect(
      arrears.decide(finalApprover, item.id, {
        action: 'APPROVE',
        expected_version: 2,
        reason: 'Out of order',
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(
      await arrears.decide(approver, item.id, {
        action: 'APPROVE',
        expected_version: 2,
        reason: 'Reviewed',
      }),
    ).toMatchObject({ status: 'SUBMITTED' });
    expect(await arrears.due(manager, periods[3], employee.id, 'TZS')).toEqual(
      [],
    );
    expect(
      await arrears.decide(finalApprover, item.id, {
        action: 'APPROVE',
        expected_version: 3,
        reason: 'Approved',
      }),
    ).toMatchObject({ status: 'APPROVED' });

    const [earning] = await manager.query<{ id: number }[]>(
      `
      INSERT INTO payroll_earning_source_corrections (company_id,employee_id,source_period_id,target_period_id,source_module,
        source_reference,earning_code,arrears_component_code,evidence_id,corrected_amount,previous_amount,arrears_id,prepared_by)
      VALUES ($1,$2,$3,$4,'PAYROLL','FIXTURE-WORKFLOW','BASIC','ARREARS',$5,1510000,1500000,$6,$7) RETURNING id`,
      [
        company.id,
        employee.id,
        periods[0].id,
        periods[3].id,
        document.id,
        item.id,
        preparer.companyMembershipId,
      ],
    );
    expect(
      await corrections.earningCorrectionOptions(
        preparer,
        employee.id,
        periods[0].id,
      ),
    ).toMatchObject([{ id: earning.id }]);
    expect(
      await corrections.earningCorrectionOptions(
        preparer,
        employee.id,
        periods[1].id,
      ),
    ).toEqual([]);
    const correction = await corrections.create(preparer, {
      employee_id: employee.id,
      original_period_id: periods[0].id,
      earning_source_correction_id: earning.id,
      scheme_code: 'PAYE',
      corrected_employee: '295000.00',
      corrected_employer: '0.00',
      reference: 'TEST-STATUTORY',
      authority_reference: 'Fixture authority decision',
      reason: 'Reconcile same-period adjustment',
    });
    await corrections.decide(approver, correction.id, {
      action: 'APPROVE',
      expected_version: 1,
      reason: 'Reviewed',
    });
    await corrections.decide(approver, correction.id, {
      action: 'FILE',
      expected_version: 2,
      reason: 'Filed with authority',
      evidence_reference: 'FILE-REF',
      date: '2026-05-25',
    });
    const confirm = {
      action: 'RECONCILE' as const,
      expected_version: 3,
      reason: 'Remittance matched',
      evidence_reference: 'ACCOUNT-REF',
      date: '2026-05-26',
      employee_difference: '-5000.00',
      employer_difference: '0.00',
    };
    await expect(
      corrections.decide(approver, correction.id, {
        ...confirm,
        employee_difference: '-4999.99',
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(
      await corrections.decide(approver, correction.id, confirm),
    ).toMatchObject({ status: 'RECONCILED' });
    const report = await loadPayrollAdjustmentReport(
      manager,
      periods[3],
      new Date('2026-05-26T00:00:00Z'),
    );
    expect(report.arrears).toEqual([
      expect.objectContaining({ outstanding: '10000.00' }),
    ]);
    expect(report.statutory).toEqual([
      expect.objectContaining({
        employee_difference: '-5000.00',
        filing_reference: 'FILE-REF',
        earning_source_correction_id: earning.id,
      }),
    ]);
    expect(
      (
        await manager
          .getRepository(PayrollRun)
          .findOneByOrFail({ id: locked.id })
      ).results[0].report?.statutory[0].employee_amount,
    ).toBe('300000.00');
  });

  it('processes queued compensation once and reserves off-cycle arrears until paid or voided', async () => {
    const version = await manager
      .getRepository(EmployeeCompensationVersion)
      .save({
        companyId: company.id,
        employeeId: employee.id,
        baseSalary: '1600000.00',
        currency: 'TZS',
        effectiveFrom: '2026-01-01',
        effectiveTo: '2026-01-31',
        status: EmployeeCompensationVersionStatusEnum.SUPERSEDED,
        approvedByCompanyUserId: approver.companyMembershipId,
      });
    const request = {
      jobs: [
        {
          compensation_id: version.id,
          start_period_id: periods[3].id,
          component_code: 'ARREARS',
        },
      ],
    };
    expect((await jobs.enqueue(preparer, request)).jobs).toHaveLength(1);
    expect((await jobs.enqueue(preparer, request)).jobs).toHaveLength(0);
    expect(await jobs.processNext()).toBe(true);
    expect(await jobs.processNext()).toBe(false);
    expect(await jobs.list(preparer)).toEqual([
      expect.objectContaining({
        status: 'SUCCEEDED',
        attempts: 1,
        result: { arrears: 1, recoveries: 0, periods_to_review: [] },
      }),
    ]);
    const [adjustment] = await arrears.list(preparer, {});
    await arrears.decide(approver, adjustment.id, {
      action: 'APPROVE',
      expected_version: adjustment.version,
      reason: 'Authorized',
    });
    const [requestRow] = await manager.query<{ id: number }[]>(
      `
      INSERT INTO offboarding_requests (company_id,employee_id,offboarding_code,title,offboarding_type,reason,last_working_date,version)
      VALUES ($1,$2,$3,'Fixture exit','termination','Fixture', $4,1) RETURNING id`,
      [company.id, employee.id, `${fixture}-exit`, periods[3].endDate],
    );
    const [policy] = await manager.query<{ id: number }[]>(
      `
      INSERT INTO payroll_exit_settlement_policies (company_id,effective_from,authority_reference,rules,prepared_by)
      VALUES ($1,'2026-01-01','Fixture policy','{}',$2) RETURNING id`,
      [company.id, preparer.companyMembershipId],
    );
    const allocations = await arrears.due(
      manager,
      periods[3],
      employee.id,
      'TZS',
    );
    const [settlement] = await manager.query<FinalSettlement[]>(
      `
      INSERT INTO payroll_exit_settlements (company_id,case_id,employee_id,policy_id,period_id,revision,reference,
        route,status,exit_date,due_date,currency,net_amount,inputs,calculation,fingerprint,prepared_by,approved_by)
      VALUES ($1,$2,$3,$4,$5,1,'OFF-CYCLE-01','OFF_CYCLE','APPROVED',$6,$6,'TZS',100000,$7::jsonb,$8::jsonb,'fixture',$9,$10)
      RETURNING *`,
      [
        company.id,
        requestRow.id,
        employee.id,
        policy.id,
        periods[3].id,
        periods[3].endDate,
        JSON.stringify({ lines: [], decision: {}, resolvedItemIds: [] }),
        JSON.stringify({ ...result(), arrears: allocations }),
        preparer.companyMembershipId,
        approver.companyMembershipId,
      ],
    );
    const posting = new FinalSettlementPostingService(
      {} as never,
      {} as never,
      access as never,
      {} as never,
      recovery,
    );
    await posting.reserve(manager, approver, settlement);
    expect(await arrears.due(manager, periods[4], employee.id, 'TZS')).toEqual(
      [],
    );
    expect((await arrears.list(self, {}, true))[0]).toMatchObject({
      posted: '100000.00',
      settled: '0',
    });
    await manager.query(
      'UPDATE payroll_exit_settlements SET status = $2 WHERE id = $1',
      [settlement.id, 'PAID'],
    );
    expect((await arrears.list(self, {}, true))[0]).toMatchObject({
      settled: '100000.00',
      outstanding: '0.00',
    });
    await manager.query(
      'UPDATE payroll_exit_settlements SET status = $2 WHERE id = $1',
      [settlement.id, 'VOID'],
    );
    expect(
      (await arrears.due(manager, periods[4], employee.id, 'TZS'))[0].amount,
    ).toBe('100000.00');
  });

  it('cancels a provisional run without consuming the approved arrears balance', async () => {
    const period = periods[3];
    await manager
      .getRepository(PayrollPeriod)
      .update(period.id, { status: PayrollPeriodStatusEnum.PROCESSING });
    const calculation = await manager.getRepository(PayrollRun).save({
      companyId: company.id,
      periodId: period.id,
      status: 'CALCULATED',
      results: [result()],
      fingerprint: 'fixture',
      preparedBy: preparer.companyMembershipId,
    });
    const cancelled = await runs.cancelCalculation(
      preparer,
      period.id,
      calculation.version,
      'Review proposed payroll adjustments',
    );
    expect(cancelled).toMatchObject({ status: 'CANCELLED', results: [] });
    expect(
      (
        await manager
          .getRepository(PayrollRun)
          .findOneByOrFail({ id: calculation.id })
      ).results,
    ).toHaveLength(1);
    expect(
      (
        await manager
          .getRepository(PayrollPeriod)
          .findOneByOrFail({ id: period.id })
      ).status,
    ).toBe(PayrollPeriodStatusEnum.OPEN);
    const [{ count }] = await manager.query<{ count: number }[]>(
      'SELECT COUNT(*)::int AS count FROM payroll_arrears_allocations WHERE (company_id,run_id) = ($1,$2)',
      [company.id, calculation.id],
    );
    expect(count).toBe(0);
  });

  it('transfers an outstanding case, links duplicate sources and reconciles a beneficiary payment', async () => {
    const current = await manager
      .getRepository(PayrollCalendar)
      .findOneByOrFail({ companyId: company.id });
    const year = new Date().getFullYear() + 1;
    const calendar = await manager.getRepository(PayrollCalendar).save({
      ...current,
      id: undefined,
      code: 'DEDUCTIONS-FUTURE',
      name: 'Transferred payroll',
      startDate: `${year}-02-01`,
      endDate: new Date(Date.UTC(year, 2, 0)).toISOString().slice(0, 10),
      isDefault: false,
    });
    const [newPeriod] = await manager.getRepository(PayrollPeriod).save(
      generateMonthlyPeriods({
        startDate: calendar.startDate,
        endDate: calendar.endDate,
        cutoffDay: 20,
        paymentDay: 25,
      }).map((period) => ({
        ...period,
        companyId: company.id,
        calendarId: calendar.id,
        status: PayrollPeriodStatusEnum.OPEN,
      })),
    );
    const [policy] = await manager.query<{ id: number }[]>(
      `INSERT INTO payroll_deduction_categories
      (company_id,code,name,description,component_code,authority_reference,effective_from,status,calculation,
       period_maximum,aggregate_percent,protected_net,priority,requires_document,requires_consent,carry_forward,prepared_by)
       VALUES ($1,'TRANSFER_TEST','Transfer policy','Fixture','UNION','Fixture order','2026-01-01','APPROVED','FIXED',
       1000,100,0,1,false,false,true,$2) RETURNING id`,
      [company.id, preparer.companyMembershipId],
    );
    const [deduction] = await manager.query<{ id: number; version: number }[]>(
      `INSERT INTO payroll_employee_deductions
      (company_id,employee_id,category_id,initial_period_id,status,reference,reason,currency,amount,prepared_by,approved_by,installment_amount)
      VALUES ($1,$2,$3,$4,'APPROVED','TRANSFER-ORIGINAL','Fixture','TZS',1000,$5,$6,300) RETURNING id,version`,
      [
        company.id,
        employee.id,
        policy.id,
        periods[6].id,
        preparer.companyMembershipId,
        approver.companyMembershipId,
      ],
    );
    const replacement = await recovery.draftCategory(preparer, {
      code: 'TRANSFER_TEST',
      name: 'Replacement policy',
      description: 'Fixture',
      component_code: 'UNION',
      authority_reference: 'Fixture order',
      effective_from: newPeriod.startDate,
      calculation: 'FIXED',
      period_maximum: '1000',
      aggregate_percent: '100',
      protected_net: '0',
      priority: 1,
      requires_document: false,
      requires_consent: false,
      carry_forward: true,
    });
    await recovery.decideCategory(
      approver,
      replacement.id,
      { expected_version: replacement.version, reason: 'Approved successor' },
      true,
    );
    await recovery.transferDeduction(approver, deduction.id, {
      expected_version: deduction.version,
      category_id: replacement.id,
      period_id: newPeriod.id,
      installment_amount: '225.00',
      reason: 'Moved to the new payroll calendar',
    });
    const first = await recovery.applications(manager, newPeriod, employee.id, {
      currency: 'TZS',
      gross: '1000',
      net: '1000',
      componentCodes: [],
      payableThrough: newPeriod.endDate,
      aggregateRemaining: 20000n,
      protectedNet: 0n,
    });
    expect(first.applications).toEqual([
      expect.objectContaining({ deductionId: deduction.id, amount: '200.00' }),
    ]);
    expect(first.deferred).toEqual([
      expect.objectContaining({ requested: '225.00', deferred: '25.00' }),
    ]);
    const [input] = await manager.query<{ id: number }[]>(
      `INSERT INTO employee_payroll_period_inputs
      (company_id,period_id,employee_id,reference,component_code,amount,reason,status,requested_by,approved_by,version)
      VALUES ($1,$2,$3,'OTHER-REF','WELFARE',50,'Fixture','APPROVED',$4,$5,1) RETURNING id`,
      [
        company.id,
        newPeriod.id,
        employee.id,
        preparer.companyMembershipId,
        approver.companyMembershipId,
      ],
    );
    const sources = [
      {
        source_type: 'CASE' as const,
        source_key: String(deduction.id),
        reference: 'TRANSFER-ORIGINAL',
        component_code: 'UNION',
      },
      {
        source_type: 'INPUT' as const,
        source_key: String(input.id),
        reference: 'OTHER-REF',
        component_code: 'WELFARE',
      },
    ];
    await recovery.linkObligations(approver, {
      employee_id: employee.id,
      obligation_reference: 'Fixture shared debt',
      owner: sources[0],
      sources,
    });
    const links = await deductionObligationLinks(
      manager,
      company.id,
      employee.id,
    );
    expect(overlappingDeductionObligations(sources, links)).toEqual([
      'FIXTURE SHARED DEBT (UNION, WELFARE)',
    ]);
    const owners = await deductionObligationOwners(
      manager,
      company.id,
      employee.id,
    );
    expect(
      overlappingDeductionObligations([sources[1]], links, owners),
    ).toEqual(['FIXTURE SHARED DEBT (WELFARE)']);
    expect(
      overlappingDeductionObligations([sources[0]], links, owners),
    ).toEqual([]);

    await recovery.savePayee(preparer, {
      component_code: 'UNION',
      payee_name: 'Fixture Union',
      payee_reference: 'FIXTURE-REGISTER',
      due_day: 15,
    });
    const [accounts] = await manager.query<{ debit: number; credit: number }[]>(
      `SELECT m.debit_account_id AS debit,m.credit_account_id AS credit
      FROM payroll_accounting_mappings m JOIN salary_components c ON (c.company_id,c.id)=(m.company_id,m.component_id)
      WHERE m.company_id=$1 AND c.code='UNION'`,
      [company.id],
    );
    const run = await manager.getRepository(PayrollRun).save({
      companyId: company.id,
      periodId: newPeriod.id,
      status: 'LOCKED',
      fingerprint: 'statutory-deduction-fixture',
      preparedBy: preparer.companyMembershipId,
      results: [
        {
          ...result(),
          netSalary: '800.00',
          journal: [
            {
              componentCode: 'UNION',
              debitAccountId: accounts.debit,
              creditAccountId: accounts.credit,
              amount: '200.00',
            },
          ],
        },
      ],
    });
    await recovery.reserve(manager, run);
    const [payable] = await deductionPayableRegister(manager, company.id);
    expect(payable).toMatchObject({
      collected: false,
      amount: '200.00',
      due_date: `${year}-03-15`,
    });
    const receipt = {
      paid_on: payrollBusinessDate(),
      reference: 'BENEFICIARY-01',
      evidence: 'Verified bank reference',
      items: [{ payable_id: payable.id, amount: '175.00' }],
    };
    await expect(recovery.remit(approver, receipt)).rejects.toMatchObject({
      status: 409,
    });
    await recovery.reconcile(manager, run, employee.id, true);
    const paid = await recovery.remit(approver, receipt);
    expect(await recovery.remit(approver, receipt)).toEqual(paid);
    expect(
      (await deductionPayableRegister(manager, company.id))[0],
    ).toMatchObject({ remitted: '175.00', outstanding: '25.00' });
    await expect(
      recovery.assertCollectionCanReverse(
        manager,
        company.id,
        employee.id,
        run.id,
        null,
      ),
    ).rejects.toMatchObject({ status: 409 });
    await recovery.reverseRemittance(approver, paid.id, {
      ...receipt,
      reference: 'BENEFICIARY-REV-01',
    });
    expect(
      (await deductionPayableRegister(manager, company.id))[0],
    ).toMatchObject({ remitted: '0.00', outstanding: '200.00' });
    expect(await deductionCashJournal(manager, company.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          reference: 'BENEFICIARY-01',
          debit_account: 'DEDUCTIONS_PAYABLE',
          credit_account: 'BANK',
          amount: '175.00',
        }),
        expect.objectContaining({
          reference: 'BENEFICIARY-REV-01',
          debit_account: 'BANK',
          credit_account: 'DEDUCTIONS_PAYABLE',
          amount: '175.00',
        }),
      ]),
    );
  });
});
