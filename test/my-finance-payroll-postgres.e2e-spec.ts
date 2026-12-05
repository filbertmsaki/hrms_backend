import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource, In } from 'typeorm';
import { hashPassword } from '../src/common/utils/hash.util';
import { Company } from '../src/modules/companies/entities/company.entity';
import { CompanyUser } from '../src/modules/companies/entities/company-user.entity';
import { CompanyUserPermission } from '../src/modules/companies/entities/company-user-permission.entity';
import { EmployeeFinanceProductTypeEnum } from '../src/modules/hr/employee-finance/employee-finance.enums';
import { EmployeeFinanceAccount } from '../src/modules/hr/employee-finance/entities/employee-finance-account.entities';
import { EmployeeFinanceApplication } from '../src/modules/hr/employee-finance/entities/employee-finance-application.entities';
import {
  EmployeeCompensationVersion,
  EmployeeCompensationVersionStatusEnum,
} from '../src/modules/hr/employee-movements/entities/employee-compensation-version.entity';
import { Employee } from '../src/modules/hr/employees/entities/employee.entity';
import { PayrollAuditLog } from '../src/modules/hr/payroll/entities/payroll-audit-log.entity';
import {
  PublishedPayslip,
  PublishedPayslipLineCategory,
  PublishedPayslipPaymentStatus,
} from '../src/modules/hr/payroll/entities/published-payslip.entity';
import { payrollBusinessDate } from '../src/modules/hr/payroll/services/payroll-setup.helpers';
import { Permission } from '../src/modules/permissions/entities/permission.entity';
import { User } from '../src/modules/users/entities/user.entity';
import { createE2eApp } from './helpers/create-e2e-app';

