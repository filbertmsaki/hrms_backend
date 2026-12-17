import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { PDFDocument } from 'pdf-lib';
import { Document } from '../src/modules/hr/documents/entities/document.entity';
import { DocumentEntityTypeEnum } from '../src/modules/hr/documents/enums/document-entity-type.enum';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource, In } from 'typeorm';
import { hashPassword } from '../src/common/utils/hash.util';
import { Company } from '../src/modules/companies/entities/company.entity';
import { CompanyUser } from '../src/modules/companies/entities/company-user.entity';
import { CompanyUserRole } from '../src/modules/companies/entities/company-user-role.entity';
import { provisionPayroll } from '../src/modules/companies/templates/payroll';
import { loadStudentLoanLimits } from '../src/modules/hr/payroll/services/payroll-student-loan-statements';
import { AttendanceDailySummary } from '../src/modules/hr/attendance/processing/entities/attendance-daily-summary.entity';
import { AttendanceStatus } from '../src/modules/hr/attendance/processing/enums/attendance-status-dimensions.enum';
import {
  addDaysToDateOnly,
  buildDateOnlyRange,
} from '../src/modules/hr/shared/hr.utils';
import {
  EmploymentContract,
  EmploymentContractStatus,
  EmploymentContractType,
} from '../src/modules/hr/contracts/entities/employment-contract.entity';
import {
  EmployeeFinanceAccountStatusEnum,
  EmployeeFinanceLedgerEntryTypeEnum,
  EmployeeFinanceProductTypeEnum,
} from '../src/modules/hr/employee-finance/employee-finance.enums';
import {
  EmployeeFinanceAccount,
  EmployeeFinanceInstallment,
  EmployeeFinanceRepayment,
} from '../src/modules/hr/employee-finance/entities/employee-finance-account.entities';
import {
  EmployeeFinanceLedgerService,
  EmployeeFinanceExitRecoveryService,
} from '../src/modules/hr/employee-finance/services/employee-finance-core.services';
import { OffboardingRequest } from '../src/modules/hr/offboarding/entities/offboarding-request.entity';
import { OffboardingSettlementItem } from '../src/modules/hr/offboarding/entities/offboarding-settlement-item.entity';
import { OffboardingTypeEnum } from '../src/modules/hr/offboarding/enums/offboarding-type.enum';
import { OffboardingRequestStatusEnum } from '../src/modules/hr/offboarding/enums/offboarding-request-status.enum';
import { OffboardingSettlementItemTypeEnum } from '../src/modules/hr/offboarding/enums/offboarding-settlement-item-type.enum';
import { OffboardingSettlementSourceEnum } from '../src/modules/hr/offboarding/enums/offboarding-settlement-source.enum';
import { LeaveType } from '../src/modules/hr/leave/entities/leave-type.entity';
import { LeaveBalance } from '../src/modules/hr/leave/entities/leave-balance.entity';
import { LeaveBalanceTransaction } from '../src/modules/hr/leave/entities/leave-balance-transaction.entity';
import { LeaveEncashmentRequest } from '../src/modules/hr/leave/entities/leave-encashment-request.entity';
import { LeaveRequest } from '../src/modules/hr/leave/entities/leave-request.entity';
import { LeaveBalanceTransactionTypeEnum } from '../src/modules/hr/leave/enums/leave-balance-transaction-type.enum';
import { LeaveStatusEnum } from '../src/modules/hr/leave/enums/leave-status.enum';
import {
  EmployeeCompensationVersion,
  EmployeeCompensationVersionStatusEnum,
} from '../src/modules/hr/employee-movements/entities/employee-compensation-version.entity';
import { EmployeeBankAccount } from '../src/modules/hr/employees/entities/employee-bank-account.entity';
import { EmployeeIdentification } from '../src/modules/hr/employees/entities/employee-identification.entity';
import { EmployeeTaxDetails } from '../src/modules/hr/employees/entities/employee-tax-details.entity';
import { Employee } from '../src/modules/hr/employees/entities/employee.entity';
import { EmploymentStatusEnum } from '../src/modules/hr/employees/enums/employment-status.enum';
import { EmploymentTypeEnum } from '../src/modules/hr/employees/enums/employment-type.enum';
import { IdentificationTypeEnum } from '../src/modules/hr/employees/enums/identification-type.enum';
import {
  PayrollApprovalLevel,
  PayrollApprovalWorkflow,
} from '../src/modules/hr/payroll/entities/payroll-approval.entities';
import {
  PayrollCalendar,
  PayrollPeriod,
} from '../src/modules/hr/payroll/entities/payroll-calendar.entities';
import { EmployeePayrollProfile } from '../src/modules/hr/payroll/entities/employee-payroll-profile.entity';
import { PayrollEnrollmentInputs } from '../src/modules/hr/payroll/entities/payroll-enrollment-inputs.entity';
import {
  EmployeePayrollEnrollment,
  EmployeeStatutoryMembership,
} from '../src/modules/hr/payroll/entities/employee-payroll-enrollment.entities';
import { PayrollAccountingMapping } from '../src/modules/hr/payroll/entities/payroll-accounting.entities';
import { SalaryComponent } from '../src/modules/hr/payroll/entities/salary-component.entity';
import { PayrollPolicy } from '../src/modules/hr/payroll/entities/payroll-policy.entity';
import { PayrollOvertimeRequest } from '../src/modules/hr/payroll/entities/payroll-overtime-request.entity';
import { PayrollSettings } from '../src/modules/hr/payroll/entities/payroll-settings.entity';
import { PayrollRun } from '../src/modules/hr/payroll/entities/payroll-run.entity';
import { PublishedPayslip } from '../src/modules/hr/payroll/entities/published-payslip.entity';
import { PayrollAuditLog } from '../src/modules/hr/payroll/entities/payroll-audit-log.entity';
import { SalaryGrade } from '../src/modules/hr/payroll/entities/salary-grade.entity';
import { EmployeeMovement } from '../src/modules/hr/employee-movements/entities/employee-movement.entity';
import { EmployeeMovementStatusEnum } from '../src/modules/hr/employee-movements/enums/employee-movement-status.enum';
import {
  gradeBand,
  INITIAL_GRADE_DATE,
} from '../src/modules/hr/payroll/services/payroll-grade-timeline';
import { Position } from '../src/modules/hr/positions/entities/position.entity';
import {
  SalaryStructure,
  SalaryStructureLine,
} from '../src/modules/hr/payroll/entities/salary-structure.entities';
import {
  StatutoryScheme,
  StatutorySchemeVersion,
} from '../src/modules/hr/payroll/entities/statutory.entities';
import {
  PayrollApproverTypeEnum,
  PayrollPeriodStatusEnum,
  PayrollRecordStatusEnum,
  EmployeePayrollEnrollmentStatusEnum,
  SalaryComponentCalculationEnum,
  SalaryComponentCategoryEnum,
  SalaryComponentFrequencyEnum,
  SalaryStructureStatusEnum,
  StatutoryVersionStatusEnum,
} from '../src/modules/hr/payroll/payroll.enums';
import { PayrollActivationService } from '../src/modules/hr/payroll/services/payroll-activation.service';
import { EmployeeDeductionsService } from '../src/modules/hr/payroll/services/employee-deductions.service';
import { PayrollMoney } from '../src/modules/hr/payroll/services/payroll-money.util';
import { generateMonthlyPeriods } from '../src/modules/hr/payroll/services/payroll-period-generator';
import { payrollBusinessDate } from '../src/modules/hr/payroll/services/payroll-setup.helpers';
import * as payrollDates from '../src/modules/hr/payroll/services/payroll-setup.helpers';
import { AppNotification } from '../src/modules/notifications/entities/app-notification.entity';
import { NotificationTypeEnum } from '../src/modules/notifications/enums/notification-type.enum';
import { Permission } from '../src/modules/permissions/entities/permission.entity';
import { Role } from '../src/modules/roles/entities/role.entity';
import { User } from '../src/modules/users/entities/user.entity';
import { createE2eApp } from './helpers/create-e2e-app';
import { RetirementPlanningService } from '../src/modules/hr/offboarding/services/retirement-planning.service';

