import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import ExcelJS from 'exceljs';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource, In } from 'typeorm';
import { hashPassword } from '../src/common/utils/hash.util';
import { Company } from '../src/modules/companies/entities/company.entity';
import { CompanyUser } from '../src/modules/companies/entities/company-user.entity';
import { CompanyUserRole } from '../src/modules/companies/entities/company-user-role.entity';
import { provisionPayroll } from '../src/modules/companies/templates/payroll';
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
import { EmployeeFinanceLedgerService } from '../src/modules/hr/employee-finance/services/employee-finance-core.services';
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
import { Position } from '../src/modules/hr/positions/entities/position.entity';
import { SalaryStructure } from '../src/modules/hr/payroll/entities/salary-structure.entities';
import {
  StatutoryScheme,
  StatutorySchemeVersion,
} from '../src/modules/hr/payroll/entities/statutory.entities';
import {
  PayrollApproverTypeEnum,
  PayrollPeriodStatusEnum,
  SalaryComponentCalculationEnum,
  SalaryComponentCategoryEnum,
  SalaryComponentFrequencyEnum,
  SalaryStructureStatusEnum,
  StatutoryVersionStatusEnum,
} from '../src/modules/hr/payroll/payroll.enums';
import { PayrollActivationService } from '../src/modules/hr/payroll/services/payroll-activation.service';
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
      for (const table of [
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
    });
    companyId = company.id;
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
        'payroll:runs-read',
        'payroll:runs-export',
        'payroll:payments-confirm',
        'payroll:inputs-approve',
      ],
      encoded,
      otherCompanyId,
    );
    const maker = await member(
      'maker',
      [
        'payroll:profiles',
        'payroll:config',
        'payroll:config-read',
        'payroll:activate',
        'employee_salary:read',
        'payroll:inputs',
        'payroll:inputs-approve',
        'payroll:runs-process',
      ],
      encoded,
    );
    const hr = await member(
      'hr',
      [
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
      ],
      encoded,
    );
    const finance = await member(
      'finance',
      [
        'company_dashboard:read',
        'payroll:runs-read',
        'payroll:inputs-approve',
        'payroll:runs-approve',
        'payroll:runs-lock',
        'payroll:runs-close',
        'payroll:payments-confirm',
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
      effectiveFrom: `${year}-01-16`,
      status: EmployeeCompensationVersionStatusEnum.ACTIVE,
      approvedByCompanyUserId: finance.companyUserId,
    });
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
    const bonus = await call()
      .post(inputs)
      .set('Authorization', maker.authorization)
      .send({
        period_id: periods[0].id,
        component_code: 'BONUS',
        amount: '10000.00',
        reason: 'Approved performance award',
      })
      .expect(201);
    await call()
      .post(`${inputs}/${bonus.body.id}/approve`)
      .set('Authorization', finance.authorization)
      .send({ expected_version: bonus.body.version })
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
    await db.getRepository(PayrollOvertimeRequest).save({
      companyId,
      employeeId,
      workDate: `${year}-01-17`,
      requestedMinutes: 120,
      reason: 'Approved weekend work',
      status: 'APPROVED',
    });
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
    let calculated = await call()
      .post(`${runPath}/calculate`)
      .set('Authorization', operator.authorization)
      .send({ expected_version: 0 })
      .expect(201);
    expect(calculated.body.results[0].lines).toContainEqual(
      expect.objectContaining({ code: 'BONUS', amount: '10000.00' }),
    );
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
      .set('Authorization', finance.authorization)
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
    ]);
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
    const salaryTarget = `salary:${employeeId}`;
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
      await settle(bank(3, `salary:${hire.id}`)).expect(201);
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
      expect((await status().expect(200)).body.balances).toContainEqual(
        expect.objectContaining({
          target: salaryTarget,
          settled: payrollResult.netSalary,
          outstanding: '0.00',
        }),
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
      .expect(201);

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
    await approvalLevels.delete({ companyId });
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
    await settings.update({ companyId }, { payrollApprovalRequired: false });
    expect((await submitUpdated().expect(403)).body.message).toContain(
      'A different person must submit your payroll enrollment',
    );
    await settings.update({ companyId }, { payrollApprovalRequired: true });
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
    const beneficiarySubmission = await submitUpdated().expect(201);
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
  }, 180_000);
});