describe('My finance payroll and record ownership (real Postgres)', () => {
  let app: INestApplication;
  let db: DataSource;
  let actor: {
    employeeId: number;
    membershipId: number;
    authorization: string;
  };
  let colleague: typeof actor;
  let outsider: typeof actor;
  let estimateEmployee: typeof actor;
  let withoutPayrollGrant: typeof actor;
  let withoutEmployeeProfile: typeof actor;
  let scopedPublisher: typeof actor;
  let companyId: number;
  let otherCompanyId: number;
  let statementId: number;
  let applicationId: number;
  let ownPayslip: PublishedPayslip;
  let colleaguePayslip: PublishedPayslip;
  let outsiderPayslip: PublishedPayslip;
  const userIds: number[] = [];
  const suffix = String(Date.now());
  const password = 'MyFinanceE2E!2027';
  const base = '/api/me/finance';
  const call = () => request(app.getHttpServer() as App);

  async function signIn(
    tenantId: number,
    label: string,
    grants: string[],
    passwordHash: string,
    hasEmployeeProfile = true,
  ) {
    const email = `my-finance-${label}-${suffix}@example.test`;
    const user = await db.getRepository(User).save({
      email,
      user_no: `MF-${label}-${suffix}`.slice(0, 20),
      first_name: 'Finance',
      last_name: label,
      phone: `+2557${suffix.slice(-8)}${userIds.length}`,
      password: passwordHash,
      status: 'active',
      user_type: 'COMPANY_USER',
      is_email_verified: true,
      auth_token_version: 1,
    });
    userIds.push(user.id);
    const membership = await db.getRepository(CompanyUser).save({
      company_id: tenantId,
      user_id: user.id,
      status: 'active',
      is_default: true,
    });
    const permissions = await db
      .getRepository(Permission)
      .findBy({ name: In(grants) });
    expect(permissions).toHaveLength(grants.length);
    await db.getRepository(CompanyUserPermission).save(
      permissions.map((permission) => ({
        company_user_id: membership.id,
        permission_id: permission.id,
      })),
    );
    const employee = hasEmployeeProfile
      ? await db.getRepository(Employee).save({
          company_id: tenantId,
          company_user_id: membership.id,
          employee_no: `MF-${label}-${suffix}`,
          first_name: 'Finance',
          last_name: label,
          gender: 'female',
          hire_date: '2026-01-01',
        })
      : null;
    const auth = await call()
      .post('/api/auth/login')
      .send({ email, password })
      .expect(201);
    return {
      employeeId: employee?.id ?? 0,
      membershipId: membership.id,
      authorization: `Bearer ${auth.body.access_token as string}`,
    };
  }

  async function publishedSlip(
    tenantId: number,
    employee: typeof actor,
    period: string,
    reference: string,
    paymentStatus: PublishedPayslipPaymentStatus,
  ) {
    return db.getRepository(PublishedPayslip).save({
      companyId: tenantId,
      employeeId: employee.employeeId,
      reference,
      period,
      currency: 'TZS',
      basicSalary: '2000000.00',
      grossSalary: '2800000.00',
      netSalary: '2000000.00',
      totalDeductions: '800000.00',
      employerContributions: '392000.00',
      lines: [
        {
          category: PublishedPayslipLineCategory.BASIC,
          code: 'BASIC',
          label: 'Basic salary',
          amount: '2000000.00',
        },
      ],
      approvalReference: 'Fixture approval',
      paymentStatus,
      paymentDate: paymentStatus === 'PAID' ? `${period}-25` : null,
      paymentReference: paymentStatus === 'PAID' ? `PAID-${reference}` : null,
      publishedByCompanyUserId: null,
    });
  }

  beforeAll(async () => {
    app = await createE2eApp();
    db = app.get(DataSource);
    const [company, otherCompany] = await db.getRepository(Company).save([
      {
        name: 'Finance test A',
        slug: `my-finance-a-${suffix}`,
        status: 'active',
      },
      {
        name: 'Finance test B',
        slug: `my-finance-b-${suffix}`,
        status: 'active',
      },
    ]);
    companyId = company.id;
    otherCompanyId = otherCompany.id;
    const passwordHash = await hashPassword(password);
    const payroll = 'payroll:payslips-self';
    const loans = 'employee_finance:applications-self';
    actor = await signIn(
      companyId,
      'current',
      [
        payroll,
        loans,
        'data_scope:company',
        'payroll:payslips',
        'payroll:payments-confirm',
        'employee_finance:accounts-read',
        'employee_finance:applications-read',
      ],
      passwordHash,
    );
    colleague = await signIn(
      companyId,
      'colleague',
      [payroll, loans],
      passwordHash,
    );
    outsider = await signIn(
      otherCompanyId,
      'outsider',
      [payroll, loans],
      passwordHash,
    );
    estimateEmployee = await signIn(
      companyId,
      'estimate',
      [payroll],
      passwordHash,
    );
    withoutPayrollGrant = await signIn(
      companyId,
      'no-grant',
      [loans],
      passwordHash,
    );
    withoutEmployeeProfile = await signIn(
      companyId,
      'no-profile',
      [payroll, loans],
      passwordHash,
      false,
    );
    scopedPublisher = await signIn(
      companyId,
      'scoped',
      ['payroll:payslips', 'payroll:payments-confirm', 'data_scope:self'],
      passwordHash,
    );

    ownPayslip = await publishedSlip(
      companyId,
      actor,
      '2027-01',
      'MF-JAN',
      'PAID',
    );
    await publishedSlip(companyId, actor, '2027-02', 'MF-FEB', 'PENDING');
    colleaguePayslip = await publishedSlip(
      companyId,
      colleague,
      '2027-01',
      'MF-PEER',
      'PAID',
    );
    outsiderPayslip = await publishedSlip(
      otherCompanyId,
      outsider,
      '2027-01',
      'MF-OTHER',
      'PAID',
    );

    const application = await db
      .getRepository(EmployeeFinanceApplication)
      .save({
        companyId,
        employeeId: colleague.employeeId,
        productId: 1,
        applicationNo: `MF-APPLICATION-${suffix}`,
        productType: EmployeeFinanceProductTypeEnum.STAFF_LOAN,
        requestedAmount: '100000.00',
        requestedTermMonths: 2,
        purpose: 'Fixture',
        eligibilitySnapshot: {},
        eligibilitySnapshotHash: 'fixture',
        productSnapshot: {},
        productSnapshotHash: 'fixture',
        employeeSnapshot: {},
        createdByCompanyUserId: colleague.membershipId,
      });
    applicationId = application.id;
    const account = await db.getRepository(EmployeeFinanceAccount).save({
      companyId,
      employeeId: colleague.employeeId,
      applicationId,
      productId: 1,
      accountNo: `MF-ACCOUNT-${suffix}`,
      productType: EmployeeFinanceProductTypeEnum.STAFF_LOAN,
      principalAmount: '100000.00',
      totalPayable: '100000.00',
      outstandingPrincipal: '100000.00',
      outstandingTotal: '100000.00',
      scheduledMonthlyInstallment: '50000.00',
      termMonths: 2,
      firstRepaymentDate: '2027-01-25',
      maturityDate: '2027-02-25',
      productSnapshot: {},
      agreementSnapshot: {},
    });
    statementId = account.id;
  });

  afterAll(async () => {
    try {
      if (db?.isInitialized && companyId) {
        await db.getRepository(EmployeeFinanceAccount).delete({ companyId });
        await db
          .getRepository(EmployeeFinanceApplication)
          .delete({ companyId });
        await db.getRepository(PayrollAuditLog).delete({ companyId });
        await db
          .getRepository(Company)
          .delete({ id: In([companyId, otherCompanyId]) });
      }
      if (db?.isInitialized && userIds.length)
        await db.getRepository(User).delete({ id: In(userIds) });
    } finally {
      await app?.close();
    }
  });

  it('lists only the employee’s payslips and applies date, status, and pagination filters', async () => {
    const page = await call()
      .get(`${base}/payslips`)
      .query({ year: 2027, limit: 1 })
      .set('Authorization', actor.authorization)
      .expect(200)
      .expect('Cache-Control', 'private, no-store');
    expect(page.body).toMatchObject({
      items: [{ reference: 'MF-FEB' }],
      total: 2,
      limit: 1,
      page: 1,
    });
    const filtered = await call()
      .get(`${base}/payslips`)
      .query({ year: 2027, month: 1, payment_status: 'PAID' })
      .set('Authorization', actor.authorization)
      .expect(200);
    expect(filtered.body).toMatchObject({
      items: [{ id: ownPayslip.id, netSalary: '2000000.00' }],
      total: 1,
    });
    await call()
      .get(`${base}/payslips?employee_id=${colleague.employeeId}`)
      .set('Authorization', actor.authorization)
      .expect(400);
  });

  it('returns an employee’s published snapshot and its private PDF download', async () => {
    const detail = await call()
      .get(`${base}/payslips/${ownPayslip.id}`)
      .set('Authorization', actor.authorization)
      .expect(200)
      .expect('Cache-Control', 'private, no-store');
    expect(detail.body).toMatchObject({
      id: ownPayslip.id,
      grossSalary: '2800000.00',
      paymentStatus: 'PAID',
      lines: [{ code: 'BASIC', amount: '2000000.00' }],
    });
    expect(detail.body).not.toHaveProperty('approvalReference');

    const pdf = await call()
      .get(`${base}/payslips/${ownPayslip.id}/download`)
      .set('Authorization', actor.authorization)
      .expect(200)
      .expect('Content-Type', /application\/pdf/)
      .expect(
        'Content-Disposition',
        /attachment; filename="payslip-2027-01-\d+\.pdf"/,
      )
      .expect('Cache-Control', 'private, no-store');
    expect((pdf.body as Buffer).toString('ascii', 0, 5)).toBe('%PDF-');
  });

  it('requires an authenticated employee and the own payslip grant for payroll data', async () => {
    await call().get(`${base}/payslips`).expect(401);
    for (const denied of [withoutPayrollGrant, withoutEmployeeProfile]) {
      await call()
        .get(`${base}/payslips`)
        .set('Authorization', denied.authorization)
        .expect(403);
    }
    for (const slip of [colleaguePayslip, outsiderPayslip]) {
      for (const path of [
        `${base}/payslips/${slip.id}`,
        `${base}/payslips/${slip.id}/download`,
      ]) {
        await call()
          .get(path)
          .set('Authorization', actor.authorization)
          .expect(404);
      }
    }
    for (const path of [
      `${base}/payroll/overview`,
      `${base}/payroll/history?year=2027`,
    ]) {
      await call()
        .get(path)
        .set('Authorization', actor.authorization)
        .expect(200)
        .expect('Cache-Control', 'private, no-store');
      await call()
        .get(path)
        .set('Authorization', withoutPayrollGrant.authorization)
        .expect(403);
    }
    await call()
      .get(`${base}/payroll/history?year=invalid`)
      .set('Authorization', actor.authorization)
      .expect(400);
  });

  it('shows only currently approved own compensation until a published payslip replaces the estimate', async () => {
    const today = payrollBusinessDate();
    const month = today.slice(0, 7);
    const tomorrowDate = new Date(`${today}T00:00:00.000Z`);
    tomorrowDate.setUTCDate(tomorrowDate.getUTCDate() + 1);
    const tomorrow = tomorrowDate.toISOString().slice(0, 10);
    const active = EmployeeCompensationVersionStatusEnum.ACTIVE;
    await db.getRepository(EmployeeCompensationVersion).save([
      {
        companyId,
        employeeId: estimateEmployee.employeeId,
        baseSalary: '1800000.00',
        currency: 'TZS',
        effectiveFrom: `${month}-01`,
        effectiveTo: today,
        status: active,
        approvedByCompanyUserId: colleague.membershipId,
      },
      {
        companyId,
        employeeId: estimateEmployee.employeeId,
        baseSalary: '2500000.00',
        currency: 'TZS',
        effectiveFrom: today,
        status: EmployeeCompensationVersionStatusEnum.PENDING_APPROVAL,
      },
      {
        companyId,
        employeeId: estimateEmployee.employeeId,
        baseSalary: '3000000.00',
        currency: 'TZS',
        effectiveFrom: tomorrow,
        status: active,
      },
      {
        companyId,
        employeeId: colleague.employeeId,
        baseSalary: '4000000.00',
        currency: 'TZS',
        effectiveFrom: today,
        status: active,
      },
      {
        companyId: otherCompanyId,
        employeeId: outsider.employeeId,
        baseSalary: '5000000.00',
        currency: 'TZS',
        effectiveFrom: today,
        status: active,
      },
    ]);

    const overview = () =>
      call()
        .get(`${base}/payroll/overview`)
        .set('Authorization', estimateEmployee.authorization)
        .expect(200);
    const estimate = await overview();
    expect(estimate.body).toMatchObject({
      month,
      payslip: null,
      estimate: { period: month, basicSalary: '1800000.00', netSalary: null },
    });
    const history = await call()
      .get(`${base}/payroll/history`)
      .query({ year: month.slice(0, 4) })
      .set('Authorization', estimateEmployee.authorization)
      .expect(200);
    expect(history.body).toMatchObject({
      statements: [],
      adjustments: [
        { effectiveFrom: `${month}-01`, basicSalary: '1800000.00' },
      ],
    });

    const published = await publishedSlip(
      companyId,
      estimateEmployee,
      month,
      'MF-CURRENT',
      'PENDING',
    );
    const posted = await overview();
    expect(posted.body).toMatchObject({
      month,
      payslip: { id: published.id, basicSalary: '2000000.00' },
      estimate: null,
    });
  });

  it('keeps loan statements and application details private in self-service even for a finance admin', async () => {
    const routes = [
      `accounts/${statementId}/statement`,
      `accounts/${statementId}/statement/download`,
      ...[
        'documents',
        'documents/1/download',
        'guarantors',
        'sanction-letter',
        'sanction-letter/pdf',
      ].map((path) => `applications/${applicationId}/${path}`),
    ];
    for (const route of routes) {
      await call()
        .get(`${base}/${route}`)
        .set('Authorization', actor.authorization)
        .expect(404);
      await call()
        .get(`${base}/${route}`)
        .set('Authorization', outsider.authorization)
        .expect(404);
      await call()
        .get(`${base}/${route}`)
        .set('Authorization', withoutEmployeeProfile.authorization)
        .expect(403);
    }
    await call()
      .get(`${base}/accounts/${statementId}/statement`)
      .set('Authorization', colleague.authorization)
      .expect(200);
    await call()
      .get(`${base}/applications/${applicationId}/documents`)
      .set('Authorization', colleague.authorization)
      .expect(200, []);
    await call()
      .get(`/api/finance/employee-finance/accounts/${statementId}/statement`)
      .set('Authorization', actor.authorization)
      .expect(200);
    await call()
      .get(`/api/employee-finance/applications/${applicationId}/documents`)
      .set('Authorization', actor.authorization)
      .expect(200, []);
  });

  it('publishes approved payslips and records reconciled payment status without changing salary', async () => {
    const path = '/api/payroll/payslips/published';
    const payload = {
      employee_id: colleague.employeeId,
      reference: 'MF-EXTERNAL-2020-11',
      period: '2020-11',
      currency: 'TZS',
      basic_salary: '2000000',
      gross_salary: '2800000',
      net_salary: '2000000',
      total_deductions: '800000',
      employer_contributions: '392000',
      approval_reference: 'Approved external November payroll',
      confirmed_approved: true,
      payment_status: 'PENDING',
      lines: [
        {
          category: 'BASIC',
          code: 'BASIC',
          label: 'Basic salary',
          amount: '2000000',
        },
        {
          category: 'ALLOWANCE',
          code: 'HOUSE',
          label: 'Housing',
          amount: '800000',
        },
        {
          category: 'PAYE',
          code: 'PAYE',
          label: 'Income tax',
          amount: '800000',
        },
        {
          category: 'EMPLOYER_CONTRIBUTION',
          code: 'NSSF_ER',
          label: 'Employer pension',
          amount: '392000',
        },
      ],
    };
    const publish = (authorization = actor.authorization) =>
      call().post(path).set('Authorization', authorization);

    await publish(colleague.authorization).send(payload).expect(403);
    await publish(scopedPublisher.authorization).send(payload).expect(403);
    await publish()
      .send({ ...payload, employee_id: outsider.employeeId })
      .expect(404);
    await publish()
      .send({ ...payload, payment_status: 'PAID' })
      .expect(400);
    await publish()
      .send({ ...payload, payment_status: 'PAID', payment_date: '9999-12-31' })
      .expect(400);
    await publish()
      .send({ ...payload, approval_reference: ' ' })
      .expect(400);
    await publish()
      .send({ ...payload, confirmed_approved: false })
      .expect(400);
    await publish()
      .send({ ...payload, net_salary: '1' })
      .expect(400);

    const [first, retry] = await Promise.all([
      publish().send(payload).expect(201),
      publish().send(payload).expect(201),
    ]);
    expect(retry.body).toEqual(first.body);
    expect(first.body).toMatchObject({
      reference: payload.reference,
      period: payload.period,
      grossSalary: '2800000.00',
      totalDeductions: '800000.00',
      paymentStatus: 'PENDING',
      paymentDate: null,
    });
    expect(first.body).not.toHaveProperty('approvalReference');
    const id = first.body.id as number;
    const saved = await db
      .getRepository(PublishedPayslip)
      .findOneByOrFail({ id, companyId });
    expect(saved.publishedByCompanyUserId).toBe(actor.membershipId);
    expect(saved.approvalReference).toBe(payload.approval_reference);
    expect(
      await db.getRepository(PayrollAuditLog).countBy({
        companyId,
        action: 'payroll.payslip.published',
        entityId: String(id),
      }),
    ).toBe(1);
    await publish()
      .send({ ...payload, reference: 'Changed reference' })
      .expect(409);

    const reportPayment = (
      payslipId = id,
      authorization = actor.authorization,
    ) =>
      call()
        .patch(`${path}/${payslipId}/payment-status`)
        .set('Authorization', authorization);
    const failed = {
      payment_status: 'FAILED',
      payment_reference: 'Bank retry requested',
    };
    const paid = {
      payment_status: 'PAID',
      payment_date: '2020-11-25',
      payment_reference: 'Bank settlement confirmed',
    };
    await reportPayment(id, colleague.authorization).send(failed).expect(403);
    await reportPayment(id, scopedPublisher.authorization)
      .send(failed)
      .expect(403);
    await reportPayment(outsiderPayslip.id).send(failed).expect(404);
    await reportPayment()
      .send({ ...paid, payment_date: null })
      .expect(400);
    await reportPayment()
      .send({ ...paid, payment_date: '9999-12-31' })
      .expect(400);
    await reportPayment()
      .send({ ...failed, payment_date: paid.payment_date })
      .expect(400);
    await reportPayment()
      .send({ ...failed, payment_reference: ' ' })
      .expect(400);
    await reportPayment()
      .send({ ...paid, net_salary: '1' })
      .expect(400);
    await reportPayment()
      .send(failed)
      .expect(200)
      .expect(({ body }) => {
        expect(body).toMatchObject({
          paymentStatus: 'FAILED',
          paymentDate: null,
        });
      });
    const settled = await reportPayment().send(paid).expect(200);
    expect(settled.body).toEqual({
      ...first.body,
      paymentStatus: 'PAID',
      paymentDate: paid.payment_date,
    });
    await reportPayment().send(paid).expect(200, settled.body);
    await reportPayment().send(failed).expect(409);
    await publish().send(payload).expect(201, settled.body);
    expect(
      await db.getRepository(PayrollAuditLog).countBy({
        companyId,
        action: 'payroll.payslip.payment_status_updated',
        entityId: String(id),
      }),
    ).toBe(2);
    const reconciled = await db
      .getRepository(PublishedPayslip)
      .findOneByOrFail({ id, companyId });
    expect(reconciled.paymentReference).toBe(paid.payment_reference);

    await call()
      .get(`${base}/payslips/${id}`)
      .set('Authorization', colleague.authorization)
      .expect(200, settled.body);
    await call()
      .get(`${base}/payslips/${id}`)
      .set('Authorization', actor.authorization)
      .expect(404);
  });
});