describe('Payroll enrollment through activation (real Postgres)', () => {
  let app: INestApplication;
  let db: DataSource;
  let companyId: number;
  let otherCompanyId: number;
  const userIds: number[] = [];
  const suffix = `pay-${Date.now()}`;
  const password = 'PayrollFixture!2027';
  const year = Number(payrollBusinessDate().slice(0, 4)) + 1;
  const start = `${year}-01-01`;
  const end = `${year}-12-31`;
  const call = () => request(app.getHttpServer() as App);
  const base = '/api/payroll/enrollments';
  const transitions = (date: string) =>
    app.get(PayrollActivationService).applyScheduledTransitions(new Date(date));

  beforeAll(async () => {
    app = await createE2eApp();
    db = app.get(DataSource);
  });

  afterAll(async () => {
    if (db?.isInitialized && companyId) {
      // The test creates one isolated company. Tables without a company FK
      // need explicit cleanup before removing it.
      await db.query(
        `DELETE FROM attendance_payroll_inputs i USING attendance_periods p
        WHERE i.attendance_period_id=p.id AND p.company_id=$1`,
        [companyId],
      );
      await db.query('DELETE FROM attendance_periods WHERE company_id=$1', [
        companyId,
      ]);
      await db.query(
        `DELETE FROM payroll_student_loan_statements statement USING employee_statutory_memberships member
        WHERE statement.membership_id=member.id AND member.company_id=$1`,
        [companyId],
      );
      await db.query(
        'DELETE FROM analytics.paye_filing_workbooks WHERE company_id=$1',
        [companyId],
      );
      await db.query(
        'DELETE FROM analytics.statutory_filing_receipts WHERE company_id=$1',
        [companyId],
      );
      await db.query(
        'DELETE FROM analytics.payroll_filing_files WHERE company_id=$1',
        [companyId],
      );
      await db.query(
        'DELETE FROM analytics.statutory_report_runs WHERE company_id=$1',
        [companyId],
      );
      await db.transaction(async (manager) => {
        for (const [table, trigger] of [
          [
            'payroll_deduction_cash_journal',
            'payroll_deduction_cash_journal_immutable',
          ],
          [
            'payroll_deduction_cash_entries',
            'payroll_deduction_cash_entries_immutable',
          ],
        ]) {
          await manager.query(
            `ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`,
          );
          await manager.query(`DELETE FROM ${table} WHERE company_id=$1`, [
            companyId,
          ]);
          await manager.query(`ALTER TABLE ${table} ENABLE TRIGGER ${trigger}`);
        }
        await manager.query(
          'DELETE FROM payroll_deduction_payables WHERE company_id=$1',
          [companyId],
        );
      });
      for (const table of [
        'payroll_paye_certificates',
        'payroll_statutory_corrections',
        'engagement_reward_recoveries',
        'engagement_cases',
        'payroll_deduction_refunds',
        'payroll_exit_office_allocations',
        'payroll_exit_settlement_payments',
        'payroll_exit_settlements',
        'payroll_exit_settlement_policies',
        'documents',
        'offboarding_retirement_policies',
        'payroll_deduction_allocations',
        'payroll_employee_deductions',
        'payroll_deduction_categories',
        'payroll_deduction_controls',
        'payroll_settlement_entries',
        'payroll_statement_batches',
        'published_payslips',
        'employee_payroll_period_inputs',
        'employee_payroll_component_changes',
        'payroll_overtime_requests',
        'payroll_runs',
        'employee_finance_repayment_allocations',
        'employee_finance_repayments',
        'employee_finance_ledger_entries',
        'employee_finance_installments',
        'employee_finance_accounts',
        'employee_payroll_enrollment_approvals',
        'employee_payroll_enrollments',
        'employee_statutory_memberships',
        'employee_payroll_profiles',
        'employment_contracts',
        'employee_compensation_versions',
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
        await db.query(`DELETE FROM "${table}" WHERE company_id = $1`, [
          companyId,
        ]);
      await db.getRepository(Company).delete(companyId);
      if (otherCompanyId)
        await db.getRepository(Company).delete(otherCompanyId);
      if (userIds.length)
        await db.getRepository(User).delete({ id: In(userIds) });
    }
    await app?.close();
  });

  async function member(
    label: string,
    grants: string[],
    encoded: string,
    memberCompanyId = companyId,
  ) {
    const email = `${suffix}.${label}@example.test`;
    const user = await db.getRepository(User).save({
      email,
      user_no: `${suffix.slice(-11)}-${label}`,
      first_name: 'Payroll',
      last_name: label,
      phone: `+2557${suffix.slice(-8)}${userIds.length}`,
      password: encoded,
      status: 'active',
      user_type: 'COMPANY_USER',
      is_email_verified: true,
      auth_token_version: 1,
    });
    userIds.push(user.id);
    const person = await db.getRepository(CompanyUser).save({
      company_id: memberCompanyId,
      user_id: user.id,
      status: 'active',
      is_default: true,
    });
    const permissions = await db
      .getRepository(Permission)
      .findBy({ name: In(grants) });
    expect(permissions).toHaveLength(grants.length);
    const role = await db.getRepository(Role).save({
      name: `E2E_${label.toUpperCase()}`,
      display_name: label,
      company_id: memberCompanyId,
      default_scope_type: 'company',
      permissions,
    });
    await db.getRepository(CompanyUserRole).save({
      company_user_id: person.id,
      role_id: role.id,
      scope_type: 'company',
    });
    const auth = await call()
      .post('/api/auth/login')
      .send({ email, password })
      .expect(201);
    return {
      companyUserId: person.id,
      roleId: role.id,
      authorization: `Bearer ${auth.body.access_token as string}`,
    };
  }

  it('stages data, simulates the example, enforces reapproval, and activates once on the due date', async () => {
    const company = await db.getRepository(Company).save({
      name: 'Payroll enrollment fixture',
      slug: suffix,
      status: 'active',
      metadata: { legal: { address: 'Fixture address' } },
    });
    companyId = company.id;
    await db.query(
      'INSERT INTO leave_statutory_company_settings (company_id, default_jurisdiction_code) VALUES ($1, $2)',
      [companyId, 'TZ-MAINLAND'],
    );
    await provisionPayroll(db.manager, company, {
      mode: 'active',
      log: () => undefined,
      overrides: { payroll: { employerSector: 'PRIVATE' } },
    });
    const encoded = await hashPassword(password);
    otherCompanyId = (
      await db.getRepository(Company).save({
        name: 'Separate payroll fixture',
        slug: `${suffix}-other`,
        status: 'active',
      })
    ).id;
    const outsider = await member(
      'other',
      [
        'payroll:exit-settlement-read',
        'payroll:runs-read',
        'payroll:runs-export',
        'payroll:payments-confirm',
        'payroll:inputs-approve',
        'payroll:deductions-read',
        'analytics:statutory-reports',
        'analytics:exports',
      ],
      encoded,
      otherCompanyId,
    );
    const maker = await member(
      'maker',
      [
        'engagement:configure',
        'payroll:arrears-read',
        'payroll:arrears-prepare',
        'engagement:nominate',
        'engagement:schedule',
        'payroll:exit-settlement-read',
        'payroll:exit-settlement-prepare',
        'payroll:exit-settlement-policy',
        'payroll:runs-export',
        'payroll:profiles',
        'payroll:config',
        'payroll:config-read',
        'payroll:deductions-read',
        'payroll:deductions-prepare',
        'payroll:deductions-adjust',
        'payroll:deductions-approve',
        'offboarding_retirement:policy',
        'offboarding_requests:read',
        'reports:export',
        'payroll:activate',
        'employee_salary:read',
        'employee_movements:create',
        'employee_movements:read',
        'payroll:inputs',
        'payroll:inputs-approve',
        'payroll:runs-process',
      ],
      encoded,
    );
    const hr = await member(
      'hr',
      [
        'engagement:review',
        'company_dashboard:read',
        'employees:update',
        'employees:read',
        'employment_contracts:manage',
      ],
      encoded,
    );
    const operator = await member(
      'operator',
      [
        'payroll:config',
        'payroll:profiles',
        'employee_salary:assign',
        'payroll:workflow-manage',
        'payroll:workflow-override',
        'payroll:runs-read',
        'payroll:runs-export',
        'payroll:runs-process',
        'analytics:statutory-reports',
        'analytics:exports',
      ],
      encoded,
    );
    const finance = await member(
      'finance',
      [
        'engagement:finance',
        'payroll:arrears-read',
        'payroll:arrears-approve',
        'engagement:reward-export',
        'payroll:deductions-read',
        'payroll:exit-settlement-read',
        'payroll:exit-settlement-approve',
        'payroll:exit-settlement-policy',
        'company_dashboard:read',
        'payroll:runs-read',
        'payroll:inputs-approve',
        'payroll:runs-approve',
        'payroll:runs-lock',
        'payroll:runs-close',
        'payroll:payments-confirm',
        'payroll:runs-export',
        'analytics:statutory-reports',
        'analytics:exports',
        'payroll:deductions-approve',
        'offboarding_retirement:policy',
      ],
      encoded,
    );
    const final = await member(
      'final',
      ['company_dashboard:read', 'payroll:runs-review'],
      encoded,
    );
    const workflow = await db
      .getRepository(PayrollApprovalWorkflow)
      .findOneByOrFail({ companyId });
    await db.getRepository(PayrollApprovalLevel).delete({ companyId });
    await db
      .getRepository(PayrollApprovalWorkflow)
      .update(workflow.id, { isActive: true });
    await db.getRepository(PayrollApprovalLevel).save(
      [hr, finance, final].map((person, index) => ({
        companyId,
        workflowId: workflow.id,
        levelOrder: index + 1,
        name: ['HR review', 'Finance review', 'Final authorization'][index],
        approverType: PayrollApproverTypeEnum.USER,
        companyUserId: person.companyUserId,
      })),
    );
    await db.getRepository(StatutorySchemeVersion).update(
      { companyId },
      {
        effectiveFrom: start,
        status: StatutoryVersionStatusEnum.APPROVED,
        requiresVerification: false,
      },
    );
    await db
      .getRepository(StatutoryScheme)
      .update({ companyId }, { isActive: true });
    await db.getRepository(SalaryStructure).update(
      { companyId, code: 'STR003' },
      {
        effectiveFrom: start,
        status: SalaryStructureStatusEnum.ACTIVE,
      },
    );
    await db
      .getRepository(PayrollPolicy)
      .update({ companyId }, { effectiveFrom: start });
    const calendar = await db
      .getRepository(PayrollCalendar)
      .findOneByOrFail({ companyId });
    await db
      .getRepository(PayrollCalendar)
      .update(calendar.id, { startDate: start, endDate: end });
    await db.getRepository(PayrollPeriod).delete({ companyId });
    const periods = await db.getRepository(PayrollPeriod).save(
      generateMonthlyPeriods({
        startDate: start,
        endDate: end,
        paymentDay: 25,
        cutoffDay: 20,
      }).map((period) => ({ ...period, companyId, calendarId: calendar.id })),
    );

    const position = await db.getRepository(Position).save({
      company_id: companyId,
      name: 'Senior IT Officer',
      code: 'SENIOR_IT',
    });
    const grade = await db
      .getRepository(SalaryGrade)
      .findOneByOrFail({ companyId, code: 'G04' });
    await db.query(
      `INSERT INTO payroll_grade_revisions (company_id, grade_id, version_number, effective_from, state, band)
      VALUES ($1, $2, 1, $3, 'APPROVED', $4::jsonb)`,
      [
        companyId,
        grade.id,
        INITIAL_GRADE_DATE,
        JSON.stringify({
          ...gradeBand(grade),
          steps: ['2000000.00', '2100000.00', '2200000.00'],
          progressionMonths: 1,
        }),
      ],
    );
    const positionUpdate = () =>
      call()
        .put(`/api/payroll/setup/grades/positions/${position.id}`)
        .set('Authorization', maker.authorization)
        .send({
          salary_grade_id: grade.id,
          expected_updated_at: position.updated_at.toISOString(),
        });
    await positionUpdate().expect(200);
    await positionUpdate().expect(409);
    const employees = await db.getRepository(Employee).save(
      Array.from({ length: 10 }, (_, index) => ({
        company_id: companyId,
        employee_no: `AICL/${125 + index}`,
        first_name: index === 0 ? 'John' : 'Fixture',
        last_name: index === 0 ? 'Mwakalinga' : `Employee ${index}`,
        primary_position_id: index === 0 ? position.id : null,
        gender: 'male',
        hire_date: start,
        employment_status: EmploymentStatusEnum.ACTIVE,
      })),
    );
    const employee = employees[0];
    const employeeId = employee.id;
    const bank = await db.getRepository(EmployeeBankAccount).save({
      employee_id: employeeId,
      bank_name: 'Fixture Bank',
      account_name: 'John Mwakalinga',
      account_number: '000000004521',
      is_primary: true,
    });
    const tin = await db.getRepository(EmployeeIdentification).save({
      employee_id: employeeId,
      identification_type: IdentificationTypeEnum.TAX_ID,
      identification_number: '123456789',
      is_verified: false,
    });
    const salary = await db.getRepository(EmployeeCompensationVersion).save({
      companyId,
      employeeId,
      baseSalary: '2000000',
      currency: 'TZS',
      salaryStructureCode: 'STR003',
      salaryStepNumber: 1,
      salaryStepGradeId: grade.id,
      salaryStepSince: start,
      effectiveFrom: start,
      status: EmployeeCompensationVersionStatusEnum.SCHEDULED,
      approvedByCompanyUserId: hr.companyUserId,
    });
    const account = await db.getRepository(EmployeeFinanceAccount).save({
      companyId,
      employeeId,
      applicationId: 1,
      productId: 1,
      accountNo: suffix,
      productType: EmployeeFinanceProductTypeEnum.STAFF_LOAN,
      status: EmployeeFinanceAccountStatusEnum.ACTIVE,
      principalAmount: '1200000',
      totalPayable: '1200000',
      outstandingPrincipal: '1200000',
      outstandingTotal: '1200000',
      scheduledMonthlyInstallment: '100000',
      termMonths: 12,
      firstRepaymentDate: `${year}-01-25`,
      maturityDate: end,
      productSnapshot: {},
      agreementSnapshot: {},
    });
    await app.get(EmployeeFinanceLedgerService).post({
      companyId,
      accountId: account.id,
      entryType: EmployeeFinanceLedgerEntryTypeEnum.PRINCIPAL_DISBURSEMENT,
      direction: 'DEBIT',
      principalAmount: '1200000.00',
      effectiveDate: start,
      sourceType: 'PAYROLL_FIXTURE',
      idempotencyKey: `opening:${account.id}`,
    });
    const installment = await db
      .getRepository(EmployeeFinanceInstallment)
      .save({
        companyId,
        employeeId,
        accountId: account.id,
        installmentNumber: 1,
        dueDate: `${year}-01-25`,
        principalDue: '100000',
        totalDue: '100000',
      });

    await call()
      .get(`${base}/employee/${employeeId}`)
      .set('Authorization', maker.authorization)
      .expect(200, '');
    const sourcePath = `/api/payroll/employees/${employeeId}/source-data`;
    await call()
      .put(`${sourcePath}/identifier`)
      .set('Authorization', maker.authorization)
      .send({
        external_payroll_number: 'EXTERNAL-PAY-125',
        expected_external_payroll_number: null,
      })
      .expect(200);
    await call()
      .put(`${sourcePath}/identifier`)
      .set('Authorization', maker.authorization)
      .send({
        external_payroll_number: 'STALE-WRITE',
        expected_external_payroll_number: null,
      })
      .expect(409);
    const laterStatutoryStart = `${year}-01-08`;
    const taxDetails = {
      tax_residency_code: 'RESIDENT',
      employment_tax_category: 'PRIMARY_EMPLOYMENT',
    };
    const { body: taxSource } = await call()
      .post(`${sourcePath}/tax-details`)
      .set('Authorization', maker.authorization)
      .send({
        ...taxDetails,
        effective_from: laterStatutoryStart,
      })
      .expect(201);
    const createMembership = async (
      schemeCode: string,
      number: string,
      effectiveFrom = start,
    ) => {
      const { body } = await call()
        .post(`${sourcePath}/memberships`)
        .set('Authorization', maker.authorization)
        .send({
          scheme_code: schemeCode,
          membership_number: number,
          effective_from: effectiveFrom,
        })
        .expect(201);
      expect(body.membershipNumber).not.toBe(number);
      return body as { id: number; version: number };
    };
    const pensionSource = await createMembership(
      'NSSF',
      'NSSF-FIXTURE-1',
      laterStatutoryStart,
    );
    const loanSource = await createMembership('HESLB', 'LOAN-FIXTURE-1');
    const draft = await call()
      .post(base)
      .set('Authorization', maker.authorization)
      .send({
        employee_id: employeeId,
        effective_from: start,
        compensation_version_id: salary.id,
        deductions: [
          {
            component_code: 'WELFARE',
            amount: '20000',
            authorization_reference: 'Fixture consent',
            effective_from: start,
          },
        ],
      })
      .expect(201);
    const id = draft.body.id as number;
    expect(draft.body.status).toBe('DRAFT');
    expect(draft.body.gradeCode).toBe('G04');
    expect(draft.body.profile.payrollNumber).toBe('EXTERNAL-PAY-125');
    expect(draft.body.profile.taxpayerIdentificationNumber).toBeNull();
    const stagedInputs = db.getRepository(PayrollEnrollmentInputs);
    const { payload } = await stagedInputs.findOneByOrFail({
      enrollmentId: id,
    });
    expect(payload).not.toHaveProperty('profile');
    expect(payload).not.toHaveProperty('memberships');
    const legacyProfile = {
      taxpayerIdentificationNumber: '987654321',
      payrollNumber: 'STALE-PAYROLL-DRAFT',
    };
    await stagedInputs.update(
      { enrollmentId: id },
      {
        payload: {
          ...payload,
          profile: legacyProfile,
          ...{
            memberships: [
              {
                schemeCode: 'NSSF',
                membershipNumber: 'OLD-FIXTURE',
                effectiveFrom: start,
                effectiveTo: null,
                verificationReference: 'Old draft reference',
                exceptionReference: null,
              },
            ],
          },
        },
      },
    );
    if (process.env.FIELD_ENCRYPTION_ENABLED === 'true') {
      const [encryption] = await db.query<{ staged: boolean; bank: boolean }[]>(
        `SELECT
            (SELECT starts_with(payload, 'fenc:') FROM payroll_enrollment_inputs WHERE enrollment_id = $1) AS staged,
            (SELECT starts_with(account_number, 'fenc:') FROM employee_bank_accounts WHERE id = $2) AS bank`,
        [id, bank.id],
      );
      expect(encryption).toEqual({ staged: true, bank: true });
    }
    expect(
      await db
        .getRepository(EmployeePayrollProfile)
        .existsBy({ companyId, employeeId }),
    ).toBe(false);
    const submit = () =>
      call()
        .post(`${base}/${id}/submit`)
        .set('Authorization', maker.authorization)
        .send({});
    const approve = (authorization: string) =>
      call()
        .post(`${base}/${id}/approve`)
        .set('Authorization', authorization)
        .send({});
    const returned = await submit().expect(400);
    expect(returned.body.validation.checks).toContainEqual(
      expect.objectContaining({
        code: 'TAX_PROFILE',
        passed: false,
        message: `No tax details record is effective on ${start}. The next record starts on ${laterStatutoryStart}.`,
        fixHref: '/dashboard/employees/profile/AICL%2F125?missing=tax-details',
      }),
    );
    expect(returned.body.validation.checks).toContainEqual(
      expect.objectContaining({
        code: 'PENSION_ELIGIBILITY',
        passed: false,
        message: `No NSSF membership is effective on ${start}. The next record starts on ${laterStatutoryStart}.`,
        fixHref:
          '/dashboard/employees/profile/AICL%2F125?missing=statutory-memberships',
      }),
    );
    await call()
      .put(`${sourcePath}/tax-details/${taxSource.id}`)
      .set('Authorization', maker.authorization)
      .send({
        ...taxDetails,
        effective_from: start,
        expected_version: taxSource.version,
      })
      .expect(200);
    const { body: pensionEffective } = await call()
      .put(`${sourcePath}/memberships/${pensionSource.id}`)
      .set('Authorization', maker.authorization)
      .send({
        scheme_code: 'NSSF',
        effective_from: start,
        expected_version: pensionSource.version,
      })
      .expect(200);
    const rechecked = await submit().expect(400);
    expect(rechecked.body.validation.checks).toContainEqual(
      expect.objectContaining({ code: 'TAX_PROFILE', passed: true }),
    );
    expect(rechecked.body.validation.checks).toContainEqual(
      expect.objectContaining({
        code: 'PENSION_ELIGIBILITY',
        passed: false,
        message: `The NSSF membership effective on ${start} still needs verification.`,
      }),
    );
    for (const record of [pensionEffective, loanSource]) {
      await call()
        .post(`${sourcePath}/memberships/${record.id}/verify`)
        .set('Authorization', maker.authorization)
        .send({
          expected_version: record.version,
          verification_reference: 'Verified in Employee Profile',
          ...(record.id === loanSource.id
            ? {
                loan_outstanding: '900000.00',
                loan_balance_as_of: payrollBusinessDate(),
              }
            : {}),
        })
        .expect(201);
    }
    expect(returned.body.validation.checks).toContainEqual(
      expect.objectContaining({ code: 'BANK_VERIFIED', passed: false }),
    );
    expect(returned.body.validation.checks).toContainEqual(
      expect.objectContaining({
        code: 'TIN',
        passed: false,
        fixHref:
          '/dashboard/employees/profile/AICL%2F125?missing=identifications',
      }),
    );
    const identificationPath = `/api/employees/${employeeId}/identifications/${tin.id}`;
    const verifyTin = (authorization: string, expectedUpdatedAt: string) =>
      call()
        .post(`${identificationPath}/verify`)
        .set('Authorization', authorization)
        .send({ expected_updated_at: expectedUpdatedAt });
    await verifyTin(maker.authorization, tin.updated_at.toISOString()).expect(
      403,
    );
    const verified = await verifyTin(
      hr.authorization,
      tin.updated_at.toISOString(),
    ).expect(201);
    expect(verified.body).toMatchObject({
      is_verified: true,
      verified_by_company_user_id: hr.companyUserId,
    });
    const editedTin = await call()
      .patch(identificationPath)
      .set('Authorization', hr.authorization)
      .send({ issuing_authority: 'Fixture tax authority' })
      .expect(200);
    expect(editedTin.body).toMatchObject({
      is_verified: false,
      verified_at: null,
    });
    await verifyTin(hr.authorization, verified.body.updated_at).expect(409);
    await verifyTin(hr.authorization, editedTin.body.updated_at).expect(201);
    const updatedDraft = await call()
      .get(`${base}/${id}`)
      .set('Authorization', maker.authorization)
      .expect(200);
    expect(updatedDraft.body.profile.taxpayerIdentificationNumber).toBe(
      '\u2022'.repeat(5) + '6789',
    );
    expect(updatedDraft.body.profile.payrollNumber).toBe('EXTERNAL-PAY-125');
    await db.getRepository(EmployeeBankAccount).update(bank.id, {
      verification_status: 'VERIFIED',
      verified_at: new Date(),
      verified_by_company_user_id: hr.companyUserId,
    });
    const summary = await call()
      .post(`${base}/${id}/preview`)
      .set('Authorization', maker.authorization)
      .expect(201);
    expect(summary.body.ready).toBe(true);
    expect(summary.body.checks).toContainEqual(
      expect.objectContaining({ code: 'TIN', passed: true }),
    );
    expect(summary.body.checks).toContainEqual(
      expect.objectContaining({
        code: 'EMPLOYMENT_CONTRACT',
        severity: 'WARNING',
        passed: false,
        contractWarning: expect.objectContaining({ status: 'MISSING' }),
      }),
    );
    expect(summary.body.firstPeriod.id).toBe(periods[0].id);
    expect(summary.body.preview).toMatchObject({
      grossPay: '2800000.00',
      taxableIncome: '2520000.00',
      totalDeductions: '1284000.00',
      netPay: '1516000.00',
      employerCost: '3192000.00',
    });
    expect(
      await db
        .getRepository(EmployeeFinanceInstallment)
        .findOneByOrFail({ id: installment.id }),
    ).toMatchObject({
      status: 'SCHEDULED',
      paidAmount: '0.00',
      payrollPeriodId: null,
    });
    const submitted = await submit().expect(201);
    expect(submitted.body.contractWarning).toMatchObject({ status: 'MISSING' });
    expect(submitted.body.profile.taxpayerIdentificationNumber).toMatch(
      /^•+6789$/,
    );
    await approve(maker.authorization).expect(403);
    const approvals = await call()
      .get(`${base}/approvals/mine`)
      .set('Authorization', hr.authorization)
      .expect(200);
    expect(approvals.body).toEqual([
      expect.objectContaining({ id, status: 'PENDING_APPROVAL' }),
    ]);
    await call()
      .get(`${base}/${id}`)
      .set('Authorization', finance.authorization)
      .expect(403);
    await approve(hr.authorization).expect(201);
    await db
      .getRepository(EmployeeBankAccount)
      .update(bank.id, { verification_status: 'PENDING' });
    await approve(finance.authorization).expect(409);
    const sentBack = await call()
      .post(`${base}/${id}/return`)
      .set('Authorization', finance.authorization)
      .send({ reason: 'Verify the updated bank details.' })
      .expect(201);
    expect(sentBack.body.status).toBe('RETURNED');
    await db
      .getRepository(EmployeeBankAccount)
      .update(bank.id, { verification_status: 'VERIFIED' });
    await call()
      .put(`${base}/${id}`)
      .set('Authorization', maker.authorization)
      .send({
        expected_version: sentBack.body.version,
        notes: 'Bank verification reconfirmed.',
      })
      .expect(200);
    await submit().expect(201);
    const contract = await db.getRepository(EmploymentContract).save({
      companyId,
      employeeId,
      version: 1,
      contractType: EmploymentContractType.FIXED_TERM,
      startDate: start,
      endDate: `${year}-01-15`,
      particulars: {},
      issuedByCompanyUserId: hr.companyUserId,
      status: EmploymentContractStatus.SIGNED,
    });
    await approve(hr.authorization).expect(201);
    await approve(finance.authorization).expect(201);
    expect((await approve(final.authorization).expect(201)).body.status).toBe(
      'SCHEDULED',
    );
    const openJanuary = () =>
      call()
        .post(`/api/payroll/activation/periods/${periods[0].id}/open`)
        .set('Authorization', maker.authorization)
        .send({});
    await openJanuary().expect(400);
    await transitions(`${year - 1}-12-31T20:59:00Z`);
    expect(
      await db.getRepository(EmployeePayrollEnrollment).findOneByOrFail({ id }),
    ).toMatchObject({ status: 'SCHEDULED' });
    await transitions(`${year - 1}-12-31T21:00:00Z`);
    const activated = await db
      .getRepository(EmployeePayrollEnrollment)
      .findOneByOrFail({ id });
    expect(activated.status).toBe('ACTIVE');
    await transitions(`${year - 1}-12-31T21:01:00Z`);
    const notices = await db.getRepository(AppNotification).findBy({
      company_id: companyId,
      type: NotificationTypeEnum.PAYROLL_CONTRACT_WARNING,
    });
    expect(notices).toMatchObject([
      {
        receiver_company_user_id: hr.companyUserId,
        entity_id: String(id),
        metadata: {
          employee_id: employeeId,
          contract_status: 'COVERAGE',
          period_start: start,
          period_end: `${year}-01-31`,
        },
        action_url: `/dashboard/employees/profile/${encodeURIComponent(employee.employee_no)}?missing=contracts`,
      },
    ]);
    const hrAlerts = () =>
      call()
        .get('/api/notifications?type=PAYROLL_CONTRACT_WARNING')
        .set('Authorization', hr.authorization);
    expect((await hrAlerts().expect(200)).body.data).toHaveLength(1);
    const activationAudit = await db
      .getRepository(PayrollAuditLog)
      .findOneByOrFail({
        companyId,
        entityId: String(id),
        action: 'payroll.activation.activated',
      });
    expect(activationAudit.summary).toMatchObject({
      source: 'SCHEDULED',
      submitted_by_company_user_id: maker.companyUserId,
      activated_at: activated.activatedAt?.toISOString(),
      contract_warning: { status: 'COVERAGE', contractStatus: 'SIGNED' },
    });
    expect(
      await db.getRepository(EmployeePayrollEnrollment).findOneByOrFail({ id }),
    ).toMatchObject({ status: 'ACTIVE', activatedAt: activated.activatedAt });
    expect(
      await db
        .getRepository(EmployeePayrollProfile)
        .findOneByOrFail({ companyId, employeeId }),
    ).toMatchObject({ payrollEnabled: true });
    await call()
      .post('/api/payroll/employees/profiles')
      .set('Authorization', maker.authorization)
      .send({
        employee_id: employeeId,
        effective_from: start,
        payroll_hold: true,
        payroll_hold_reason: 'Payroll hold must use Activation',
      })
      .expect(409);
    await db.getRepository(EmployeeCompensationVersion).update(salary.id, {
      status: EmployeeCompensationVersionStatusEnum.SUPERSEDED,
      effectiveTo: `${year}-01-15`,
    });
    await db.getRepository(EmployeeCompensationVersion).save({
      companyId,
      employeeId,
      baseSalary: '2100000.00',
      currency: 'TZS',
      salaryStructureCode: 'STR003',
      salaryStepNumber: 2,
      salaryStepGradeId: grade.id,
      salaryStepSince: `${year}-01-16`,
      effectiveFrom: `${year}-01-16`,
      status: EmployeeCompensationVersionStatusEnum.ACTIVE,
      approvedByCompanyUserId: finance.companyUserId,
    });
    const progressionDate = `${year}-02-16`;
    const queue = () =>
      call()
        .get('/api/employee-movements/salary-progressions')
        .query({ target_date: progressionDate })
        .set('Authorization', maker.authorization)
        .expect(200);
    expect((await queue()).body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          employeeId,
          currentStep: 2,
          nextStep: 3,
          amount: '2200000.00',
        }),
      ]),
    );
    const requestProgression = (retry = false) =>
      call()
        .post(`/api/employee-movements/salary-progressions/${employeeId}`)
        .send({ target_date: progressionDate, retry })
        .set('Authorization', maker.authorization)
        .expect(201);
    const progression = await requestProgression();
    expect(progression.body.status).toBe('DRAFT');
    expect((await requestProgression()).body.id).toBe(progression.body.id);
    const movementRepo = db.getRepository(EmployeeMovement);
    await movementRepo.update(progression.body.id, {
      status: EmployeeMovementStatusEnum.REJECTED,
      rejectedAt: new Date(),
    });
    expect((await queue()).body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          employeeId,
          movementId: progression.body.id,
          movementStatus: 'REJECTED',
          canRetry: true,
        }),
      ]),
    );
    expect((await requestProgression()).body.id).toBe(progression.body.id);
    const [progressionRetry, concurrentRetry] = await Promise.all([
      requestProgression(true),
      requestProgression(true),
    ]);
    expect(progressionRetry.body.id).not.toBe(progression.body.id);
    expect(progressionRetry.body.status).toBe('DRAFT');
    expect(concurrentRetry.body.id).toBe(progressionRetry.body.id);
    expect((await queue()).body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          employeeId,
          movementId: progressionRetry.body.id,
          movementStatus: 'DRAFT',
          canRetry: false,
        }),
      ]),
    );
    expect(
      await movementRepo.findOneByOrFail({ id: progression.body.id }),
    ).toMatchObject({ status: 'REJECTED' });
    await movementRepo.update(progressionRetry.body.id, {
      status: EmployeeMovementStatusEnum.CANCELLED,
      cancelledAt: new Date(),
    });
    const afterCancellation = await requestProgression(true);
    expect(afterCancellation.body.id).not.toBe(progressionRetry.body.id);
    expect(afterCancellation.body.status).toBe('DRAFT');
    await movementRepo.delete([
      progression.body.id,
      progressionRetry.body.id,
      afterCancellation.body.id,
    ]);
    const componentRepository = db.getRepository(SalaryComponent);
    const mappings = db.getRepository(PayrollAccountingMapping);
    const medical = await componentRepository.findOneByOrFail({
      companyId,
      code: 'MEDICAL',
    });
    const template = await mappings.findOneByOrFail({
      companyId,
      componentId: medical.id,
    });
    for (const definition of [
      {
        code: 'HOUSING_IN_KIND',
        name: 'Employer housing',
        category: SalaryComponentCategoryEnum.EARNING,
        calculationMethod: SalaryComponentCalculationEnum.FIXED_AMOUNT,
        frequency: SalaryComponentFrequencyEnum.MONTHLY,
        includeInPaye: true,
        allowEmployeeOverride: true,
        prorate: true,
      },
      {
        code: 'AUTHORIZED_DUE',
        name: 'Authorized one-time deduction',
        category: SalaryComponentCategoryEnum.DEDUCTION,
        calculationMethod: SalaryComponentCalculationEnum.VARIABLE,
        frequency: SalaryComponentFrequencyEnum.ONE_OFF,
      },
    ]) {
      const component = await componentRepository.save({
        companyId,
        ...definition,
      });
      await mappings.save({
        companyId,
        componentId: component.id,
        debitAccountId: template.debitAccountId,
        creditAccountId: template.creditAccountId,
      });
    }
    const components = `/api/payroll/employees/${employeeId}/components`;
    const housing = {
      component_code: 'HOUSING_IN_KIND',
      section: 'BENEFIT',
      amount: '31000.00',
      effective_from: `${year}-01-16`,
      reference: 'HOUSING-1',
      reason: 'Housing entitlement approved by HR',
    };
    const makeAssignment = (body: Record<string, unknown>) =>
      call()
        .post(components)
        .set('Authorization', maker.authorization)
        .send(body);
    await makeAssignment({
      ...housing,
      component_code: 'PAYE',
      section: 'DEDUCTION',
    }).expect(400);
    const proposed = await makeAssignment(housing).expect(201);
    await makeAssignment(housing).expect(409);
    const approveHousing = (authorization: string) =>
      call()
        .post(`${components}/${proposed.body.id}/approve`)
        .set('Authorization', authorization)
        .send({ expected_version: proposed.body.version });
    await approveHousing(maker.authorization).expect(403);
    await approveHousing(finance.authorization).expect(201);
    await call()
      .get(components)
      .set('Authorization', hr.authorization)
      .expect(403);
    const componentHistory = await call()
      .get(components)
      .set('Authorization', maker.authorization)
      .expect(200);
    expect(componentHistory.body.history).toMatchObject([
      {
        componentCode: 'HOUSING_IN_KIND',
        status: 'APPROVED',
        requestedBy: maker.companyUserId,
        decidedBy: finance.companyUserId,
        amount: '31000.00',
      },
    ]);

    const opened = await openJanuary().expect(201);
    expect(opened.body).toMatchObject({ status: 'OPEN', ready: true });
    expect(opened.body.employees).toContainEqual(
      expect.objectContaining({
        enrollmentId: id,
        ready: true,
        contractWarning: expect.objectContaining({ status: 'COVERAGE' }),
      }),
    );
    await makeAssignment({
      ...housing,
      stopped: true,
      amount: undefined,
      previous_id: proposed.body.id,
    }).expect(409);

    const employeeSalary = `/api/payroll/employees/${employeeId}/salary?as_of=${start}&history_page=1`;
    await call()
      .get(employeeSalary)
      .set('Authorization', hr.authorization)
      .expect(403);
    const salaryResponse = await call()
      .get(employeeSalary)
      .set('Authorization', maker.authorization)
      .expect(200);
    expect(salaryResponse.body).toMatchObject({
      compensation: { effectiveFrom: start },
      history_total: 2,
    });

    const inputs = `/api/payroll/runs/employees/${employeeId}/inputs`;
    const importPath = `/api/payroll/runs/periods/${periods[0].id}/import-earnings`;
    const sourceEntry = {
      employee_id: employeeId,
      component_code: 'BONUS',
      amount: '1400.00',
      source_reference: 'APPROVED-BA-01',
      earned_on: `${year}-01-16`,
    };
    const importEarnings = (
      entries: (typeof sourceEntry)[],
      source = 'REWARDS',
    ) =>
      call()
        .post(importPath)
        .set('Authorization', maker.authorization)
        .send({ source, entries });
    const commission = await componentRepository.save({
      companyId,
      code: 'SOURCE_COMMISSION',
      name: 'Source-owned commission',
      category: SalaryComponentCategoryEnum.EARNING,
      calculationMethod: SalaryComponentCalculationEnum.VARIABLE,
      calculationConfig: { period_input_source: 'SALES' },
      status: PayrollRecordStatusEnum.ACTIVE,
      frequency: SalaryComponentFrequencyEnum.ONE_OFF,
      includeInGross: true,
    });
    const ownedEntry = {
      ...sourceEntry,
      component_code: commission.code,
      source_reference: 'SALES-OWNED-01',
    };
    await importEarnings([ownedEntry]).expect(400);
    await call()
      .post(inputs)
      .set('Authorization', maker.authorization)
      .send({
        period_id: periods[0].id,
        component_code: commission.code,
        amount: ownedEntry.amount,
        reason: 'Duplicate manual commission',
      })
      .expect(400);
    const owned = await importEarnings([ownedEntry], 'SALES').expect(201);
    await call()
      .post(`${inputs}/${owned.body.created[0]}/cancel`)
      .set('Authorization', maker.authorization)
      .send({ expected_version: 1 })
      .expect(201);
    await componentRepository.update(commission.id, {
      status: PayrollRecordStatusEnum.INACTIVE,
    });
    await importEarnings([
      sourceEntry,
      { ...sourceEntry, component_code: 'BASIC', source_reference: 'INVALID' },
    ]).expect(400);
    const imported = await importEarnings([sourceEntry]).expect(201);
    const [importedId] = imported.body.created;
    expect(importedId).toEqual(expect.any(Number));
    expect((await importEarnings([sourceEntry]).expect(201)).body).toEqual({
      created: [],
      existing: [importedId],
    });
    await importEarnings([{ ...sourceEntry, amount: '2400.00' }]).expect(409);
    await importEarnings([
      { ...sourceEntry, earned_on: `${year}-01-17` },
    ]).expect(409);
    await call()
      .post(`${inputs}/${importedId}/cancel`)
      .set('Authorization', maker.authorization)
      .send({ expected_version: 1 })
      .expect(201);
    const engagement = '/api/hr/engagement';
    const rewardCategory = await call()
      .post(`${engagement}/categories`)
      .set('Authorization', maker.authorization)
      .send({
        kind: 'REWARD',
        code: 'PERFORMANCE_BONUS',
        name: 'Service performance bonus',
        description: 'Taxable fixture earning',
        reward_mode: 'CASH',
        currency: 'TZS',
        component_code: 'BONUS',
        effective_from: start,
      })
      .expect(201);
    const rewardBudget = await call()
      .post(`${engagement}/budgets`)
      .set('Authorization', finance.authorization)
      .send({
        title: 'Customer service bonuses',
        starts_on: start,
        ends_on: end,
        currency: 'TZS',
        limit: '50000',
      })
      .expect(201);
    const reward = await call()
      .post(`${engagement}/cases`)
      .set('Authorization', maker.authorization)
      .send({
        kind: 'REWARD',
        category_id: rewardCategory.body.id,
        budget_id: rewardBudget.body.id,
        title: 'Service bonus',
        reason: 'Approved performance award',
        visibility: 'PRIVATE',
        effective_date: start,
        recipients: [{ employee_id: employeeId, amount: '10000.00' }],
      })
      .expect(201);
    const rewardDecision = `${engagement}/cases/${reward.body.id}/decisions`;
    const rewardSubmitted = await call()
      .post(rewardDecision)
      .set('Authorization', maker.authorization)
      .send({ action: 'SUBMIT', version: reward.body.version })
      .expect(201);
    const rewardReviewed = await call()
      .post(rewardDecision)
      .set('Authorization', hr.authorization)
      .send({ action: 'REVIEW', version: rewardSubmitted.body.version })
      .expect(201);
    await call()
      .post(rewardDecision)
      .set('Authorization', finance.authorization)
      .send({ action: 'APPROVE', version: rewardReviewed.body.version })
      .expect(201);
    const stagedReward = await call()
      .post(`${engagement}/rewards/schedule`)
      .set('Authorization', maker.authorization)
      .send({ period_id: periods[0].id, case_ids: [reward.body.id] })
      .expect(201);
    const bonusInputId = stagedReward.body.inputIds[0] as number;
    await call()
      .post(`${inputs}/${bonusInputId}/approve`)
      .set('Authorization', finance.authorization)
      .send({ expected_version: 1 })
      .expect(201);
    const deduct = (ref?: string) =>
      call().post(inputs).set('Authorization', maker.authorization).send({
        period_id: periods[0].id,
        component_code: 'AUTHORIZED_DUE',
        amount: '2500.00',
        reason: 'Single authorized deduction',
        reference: ref,
      });
    await deduct().expect(400);
    const oneTime = await deduct('AUTH-781').expect(201);
    await deduct('AUTH-782').expect(409);
    await call()
      .post(`${inputs}/${oneTime.body.id}/approve`)
      .set('Authorization', finance.authorization)
      .send({ expected_version: oneTime.body.version })
      .expect(201);

    const runPath = `/api/payroll/runs/periods/${periods[0].id}`;
    const movement = {
      employee_id: employeeId,
      movement_type: 'Disciplinary adjustment',
      date: `${year}-01-18`,
      reason: 'Approved period deduction',
      reference: 'AUTH-781',
      component_code: 'AUTHORIZED_DUE',
    };
    await call()
      .post(`${runPath}/movements`)
      .set('Authorization', hr.authorization)
      .send(movement)
      .expect(403);
    await call()
      .post(`${runPath}/movements`)
      .set('Authorization', outsider.authorization)
      .send(movement)
      .expect(404);
    const movementResponse = await call()
      .post(`${runPath}/movements`)
      .set('Authorization', finance.authorization)
      .send(movement)
      .expect(201);
    expect(movementResponse.body).toMatchObject([
      { employeeId, componentCode: 'AUTHORIZED_DUE', reference: 'AUTH-781' },
    ]);
    const overtime = await db.getRepository(PayrollOvertimeRequest).save({
      companyId,
      employeeId,
      workDate: `${year}-01-17`,
      requestedMinutes: 120,
      reason: 'Approved weekend work',
      status: 'APPROVED',
    });
    // Attendance closing is exercised separately. Payroll requires its locked transfer.
    const overtimeWorkday = ![0, 6].includes(
      new Date(`${overtime.workDate}T00:00:00Z`).getUTCDay(),
    );
    await db.getRepository(AttendanceDailySummary).save(
      [employeeId, employees[9].id].map((employee) => ({
        companyId,
        employeeId: employee,
        attendanceDate: overtime.workDate,
        scheduleSource: 'PUBLISHED',
        attendanceStatus: overtimeWorkday
          ? AttendanceStatus.PRESENT
          : AttendanceStatus.OFF_DAY,
        primaryStatus: overtimeWorkday
          ? AttendanceStatus.PRESENT
          : AttendanceStatus.OFF_DAY,
        workMinutes: overtimeWorkday ? 480 : 0,
        finalizedAt: new Date(),
      })),
    );
    await db.query(
      `WITH locked AS (
         INSERT INTO attendance_periods (company_id,start_date,end_date,status,snapshot_version,approved_by,approved_at,locked_at)
         VALUES ($1,$2,$2,'LOCKED',1,$5,clock_timestamp(),clock_timestamp()) RETURNING id
       ), saved AS (
         INSERT INTO attendance_period_snapshots (period_id,version,employee_id,attendance_date,result)
         SELECT id,1,$3,$2,jsonb_build_object('approved_overtime_minutes',120,'overtime_request_id',$6::integer) FROM locked
         RETURNING period_id,version,employee_id,attendance_date,result
       ) INSERT INTO attendance_payroll_inputs
         (attendance_period_id,snapshot_version,payroll_period_id,employee_id,attendance_date,reference_data,imported_by)
       SELECT period_id,version,$4,employee_id,attendance_date,result,$5 FROM saved`,
      [
        companyId,
        overtime.workDate,
        employeeId,
        periods[0].id,
        maker.companyUserId,
        overtime.id,
      ],
    );
    const configureRun = async (stages: ('Review' | 'Approval')[]) =>
      call()
        .put('/api/payroll/setup/approval-workflows/PAYROLL_RUN')
        .set('Authorization', operator.authorization)
        .send({
          name: 'Internal payroll run',
          is_active: stages.length > 0,
          levels: stages.map((name) => ({
            name,
            approver_type: 'USER',
            company_user_id:
              name === 'Review' ? final.companyUserId : finance.companyUserId,
          })),
        })
        .expect(200);
    const runAction = (
      action: string,
      actor: { authorization: string },
      version: number,
      reason?: string,
    ) =>
      call()
        .post(`${runPath}/${action}`)
        .set('Authorization', actor.authorization)
        .send({
          expected_version: version,
          ...(reason !== undefined && { stage: 'Approval', reason }),
        });
    const runView = () =>
      call()
        .get(runPath)
        .set('Authorization', operator.authorization)
        .expect(200);
    const resetCalculation = async () => {
      await db
        .getRepository(PayrollRun)
        .delete({ companyId, periodId: periods[0].id });
      await db
        .getRepository(PayrollPeriod)
        .update(periods[0].id, { status: PayrollPeriodStatusEnum.OPEN });
    };
    await configureRun(['Review']);
    const reviewOnly = await runAction('calculate', operator, 0).expect(201);
    await runAction('approve', finance, reviewOnly.body.version).expect(409);
    await runAction('review', final, reviewOnly.body.version).expect(201);
    expect((await runView()).body.workflow).toMatchObject({
      canLock: true,
      levels: [
        { name: 'Review', decision: { companyUserId: final.companyUserId } },
      ],
    });
    await resetCalculation();

    await configureRun(['Approval']);
    const approvalOnly = await runAction('calculate', operator, 0).expect(201);
    await runAction(
      'override',
      maker,
      approvalOnly.body.version,
      'No delegated permission',
    ).expect(403);
    await runAction(
      'override',
      operator,
      approvalOnly.body.version,
      '  ',
    ).expect(400);
    await configureRun([]);
    const recalculated = await runAction(
      'calculate',
      operator,
      approvalOnly.body.version,
    ).expect(201);
    await runAction('lock', operator, recalculated.body.version).expect(409);
    const overridden = await runAction(
      'override',
      operator,
      recalculated.body.version,
      'Approver is unavailable',
    ).expect(201);
    expect(overridden.body.approvedBy).toBeNull();
    expect(overridden.body.approvalLevels[0].decision).toMatchObject({
      companyUserId: operator.companyUserId,
      overrideReason: 'Approver is unavailable',
    });
    expect((await runView()).body.workflow.overrides).toMatchObject([
      {
        stage: 'Approval',
        reason: 'Approver is unavailable',
        actorCompanyUserId: operator.companyUserId,
      },
    ]);
    expect(
      await db.getRepository(PayrollAuditLog).findOneByOrFail({
        companyId,
        action: 'payroll.internal_run.stage_overridden',
      }),
    ).toMatchObject({
      actorCompanyUserId: operator.companyUserId,
      summary: {
        level: {
          name: 'Approval',
          decision: { overrideReason: 'Approver is unavailable' },
        },
      },
    });
    await resetCalculation();

    await configureRun(['Review', 'Approval']);
    const bothStages = await runAction('calculate', operator, 0).expect(201);
    await runAction('approve', finance, bothStages.body.version).expect(409);
    await runAction(
      'override',
      operator,
      bothStages.body.version,
      'Approval cannot be skipped before review',
    ).expect(409);
    const reviewed = await runAction(
      'review',
      final,
      bothStages.body.version,
    ).expect(201);
    await runAction('approve', finance, reviewed.body.version).expect(201);
    expect((await runView()).body.workflow).toMatchObject({ canLock: true });
    await resetCalculation();

    await configureRun([]);
    const structureRepository = db.getRepository(SalaryStructure);
    const structureLines = db.getRepository(SalaryStructureLine);
    const originalStructure = await structureRepository.findOneByOrFail({
      companyId,
      code: 'STR003',
    });
    const originalLines = await structureLines.findBy({
      structureId: originalStructure.id,
    });
    const meal = await componentRepository.findOneByOrFail({
      companyId,
      code: 'MEAL',
    });
    const retirementRoute = `/api/payroll/setup/salary-structures/${originalStructure.id}`;
    const retirementImpact = await call()
      .get(`${retirementRoute}/retirement-impact`)
      .query({ last_active_date: `${year}-01-15` })
      .set('Authorization', maker.authorization)
      .expect(200);
    expect(retirementImpact.body.employees_requiring_reassignment).toContain(
      employeeId,
    );
    await call()
      .post(`${retirementRoute}/retire`)
      .send({ last_active_date: `${year}-01-15` })
      .set('Authorization', maker.authorization)
      .expect(409);
    const restricted =
      employee.employment_type === EmploymentTypeEnum.CONTRACT
        ? EmploymentTypeEnum.INTERN
        : EmploymentTypeEnum.CONTRACT;
    await structureRepository.update(originalStructure.id, {
      eligibleEmploymentType: restricted,
    });
    try {
      const ineligible = await runAction('calculate', operator, 0).expect(409);
      expect(ineligible.body.message).toContain('is restricted to');
    } finally {
      await structureRepository.update(originalStructure.id, {
        eligibleEmploymentType: originalStructure.eligibleEmploymentType,
      });
    }
    const nextStructure = await structureRepository.save({
      ...originalStructure,
      id: undefined,
      versionNumber: 2,
      effectiveFrom: `${year}-01-16`,
    });
    await structureRepository.update(originalStructure.id, {
      effectiveTo: `${year}-01-15`,
      status: SalaryStructureStatusEnum.RETIRED,
    });
    await structureLines.save(
      originalLines.map((line) => ({
        ...line,
        id: undefined,
        structureId: nextStructure.id,
        amount: line.componentId === meal.id ? '131000.00' : line.amount,
      })),
    );
    const compensationRepository = db.getRepository(
      EmployeeCompensationVersion,
    );
    const secondJanuarySalary = await compensationRepository.findOneByOrFail({
      companyId,
      employeeId,
      effectiveFrom: `${year}-01-16`,
    });
    const enrollmentRepository = db.getRepository(EmployeePayrollEnrollment);
    const enrollmentInputs = db.getRepository(PayrollEnrollmentInputs);
    const originalEnrollment = await enrollmentRepository.findOneByOrFail({
      id,
    });
    let replacementEnrollmentId: number | undefined;
    try {
      const split = await runAction('calculate', operator, 0).expect(201);
      const result = split.body.results.find(
        (item) => item.employeeId === employeeId,
      );
      expect(result.structureVersions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: 'STR003',
            versionNumber: 1,
            to: `${year}-01-15`,
          }),
          expect.objectContaining({
            code: 'STR003',
            versionNumber: 2,
            from: `${year}-01-16`,
          }),
        ]),
      );
      expect(result.gradeVersions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: 'G04',
            step: 1,
            to: `${year}-01-15`,
          }),
          expect.objectContaining({
            code: 'G04',
            step: 2,
            from: `${year}-01-16`,
          }),
        ]),
      );
      const activePreview = await call()
        .post(`${base}/${id}/preview`)
        .query({ as_of: `${year}-01-14` })
        .set('Authorization', maker.authorization)
        .expect(201);
      expect(activePreview.body.structureVersions).toEqual(
        result.structureVersions,
      );
      expect(activePreview.body.preview.grossPay).toBe(result.grossSalary);
      expect(
        PayrollMoney.add(
          ...result.lines
            .filter((line) => line.code === 'MEAL')
            .map((line) => line.amount),
        ),
      ).toBe('116000.00');
      expect(
        PayrollMoney.add(
          ...result.journal
            .filter((line) => line.componentCode === 'MEAL')
            .map((line) => line.amount),
        ),
      ).toBe('116000.00');
      await resetCalculation();
      await structureRepository.update(nextStructure.id, {
        code: 'STR_SPLIT',
        versionNumber: 1,
      });
      await compensationRepository.update(secondJanuarySalary.id, {
        salaryStructureCode: 'STR_SPLIT',
      });
      await enrollmentRepository.update(id, {
        effectiveTo: `${year}-01-15`,
        status: EmployeePayrollEnrollmentStatusEnum.ENDED,
      });
      const replacement = await enrollmentRepository.save({
        ...originalEnrollment,
        id: undefined,
        effectiveFrom: `${year}-01-16`,
        salaryStructureCode: 'STR_SPLIT',
        compensationVersionId: secondJanuarySalary.id,
      });
      replacementEnrollmentId = replacement.id;
      const inputs = await enrollmentInputs.findOneBy({ enrollmentId: id });
      if (inputs)
        await enrollmentInputs.save({
          enrollmentId: replacement.id,
          payload: inputs.payload,
        });
      const transfer = await runAction('calculate', operator, 0).expect(201);
      const transferred = transfer.body.results.find(
        (item) => item.employeeId === employeeId,
      );
      expect(transferred.enrollmentId).toBe(replacement.id);
      expect(transferred.structureVersions.map(({ code }) => code)).toEqual([
        'STR003',
        'STR_SPLIT',
      ]);
      expect(transferred.netSalary).toBe(result.netSalary);
    } finally {
      await resetCalculation();
      if (replacementEnrollmentId)
        await enrollmentRepository.delete(replacementEnrollmentId);
      await enrollmentRepository.update(id, {
        effectiveTo: originalEnrollment.effectiveTo,
        status: originalEnrollment.status,
      });
      await compensationRepository.update(secondJanuarySalary.id, {
        salaryStructureCode: 'STR003',
      });
      await structureLines.delete({ structureId: nextStructure.id });
      await structureRepository.delete(nextStructure.id);
      await structureRepository.update(originalStructure.id, {
        effectiveTo: originalStructure.effectiveTo,
        status: originalStructure.status,
      });
    }
    let calculated = await call()
      .post(`${runPath}/calculate`)
      .set('Authorization', operator.authorization)
      .send({ expected_version: 0 })
      .expect(201);
    expect(calculated.body.results[0].lines).toContainEqual(
      expect.objectContaining({ code: 'BONUS', amount: '10000.00' }),
    );
    expect(calculated.body.results[0].rewardAllocations).toEqual([
      expect.objectContaining({
        caseId: reward.body.id,
        inputId: bonusInputId,
        amount: '10000.00',
        currency: 'TZS',
      }),
    ]);
    expect(calculated.body.results[0].lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'OVERTIME',
          category: 'OVERTIME',
          amount: '32307.69',
        }),
        expect.objectContaining({
          code: 'HOUSING_IN_KIND',
          category: 'NON_CASH_BENEFIT',
          amount: '16000.00',
        }),
        expect.objectContaining({
          code: 'AUTHORIZED_DUE',
          category: 'OTHER_DEDUCTION',
          amount: '2500.00',
        }),
      ]),
    );
    expect(calculated.body.results[0].basicSalary).toBe('2051612.90');
    expect(calculated.body.results[0].overtimeSources).toEqual([
      expect.objectContaining({
        requestId: overtime.id,
        workDate: overtime.workDate,
        sourcePeriodId: periods[0].id,
        minutes: 120,
        earningCode: 'OVERTIME',
        amount: '32307.69',
      }),
    ]);

    // A new hire can complete enrollment after the period has entered processing.
    const hire = employees[9];
    const hireDate = `${year}-01-04`;
    const salaryStart = `${year}-01-05`;
    await db.getRepository(Employee).update(hire.id, { hire_date: hireDate });
    await Promise.all([
      db.getRepository(EmployeeBankAccount).save({
        employee_id: hire.id,
        bank_name: 'Fixture Bank',
        account_name: 'New hire',
        account_number: '000000004522',
        is_primary: true,
        verification_status: 'VERIFIED',
      }),
      db.getRepository(EmployeeIdentification).save({
        employee_id: hire.id,
        identification_type: IdentificationTypeEnum.TAX_ID,
        identification_number: '123456790',
        is_verified: true,
        verified_at: new Date(),
      }),
      db.getRepository(EmployeeTaxDetails).save({
        companyId,
        employeeId: hire.id,
        taxResidencyCode: taxDetails.tax_residency_code,
        employmentTaxCategory: taxDetails.employment_tax_category,
        effectiveFrom: hireDate,
      }),
      db.getRepository(EmployeeStatutoryMembership).save({
        companyId,
        employeeId: hire.id,
        schemeCode: 'NSSF',
        membershipNumber: 'FIXTURE-NSSF-134',
        verificationReference: 'Verified for enrollment',
        verifiedAt: new Date(),
        effectiveFrom: hireDate,
      }),
      db.getRepository(PayrollOvertimeRequest).save({
        companyId,
        employeeId: hire.id,
        workDate: hireDate,
        requestedMinutes: 60,
        reason: 'Time recorded before salary takes effect',
        status: 'APPROVED',
      }),
      db.getRepository(EmploymentContract).save({
        companyId,
        employeeId: hire.id,
        version: 1,
        contractType: EmploymentContractType.FIXED_TERM,
        startDate: hireDate,
        endDate: end,
        particulars: {},
        issuedByCompanyUserId: hr.companyUserId,
        status: EmploymentContractStatus.SIGNED,
      }),
    ]);
    const newSalary = await db.getRepository(EmployeeCompensationVersion).save({
      companyId,
      employeeId: hire.id,
      baseSalary: '1500000',
      currency: 'TZS',
      salaryStructureCode: 'STR003',
      effectiveFrom: salaryStart,
      status: EmployeeCompensationVersionStatusEnum.SCHEDULED,
      approvedByCompanyUserId: hr.companyUserId,
    });
    const { body: newEnrollment } = await call()
      .post(base)
      .set('Authorization', maker.authorization)
      .send({
        employee_id: hire.id,
        effective_from: hireDate,
        compensation_version_id: newSalary.id,
      })
      .expect(201);
    await call()
      .post(`${base}/${newEnrollment.id}/submit`)
      .set('Authorization', maker.authorization)
      .expect(201);
    for (const reviewer of [hr, finance, final])
      await call()
        .post(`${base}/${newEnrollment.id}/approve`)
        .set('Authorization', reviewer.authorization)
        .expect(201);
    await transitions(`${year}-01-04T08:00:00Z`);
    expect(
      await db
        .getRepository(EmployeePayrollEnrollment)
        .findOneByOrFail({ id: newEnrollment.id }),
    ).toMatchObject({ effectiveFrom: hireDate, status: 'ACTIVE' });
    const oldLoan = await db.getRepository(EmployeeFinanceAccount).save({
      companyId,
      employeeId: hire.id,
      applicationId: 2,
      productId: 1,
      accountNo: `JAN-${suffix}`,
      productType: EmployeeFinanceProductTypeEnum.STAFF_LOAN,
      status: EmployeeFinanceAccountStatusEnum.ACTIVE,
      principalAmount: '90000',
      totalPayable: '90000',
      outstandingPrincipal: '90000',
      outstandingTotal: '90000',
      scheduledMonthlyInstallment: '30000',
      termMonths: 3,
      firstRepaymentDate: `${year}-01-25`,
      maturityDate: `${year}-03-25`,
      productSnapshot: {},
      agreementSnapshot: {},
    });
    await app.get(EmployeeFinanceLedgerService).post({
      companyId,
      accountId: oldLoan.id,
      entryType: EmployeeFinanceLedgerEntryTypeEnum.PRINCIPAL_DISBURSEMENT,
      direction: 'DEBIT',
      principalAmount: '90000.00',
      effectiveDate: hireDate,
      sourceType: 'PAYROLL_FIXTURE',
      idempotencyKey: `opening:${oldLoan.id}`,
    });
    await db.getRepository(EmployeeFinanceInstallment).save(
      [1, 2, 3].map((number) => ({
        companyId,
        employeeId: hire.id,
        accountId: oldLoan.id,
        installmentNumber: number,
        dueDate: `${year}-0${number}-25`,
        principalDue: '30000',
        totalDue: '30000',
      })),
    );
    const officeComponent = await componentRepository.save({
      companyId,
      code: 'JAN_OFFICE',
      name: 'Approved office deduction',
      category: SalaryComponentCategoryEnum.DEDUCTION,
      calculationMethod: SalaryComponentCalculationEnum.VARIABLE,
      frequency: SalaryComponentFrequencyEnum.ONE_OFF,
      includeInGross: false,
      includeInPaye: false,
    });
    await mappings.save({
      companyId,
      componentId: officeComponent.id,
      debitAccountId: template.debitAccountId,
      creditAccountId: template.creditAccountId,
    });
    const oldCategory = (
      await call()
        .post('/api/payroll/deduction-categories')
        .set('Authorization', maker.authorization)
        .send({
          code: 'JAN_OFFICE',
          name: 'Approved office expense',
          description: 'One approved payroll deduction',
          component_code: 'JAN_OFFICE',
          authority_reference: 'Synthetic recovery order JAN-90',
          effective_from: start,
          calculation: 'FIXED',
          period_maximum: '15000.00',
          aggregate_percent: '10.00',
          protected_net: '200000.00',
          priority: 1,
          requires_document: false,
          requires_consent: false,
          carry_forward: false,
        })
        .expect(201)
    ).body;
    await call()
      .post(`/api/payroll/deduction-categories/${oldCategory.id}/approve`)
      .set('Authorization', finance.authorization)
      .send({
        expected_version: oldCategory.version,
        reason: 'Verified reference',
      })
      .expect(201);
    const oldDeduction = (
      await call()
        .post('/api/payroll/employee-deductions')
        .set('Authorization', maker.authorization)
        .send({
          employee_id: hire.id,
          category_id: oldCategory.id,
          initial_period_id: periods[0].id,
          reference: 'JAN-90',
          reason: 'Office expenditure supported by an order',
          currency: 'TZS',
          amount: '15000.00',
        })
        .expect(201)
    ).body;
    const oldSubmitted = (
      await call()
        .post(
          `/api/payroll/employee-deductions/${oldDeduction.id}/actions/submit`,
        )
        .set('Authorization', maker.authorization)
        .send({
          expected_version: oldDeduction.version,
          reason: 'Submit order for review',
        })
        .expect(201)
    ).body;
    await call()
      .post(
        `/api/payroll/employee-deductions/${oldDeduction.id}/actions/approve`,
      )
      .set('Authorization', finance.authorization)
      .send({
        expected_version: oldSubmitted.version,
        reason: 'Approved January deduction',
      })
      .expect(201);
    const recalculateClock = jest
      .spyOn(payrollDates, 'payrollBusinessDate')
      .mockReturnValue(`${year}-01-31`);
    try {
      const stale = await runAction(
        'lock',
        operator,
        calculated.body.version,
      ).expect(409);
      expect(stale.body.message).toContain('Payroll source data changed');
      const setCombinedCap = (aggregate_percent: string) =>
        call()
          .post('/api/payroll/deduction-controls')
          .set('Authorization', maker.authorization)
          .send({ aggregate_percent, protected_net: '0.00' })
          .expect(201);
      await setCombinedCap('1.00');
      const aboveCap = await runAction(
        'calculate',
        operator,
        calculated.body.version,
      ).expect(409);
      expect(aboveCap.body.message).toContain(
        'approved aggregate cap or minimum take-home pay',
      );
      await setCombinedCap('100.00');
      calculated = await runAction(
        'calculate',
        operator,
        calculated.body.version,
      ).expect(201);
    } finally {
      recalculateClock.mockRestore();
    }
    expect(calculated.body.results).toHaveLength(2);
    const newResult = calculated.body.results.find(
      ({ employeeId: resultId }) => resultId === hire.id,
    );
    expect(newResult).toMatchObject({
      basicSalary: '1306451.61',
      proration: {
        hireDate,
        payableFrom: salaryStart,
        payableTo: `${year}-01-31`,
        monthlyBasicSalary: '1500000.00',
        periodDays: 31,
        eligibleDays: 27,
        percentage: '87.10',
      },
      lines: expect.arrayContaining([
        expect.objectContaining({ code: 'TRANSPORT', amount: '130645.16' }),
        expect.objectContaining({ code: 'HOUSE', amount: '261290.32' }),
        expect.objectContaining({ code: 'NSSF_EE', category: 'PENSION' }),
        expect.objectContaining({
          code: 'NSSF_ER',
          category: 'EMPLOYER_CONTRIBUTION',
        }),
      ]),
    });
    expect(newResult.lines).not.toContainEqual(
      expect.objectContaining({ code: 'OVERTIME' }),
    );
    await call()
      .get(`${runPath}/report.xlsx`)
      .set('Authorization', hr.authorization)
      .expect(403);
    await call()
      .get(runPath)
      .set('Authorization', finance.authorization)
      .expect(200);
    await call()
      .get(`${runPath}/report.xlsx`)
      .set('Authorization', final.authorization)
      .expect(403);
    await call()
      .get(`/api/payroll/runs/periods/${periods[1].id}/report.xlsx`)
      .set('Authorization', operator.authorization)
      .expect(404);
    const download = await call()
      .get(`${runPath}/report.xlsx`)
      .set('Authorization', operator.authorization)
      .buffer(true)
      .parse((response, callback) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => callback(null, Buffer.concat(chunks)));
        response.on('error', callback);
      })
      .expect(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      )
      .expect(
        'Content-Disposition',
        `attachment; filename="payroll-${start}-period-${periods[0].id}.xlsx"`,
      )
      .expect('Cache-Control', 'private, no-store')
      .expect(200);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(download.body as ExcelJS.Buffer);
    const [payrollReport] = workbook.worksheets;
    expect(payrollReport.name).toBe('Payroll Report');
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual([
      'Payroll Report',
      'Payroll Summary',
      'Headcount & Salary Bridge',
      'Movement Detail',
      'Payment Reconciliation',
      'Statutory Remittances',
      'Deduction AUTHORIZED_DUE',
      'Deduction HESLB',
      'Deduction JAN_OFFICE',
      'Deduction NSSF_EE',
      'Deduction PAYE',
      'Deduction STAFF_LOAN',
      'Deduction WELFARE',
      'Recovery Summary',
      'Recovery Details',
      'Overtime Sources',
      'Salary Structures',
      'Salary Grades',
      'Outstanding Recovery',
      'Recovery Schedule',
      'Employee Rewards',
    ]);
    expect(workbook.getWorksheet('Employee Rewards')?.rowCount).toBe(2);
    expect(workbook.getWorksheet('Overtime Sources')?.getRow(2).values).toEqual(
      expect.arrayContaining([
        overtime.workDate,
        overtime.id,
        120,
        'OVERTIME',
        32307.69,
      ]),
    );
    expect(
      workbook.getWorksheet('Salary Structures')?.rowCount,
    ).toBeGreaterThan(2);
    expect(payrollReport.getCell('B1').value).toBe('Payroll operator');
    expect(payrollReport.getCell('B2').value).toBeInstanceOf(Date);
    expect(payrollReport.getCell('B3').value).toBe(periods[0].name);
    expect(payrollReport.getCell('A8').value).toBe('GRAND TOTAL');
    const reportColumns = new Map<string, number>();
    payrollReport.getRow(5).eachCell((cell, column) => {
      reportColumns.set(cell.text, column);
    });
    const hireReportRow = [
      payrollReport.getRow(6),
      payrollReport.getRow(7),
    ].find((row) => row.getCell(2).value === hire.employee_no);
    expect(hireReportRow).toBeDefined();
    for (const [label, value] of [
      ['Basic Salary', newResult.basicSalary],
      ['Gross Pay', newResult.grossSalary],
      ['Total Deduction', newResult.totalDeductions],
      ['Net Pay', newResult.netSalary],
    ]) {
      expect(hireReportRow?.getCell(reportColumns.get(label)!).value).toBe(
        Number(value),
      );
    }
    expect(
      hireReportRow?.getCell(reportColumns.get('Total Net Pay')!).result,
    ).toBe(Number(newResult.netSalary));
    for (const label of [
      'National Social Security Fund (Employer)',
      'Workers Compensation Fund (Employer)',
      'Employer Contributions',
      'Gross Difference',
      'Deduction Difference',
      'Net Difference',
      'Employer Difference',
    ])
      expect(reportColumns.has(label)).toBe(false);
    const movementRows = workbook
      .getWorksheet('Movement Detail')
      ?.getSheetValues();
    expect(movementRows).toContainEqual(
      expect.arrayContaining([
        'Disciplinary adjustment',
        'AUTHORIZED_DUE',
        2500,
      ]),
    );
    await call()
      .get(`${runPath}/report.xlsx`)
      .set('Authorization', outsider.authorization)
      .expect(404);
    await db
      .getRepository(EmploymentContract)
      .update(contract.id, { status: EmploymentContractStatus.SUPERSEDED });
    await db.getRepository(EmploymentContract).save({
      companyId,
      employeeId,
      version: 2,
      contractType: EmploymentContractType.UNSPECIFIED,
      startDate: start,
      particulars: {},
      issuedByCompanyUserId: hr.companyUserId,
      status: EmploymentContractStatus.SIGNED,
    });
    expect((await hrAlerts().expect(200)).body.data).toHaveLength(0);
    expect(
      (
        await call()
          .get(`${base}/${id}`)
          .set('Authorization', maker.authorization)
          .expect(200)
      ).body.contractWarning,
    ).toBeNull();
    expect((await runView()).body.workflow).toMatchObject({
      canLock: true,
      levels: [],
    });
    await runAction('lock', operator, calculated.body.version).expect(409);
    const simulatedPayday = jest
      .spyOn(payrollDates, 'payrollBusinessDate')
      .mockReturnValue(`${year}-01-31`);
    let locked;
    try {
      locked = await call()
        .post(`${runPath}/lock`)
        .set('Authorization', operator.authorization)
        .send({ expected_version: calculated.body.version })
        .expect(201);
    } finally {
      simulatedPayday.mockRestore();
    }
    expect(locked.body.results[0].publishedPayslipId).toEqual(
      expect.any(Number),
    );
    const newPayslip = await db
      .getRepository(PublishedPayslip)
      .findOneByOrFail({ companyId, employeeId: hire.id });
    expect(newPayslip).toMatchObject({
      basicSalary: newResult.basicSalary,
      proration: newResult.proration,
    });
    await runAction('calculate', operator, locked.body.version).expect(409);
    await call()
      .post(`${runPath}/close`)
      .set('Authorization', operator.authorization)
      .send({ expected_version: locked.body.version })
      .expect(409);
    const payrollResult = locked.body.results.find(
      (result: { employeeId: number }) => result.employeeId === employeeId,
    );
    const payslipViewer = await member(
      'grdess',
      ['payroll:payslips-self', 'data_scope:self'],
      encoded,
    );
    await db
      .getRepository(Employee)
      .update(employeeId, { company_user_id: payslipViewer.companyUserId });
    try {
      const payslipPath = `/api/me/finance/payslips/${payrollResult.publishedPayslipId}`;
      const payslip = await call()
        .get(payslipPath)
        .set('Authorization', payslipViewer.authorization)
        .expect(200);
      expect(payslip.body.gradeVersions).toEqual([
        {
          code: 'G04',
          versionNumber: 1,
          step: 1,
          from: start,
          to: `${year}-01-15`,
        },
        {
          code: 'G04',
          versionNumber: 1,
          step: 2,
          from: `${year}-01-16`,
          to: `${year}-01-31`,
        },
      ]);
      expect(payslip.body.netSalary).toBe(payrollResult.netSalary);
      expect(payslip.body).toMatchObject({
        statementStart: start,
        statementEnd: `${year}-01-31`,
        releasedAt: expect.any(String),
        frozenPresentation: true,
        issuanceRevision: 1,
      });
      await call()
        .get(`${payslipPath}/download`)
        .set('Authorization', payslipViewer.authorization)
        .expect('Content-Type', /application\/pdf/)
        .expect(200);
      await call()
        .get(`/api/me/finance/payslips/${newPayslip.id}`)
        .set('Authorization', payslipViewer.authorization)
        .expect(404);
    } finally {
      await db
        .getRepository(Employee)
        .update(employeeId, { company_user_id: null });
    }
    const heslb = payrollResult.report.statutory.find(
      (line: { scheme_code: string }) => line.scheme_code === 'HESLB',
    );
    expect(heslb.loan_statement_id).toEqual(expect.any(Number));
    expect(
      await loadStudentLoanLimits(
        db.manager,
        companyId,
        employeeId,
        [loanSource.id],
        `${year}-02-01`,
      ),
    ).toMatchObject({
      HESLB: {
        id: heslb.loan_statement_id,
        remaining: PayrollMoney.add('900000.00', `-${heslb.employee_amount}`),
      },
    });

    const reports = '/api/analytics/statutory-reports';
    await call()
      .put(`${reports}/filing-setup`)
      .set('Authorization', maker.authorization)
      .send({ scheme_code: 'WCF', fund: 'WCF', registration_number: '0000123' })
      .expect(200);
    const { body: contributionReport } = await call()
      .post(`${reports}/run`)
      .set('Authorization', finance.authorization)
      .send({ report_code: 'CONTRIBUTIONS', tax_year: year, month: 1 })
      .expect(201);
    expect(contributionReport.snapshot.lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          scheme_code: 'WCF',
          employee_id: employeeId,
          settlement_ids: [],
        }),
        expect.objectContaining({
          scheme_code: 'HESLB',
          employee_id: employeeId,
          employee_amount: heslb.employee_amount,
        }),
      ]),
    );
    await call()
      .get(`${reports}/${contributionReport.id}/export`)
      .set('Authorization', finance.authorization)
      .query({ kind: 'CONTRIBUTION', month: `${year}-01`, scheme_code: 'WCF' })
      .expect(
        'Content-Disposition',
        `attachment; filename="WCF-${year}-01-supporting-schedule.xlsx"`,
      )
      .expect(200);
    const receiptPath = `${reports}/${contributionReport.id}/receipts`;
    const receipt = {
      kind: 'CONTRIBUTION',
      month: `${year}-01`,
      scheme_code: 'WCF',
      submitted_on: payrollBusinessDate(),
      authority_reference: 'FIXTURE-WCF-01',
    };
    await call()
      .post(receiptPath)
      .set('Authorization', operator.authorization)
      .send(receipt)
      .expect(403);
    await call()
      .get(receiptPath)
      .set('Authorization', outsider.authorization)
      .expect(404);
    await call()
      .post(receiptPath)
      .set('Authorization', finance.authorization)
      .send({ ...receipt, outcome: 'SUBMITTED' })
      .expect(201);
    await call()
      .post(receiptPath)
      .set('Authorization', finance.authorization)
      .send({
        ...receipt,
        outcome: 'ACCEPTED',
        outcome_evidence: 'Synthetic authority portal acceptance',
      })
      .expect(201);
    await call()
      .get(`${reports}/${contributionReport.id}/export`)
      .set('Authorization', finance.authorization)
      .query({
        kind: 'CONTRIBUTION',
        month: `${year}-01`,
        scheme_code: 'WCF',
        archive: 'yes',
      })
      .expect(200);
    expect(
      (
        await call()
          .get(receiptPath)
          .set('Authorization', finance.authorization)
          .expect(200)
      ).body,
    ).toEqual([
      expect.objectContaining({
        authority: 'WCF',
        authority_reference: receipt.authority_reference,
        filing_period: `${year}-01`,
        outcome: 'ACCEPTED',
        outcome_evidence: 'Synthetic authority portal acceptance',
        file_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
      }),
    ]);
    const salaryTarget = `salary:${employeeId}`;
    const originalHireTarget = `salary:${hire.id}`;
    const originalPartial = PayrollMoney.add(newResult.netSalary, '-50000.00');
    const priorUnfunded =
      process.env.HRMS_VERIFY_UNPAID_PRIOR_RECOVERY === 'true';
    const paymentDate = `${year}-01-25`;
    const status = (actor = finance) =>
      call()
        .get(`${runPath}/reconciliation`)
        .set('Authorization', actor.authorization);
    const settle = (body: Record<string, unknown>, actor = finance) =>
      call()
        .post(`${runPath}/settlements`)
        .set('Authorization', actor.authorization)
        .send(body);
    const partial = {
      target: salaryTarget,
      currency: 'TZS',
      kind: 'SETTLEMENT',
      amount: '100.00',
      date: paymentDate,
      reference: 'Transfer A',
      evidence: 'Bank confirmation A',
    };
    const paymentClock = jest
      .spyOn(payrollDates, 'payrollBusinessDate')
      .mockReturnValue(`${year}-01-31`);
    try {
      await status(hr).expect(403);
      await status(outsider).expect(404);
      await settle(partial, hr).expect(403);
      await settle(partial, outsider).expect(404);
      await call()
        .patch(
          `/api/payroll/payslips/published/${newPayslip.id}/payment-status`,
        )
        .set('Authorization', finance.authorization)
        .send({
          payment_status: 'PAID',
          payment_date: paymentDate,
          payment_reference: 'Old route',
        })
        .expect(409);
      expect((await settle(partial).expect(201)).body).toEqual({
        recorded: true,
      });
      expect((await settle(partial).expect(201)).body).toEqual({
        recorded: false,
      });
      const remaining = PayrollMoney.add(payrollResult.netSalary, '-100.00');
      const reconciliation = (await status().expect(200)).body;
      expect(reconciliation.balances).toContainEqual(
        expect.objectContaining({
          target: salaryTarget,
          due: payrollResult.netSalary,
          settled: '100.00',
          outstanding: remaining,
          status: 'PARTIAL',
        }),
      );
      const [rewardAllocation] = await db.query<Array<{ id: number }>>(
        'SELECT id FROM engagement_recipients WHERE company_id = $1 AND case_id = $2 AND employee_id = $3',
        [companyId, reward.body.id, employeeId],
      );
      const exceptionPath =
        engagement + '/rewards/' + reward.body.id + '/payment-exceptions';
      const exception = (data: Record<string, unknown>, actor = finance) =>
        call()
          .post(exceptionPath)
          .set('Authorization', actor.authorization)
          .send({ recipient_id: rewardAllocation.id, ...data });
      const failedReward = {
        action: 'OPEN',
        evidence_reference: 'Bank rejection A',
        reason: 'Bank rejected the salary transfer.',
      };
      await exception(failedReward, hr).expect(403);
      await exception(failedReward).expect(409);
      await settle({
        ...partial,
        kind: 'FAILED',
        amount: undefined,
        reference: 'Bank rejection A',
        evidence: 'Rejected bank transfer report A',
      }).expect(201);
      expect((await exception(failedReward).expect(201)).body.status).toBe(
        'OPEN',
      );
      expect((await exception(failedReward).expect(201)).body.status).toBe(
        'OPEN',
      );
      const resolvedReward = {
        action: 'RESOLVE',
        evidence_reference: 'BANK-A',
        reason: 'Replacement transfer reconciled.',
      };
      await exception(resolvedReward).expect(409);
      const remittance = reconciliation.balances.find(
        (item: { target: string }) => item.target.startsWith('statutory:'),
      );
      const remit = {
        ...partial,
        target: remittance.target,
        amount: remittance.due,
        reference: 'Authority A',
        evidence: 'Authority receipt A',
      };
      await settle(remit, operator).expect(403);
      await settle(remit).expect(201);
      const statement = {
        source: 'Payroll operating account',
        file_name: 'salary.csv',
        csv: [
          'payroll_number,currency,amount,payment_date,transaction_reference',
          `${payrollResult.report.identity.number},TZS,${remaining},${paymentDate},BANK-A`,
          `${newResult.report.identity.number},TZS,${newResult.netSalary},${paymentDate},BANK-B`,
        ].join('\n'),
      };
      const upload = () =>
        call()
          .post(`${runPath}/statements`)
          .set('Authorization', finance.authorization)
          .send(statement);
      expect((await upload().expect(201)).body).toEqual({
        imported: true,
        records: 2,
      });
      expect((await upload().expect(201)).body).toEqual({
        imported: false,
        records: 2,
      });
      const [batch] = (await status().expect(200)).body.statements;
      expect(batch.rows).toEqual([
        expect.objectContaining({ suggestedTarget: salaryTarget }),
        expect.objectContaining({ suggestedTarget: `salary:${hire.id}` }),
      ]);
      const bank = (line_number: number, target: string) => ({
        target,
        currency: 'TZS',
        kind: 'SETTLEMENT',
        statement_id: batch.id,
        line_number,
      });
      await settle(bank(2, salaryTarget)).expect(201);
      if (priorUnfunded) {
        await settle({
          ...partial,
          target: originalHireTarget,
          amount: originalPartial,
          reference: `PARTIAL-HIRE-${suffix}`,
        }).expect(201);
      } else {
        await settle(bank(3, originalHireTarget)).expect(201);
      }
      await settle(bank(2, `salary:${hire.id}`)).expect(409);
      const after = (await status().expect(200)).body.balances.find(
        (item: { target: string }) => item.target === salaryTarget,
      );
      const reversed = {
        ...partial,
        kind: 'REVERSAL',
        reverses_id: after.history[0].id,
        reference: 'Return A',
        evidence: 'Bank return A',
      };
      await settle(reversed).expect(201);
      expect((await status().expect(200)).body.balances).toContainEqual(
        expect.objectContaining({
          target: salaryTarget,
          outstanding: '100.00',
        }),
      );
      await settle({ ...partial, reference: 'Replacement A' }).expect(201);
      expect((await exception(resolvedReward).expect(201)).body.status).toBe(
        'RESOLVED',
      );
      const [recoveryCategory] = await db.query<Array<{ id: number }>>(
        `
        INSERT INTO payroll_deduction_categories
          (company_id, code, name, description, component_code, authority_reference, effective_from, effective_to, status,
           calculation, period_maximum, aggregate_percent, protected_net, priority,
           requires_document, requires_consent, carry_forward, prepared_by, approved_by)
        VALUES ($1, 'REWARD_CORRECTION', 'Reward calculation correction', 'Documented payroll overpayment',
          'AUTHORIZED_DUE', 'Approved written payroll authority', $2, $5, 'APPROVED',
          'FIXED', 10000, 15, 0, 1, false, false, false, $3, $4) RETURNING id
      `,
        [
          companyId,
          periods[1].startDate,
          maker.companyUserId,
          finance.companyUserId,
          periods[1].endDate,
        ],
      );
      const [deduction] = await db.query<Array<{ id: number }>>(
        `
        INSERT INTO payroll_employee_deductions
          (company_id, employee_id, category_id, initial_period_id, status, reference, reason, currency, amount, prepared_by, approved_by)
        VALUES ($1, $2, $3, $4, 'APPROVED', 'REWARD-CALC-001', 'Reconcile an error in the gross reward',
          'TZS', 1000, $5, $6) RETURNING id
      `,
        [
          companyId,
          employeeId,
          recoveryCategory.id,
          periods[1].id,
          maker.companyUserId,
          finance.companyUserId,
        ],
      );
      const recover = (reference: string) =>
        call()
          .post(engagement + '/rewards/' + reward.body.id + '/recoveries')
          .set('Authorization', finance.authorization)
          .send({
            recipient_id: rewardAllocation.id,
            deduction_id: deduction.id,
            reason: 'Approved correction for an overpaid bonus.',
            calculation_error_reference: reference,
          });
      await recover('UNRELATED-LOAN').expect(409);
      await recover('REWARD-CALC-001').expect(201);
      await recover('REWARD-CALC-001').expect(409);
      expect((await status().expect(200)).body.balances).toContainEqual(
        expect.objectContaining({
          target: salaryTarget,
          settled: payrollResult.netSalary,
          outstanding: '0.00',
        }),
      );
      const rewardReconciliation = await call()
        .get(`${engagement}/rewards/reconciliation/csv`)
        .set('Authorization', finance.authorization)
        .expect(200)
        .expect('Content-Type', /csv/);
      expect(rewardReconciliation.text).toContain(`ENG-${reward.body.id}`);
      expect(rewardReconciliation.text).toContain('"10000.00"');
      expect(rewardReconciliation.text).toContain('"PAID"');
      expect(rewardReconciliation.text).toContain('"RESOLVED"');
      expect(rewardReconciliation.text).toContain('"AUTHORIZED"');
      await db.query(
        "UPDATE payroll_employee_deductions SET status = 'CANCELLED' WHERE company_id = $1 AND id = $2",
        [companyId, deduction.id],
      );
    } finally {
      paymentClock.mockRestore();
    }
    expect(
      await db.getRepository(EmployeeFinanceRepayment).findBy({
        companyId,
        paymentReference: `PAYROLL-${locked.body.id}-${account.id}`,
      }),
    ).toMatchObject([
      {
        repaymentType: 'PAYROLL_REPAYMENT',
        status: 'POSTED',
        amount: '100000.00',
      },
    ]);
    const reportAfterSettlement = await call()
      .get(`${runPath}/report.xlsx`)
      .set('Authorization', operator.authorization)
      .buffer(true)
      .parse((response, callback) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => callback(null, Buffer.concat(chunks)));
        response.on('error', callback);
      })
      .expect(200);
    const settledWorkbook = new ExcelJS.Workbook();
    await settledWorkbook.xlsx.load(
      reportAfterSettlement.body as ExcelJS.Buffer,
    );
    expect(
      settledWorkbook.getWorksheet('Settlement Evidence')?.getSheetValues(),
    ).toContainEqual(
      expect.arrayContaining([
        'BANK-A',
        Number(PayrollMoney.add(payrollResult.netSalary, '-100.00')),
      ]),
    );
    const actions = await db
      .getRepository(PayrollAuditLog)
      .findBy({ companyId, entityId: String(locked.body.id) });
    expect(actions.map((entry) => entry.action)).toEqual(
      expect.arrayContaining([
        'payroll.report.exported',
        'payroll.statement.imported',
        'payroll.settlement.settlement',
        'payroll.settlement.reversal',
      ]),
    );
    await call()
      .post(`${runPath}/close`)
      .set('Authorization', operator.authorization)
      .send({ expected_version: locked.body.version })
      .expect(priorUnfunded ? 409 : 201);

    const replacement = await call()
      .post(base)
      .set('Authorization', maker.authorization)
      .send({
        employee_id: employeeId,
        effective_from: `${year}-02-01`,
      })
      .expect(201);
    const replacementId = replacement.body.id as number;
    expect(replacement.body.memberships).toHaveLength(2);
    const workspace = await call()
      .get(`${base}/employee/${employeeId}/workspace`)
      .set('Authorization', maker.authorization)
      .expect(200);
    expect(workspace.body).toMatchObject({
      active: { id },
      pending: { id: replacementId },
    });
    await call()
      .post(`${base}/${replacementId}/submit`)
      .set('Authorization', maker.authorization)
      .send({})
      .expect(201);
    for (const reviewer of [hr, finance, final])
      await call()
        .post(`${base}/${replacementId}/approve`)
        .set('Authorization', reviewer.authorization)
        .send({})
        .expect(201);
    await transitions(`${year}-01-31T20:59:00Z`);
    const enrollments = db.getRepository(EmployeePayrollEnrollment);
    expect(await enrollments.findOneByOrFail({ id })).toMatchObject({
      status: 'ACTIVE',
      effectiveTo: null,
    });
    expect(
      await enrollments.findOneByOrFail({ id: replacementId }),
    ).toMatchObject({ status: 'SCHEDULED' });
    await transitions(`${year}-01-31T21:00:00Z`);
    expect(await enrollments.findOneByOrFail({ id })).toMatchObject({
      status: 'ENDED',
      effectiveTo: `${year}-01-31`,
    });
    expect(
      await enrollments.findOneByOrFail({ id: replacementId }),
    ).toMatchObject({ status: 'ACTIVE' });

    // An approver can review their preparatory work for other employees, but
    // cannot be assigned the decision for their own enrollment.
    await db
      .getRepository(PayrollSettings)
      .update({ companyId }, { allowSelfApproval: true });
    await db
      .getRepository(Employee)
      .update(employeeId, { company_user_id: maker.companyUserId });
    const approvalLevels = db.getRepository(PayrollApprovalLevel);
    await approvalLevels.delete({ companyId, workflowId: workflow.id });
    const onlyBeneficiary = await approvalLevels.save({
      companyId,
      workflowId: workflow.id,
      levelOrder: 1,
      name: 'HR approval',
      approverType: PayrollApproverTypeEnum.USER,
      companyUserId: maker.companyUserId,
    });
    const updated = await call()
      .post(base)
      .set('Authorization', maker.authorization)
      .send({ employee_id: employeeId, effective_from: `${year}-03-01` })
      .expect(201);
    const updatedId = updated.body.id as number;
    const submitUpdated = () =>
      call()
        .post(`${base}/${updatedId}/submit`)
        .set('Authorization', maker.authorization)
        .send({});
    expect((await submitUpdated().expect(400)).body.message).toContain(
      'Assign an active approver for HR approval.',
    );

    const workflows = db.getRepository(PayrollApprovalWorkflow);
    const settings = db.getRepository(PayrollSettings);
    await workflows.update(workflow.id, { isActive: false });
    expect((await submitUpdated().expect(403)).body.message).toContain(
      'A different person must submit your payroll enrollment',
    );
    await workflows.update(workflow.id, { isActive: true });

    await db.getRepository(CompanyUserRole).save({
      company_user_id: maker.companyUserId,
      role_id: hr.roleId,
      scope_type: 'company',
    });
    await approvalLevels.update(onlyBeneficiary.id, {
      approverType: PayrollApproverTypeEnum.ROLE,
      companyUserId: null,
      roleId: hr.roleId,
    });
    const beneficiarySubmission = await submitUpdated().expect(
      ({ status, body }) => {
        expect({ status, detail: body.message }).toEqual({
          status: 201,
          detail: undefined,
        });
      },
    );
    expect(beneficiarySubmission.body).toMatchObject({
      status: 'PENDING_APPROVAL',
      canApprove: false,
    });
    await call()
      .get(`${base}/approvals/mine`)
      .set('Authorization', maker.authorization)
      .expect(200, []);
    const independentInbox = await call()
      .get(`${base}/approvals/mine`)
      .set('Authorization', hr.authorization)
      .expect(200);
    expect(independentInbox.body).toEqual([
      expect.objectContaining({ id: updatedId }),
    ]);
    const approveUpdated = (authorization: string) =>
      call()
        .post(`${base}/${updatedId}/approve`)
        .set('Authorization', authorization)
        .send({});
    expect(
      (await approveUpdated(maker.authorization).expect(403)).body.message,
    ).toContain('your own payroll enrollment');
    const withdrawUpdated = () =>
      call()
        .post(`${base}/${updatedId}/withdraw`)
        .set('Authorization', maker.authorization)
        .send({});
    await withdrawUpdated().expect(201);

    await settings.update({ companyId }, { allowSelfApproval: false });
    await db
      .getRepository(Employee)
      .update(employeeId, { company_user_id: null });
    const financeLevel = await approvalLevels.save({
      companyId,
      workflowId: workflow.id,
      levelOrder: 2,
      name: 'Finance review',
      approverType: PayrollApproverTypeEnum.USER,
      companyUserId: finance.companyUserId,
    });
    const roleAssignments = db.getRepository(CompanyUserRole);
    const secondHr = { company_user_id: hr.companyUserId, role_id: hr.roleId };
    await roleAssignments.update(secondHr, { valid_to: '2000-01-01' });
    expect((await submitUpdated().expect(201)).body).toMatchObject({
      status: 'PENDING_APPROVAL',
      currentLevelName: 'HR approval',
      canApprove: true,
    });
    const soleHrInbox = await call()
      .get(`${base}/approvals/mine`)
      .set('Authorization', maker.authorization)
      .expect(200);
    expect(soleHrInbox.body).toEqual([
      expect.objectContaining({ id: updatedId }),
    ]);

    await roleAssignments.update(secondHr, { valid_to: null });
    await approveUpdated(maker.authorization).expect(403);
    await roleAssignments.update(secondHr, { valid_to: '2000-01-01' });
    const hrApproved = await approveUpdated(maker.authorization).expect(201);
    expect(hrApproved.body).toMatchObject({
      status: 'PENDING_APPROVAL',
      currentLevelName: 'Finance review',
      canApprove: false,
    });
    await approveUpdated(maker.authorization).expect(403);
    expect(
      (await approveUpdated(finance.authorization).expect(201)).body.status,
    ).toBe('SCHEDULED');
    await withdrawUpdated().expect(201);
    await roleAssignments.update(secondHr, { valid_to: null });
    await approvalLevels.delete(financeLevel.id);
    await settings.update({ companyId }, { allowSelfApproval: true });

    await db
      .getRepository(Employee)
      .update(employeeId, { company_user_id: hr.companyUserId });
    await approvalLevels.update(onlyBeneficiary.id, {
      approverType: PayrollApproverTypeEnum.USER,
      companyUserId: maker.companyUserId,
      roleId: null,
    });
    await approvalLevels.save({
      companyId,
      workflowId: workflow.id,
      levelOrder: 2,
      name: 'Final payroll review',
      approverType: PayrollApproverTypeEnum.USER,
      companyUserId: maker.companyUserId,
    });
    expect((await submitUpdated().expect(201)).body.canApprove).toBe(true);
    expect(
      (await approveUpdated(maker.authorization).expect(201)).body.canApprove,
    ).toBe(true);
    expect(
      (await approveUpdated(maker.authorization).expect(201)).body.status,
    ).toBe('SCHEDULED');

    await withdrawUpdated().expect(201);
    await approvalLevels.delete({ workflowId: workflow.id, levelOrder: 2 });
    await db
      .getRepository(Employee)
      .update(employeeId, { company_user_id: maker.companyUserId });
    const previousEnrollmentEnvironment = process.env.APP_ENV;
    try {
      process.env.APP_ENV = 'uat';
      await submitUpdated().expect(400);
      await enrollments.update(updatedId, {
        uatOwnApprovalCompanyUserId: hr.companyUserId,
      });
      await submitUpdated().expect(400);
      await enrollments.update(updatedId, {
        uatOwnApprovalCompanyUserId: maker.companyUserId,
      });
      process.env.APP_ENV = 'test';
      await submitUpdated().expect(400);
      process.env.APP_ENV = 'uat';
      await settings.update({ companyId }, { allowSelfApproval: false });
      await submitUpdated().expect(400);
      await settings.update({ companyId }, { allowSelfApproval: true });
      expect((await submitUpdated().expect(201)).body).toMatchObject({
        status: 'PENDING_APPROVAL',
        canApprove: true,
        canReject: false,
      });
      expect(
        (
          await call()
            .get(`${base}/approvals/mine`)
            .set('Authorization', maker.authorization)
            .expect(200)
        ).body,
      ).toEqual([expect.objectContaining({ id: updatedId })]);
      for (const decision of ['reject', 'return'])
        await call()
          .post(`${base}/${updatedId}/${decision}`)
          .set('Authorization', maker.authorization)
          .send({ reason: 'Only approval was authorized' })
          .expect(403);
      expect(
        (await approveUpdated(maker.authorization).expect(201)).body.status,
      ).toBe('SCHEDULED');
    } finally {
      if (previousEnrollmentEnvironment === undefined)
        delete process.env.APP_ENV;
      else process.env.APP_ENV = previousEnrollmentEnvironment;
    }
    expect(await enrollments.findOneByOrFail({ id: updatedId })).toMatchObject({
      uatOwnApprovalCompanyUserId: null,
    });
    expect(
      await db.getRepository(PayrollAuditLog).findOneOrFail({
        where: {
          companyId,
          entityId: String(updatedId),
          action: 'payroll.enrollment.approved',
        },
        order: { id: 'DESC' },
      }),
    ).toMatchObject({
      actorCompanyUserId: maker.companyUserId,
      summary: { uat_own_enrollment_approval_exception_used: true },
    });
    await withdrawUpdated().expect(201);
    await submitUpdated().expect(400);

    await db
      .getRepository(Employee)
      .update(employeeId, { company_user_id: hr.companyUserId });
    const pendingOverride = await submitUpdated().expect(201);
    const enrollmentOverride = await call()
      .post(`${base}/${updatedId}/override`)
      .set('Authorization', operator.authorization)
      .send({
        expected_version: pendingOverride.body.version,
        reason: 'Assigned reviewer unavailable',
      })
      .expect(201);
    expect(enrollmentOverride.body.status).toBe('SCHEDULED');
    expect(enrollmentOverride.body.history).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          decision: 'OVERRIDDEN',
          note: 'Assigned reviewer unavailable',
        }),
      ]),
    );
    await withdrawUpdated().expect(201);
    await workflows.update(workflow.id, { isActive: false });
    const directEnrollment = await submitUpdated().expect(201);
    expect(directEnrollment.body.status).toBe('SCHEDULED');
    expect(directEnrollment.body.history).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ decision: 'AUTO_APPROVED' }),
      ]),
    );

    const ownSalaryApprover = await member(
      'ownpay',
      ['payroll:salary-approve'],
      encoded,
    );
    const ownEmployeeId = employees[1].id;
    await db.getRepository(Employee).update(ownEmployeeId, {
      company_user_id: ownSalaryApprover.companyUserId,
    });
    const compensation = db.getRepository(EmployeeCompensationVersion);
    const ownPending = await compensation.save({
      companyId,
      employeeId: ownEmployeeId,
      baseSalary: '2000000',
      currency: 'TZS',
      salaryStructureCode: 'STR003',
      effectiveFrom: start,
      status: EmployeeCompensationVersionStatusEnum.PENDING_APPROVAL,
      assignedApproverCompanyUserId: ownSalaryApprover.companyUserId,
      createdByCompanyUserId: ownSalaryApprover.companyUserId,
    });
    const approveOwnSalary = () =>
      call()
        .post(`/api/payroll/employees/${ownEmployeeId}/salary/approve`)
        .set('Authorization', ownSalaryApprover.authorization);
    const previousEnvironment = process.env.APP_ENV;
    try {
      process.env.APP_ENV = 'uat';
      await approveOwnSalary().expect(403);
      await compensation.update(ownPending.id, {
        uatOwnSalaryApprovalException: true,
        assignedApproverCompanyUserId: finance.companyUserId,
      });
      await approveOwnSalary().expect(403);
      await compensation.update(ownPending.id, {
        assignedApproverCompanyUserId: ownSalaryApprover.companyUserId,
      });
      await call()
        .post(`/api/payroll/employees/${ownEmployeeId}/salary/reject`)
        .set('Authorization', ownSalaryApprover.authorization)
        .send({ reason: 'Test that the exception is approval only' })
        .expect(403);
      process.env.APP_ENV = 'test';
      await approveOwnSalary().expect(403);
      process.env.APP_ENV = 'uat';
      await settings.update({ companyId }, { allowSelfApproval: false });
      await approveOwnSalary().expect(403);
      await settings.update({ companyId }, { allowSelfApproval: true });
      await approveOwnSalary().expect(201);
    } finally {
      if (previousEnvironment === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = previousEnvironment;
    }
    expect(
      await compensation.findOneByOrFail({ id: ownPending.id }),
    ).toMatchObject({
      status: EmployeeCompensationVersionStatusEnum.SCHEDULED,
      approvedByCompanyUserId: ownSalaryApprover.companyUserId,
      uatOwnSalaryApprovalException: false,
    });
    expect(
      await db.getRepository(PayrollAuditLog).findOneByOrFail({
        companyId,
        entityId: String(ownPending.id),
        action: 'payroll.employee_salary.approved',
      }),
    ).toMatchObject({
      actorCompanyUserId: ownSalaryApprover.companyUserId,
      summary: { uat_own_salary_approval_exception_used: true },
    });

    const startingSalary = (payeeId: number, approverId?: number) =>
      call()
        .post(`/api/payroll/employees/${payeeId}/salary`)
        .set('Authorization', operator.authorization)
        .send({
          salary_structure_code: 'STR003',
          base_salary: '2000000',
          effective_from: start,
          ...(approverId && { assigned_approver_company_user_id: approverId }),
        });
    const directSalary = await startingSalary(employees[2].id).expect(201);
    expect(directSalary.body.compensation).toMatchObject({
      status: 'SCHEDULED',
      assignedApproverCompanyUserId: null,
      approvedByCompanyUserId: operator.companyUserId,
    });
    const assignedSalary = await startingSalary(
      employees[3].id,
      ownSalaryApprover.companyUserId,
    ).expect(201);
    expect(assignedSalary.body.status).toBe('PENDING_APPROVAL');
    const salaryVersion = assignedSalary.body.compensation;
    const salaryOverride = await call()
      .post(
        `/api/payroll/employees/${employees[3].id}/salary/${salaryVersion.id}/override`,
      )
      .set('Authorization', operator.authorization)
      .send({
        expected_version: salaryVersion.version,
        reason: 'Starting salary approver is unavailable',
      })
      .expect(201);
    expect(salaryOverride.body.status).toBe('SCHEDULED');
    expect(
      await db.getRepository(PayrollAuditLog).findOneByOrFail({
        companyId,
        entityId: String(salaryVersion.id),
        action: 'payroll.employee_salary.approval_overridden',
      }),
    ).toMatchObject({
      actorCompanyUserId: operator.companyUserId,
      summary: {
        reason: 'Starting salary approver is unavailable',
        assigned_approver_company_user_id: ownSalaryApprover.companyUserId,
      },
    });
    const deductionPeriod = periods.at(-1)!;
    const categoryPath = '/api/payroll/deduction-categories';
    const casesPath = '/api/payroll/employee-deductions';
    const policy = await call()
      .post(categoryPath)
      .set('Authorization', maker.authorization)
      .send({
        code: 'APPROVED_RECOVERY',
        name: 'Approved recovery',
        description: 'Independent calculation fixture',
        component_code: 'AUTHORIZED_DUE',
        authority_reference: 'Test-only written authority',
        effective_from: deductionPeriod.startDate,
        effective_to: deductionPeriod.endDate,
        calculation: 'FIXED',
        period_maximum: '150.00',
        aggregate_percent: '10.00',
        protected_net: '800.00',
        priority: 1,
        requires_document: false,
        requires_consent: false,
        requires_acknowledgment: true,
        carry_forward: false,
      })
      .expect(201);
    const approvePolicy = (authorization: string) =>
      call()
        .post(`${categoryPath}/${policy.body.id}/approve`)
        .set('Authorization', authorization)
        .send({
          expected_version: policy.body.version,
          reason: 'Verified fixture authority',
        });
    await approvePolicy(maker.authorization).expect(403);
    await approvePolicy(finance.authorization).expect(201);
    const participant = await member(
      'ded-ess',
      ['payroll:payslips-self', 'data_scope:self'],
      encoded,
    );
    await db
      .getRepository(Employee)
      .update(employees[2].id, { company_user_id: participant.companyUserId });
    const caseResponse = await call()
      .post(casesPath)
      .set('Authorization', maker.authorization)
      .send({
        employee_id: employees[2].id,
        category_id: policy.body.id,
        initial_period_id: deductionPeriod.id,
        reference: 'DEBT-FIXTURE-01',
        reason: 'Verified fixture balance',
        currency: 'TZS',
        amount: '250.00',
        installment_amount: '150.00',
      })
      .expect(201);
    const deduction = caseResponse.body;
    const decide = (authorization: string, action: string, version: number) =>
      call()
        .post(`${casesPath}/${deduction.id}/actions/${action}`)
        .set('Authorization', authorization)
        .send({ expected_version: version, reason: 'Verified fixture case' });
    const submittedDeduction = await decide(
      maker.authorization,
      'submit',
      deduction.version,
    ).expect(201);
    const pay = {
      currency: 'TZS',
      gross: '1000.00',
      net: '880.00',
      componentCodes: ['BASIC'],
      payableThrough: deductionPeriod.endDate,
    };
    const deductions = app.get(EmployeeDeductionsService);
    const preview = async () =>
      (
        await deductions.applications(
          db.manager,
          deductionPeriod,
          employees[2].id,
          pay,
        )
      ).applications;
    expect(await preview()).toEqual([]);
    await decide(
      finance.authorization,
      'approve',
      submittedDeduction.body.version,
    ).expect(409);
    const respond = (
      decision: string,
      expected_version: number,
      reason?: string,
    ) =>
      call()
        .post(`/api/payroll/my-deductions/${deduction.id}/response`)
        .set('Authorization', participant.authorization)
        .send({ decision, expected_version, reason });
    await respond('ACKNOWLEDGE', submittedDeduction.body.version).expect(201);
    const deductionNotices = await call()
      .get('/api/payroll/my-deductions')
      .set('Authorization', participant.authorization)
      .expect(200);
    expect(deductionNotices.body).toEqual([
      expect.objectContaining({
        id: deduction.id,
        acknowledged_at: expect.any(String),
      }),
    ]);
    await respond(
      'DISPUTE',
      deductionNotices.body[0].version,
      'The receipt applies to a different expense.',
    ).expect(201);
    expect(await preview()).toEqual([]);
    const resumed = await decide(
      finance.authorization,
      'resume',
      deductionNotices.body[0].version + 1,
    ).expect(201);
    expect(resumed.body.status).toBe('SUBMITTED');
    await decide(finance.authorization, 'approve', resumed.body.version).expect(
      201,
    );
    expect(await preview()).toEqual([
      expect.objectContaining({ deductionId: deduction.id, amount: '80.00' }),
    ]);
    const crossTenant = await call()
      .get(casesPath)
      .set('Authorization', outsider.authorization)
      .expect(200);
    expect(crossTenant.body).toEqual([]);

    const reportYear = Number(payrollBusinessDate().slice(0, 4));
    await db.getRepository(Employee).update(employees[2].id, {
      date_of_birth: `${reportYear - 55}-07-01`,
      employment_status: EmploymentStatusEnum.ACTIVE,
    });
    const retirement = '/api/offboarding/retirement';
    const retirementPolicy = await call()
      .post(`${retirement}/policies`)
      .set('Authorization', maker.authorization)
      .send({
        effective_from: `${reportYear}-01-01`,
        effective_to: `${reportYear}-12-31`,
        normal_age_years: 55,
        notice_days: 365,
        authority_reference: 'Test-only company retirement policy',
      })
      .expect(201);
    const approveRetirement = (authorization: string) =>
      call()
        .post(`${retirement}/policies/${retirementPolicy.body.id}/approve`)
        .set('Authorization', authorization);
    await approveRetirement(maker.authorization).expect(403);
    await approveRetirement(finance.authorization).expect(201);
    const upcoming = await call()
      .get(`${retirement}/upcoming`)
      .set('Authorization', maker.authorization)
      .expect(200);
    expect(upcoming.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          employee_id: employees[2].id,
          expected_date: `${reportYear}-07-01`,
        }),
      ]),
    );
    const planningDate = jest
      .spyOn(payrollDates, 'payrollBusinessDate')
      .mockReturnValue(`${reportYear}-05-01`);
    try {
      const reminders = app.get(RetirementPlanningService);
      await reminders.sendRetirementReminders();
      await reminders.sendRetirementReminders();
      const [notice] = await db.query<{ count: number }[]>(
        `SELECT count(*)::int AS count FROM notifications WHERE company_id = $1 AND receiver_company_user_id = $2
          AND entity_type = 'RETIREMENT_PLANNING' AND entity_id = $3`,
        [companyId, participant.companyUserId, String(employees[2].id)],
      );
      expect(notice.count).toBe(1);
    } finally {
      planningDate.mockRestore();
    }

    const treasury = await member(
      'treasury',
      [
        'payroll:exit-settlement-read',
        'payroll:exit-settlement-pay',
        'payroll:payments-confirm',
      ],
      encoded,
    );
    await db
      .getRepository(Employee)
      .update(employeeId, { hire_date: `${year - 5}-02-01` });
    const exitDate = `${year}-02-15`;
    await db.getRepository(PayrollPeriod).update(periods[1].id, {
      paymentDate: exitDate,
      cutoffDate: exitDate,
      status: PayrollPeriodStatusEnum.OPEN,
    });
    const exit = await db.getRepository(OffboardingRequest).save({
      company_id: companyId,
      employee_id: employeeId,
      offboarding_code: `EXIT-${suffix}`.slice(0, 50),
      offboarding_type: OffboardingTypeEnum.LAYOFF,
      title: 'Operational restructuring',
      reason:
        'The company consolidated two distribution teams after consultation.',
      last_working_date: exitDate,
      notice_date: `${year}-01-15`,
      notice_period_days: 28,
      notice_period_shortfall_days: 0,
      status: OffboardingRequestStatusEnum.READY_FOR_FINALIZATION,
      access_terminated_at: new Date(`${exitDate}T16:00:00+03:00`),
    });
    await db.getRepository(EmployeeFinanceInstallment).save({
      companyId,
      employeeId,
      accountId: account.id,
      installmentNumber: 2,
      dueDate: `${year}-02-25`,
      principalDue: '1100000.00',
      totalDue: '1100000.00',
    });
    await app
      .get(EmployeeFinanceExitRecoveryService)
      .createForOffboarding(companyId, exit.id);
    const leaveType = await db
      .getRepository(LeaveType)
      .save({ company_id: companyId, name: 'Annual leave', code: 'ANNUAL' });
    const balance = await db.getRepository(LeaveBalance).save({
      company_id: companyId,
      employee_id: employeeId,
      leave_type_id: leaveType.id,
      fiscal_year: String(year),
      accrued_days: '12.00',
      allocated_days: '12.00',
      entitlement_days: '28.00',
      used_days: '3.00',
      opening_balance_days: '6.00',
      adjusted_days: '-1.00',
      leave_year_start_date: start,
      leave_year_end_date: end,
    });
    const rosterDates = buildDateOnlyRange(start, exitDate);
    const workingDates = rosterDates.filter(
      (date) => ![0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay()),
    );
    await db.getRepository(AttendanceDailySummary).save(
      rosterDates
        .filter((date) => date !== overtime.workDate)
        .map((date) => {
          const workday = workingDates.includes(date);
          return {
            companyId,
            employeeId,
            attendanceDate: date,
            scheduleSource: 'PUBLISHED',
            attendanceStatus: workday
              ? AttendanceStatus.PRESENT
              : AttendanceStatus.OFF_DAY,
            primaryStatus: workday
              ? AttendanceStatus.PRESENT
              : AttendanceStatus.OFF_DAY,
            workMinutes: workday ? 480 : 0,
          };
        }),
    );
    const completedLeave = workingDates.slice(0, 3);
    const extendedLeave = [exitDate, addDaysToDateOnly(exitDate, 1)];
    await db.getRepository(LeaveRequest).save(
      [completedLeave, extendedLeave].map((included, index) => ({
        company_id: companyId,
        employee_id: employeeId,
        leave_type_id: leaveType.id,
        leave_no: `HISTORY-${index}-${suffix}`,
        created_by_company_user_id: maker.companyUserId,
        status: LeaveStatusEnum.APPROVED,
        start_date: included[0],
        end_date: included.at(-1),
        total_days: String(included.length),
        reason: 'Approved annual leave',
        calculation_snapshot: {
          included_dates: included,
          duration_type: 'FULL_DAY',
        },
      })),
    );
    const historicalLedger = {
      company_id: companyId,
      employee_id: employeeId,
      leave_type_id: leaveType.id,
      leave_balance_id: balance.id,
      leave_year: String(year),
    };
    await db.getRepository(LeaveBalanceTransaction).save({
      ...historicalLedger,
      effective_date: start,
      transaction_type: LeaveBalanceTransactionTypeEnum.CARRY_FORWARD,
      amount_days: '6.00',
      idempotency_key: `${suffix}-carry`,
    });
    const priorEncashment = await db
      .getRepository(LeaveBalanceTransaction)
      .save({
        ...historicalLedger,
        effective_date: `${year}-02-16`,
        transaction_type: LeaveBalanceTransactionTypeEnum.ENCASHMENT,
        amount_days: '-1.00',
        idempotency_key: `${suffix}-encash`,
      });
    await db.getRepository(LeaveEncashmentRequest).save({
      ...historicalLedger,
      fiscal_year: String(year),
      requested_days: '1.00',
      approved_days: '1.00',
      minimum_balance_after_encashment: '0.00',
      reason: 'Payroll encashment from the current cycle',
      ledger_transaction_id: priorEncashment.id,
      status: 'approved',
      payment_status: 'PAID',
      paid_at: new Date(`${year}-02-18T11:00:00Z`),
    });
    await db.getRepository(OffboardingSettlementItem).save({
      company_id: companyId,
      offboarding_request_id: exit.id,
      item_type: OffboardingSettlementItemTypeEnum.LEAVE_ENCASHMENT,
      source_type: OffboardingSettlementSourceEnum.LEAVE,
      source_reference: `leave-balance:${balance.id}`,
      title: 'Four eligible leave days',
      amount: '200000.00',
      currency: 'TZS',
      calculation_snapshot: {
        leave_balance_id: balance.id,
        leave_type_id: leaveType.id,
        leave_cycle: String(year),
        encashment_days: 4,
      },
    });
    for (const [code, name] of [
      ['EXIT_SEVERANCE', 'Severance'],
      ['EXIT_LEAVE', 'Leave encashment'],
      ['EXIT_BONUS', 'Earned incentive'],
      ['EXIT_GRATUITY', 'Employer gratuity'],
    ]) {
      const component = await componentRepository.save({
        companyId,
        code,
        name,
        category: SalaryComponentCategoryEnum.EARNING,
        calculationMethod: SalaryComponentCalculationEnum.VARIABLE,
        frequency: SalaryComponentFrequencyEnum.ONE_OFF,
        includeInGross: true,
        includeInPaye: true,
      });
      await mappings.save({
        companyId,
        componentId: component.id,
        debitAccountId: template.debitAccountId,
        creditAccountId: template.creditAccountId,
      });
    }
    const collectedComponent = await componentRepository.save({
      companyId,
      code: 'EXIT_OFFICE',
      name: 'Payroll debt collection',
      category: SalaryComponentCategoryEnum.DEDUCTION,
      calculationMethod: SalaryComponentCalculationEnum.VARIABLE,
      frequency: SalaryComponentFrequencyEnum.ONE_OFF,
      includeInGross: false,
      includeInPaye: false,
    });
    await mappings.save({
      companyId,
      componentId: collectedComponent.id,
      debitAccountId: template.debitAccountId,
      creditAccountId: template.creditAccountId,
    });
    const collectionPolicy = (
      await call()
        .post(categoryPath)
        .set('Authorization', maker.authorization)
        .send({
          code: 'OFFICE_DEBT',
          name: 'Authorized office debt',
          description: 'Recovery backed by a written order',
          component_code: 'EXIT_OFFICE',
          authority_reference: 'Synthetic written recovery order CL-102',
          effective_from: start,
          calculation: 'FIXED',
          period_maximum: '25000.00',
          aggregate_percent: '10.0000',
          protected_net: '200000.00',
          priority: 1,
          requires_document: false,
          requires_consent: false,
          carry_forward: false,
        })
        .expect(201)
    ).body;
    await call()
      .post(`${categoryPath}/${collectionPolicy.id}/approve`)
      .set('Authorization', finance.authorization)
      .send({
        expected_version: collectionPolicy.version,
        reason: 'Verified source order',
      })
      .expect(201);
    const collectedCase = (
      await call()
        .post(casesPath)
        .set('Authorization', maker.authorization)
        .send({
          employee_id: employeeId,
          category_id: collectionPolicy.id,
          initial_period_id: periods[1].id,
          reference: 'CL-102',
          reason: 'Office expense paid on behalf of the employee',
          currency: 'TZS',
          amount: '25000.00',
        })
        .expect(201)
    ).body;
    const submittedCollection = (
      await call()
        .post(`${casesPath}/${collectedCase.id}/actions/submit`)
        .set('Authorization', maker.authorization)
        .send({
          expected_version: collectedCase.version,
          reason: 'Attach recovery order',
        })
        .expect(201)
    ).body;
    await call()
      .post(`${casesPath}/${collectedCase.id}/actions/approve`)
      .set('Authorization', finance.authorization)
      .send({
        expected_version: submittedCollection.version,
        reason: 'Verify exposure and collection budget',
      })
      .expect(201);
    const exitPolicies = '/api/payroll/final-settlement-policies';
    const policyResponse = await call()
      .post(exitPolicies)
      .set('Authorization', maker.authorization)
      .send({
        effective_from: start,
        effective_to: end,
        authority_reference:
          'Mainland ELRA sections 27, 29, 32, 42, 43 and 45; synthetic company review',
        ordinary_days_per_week: 5,
        severance_days_per_year: 7,
        severance_max_years: 10,
        protected_net: '300000.00',
        recovery_max_percent: '15.0000',
        allow_independent: true,
        components: {
          SEVERANCE: 'EXIT_SEVERANCE',
          LEAVE: 'EXIT_LEAVE',
          BONUS: 'EXIT_BONUS',
          LOAN: 'AUTHORIZED_DUE',
          GRATUITY: 'EXIT_GRATUITY',
        },
      })
      .expect(201);
    const policyApproval = (authorization: string) =>
      call()
        .post(`${exitPolicies}/${policyResponse.body.id}/approve`)
        .set('Authorization', authorization);
    await policyApproval(maker.authorization).expect(403);
    await policyApproval(finance.authorization).expect(201);
    const zanzibarPolicy = await call()
      .post(exitPolicies)
      .set('Authorization', maker.authorization)
      .send({
        effective_from: start,
        effective_to: end,
        jurisdiction_code: 'TZ_ZANZIBAR',
        authority_reference: 'Synthetic Zanzibar company review',
        ordinary_days_per_week: 5,
        severance_days_per_year: 7,
        severance_max_years: 10,
        protected_net: '300000.00',
        recovery_max_percent: '15.0000',
        allow_independent: true,
        calculate_zanzibar_redundancy_severance: true,
        components: { SEVERANCE: 'EXIT_SEVERANCE', LEAVE: 'EXIT_LEAVE' },
      })
      .expect(201);
    await call()
      .post(`${exitPolicies}/${zanzibarPolicy.body.id}/approve`)
      .set('Authorization', finance.authorization)
      .expect(201);
    const exitPath = `/api/offboarding/requests/${exit.id}/final-settlement`;
    const prepareExit = (route: string) =>
      call()
        .post(exitPath)
        .set('Authorization', maker.authorization)
        .send({
          period_id: periods[1].id,
          route,
          reason: 'REDUNDANCY',
          due_date: exitDate,
          employment_evidence: 'Fixture consultation and written notice record',
          recovery_authority: 'Fixture signed loan recovery authority',
          earnings: [
            {
              kind: 'BONUS',
              title: 'Earned incentive',
              amount: '125000.00',
              reference: 'FIXTURE-BONUS-FEB',
            },
          ],
        });
    try {
      await db.query(
        'UPDATE payroll_settings SET jurisdiction_code = $2 WHERE company_id = $1',
        [companyId, 'UNSUPPORTED'],
      );
      const invalidJurisdiction = await prepareExit('REGULAR').expect(409);
      expect(invalidJurisdiction.body.message).toContain(
        'Set a supported payroll jurisdiction',
      );
      await db.query(
        'UPDATE payroll_settings SET jurisdiction_code = $2 WHERE company_id = $1',
        [companyId, 'TZ_ZANZIBAR'],
      );
      const mismatchedJurisdiction = await prepareExit('REGULAR').expect(409);
      expect(mismatchedJurisdiction.body.message).toContain(
        'statutory leave jurisdiction with Payroll General Settings',
      );
    } finally {
      await db.query(
        'UPDATE payroll_settings SET jurisdiction_code = $2 WHERE company_id = $1',
        [companyId, 'TZ_MAINLAND'],
      );
    }
    const actionExit = (
      row: { id: number; version: number },
      action: string,
      authorization: string,
    ) =>
      call()
        .post(`${exitPath}/${row.id}/actions/${action}`)
        .set('Authorization', authorization)
        .send({
          expected_version: row.version,
          reason: 'Independent fixture verification',
        });
    const missingDate = workingDates[4];
    const attendanceRows = db.getRepository(AttendanceDailySummary);
    const removed = await attendanceRows.findOneByOrFail({
      companyId,
      employeeId,
      attendanceDate: missingDate,
    });
    await attendanceRows.delete(removed.id);
    const shortHistory = await prepareExit('REGULAR').expect(409);
    expect(shortHistory.body.message).toContain(
      'dates lack attendance or schedule evidence',
    );
    await attendanceRows.save({ ...removed, id: undefined });
    const draftExit = (await prepareExit('REGULAR').expect(201)).body;
    expect(draftExit.calculation.proration.payableTo).toBe(exitDate);
    expect(draftExit.inputs.decision.severance).toMatchObject({
      eligibleYears: 5,
      days: 35,
    });
    expect(draftExit.inputs.decision.historical_leave).toMatchObject({
      method: 'RECONSTRUCTED',
      work_days: workingDates.length,
      cycle_start: start,
      taken_days: 4,
      carry_days: 6,
      encashed_days: 1,
      missing_dates: [],
    });
    expect(draftExit.inputs.lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'LEAVE', amount: '200000.00' }),
        expect.objectContaining({ kind: 'LOAN' }),
      ]),
    );
    const submittedExit = (
      await actionExit(draftExit, 'submit', maker.authorization).expect(201)
    ).body;
    const regularExit = (
      await actionExit(submittedExit, 'approve', finance.authorization).expect(
        201,
      )
    ).body;
    expect(
      Number(
        (
          await db
            .getRepository(LeaveBalance)
            .findOneByOrFail({ id: balance.id })
        ).adjusted_days,
      ),
    ).toBe(-5);
    if (!priorUnfunded) {
      const regularPath = `/api/payroll/runs/periods/${periods[1].id}`;
      const regularPreview = await call()
        .post(`${regularPath}/calculate`)
        .set('Authorization', operator.authorization)
        .send({ expected_version: 0 })
        .expect(({ status, body }) => {
          expect({ status, detail: body.message }).toEqual({
            status: 201,
            detail: undefined,
          });
        });
      expect(regularPreview.body.results).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            employeeId,
            finalSettlementId: regularExit.id,
            netSalary: regularExit.net_amount,
          }),
        ]),
      );
      if (process.env.HRMS_VERIFY_REGULAR_EXIT === 'true') {
        const regularClock = jest
          .spyOn(payrollDates, 'payrollBusinessDate')
          .mockReturnValue(exitDate);
        try {
          const lockedExit = (
            await call()
              .post(`${regularPath}/lock`)
              .set('Authorization', operator.authorization)
              .send({ expected_version: regularPreview.body.version })
              .expect(({ status, body }) => {
                expect({ status, detail: body.message }).toEqual({
                  status: 201,
                  detail: undefined,
                });
              })
          ).body;
          expect(lockedExit.results).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                employeeId,
                finalSettlementId: regularExit.id,
                publishedPayslipId: expect.any(Number),
              }),
            ]),
          );
          const regularPayment = (authorization: string) =>
            call()
              .post(`${regularPath}/settlements`)
              .set('Authorization', authorization)
              .send({
                target: `salary:${employeeId}`,
                currency: 'TZS',
                kind: 'SETTLEMENT',
                amount: regularExit.net_amount,
                date: exitDate,
                reference: `REGULAR-EXIT-${suffix}`,
                evidence: 'Verified February bank statement',
              });
          await regularPayment(finance.authorization).expect(403);
          await regularPayment(treasury.authorization).expect(201);
          const paidRegular = (
            await call()
              .get(exitPath)
              .set('Authorization', maker.authorization)
              .expect(200)
          ).body;
          expect(paidRegular.versions[0]).toMatchObject({
            status: 'PAID',
            run_id: lockedExit.id,
          });
          expect(paidRegular.payments).toEqual([
            expect.objectContaining({
              kind: 'PAYMENT',
              amount: regularExit.net_amount,
            }),
          ]);
        } finally {
          regularClock.mockRestore();
        }
        return;
      }
    }
    await actionExit(regularExit, 'void', finance.authorization).expect(201);
    expect(
      Number(
        (
          await db
            .getRepository(LeaveBalance)
            .findOneByOrFail({ id: balance.id })
        ).adjusted_days,
      ),
    ).toBe(-1);
    const offCycle = (await prepareExit('OFF_CYCLE').expect(201)).body;
    const submittedOffCycle = (
      await actionExit(offCycle, 'submit', maker.authorization).expect(201)
    ).body;
    await actionExit(submittedOffCycle, 'approve', maker.authorization).expect(
      403,
    );
    const approved = (
      await actionExit(
        submittedOffCycle,
        'approve',
        finance.authorization,
      ).expect(201)
    ).body;
    const paidOn = jest
      .spyOn(payrollDates, 'payrollBusinessDate')
      .mockReturnValue(`${year}-02-24`);
    try {
      const payment = (
        reference: string,
        amount: string,
        kind = 'PAYMENT',
        reversesId?: number,
      ) =>
        call()
          .post(`${exitPath}/${approved.id}/payments`)
          .set('Authorization', treasury.authorization)
          .send({
            kind,
            amount,
            paid_on: `${year}-02-20`,
            reference,
            evidence: 'Synthetic bank statement line',
            ...(reversesId ? { reverses_id: reversesId } : {}),
          });
      const partial = await payment(`SPLIT-A-${suffix}`, '100000.00').expect(
        201,
      );
      expect(partial.body.settlement.status).toBe('IN_PAYMENT');
      const exitContributionReport = async () => {
        const response = await call()
          .post(`${reports}/run`)
          .set('Authorization', finance.authorization)
          .send({ report_code: 'CONTRIBUTIONS', tax_year: year, month: 2 })
          .expect(201);
        return response.body;
      };
      expect((await exitContributionReport()).snapshot.lines).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ final_settlement_id: approved.id }),
        ]),
      );
      await payment(`SPLIT-A-${suffix}`, '100000.00').expect(201);
      const rest = PayrollMoney.fromCents(
        PayrollMoney.toCents(approved.net_amount) - 10000000n,
      );
      const paid = await payment(`SPLIT-B-${suffix}`, rest).expect(201);
      expect(paid.body.settlement.status).toBe('PAID');
      const independentContributions = await exitContributionReport();
      expect(independentContributions.snapshot.lines).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            final_settlement_id: approved.id,
            run_id: null,
            scheme_code: 'WCF',
            settlement_ids: paid.body.payments.map(
              ({ id }: { id: number }) => id,
            ),
          }),
        ]),
      );
      const reversal = await payment(
        `REVERSAL-${suffix}`,
        rest,
        'REVERSAL',
        paid.body.payments[1].id,
      ).expect(201);
      expect(reversal.body.settlement.status).toBe('IN_PAYMENT');
      expect((await exitContributionReport()).snapshot.lines).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ final_settlement_id: approved.id }),
        ]),
      );
      await call()
        .get(`${reports}/${independentContributions.id}/export`)
        .set('Authorization', finance.authorization)
        .query({
          kind: 'CONTRIBUTION',
          month: `${year}-02`,
          scheme_code: 'WCF',
        })
        .expect(409);
      const retry = await payment(`REISSUE-${suffix}`, rest).expect(201);
      expect(retry.body.settlement.status).toBe('PAID');
      const refundPath = `${casesPath}/${collectedCase.id}/refunds`;
      const submitRefund = (amount: string) =>
        call().post(refundPath).set('Authorization', maker.authorization).send({
          settlement_id: approved.id,
          amount,
          reason: 'A provider credit note reduced the authorized office debt.',
        });
      await submitRefund('25000.01').expect(409);
      const pendingRefund = (await submitRefund('10000.00').expect(201)).body;
      const approveRefund = (authorization: string) =>
        call()
          .post(`${refundPath}/${pendingRefund.id}/approve`)
          .set('Authorization', authorization)
          .send({
            expected_version: pendingRefund.version,
            reason: 'Verified credit note',
          });
      await approveRefund(maker.authorization).expect(403);
      const approvedRefund = (
        await approveRefund(finance.authorization).expect(201)
      ).body;
      const confirmRefund = () =>
        call()
          .post(`${refundPath}/${pendingRefund.id}/payment`)
          .set('Authorization', treasury.authorization)
          .send({
            expected_version: approvedRefund.version,
            paid_on: `${year}-02-23`,
            reference: `DED-REFUND-${suffix}`,
            evidence: 'Verified employee refund on the company bank statement',
          });
      expect((await confirmRefund().expect(201)).body.status).toBe('PAID');
      expect((await confirmRefund().expect(201)).body.status).toBe('PAID');
      expect(
        await db.query(
          `SELECT j.amount::text, c.code AS cash FROM payroll_deduction_cash_entries e
        JOIN payroll_deduction_cash_journal j ON (j.company_id,j.cash_entry_id)=(e.company_id,e.id)
        JOIN payroll_gl_accounts c ON c.id=j.credit_account_id WHERE e.company_id=$1 AND e.refund_id=$2`,
          [companyId, pendingRefund.id],
        ),
      ).toEqual([{ amount: '10000.00', cash: 'BANK' }]);
      await payment(
        `POST-REFUND-RETURN-${suffix}`,
        rest,
        'REVERSAL',
        retry.body.payments.at(-1).id,
      ).expect(409);
      const correctionPath = '/api/payroll/statutory-corrections';
      const eligibleSettlements = await call()
        .get(`${correctionPath}/paye/settlements`)
        .set('Authorization', maker.authorization)
        .query({ employee_id: employeeId })
        .expect(200);
      const sourceSettlement = eligibleSettlements.body.find(
        ({ id }: { id: number }) => id === approved.id,
      );
      expect(sourceSettlement).toBeDefined();
      const originalPaye = approved.calculation.report.statutory.find(
        ({ scheme_type }: { scheme_type: string }) =>
          scheme_type === 'INCOME_TAX',
      );
      const correctedPaye = PayrollMoney.add(
        originalPaye.employee_amount,
        '1.00',
      );
      const draft = (
        await call()
          .post(correctionPath)
          .set('Authorization', maker.authorization)
          .send({
            employee_id: employeeId,
            original_period_id: sourceSettlement.period_id,
            settlement_id: approved.id,
            scheme_code: sourceSettlement.scheme_code,
            corrected_employee: correctedPaye,
            corrected_employer: originalPaye.employer_amount,
            use_actual_payment_rules: true,
            reference: `EXIT-PAYE-${suffix}`,
            authority_reference: 'SYNTHETIC-TR-1',
            reason: 'Verified payment-date assessment in fixture',
          })
          .expect(201)
      ).body;
      expect(draft).toMatchObject({
        source_run_id: null,
        source_settlement_id: approved.id,
        status: 'DRAFT',
        payment_rule_evidence: [
          expect.objectContaining({ date: `${year}-02-20` }),
        ],
      });
      expect(
        (
          await call()
            .get(exitPath)
            .set('Authorization', finance.authorization)
            .expect(200)
        ).body,
      ).toMatchObject({ statutory_readiness: 'STATUTORY_CORRECTION_OPEN' });
      const actOnCorrection = (
        action: string,
        expected_version: number,
        extra = {},
      ) =>
        call()
          .post(`${correctionPath}/${draft.id}/decision`)
          .set('Authorization', finance.authorization)
          .send({
            action,
            expected_version,
            reason: 'Verified statutory correction',
            ...extra,
          });
      await actOnCorrection('APPROVE', 1).expect(201);
      const statutoryEvidence = {
        date: `${year}-02-24`,
        evidence_reference: 'SYNTHETIC-TRA-RECEIPT',
      };
      await actOnCorrection('FILE', 2, statutoryEvidence).expect(201);
      await actOnCorrection('RECONCILE', 3, {
        ...statutoryEvidence,
        employee_difference: '1.00',
        employer_difference: '0.00',
      }).expect(201);
      const exitPayeReport = await call()
        .post(`${reports}/run`)
        .set('Authorization', finance.authorization)
        .send({ report_code: 'PAYE', tax_year: year, month: 2 })
        .expect(201);
      expect(exitPayeReport.body.snapshot.lines).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            final_settlement_id: approved.id,
            employee_amount: correctedPaye,
            correction_id: draft.id,
            payment_rule_evidence: draft.payment_rule_evidence,
          }),
        ]),
      );
      expect(
        (
          await call()
            .get(exitPath)
            .set('Authorization', finance.authorization)
            .expect(200)
        ).body,
      ).toMatchObject({ statutory_readiness: 'READY_FOR_STATUTORY_REPORTING' });
      const signedService = await db.getRepository(Document).save({
        company_id: companyId,
        entity_id: exit.id,
        entity_type: DocumentEntityTypeEnum.OFFBOARDING_REQUEST,
        document_type: 'SIGNED_SERVICE_CERTIFICATE',
        title: 'Synthetic signed certificate of service',
        file_name: 'synthetic-service.pdf',
        original_file_name: 'synthetic-service.pdf',
        mime_type: 'application/pdf',
        file_path: 'test/synthetic-service.pdf',
        uploaded_by_company_user_id: maker.companyUserId,
      });
      const delivery = {
        document_id: signedService.id,
        signed_on: exitDate,
        delivered_on: `${year}-02-23`,
        delivery_reference: 'Synthetic employee acknowledgment',
      };
      await call()
        .post(`${exitPath}/service-certificate-delivery`)
        .set('Authorization', finance.authorization)
        .send(delivery)
        .expect(201);
      await call()
        .post(`${exitPath}/service-certificate-delivery`)
        .set('Authorization', finance.authorization)
        .send(delivery)
        .expect(409);
      expect(
        (
          await call()
            .get(exitPath)
            .set('Authorization', finance.authorization)
            .expect(200)
        ).body.service_certificate_delivery,
      ).toMatchObject(delivery);
      const certificatePath = `/api/payroll/paye-certificates/employees/${employeeId}`;
      const employeeRepo = db.getRepository(Employee);
      const beforeExit = await employeeRepo.findOneByOrFail({ id: employeeId });
      await employeeRepo.update(employeeId, { exit_date: exitDate });
      try {
        const preview = await call()
          .post(`${certificatePath}/preview`)
          .set('Authorization', maker.authorization)
          .send({ year })
          .expect(201);
        expect(preview.body).toMatchObject({
          through: `${year}-02-24`,
          currency: 'TZS',
        });
        const document = await PDFDocument.create();
        document.addPage();
        const certificate = await call()
          .post(certificatePath)
          .set('Authorization', maker.authorization)
          .send({
            year,
            reference: `CERT-${suffix}`,
            authority_reference: 'Synthetic certificate form',
            evidence_hash: preview.body.evidence_hash,
            pdf_base64: await document.saveAsBase64(),
          })
          .expect(201);
        const path = `${certificatePath}/${certificate.body.id}`;
        await call()
          .post(`${path}/decision`)
          .set('Authorization', finance.authorization)
          .send({ action: 'ISSUE' })
          .expect(201);
        const delivery = () =>
          call()
            .post(`${path}/delivery`)
            .set('Authorization', finance.authorization)
            .send({
              served_on: `${year}-02-24`,
              reference: 'Synthetic delivery evidence',
            });
        expect((await delivery().expect(201)).body.served_at).toBe(
          `${year}-02-24`,
        );
        await delivery().expect(409);
        await call()
          .get(`${path}/download`)
          .set('Authorization', finance.authorization)
          .expect('Content-Type', /application\/pdf/)
          .expect(200);
      } finally {
        await employeeRepo.update(employeeId, {
          exit_date: beforeExit.exit_date,
        });
      }
      expect(
        await db.getRepository(LeaveBalanceTransaction).countBy({
          company_id: companyId,
          employee_id: employeeId,
          leave_type_id: leaveType.id,
        }),
      ).toBe(5);
    } finally {
      paidOn.mockRestore();
    }
    await call()
      .get(exitPath)
      .set('Authorization', outsider.authorization)
      .expect(404);
    const register = await call()
      .get('/api/payroll/final-settlements?status=PAID&family=termination')
      .set('Authorization', maker.authorization)
      .expect(200);
    expect(register.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          case_id: exit.id,
          status: 'PAID',
          timing_status: 'PAID_LATE',
        }),
      ]),
    );
    const options = await call()
      .get('/api/payroll/final-settlements/filter-options')
      .set('Authorization', maker.authorization)
      .expect(200);
    expect(options.body.periods).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: periods[1].id })]),
    );
    await db
      .getRepository(Employee)
      .update(employeeId, { company_user_id: payslipViewer.companyUserId });
    const statementPath = `/api/payroll/my-final-settlements/${approved.id}/statement.pdf`;
    await call()
      .get(statementPath)
      .set('Authorization', participant.authorization)
      .expect(404);
    await call()
      .get(statementPath)
      .set('Authorization', payslipViewer.authorization)
      .expect(200)
      .expect('Content-Type', /application\/pdf/);
    await call()
      .get(`${exitPath}/${approved.id}/statement.pdf`)
      .set('Authorization', maker.authorization)
      .expect(200)
      .expect('Content-Type', /application\/pdf/);
    const downloadWorkbook = async (url: string) => {
      const response = await call()
        .get(url)
        .set('Authorization', maker.authorization)
        .buffer(true)
        .parse((stream, done) => {
          const chunks: Buffer[] = [];
          stream.on('data', (chunk: Buffer) => chunks.push(chunk));
          stream.on('end', () => done(null, Buffer.concat(chunks)));
          stream.on('error', done);
        })
        .expect(200);
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(response.body as ExcelJS.Buffer);
      return workbook;
    };
    const exitWorkbook = await downloadWorkbook(
      '/api/payroll/final-settlements.xlsx?status=PAID&family=termination',
    );
    expect(exitWorkbook.getWorksheet('Severance')?.getRow(2).values).toEqual(
      expect.arrayContaining([approved.reference, 'Severance pay']),
    );
    const deductionWorkbook = await downloadWorkbook(
      '/api/payroll/employee-deductions.xlsx?status=APPROVED',
    );
    expect(
      deductionWorkbook.getWorksheet('Employee deductions')?.getRow(2).values,
    ).toEqual(expect.arrayContaining([deduction.reference, 'TZS']));
    const retirementWorkbook = await downloadWorkbook(
      `${retirement}/upcoming.xlsx?search=${encodeURIComponent(employees[2].employee_no)}`,
    );
    expect(
      retirementWorkbook.getWorksheet('Upcoming retirement')?.getRow(2).values,
    ).toEqual(expect.arrayContaining([employees[2].employee_no]));

    const priorExitDate = `${year}-01-31`;
    const laterPolicy = await call()
      .post(`${retirement}/policies`)
      .set('Authorization', maker.authorization)
      .send({
        effective_from: start,
        normal_age_years: 60,
        early_age_years: 55,
        notice_days: 180,
        authority_reference: 'Fixture employer retirement policy 60',
      })
      .expect(201);
    await call()
      .post(`${retirement}/policies/${laterPolicy.body.id}/approve`)
      .set('Authorization', finance.authorization)
      .expect(201);
    await db
      .getRepository(Employee)
      .update(hire.id, { date_of_birth: `${year - 60}-01-31` });
    const priorWorkDates = buildDateOnlyRange(hireDate, priorExitDate);
    await db.getRepository(AttendanceDailySummary).save(
      priorWorkDates
        .filter((date) => date !== overtime.workDate)
        .map((date) => {
          const workday = ![0, 6].includes(
            new Date(`${date}T00:00:00Z`).getUTCDay(),
          );
          return {
            companyId,
            employeeId: hire.id,
            attendanceDate: date,
            scheduleSource: 'PUBLISHED',
            attendanceStatus: workday
              ? AttendanceStatus.PRESENT
              : AttendanceStatus.OFF_DAY,
            primaryStatus: workday
              ? AttendanceStatus.PRESENT
              : AttendanceStatus.OFF_DAY,
            workMinutes: workday ? 480 : 0,
          };
        }),
    );
    const priorExit = await db.getRepository(OffboardingRequest).save({
      company_id: companyId,
      employee_id: hire.id,
      offboarding_code: `END-${suffix}`,
      offboarding_type: OffboardingTypeEnum.RETIREMENT,
      title: 'Normal retirement',
      reason:
        'The employee reached retirement age and became eligible for a contractual employer gratuity.',
      last_working_date: priorExitDate,
      status: OffboardingRequestStatusEnum.APPROVED,
    });
    const priorPath = `/api/offboarding/requests/${priorExit.id}/final-settlement`;
    const membership = db.getRepository(EmployeeStatutoryMembership);
    const existingPensionMembership = (
      await membership.findBy({
        companyId,
        employeeId: hire.id,
        schemeCode: 'NSSF',
      })
    ).find(
      ({ effectiveFrom, effectiveTo }) =>
        effectiveFrom <= priorExitDate &&
        (!effectiveTo || effectiveTo >= priorExitDate),
    );
    await membership.save({
      ...existingPensionMembership,
      companyId,
      employeeId: hire.id,
      schemeCode: 'NSSF',
      effectiveFrom: existingPensionMembership?.effectiveFrom ?? start,
      membershipNumber: 'NSSF-SYNTHETIC-1234',
      verifiedAt: new Date(),
      verifiedByCompanyUserId: finance.companyUserId,
      verificationReference: 'Fixture NSSF verification',
    });
    const claim = await db.getRepository(Document).save({
      company_id: companyId,
      entity_id: priorExit.id,
      entity_type: DocumentEntityTypeEnum.OFFBOARDING_REQUEST,
      document_type: 'PENSION_CLAIM',
      title: 'Synthetic pension claim',
      file_name: 'synthetic-claim.pdf',
      original_file_name: 'synthetic-claim.pdf',
      mime_type: 'application/pdf',
      file_path: 'test/synthetic-claim.pdf',
      uploaded_by_company_user_id: maker.companyUserId,
    });
    const referral = (status: string, expected_version: number) =>
      call()
        .post(`${priorPath}/pension-referral`)
        .set('Authorization', maker.authorization)
        .send({
          scheme: 'NSSF',
          reference: 'NSSF-FIXTURE-2027-31',
          status,
          expected_version,
          note: 'Synthetic pension referral evidence.',
          ...(status === 'REFERRED'
            ? { document_ids: [claim.id], follow_up_on: priorExitDate }
            : {}),
          ...(status === 'ACKNOWLEDGED'
            ? { fund_reference: 'NSSF-SYNTHETIC-ACK' }
            : {}),
        });
    await referral('CLOSED', 0).expect(409);
    const referred = (await referral('REFERRED', 0).expect(201)).body;
    await referral('ACKNOWLEDGED', 0).expect(409);
    await referral('ACKNOWLEDGED', referred.version).expect(201);
    const correct = (reference?: string) =>
      call()
        .post(priorPath)
        .set('Authorization', maker.authorization)
        .send({
          period_id: periods[0].id,
          route: 'INDEPENDENT',
          reason: 'RETIREMENT_NORMAL',
          due_date: priorExitDate,
          employment_evidence:
            'Normal retirement and verified employer gratuity',
          prior_payroll_reference: reference,
          earnings: [
            {
              kind: 'GRATUITY',
              title: 'Employer gratuity',
              amount: '125000.00',
              reference: 'GRAT-275',
            },
          ],
        });
    await correct().expect(409);
    const expectPrepared = ({
      status,
      body,
    }: {
      status: number;
      body: Record<string, unknown>;
    }) => {
      expect({ status, detail: body.message }).toEqual({
        status: 201,
        detail: undefined,
      });
    };
    let baselineCorrectionNet: string | undefined;
    if (!priorUnfunded) {
      const fullyPaid = await correct(newPayslip.reference).expect(
        expectPrepared,
      );
      baselineCorrectionNet = fullyPaid.body.net_amount;
      expect(fullyPaid.body.inputs.decision.prior_payroll).toMatchObject({
        reference: newPayslip.reference,
        cash_paid: newResult.netSalary,
        transferred: '0.00',
        posted_account_ids: [oldLoan.id],
        collected_deduction_ids: [oldDeduction.id],
      });
      const originalEvidence = (await status().expect(200)).body.balances.find(
        (row: { target: string }) => row.target === originalHireTarget,
      );
      const correctionClock = jest
        .spyOn(payrollDates, 'payrollBusinessDate')
        .mockReturnValue(`${year}-02-24`);
      try {
        await settle({
          ...partial,
          target: originalHireTarget,
          kind: 'REVERSAL',
          reverses_id: originalEvidence.history[0].id,
          reference: `RETURN-HIRE-${suffix}`,
          evidence: 'Original salary transfer returned',
        }).expect(201);
        await settle({
          ...partial,
          target: originalHireTarget,
          amount: originalPartial,
          reference: `PARTIAL-HIRE-${suffix}`,
        }).expect(201);
        await call()
          .post(`${priorPath}/${fullyPaid.body.id}/actions/submit`)
          .set('Authorization', maker.authorization)
          .send({
            expected_version: fullyPaid.body.version,
            reason: 'Confirm original pay',
          })
          .expect(409);
        await call()
          .post(`${priorPath}/${fullyPaid.body.id}/actions/void`)
          .set('Authorization', finance.authorization)
          .send({
            expected_version: fullyPaid.body.version,
            reason: 'Original bank evidence changed',
          })
          .expect(201);
      } finally {
        correctionClock.mockRestore();
      }
    }
    const correction = await correct(newPayslip.reference).expect(
      expectPrepared,
    );
    expect(correction.body.inputs.decision.prior_payroll).toMatchObject({
      reference: newPayslip.reference,
      cash_paid: originalPartial,
      transferred: '50000.00',
      posted_account_ids: priorUnfunded ? [] : [oldLoan.id],
      collected_deduction_ids: [],
    });
    if (baselineCorrectionNet)
      expect(correction.body.net_amount).toBe(
        PayrollMoney.add(baselineCorrectionNet, '50000.00'),
      );
    const retirementWorkspace = await call()
      .get(priorPath)
      .set('Authorization', maker.authorization)
      .expect(200);
    expect(retirementWorkspace.body.pension_referral).toMatchObject({
      scheme: 'NSSF',
      status: 'ACKNOWLEDGED',
      fund_reference: 'NSSF-SYNTHETIC-ACK',
      document_ids: [claim.id],
    });
    await call()
      .post(`${priorPath}/pension-referral`)
      .set('Authorization', maker.authorization)
      .send({
        scheme: 'NSSF',
        reference: 'NSSF-FIXTURE-2027-31',
        status: 'CLOSED',
        expected_version: retirementWorkspace.body.pension_referral.version,
        note: 'Synthetic fund award evidence.',
        fund_reference: 'NSSF-SYNTHETIC-AWARD',
        outcome: 'ACCEPTED',
      })
      .expect(201);
    expect(correction.body.calculation).toMatchObject({
      basicSalary: '0.00',
      grossSalary: PayrollMoney.add(
        '125000.00',
        correction.body.inputs.decision.statutory_annual_leave_floor,
      ),
    });
    expect(correction.body.calculation.lines).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'STAFF_LOAN' })]),
    );
    expect(correction.body.calculation.lines).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'JAN_OFFICE' })]),
    );
    expect(PayrollMoney.toCents(correction.body.net_amount)).toBeGreaterThan(
      0n,
    );
    expect(
      await db
        .getRepository(PublishedPayslip)
        .findOneByOrFail({ id: newPayslip.id }),
    ).toMatchObject({
      grossSalary: newPayslip.grossSalary,
      basicSalary: newPayslip.basicSalary,
      paymentStatus: 'PENDING',
    });
    const decideCorrection = (
      version: number,
      action: string,
      authorization: string,
    ) =>
      call()
        .post(`${priorPath}/${correction.body.id}/actions/${action}`)
        .set('Authorization', authorization)
        .send({
          expected_version: version,
          reason: 'Verified prior pay and employer gratuity',
        });
    const submittedCorrection = (
      await decideCorrection(
        correction.body.version,
        'submit',
        maker.authorization,
      ).expect(201)
    ).body;
    await decideCorrection(
      submittedCorrection.version,
      'approve',
      finance.authorization,
    ).expect(201);
    const correctionDate = jest
      .spyOn(payrollDates, 'payrollBusinessDate')
      .mockReturnValue(`${year}-02-24`);
    try {
      const transferred = (await status().expect(200)).body.balances.find(
        (row: { target: string }) => row.target === originalHireTarget,
      );
      expect(transferred).toMatchObject({
        status: 'TRANSFERRED',
        settled: originalPartial,
        transferred: '50000.00',
        outstanding: '0.00',
      });
      await settle({
        ...partial,
        target: originalHireTarget,
        amount: '50000.00',
        reference: 'Duplicate remaining wages',
      }).expect(409);
      const confirmCorrection = (reference: string) =>
        call()
          .post(`${priorPath}/${correction.body.id}/payments`)
          .set('Authorization', treasury.authorization)
          .send({
            kind: 'PAYMENT',
            amount: correction.body.net_amount,
            reference,
            paid_on: priorExitDate,
            evidence: 'Employer gratuity bank confirmation',
          });
      await confirmCorrection(`PARTIAL-HIRE-${suffix}`).expect(409);
      const confirmedCorrection = await confirmCorrection(
        `GRATUITY-${suffix}`,
      ).expect(201);
      expect(confirmedCorrection.body.settlement.status).toBe('PAID');
      expect(
        (await confirmCorrection(`GRATUITY-${suffix}`).expect(201)).body
          .payments,
      ).toHaveLength(1);
      expect(
        await db.getRepository(EmployeeFinanceRepayment).countBy({
          companyId,
          paymentReference: `PAYROLL-${locked.body.id}-${oldLoan.id}`,
        }),
      ).toBe(1);
      const [oldOffice] = await db.query(
        `SELECT amount::text, collected FROM payroll_deduction_allocations WHERE company_id = $1 AND deduction_id = $2`,
        [companyId, oldDeduction.id],
      );
      expect(oldOffice).toMatchObject({ amount: '15000.00', collected: true });
      expect(
        await db
          .getRepository(PublishedPayslip)
          .findOneByOrFail({ id: newPayslip.id }),
      ).toMatchObject({
        grossSalary: newPayslip.grossSalary,
        basicSalary: newPayslip.basicSalary,
        paymentStatus: 'PENDING',
      });
      if (priorUnfunded)
        await runAction('close', operator, locked.body.version).expect(201);
    } finally {
      correctionDate.mockRestore();
    }
  }, 300_000);
});
