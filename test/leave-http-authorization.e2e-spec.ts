/**
 * FRS-11 HTTP-level authorization: real login, real JWT strategy, guards,
 * controllers and services against Postgres. Each user gets exactly the
 * direct permissions listed below, nothing from seeded roles.
 *
 *   DB_NAME=hrms_frs11_e2e npm run test:e2e -- leave-http-authorization
 */
import './setup-e2e';
import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { hashPassword } from '../src/common/utils/hash.util';
import { sha256Json } from '../src/modules/hr/contracts/contract-live-values';
import * as payrollDates from '../src/modules/hr/payroll/services/payroll-setup.helpers';
import { addDaysToDateOnly } from '../src/modules/hr/shared/hr.utils';
import { createE2eApp } from './helpers/create-e2e-app';

const EMPLOYEE = [
  'employee_movements:appeal-own',
  'leave_requests:read',
  'leave_requests:create',
  'leave_requests:cancel',
  'data_scope:self',
];
const MANAGER = [
  'leave_requests:read',
  'leave_requests:approve',
  'data_scope:team',
];
const HR = [
  'leave_requests:read',
  'leave_requests:approve',
  'leave_requests:override',
  'leave_requests:read-clinical',
  'leave_requests:record-return',
  'leave_requests:reassign',
  'leave_balances:list',
  'leave_balances:adjust-manually',
  'leave_balances:manage',
  'leave_reports:read',
  'leave_reports:export',
  'employee_movements:intercompany-review',
  'employee_movements:read',
  'employee_movements:create',
  'employee_movements:submit',
  'employee_movements:approve',
  'employee_movements:apply',
  'data_scope:company',
  'leave_policies:read',
  'leave_policies:update',
  'leave_policies:approve',
];

describe('Leave HTTP authorization (real login, guards and Postgres)', () => {
  let app: INestApplication;
  let ds: DataSource;
  let http: ReturnType<typeof request>;
  const suffix = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
  const password = 'LeaveAuthz!2026';
  const co: Record<string, number> = {};
  const cu: Record<string, number> = {};
  const emp: Record<string, number> = {};
  const token: Record<string, string> = {};
  let seq = 0;
  let sickRequest: number;
  let coType: number;
  let overtimeId: number;
  let organization: number;
  let outsideOrganization: number;
  const id = async (sql: string, p: unknown[]) =>
    (await ds.query(sql, p))[0].id;
  const as = (who: string) => ({
    get: (url: string) =>
      http.get(url).set('Authorization', `Bearer ${token[who]}`),
    post: (url: string, body: object = {}) =>
      http.post(url).set('Authorization', `Bearer ${token[who]}`).send(body),
    put: (url: string, body: object = {}) =>
      http.put(url).set('Authorization', `Bearer ${token[who]}`).send(body),
    patch: (url: string, body: object = {}) =>
      http.patch(url).set('Authorization', `Bearer ${token[who]}`).send(body),
  });

  async function person(
    key: string,
    company: string,
    permissions: string[],
    reportsTo?: string,
    companyWidePermissions: string[] = [],
  ) {
    seq += 1;
    const email = `${key}-${suffix}@example.test`;
    const user = await id(
      `INSERT INTO users (user_no, first_name, last_name, phone, email, password, status, user_type, is_email_verified, auth_token_version)
       VALUES ($1,$2,'Authz',$3,$4,$5,'active','COMPANY_USER',true,1) RETURNING id`,
      [
        `H${seq}-${suffix.slice(-10)}`,
        key,
        `+2556${String(seq).padStart(2, '0')}${suffix.slice(-7)}`,
        email,
        await hashPassword(password),
      ],
    );
    cu[key] = await id(
      `INSERT INTO company_users (company_id, user_id, status, is_default) VALUES ($1,$2,'active',true) RETURNING id`,
      [co[company], user],
    );
    emp[key] = await id(
      `INSERT INTO employees (company_id, company_user_id, employee_no, first_name, last_name, gender, version, reports_to, hire_date, employment_status, employment_type)
       VALUES ($1,$2,$3,$4,'Authz','female',1,$5,'2020-01-01','active','full_time') RETURNING id`,
      [
        co[company],
        cu[key],
        `${key}-${suffix}`.slice(0, 50),
        key,
        reportsTo ? emp[reportsTo] : null,
      ],
    );
    for (const name of permissions) {
      await ds.query(
        `INSERT INTO permissions (name, display_name) VALUES ($1,$1) ON CONFLICT (name) DO NOTHING`,
        [name],
      );
      await ds.query(
        `INSERT INTO company_user_permissions (company_user_id, permission_id, scope_type) SELECT $1, id, $3 FROM permissions WHERE name=$2`,
        [
          cu[key],
          name,
          companyWidePermissions.includes(name) ? 'company' : null,
        ],
      );
    }
    const res = await http.post('/api/auth/login').send({ email, password });
    expect([200, 201]).toContain(res.status);
    token[key] = res.body.access_token;
    expect(token[key]).toBeDefined();
  }

  beforeAll(async () => {
    if (!/(_e2e|_test_db)$/.test(process.env.DB_NAME ?? ''))
      throw new Error('Restricted to disposable *_e2e / *_test_db databases.');
    app = await createE2eApp();
    ds = app.get(DataSource);
    http = request(app.getHttpServer() as App);
    organization = await id(
      'INSERT INTO organizations (name,slug) VALUES ($1,$1) RETURNING id',
      [`handoff-${suffix}`],
    );
    outsideOrganization = await id(
      'INSERT INTO organizations (name,slug) VALUES ($1,$1) RETURNING id',
      [`outside-${suffix}`],
    );
    for (const k of ['A', 'B', 'C']) {
      co[k] = await id(
        `INSERT INTO companies (name, slug, status, organization_id, metadata) VALUES ($1,$2,'active',$3,$4::json) RETURNING id`,
        [
          `Http ${k} ${suffix}`,
          `http-${k.toLowerCase()}-${suffix}`,
          k === 'C' ? outsideOrganization : organization,
          JSON.stringify({
            legal: {
              legal_name: `Employer ${k}`,
              registration_number: `${k}-REGISTRAR`,
            },
          }),
        ],
      );
    }
    await person('mgr', 'A', MANAGER);
    await person('emp', 'A', EMPLOYEE, 'mgr');
    await person('peer', 'A', EMPLOYEE, 'mgr');
    await person('hr', 'A', HR);
    await person(
      'hr2',
      'A',
      [...HR, 'employment_contracts:manage'],
      undefined,
      ['employment_contracts:manage'],
    );
    await person('hrB', 'B', HR);
    const finance = [
      'employee_movements:intercompany-finance',
      'data_scope:company',
    ];
    await person('financeA', 'A', finance);
    await person('financeB', 'B', finance);

    const sick = await id(
      `INSERT INTO leave_types (company_id, name, code) VALUES ($1,'Sick Leave','SL') RETURNING id`,
      [co.A],
    );
    sickRequest = await id(
      `INSERT INTO leave_requests (company_id, employee_id, leave_type_id, leave_no, start_date, end_date, total_days, reason,
         created_by_company_user_id, version, status, current_approval_level, approval_cycle)
       VALUES ($1,$2,$3,$4,'2026-11-02','2026-11-03',2,'Unwell',$5,1,'pending_department_manager',1,1) RETURNING id`,
      [co.A, emp.emp, sick, `HTTP-${suffix}`.slice(0, 50), cu.emp],
    );
    await ds.query(
      `INSERT INTO leave_request_approvals (leave_request_id, approval_level, approval_cycle, approver_company_user_id, status) VALUES ($1,1,1,$2,'pending')`,
      [sickRequest, cu.mgr],
    );
    await ds.query(
      `INSERT INTO leave_medical_details (leave_request_id, sickness_nature, doctor_name, hospital_name, treatment_start_date)
       VALUES ($1,'Malaria','Dr Test','Test Hospital','2026-11-02')`,
      [sickRequest],
    );
    coType = await id(
      `INSERT INTO leave_types (company_id, name, code, max_days_per_year) VALUES ($1,'Comp off','CO',0) RETURNING id`,
      [co.A],
    );
    overtimeId = await id(
      `INSERT INTO payroll_overtime_requests (company_id, employee_id, work_date, requested_minutes, reason, status)
       VALUES ($1,$2,'2026-11-07',480,'Stock count','APPROVED') RETURNING id`,
      [co.A, emp.emp],
    );
  }, 240000);

  afterAll(async () => {
    if (ds?.isInitialized) {
      await ds.query(
        `DELETE FROM intercompany_employment_handoffs WHERE source_company_id = ANY($1)`,
        [[co.A, co.B]],
      );
      await ds.query(
        'DELETE FROM organization_person_employments WHERE organization_id = $1',
        [organization],
      );
      await ds.query(
        'DELETE FROM organization_people WHERE organization_id = $1',
        [organization],
      );
      await ds.query(
        'DELETE FROM employment_contracts WHERE company_id = ANY($1::int[])',
        [[co.A, co.B]],
      );
      await ds.query(
        'DELETE FROM employee_payroll_enrollments WHERE company_id = ANY($1::int[])',
        [[co.A, co.B]],
      );
      for (const table of [
        'payroll_exit_settlements',
        'payroll_exit_settlement_policies',
        'payroll_wage_adjustments',
        'employee_finance_exit_recoveries',
        'employee_finance_accounts',
        'employee_finance_applications',
        'employee_finance_products',
        'leave_exit_settlements',
      ]) {
        await ds.query(
          `DELETE FROM ${table} WHERE company_id = ANY($1::int[])`,
          [[co.A, co.B]],
        );
      }
      await ds.query(
        'DELETE FROM payroll_calendars WHERE company_id = ANY($1::int[])',
        [[co.A, co.B]],
      );
      await ds.query(
        `DELETE FROM employee_employment_events WHERE company_id = ANY($1)`,
        [[co.A, co.B]],
      );
      await ds.query(
        `DELETE FROM employee_movements WHERE company_id = ANY($1) AND reverses_movement_id IS NOT NULL`,
        [[co.A, co.B]],
      );
      await ds.query(
        `DELETE FROM employee_movements WHERE company_id = ANY($1)`,
        [[co.A, co.B]],
      );
      await ds.query(
        `DELETE FROM employee_movement_policies WHERE company_id = ANY($1)`,
        [[co.A, co.B]],
      );
      for (const t of [
        'leave_comp_off_credits',
        'leave_comp_off_policies',
        'leave_balance_adjustments',
        'leave_balance_transactions',
        'leave_audit_logs',
      ])
        await ds.query(`DELETE FROM ${t} WHERE company_id = ANY($1)`, [
          [co.A, co.B],
        ]);
      await ds.query(`DELETE FROM companies WHERE id = ANY($1)`, [
        [co.A, co.B, co.C],
      ]);
      await ds.query('DELETE FROM organizations WHERE id = ANY($1::int[])', [
        [organization, outsideOrganization],
      ]);
    }
    await app?.close();
  });

  it('requires authentication', async () => {
    expect((await http.get(`/api/leave/requests/${sickRequest}`)).status).toBe(
      401,
    );
  });

  it('combines server-side leave execution filters, protects exports and records return once', async () => {
    const dayBefore = (days: number) =>
      new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
    const number = `RETURN-${suffix}`.slice(0, 50);
    const leave = await id(
      `INSERT INTO leave_requests(company_id, employee_id, leave_type_id, leave_no, start_date, end_date,
      expected_return_date, total_days, reason, created_by_company_user_id, status, version, evidence_required, evidence_due_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,2,'return test',$8,'approved',1,true,now() - interval '1 day') RETURNING id`,
      [
        co.A,
        emp.emp,
        coType,
        number,
        dayBefore(5),
        dayBefore(4),
        dayBefore(3),
        cu.emp,
      ],
    );
    const params = `search=${number}&execution_status=overdue_return&status=evidence_overdue&employee_id=${emp.emp}&limit=1`;
    const register = await as('hr').get(`/api/leave/requests?${params}`);
    expect(register.status).toBe(200);
    expect(register.body.data).toEqual([
      expect.objectContaining({
        id: leave,
        execution_status: 'overdue_return',
      }),
    ]);
    const summary = await as('hr').get(`/api/leave/requests/summary?${params}`);
    expect(summary.status).toBe(200);
    expect(
      summary.body.data?.execution ?? summary.body.execution,
    ).toMatchObject({ overdue_return: 1 });
    expect(
      (await as('mgr').get(`/api/leave/reports/request-register/csv?${params}`))
        .status,
    ).toBe(403);
    const report = await as('hr').get(
      `/api/leave/reports/request-register/csv?${params}`,
    );
    expect(report.status).toBe(200);
    expect(report.text).toContain(number);
    const payload = {
      actual_return_date: dayBefore(2),
      evidence_reference: 'Attendance confirmation R-1',
    };
    expect(
      (
        await as('mgr').post(
          `/api/leave/requests/${leave}/return-to-work`,
          payload,
        )
      ).status,
    ).toBe(403);
    for (let replay = 0; replay < 2; replay++) {
      const result = await as('hr').post(
        `/api/leave/requests/${leave}/return-to-work`,
        payload,
      );
      expect(result.status).toBe(201);
      expect(result.body.data ?? result.body).toMatchObject({
        actual_return_date: dayBefore(2),
        execution_status: 'completed',
      });
    }
    const [audit] = await ds.query(
      `SELECT COUNT(*)::int AS count FROM leave_audit_logs WHERE leave_request_id = $1 AND action = 'leave_request.return_recorded'`,
      [leave],
    );
    expect(audit.count).toBe(1);
  });

  it('exports scoped report presets with genuine payroll, ledger and approval states', async () => {
    const unpaid = await id(
      `INSERT INTO leave_types(company_id,name,code,is_paid) VALUES($1,'Unpaid Leave','UL',false) RETURNING id`,
      [co.A],
    );
    const number = `UNPAID-${suffix}`;
    const leave = await id(
      `INSERT INTO leave_requests(company_id,employee_id,leave_type_id,leave_no,start_date,end_date,
      expected_return_date,total_days,reason,status,version,created_by_company_user_id) VALUES($1,$2,$3,$4,'2026-11-29','2026-11-30','2026-12-01',2,
      'Private request reason','approved',1,$5) RETURNING id`,
      [co.A, emp.emp, unpaid, number, cu.emp],
    );
    await ds.query(
      `INSERT INTO leave_request_approvals(leave_request_id,approval_level,approval_cycle,approver_company_user_id,status,acted_at,comments)
      VALUES($1,1,2,$2,'approved','2026-11-28','Private decision comment')`,
      [leave, cu.mgr],
    );
    const balance = await id(
      `INSERT INTO leave_balances(company_id,employee_id,leave_type_id,fiscal_year,entitlement_days,accrued_days,used_days)
      VALUES($1,$2,$3,'2026',20,20,5) RETURNING id`,
      [co.A, emp.emp, unpaid],
    );
    await ds.query(
      `INSERT INTO leave_balance_transactions(company_id,employee_id,leave_type_id,leave_balance_id,transaction_type,
      leave_year,effective_date,previous_balance_days,amount_days,new_balance_days,idempotency_key)
      VALUES($1,$2,$3,$4,'ADJUSTMENT','2026','2026-11-17',17,-2,15,$5)`,
      [co.A, emp.emp, unpaid, balance, number],
    );
    await ds.query(
      `INSERT INTO leave_encashment_requests(company_id,employee_id,leave_type_id,leave_balance_id,fiscal_year,
      requested_days,approved_days,minimum_balance_after_encashment,reason,status,payment_status,payable_amount,currency,created_at)
      VALUES($1,$2,$3,$4,'2026',2,2,0,'Private reason','approved','PAID',525000,'TZS','2026-11-20')`,
      [co.A, emp.emp, unpaid, balance],
    );
    const params = `format=json&fiscal_year=2026&leave_type_id=${unpaid}`;
    const verify = async (report: string, expected: object) => {
      const url = `/api/leave/reports/${report}?${params}`;
      const result = await as('hr').get(url);
      expect(result.status).toBe(200);
      expect(result.body.rows).toEqual([expect.objectContaining(expected)]);
      expect(result.text).not.toContain('Private');
      expect((await as('hrB').get(url)).body.rows).toEqual([]);
      return result;
    };
    await verify('unpaid', { leave_no: number, days: 2 });
    await verify('approval-history', {
      reference: number,
      decision: 'approved',
      cycle: 2,
    });
    await verify('adjustments', { before: 17, change: -2, after: 15 });
    await verify('utilization', { used: 5, available: 15, used_percent: 25 });
    await verify('by-company', { approved_requests: 1, approved_days: 2 });
    expect(
      (await verify('encashments', { requested: 2, payment_status: 'PAID' }))
        .body.rows[0],
    ).not.toHaveProperty('payable');
    expect(
      (await as('mgr').get(`/api/leave/reports/encashments?${params}`)).status,
    ).toBe(403);
    expect(
      (
        await as('hr').get(
          '/api/leave/reports/adjustments?format=json&from_date=2026-02-30',
        )
      ).status,
    ).toBe(400);
    const returning = await as('hr').get(
      `/api/leave/reports/request-register/csv?expected_return_from=2026-12-01&expected_return_to=2026-12-01&employee_number=emp-${suffix}`,
    );
    expect(returning.status).toBe(200);
    expect(returning.text).toContain(number);
    const pdf = await as('hr').get(
      `/api/leave/reports/unpaid?format=pdf&fiscal_year=2026&leave_type_id=${unpaid}`,
    );
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
  });

  it('approves a linked extension and charges its extra days once', async () => {
    const monday = new Date();
    monday.setUTCDate(
      monday.getUTCDate() + 14 + ((8 - monday.getUTCDay()) % 7),
    );
    const dates = [0, 1, 2, 3].map((offset) =>
      new Date(monday.getTime() + offset * 86_400_000)
        .toISOString()
        .slice(0, 10),
    );
    const leaveType = await id(
      `INSERT INTO leave_types(company_id,name,code,max_days_per_year) VALUES($1,'Personal Leave','PL',30) RETURNING id`,
      [co.A],
    );
    const workflow = await id(
      `INSERT INTO leave_approval_workflows(company_id,leave_type_id,name)
      VALUES($1,$2,'Personal leave review') RETURNING id`,
      [co.A, leaveType],
    );
    await ds.query(
      `INSERT INTO leave_approval_workflow_steps(workflow_id,approval_level,approver_type,company_user_id,action_type)
      VALUES($1,1,'company_user',$2,'recommend'),($1,2,'company_user',$3,'approve')`,
      [workflow, cu.mgr, cu.hr],
    );
    const source = await id(
      `INSERT INTO leave_requests(company_id,employee_id,leave_type_id,leave_no,start_date,end_date,
      expected_return_date,total_days,reason,status,version,created_by_company_user_id,duration_type)
      VALUES($1,$2,$3,$4,$5,$5,$6,1,'Personal leave','approved',1,$7,'FULL_DAY') RETURNING id`,
      [
        co.A,
        emp.emp,
        leaveType,
        `EXTEND-${suffix}`,
        dates[0],
        dates[1],
        cu.emp,
      ],
    );
    await ds.query(
      `INSERT INTO leave_balances(company_id,employee_id,leave_type_id,fiscal_year,entitlement_days,accrued_days,used_days)
      VALUES($1,$2,$3,$4,30,30,1)`,
      [co.A, emp.emp, leaveType, dates[1].slice(0, 4)],
    );
    const url = `/api/leave/requests/${source}/extensions`;
    const payload = { end_date: dates[2], reason: 'Additional personal leave' };
    expect((await as('peer').post(url, payload)).status).toBe(403);
    const response = await as('emp').post(url, payload);
    expect(
      response.status === 201 ? 201 : [response.status, response.body],
    ).toBe(201);
    const extension = response.body.data ?? response.body;
    expect(extension).toMatchObject({
      extends_request_id: source,
      start_date: dates[1],
      end_date: dates[2],
    });
    expect((await as('emp').post(url, payload)).status).toBe(409);
    expect(extension.status).not.toBe('approved');
    for (const reviewer of ['mgr', 'hr']) {
      const decision = await as(reviewer).post(
        `/api/leave/requests/${extension.id}/approval-action`,
        {
          action: 'approve',
          signature: { kind: 'TYPED', text: `${reviewer} Authz` },
        },
      );
      expect(
        decision.status < 300 ? true : [decision.status, decision.body],
      ).toBe(true);
    }
    const [original] = await ds.query(
      'SELECT status, return_superseded_by_id FROM leave_requests WHERE id=$1',
      [source],
    );
    expect(original).toMatchObject({
      status: 'approved',
      return_superseded_by_id: extension.id,
    });
    const [ledger] = await ds.query(
      `SELECT COUNT(*)::int AS count, SUM(used_delta_days)::numeric::text AS days FROM leave_balance_transactions
      WHERE leave_request_id=$1 AND transaction_type='TAKEN'`,
      [extension.id],
    );
    expect(ledger.count).toBe(1);
    expect(Number(ledger.days)).toBe(2);
  });

  it('reassigns only an active approval and retains the prior actor in the audit log', async () => {
    const requestId = await id(
      `INSERT INTO leave_requests(company_id,employee_id,leave_type_id,leave_no,start_date,end_date,total_days,reason,
      created_by_company_user_id,status,current_approval_level,version) VALUES($1,$2,$3,$4,'2026-12-20','2026-12-20',1,'Routing sample',$5,'pending_department_manager',1,1) RETURNING id`,
      [co.A, emp.emp, coType, `REASSIGN-${suffix}`, cu.emp],
    );
    const approval = await id(
      `INSERT INTO leave_request_approvals(leave_request_id,approval_level,approval_cycle,approver_company_user_id,status) VALUES($1,1,1,$2,'pending') RETURNING id`,
      [requestId, cu.mgr],
    );
    const url = `/api/leave/requests/${requestId}/approvals/${approval}/reassign`;
    expect(
      (
        await as('mgr').post(url, {
          company_user_id: cu.hr2,
          reason: 'Manager is unavailable',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await as('hr').post(url, {
          company_user_id: cu.hrB,
          reason: 'Company mismatch',
        })
      ).status,
    ).toBe(400);
    const reassigned = await as('hr').post(url, {
      company_user_id: cu.hr2,
      reason: 'Manager is unavailable',
    });
    expect(reassigned.status).toBe(201);
    expect(reassigned.body.data ?? reassigned.body).toMatchObject({
      approver_company_user_id: cu.hr2,
    });
    const [audit] = await ds.query(
      `SELECT payload FROM leave_audit_logs WHERE leave_request_id = $1 AND action='leave_request.approval_reassigned'`,
      [requestId],
    );
    expect(audit.payload).toMatchObject({ previous: cu.mgr, next: cu.hr2 });
  });

  it('restricts company profile reads to authorized users in the active company', async () => {
    const path = '/api/employment-contracts/settings/company-profile';
    await as('hrB').get(path).expect(403);
    const result = await as('hr2')
      .get(`${path}?company_id=${co.B}`)
      .expect(200);
    expect(result.body).toMatchObject({
      company_name: `Http A ${suffix}`,
      legal: { registration_number: 'A-REGISTRAR' },
    });
    expect(result.body).not.toHaveProperty('contract_settings');
  });

  it('requires independent company and Finance decisions for a secondment handoff', async () => {
    const receivingEmployee = await id(
      `INSERT INTO employees(company_id, employee_no, first_name, last_name, gender,
      version, hire_date, employment_status, employment_type) VALUES($1,$2,'Host','Worker','female',1,'2020-01-01','active','full_time') RETURNING id`,
      [co.B, `HOST-${suffix}`],
    );
    const day = addDaysToDateOnly(payrollDates.payrollBusinessDate(), 1);
    const endpoint = '/api/intercompany-employment-handoffs';
    const submission = {
      source_employee_id: emp.emp,
      receiving_company_id: co.B,
      mode: 'SECONDMENT',
      effective_date: day,
      end_date: day,
      legal_employer_reference: 'A-REGISTRAR',
      reason: 'Temporary staffing assignment',
      evidence_reference: 'PRIVATE SOURCE AGREEMENT',
    };
    const options = await as('hr')
      .get(`${endpoint}/receiving-companies`)
      .expect(200);
    expect(options.body).toEqual([{ id: co.B, name: `Http B ${suffix}` }]);
    await as('hr')
      .post(endpoint, { ...submission, receiving_company_id: co.C })
      .expect(404);
    await as('hr')
      .post(endpoint, {
        ...submission,
        legal_employer_reference: 'B-REGISTRAR',
      })
      .expect(409);
    const created = await as('hr').post(endpoint, submission);
    expect(created.status).toBe(201);
    const handoff = created.body.data ?? created.body;
    const decision = (action: string) => ({
      action,
      evidence_reference: `EVIDENCE-${action}`,
    });
    expect(
      (
        await as('hr').post(
          `${endpoint}/${handoff.id}/decisions`,
          decision('APPROVE_SOURCE'),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await as('hr2').post(
          `${endpoint}/${handoff.id}/decisions`,
          decision('APPROVE_SOURCE'),
        )
      ).status,
    ).toBe(201);
    const inbox = await as('hrB').get(endpoint);
    expect(inbox.status).toBe(200);
    expect(JSON.stringify(inbox.body)).not.toContain(
      'PRIVATE SOURCE AGREEMENT',
    );
    const acceptance = {
      ...decision('ACCEPT_RECEIVING'),
      receiving_employee_id: receivingEmployee,
      legal_employer_reference: 'B-REGISTRAR',
    };
    await as('hrB')
      .post(`${endpoint}/${handoff.id}/decisions`, acceptance)
      .expect(409);
    await as('hrB')
      .post(`${endpoint}/${handoff.id}/decisions`, {
        ...acceptance,
        verified_same_person: true,
      })
      .expect(201);
    await as('hrB')
      .post(`${endpoint}/${handoff.id}/decisions`, acceptance)
      .expect(409);
    expect(
      (
        await as('financeA').post(
          `${endpoint}/${handoff.id}/decisions`,
          decision('COMPLETE'),
        )
      ).status,
    ).toBe(409);
    for (const who of ['financeA', 'financeB'])
      expect(
        (
          await as(who).post(`${endpoint}/${handoff.id}/decisions`, {
            ...decision('CONFIRM_FINANCE'),
            leave_disposition: 'Retained by source',
            loan_advance_disposition: 'No host obligations',
            wage_hold_disposition: 'Existing source policy',
            payroll_disposition: 'Source remains payroll employer',
          })
        ).status,
      ).toBe(201);
    const complete = () =>
      as('financeA').post(
        `${endpoint}/${handoff.id}/decisions`,
        decision('COMPLETE'),
      );
    const early = await complete();
    expect(early.status).toBe(409);
    expect(early.body.message).toContain(
      'The effective date has not been reached',
    );
    const cutover = jest
      .spyOn(payrollDates, 'payrollBusinessDate')
      .mockReturnValue(day);
    try {
      const calendar = await id(
        `INSERT INTO payroll_calendars(company_id,code,name,start_date,end_date,payment_day,cutoff_day,version)
         VALUES($1,'HOST-SECONDMENT','Host payroll',$2,$2,20,15,1) RETURNING id`,
        [co.B, day],
      );
      const hostEnrollment = await id(
        `INSERT INTO employee_payroll_enrollments(company_id,employee_id,calendar_id,salary_structure_code,payment_method,effective_from,status,version)
         VALUES($1,$2,$3,'HOST','BANK',$4,'APPROVED',1) RETURNING id`,
        [co.B, receivingEmployee, calendar, day],
      );
      const workflowPath = `${endpoint}/${handoff.id}/workflows`;
      const blocked = await as('financeA').get(workflowPath).expect(200);
      expect(blocked.body).toMatchObject({
        can_complete: false,
        blockers: [{ side: 'RECEIVING', kind: 'payroll' }],
      });
      expect(JSON.stringify(blocked.body)).not.toContain('Host payroll');
      await complete().then((response) => expect(response.status).toBe(409));
      await ds.query(
        `UPDATE employee_payroll_enrollments SET status = 'CANCELLED' WHERE id = $1`,
        [hostEnrollment],
      );
      const completed = await complete();
      expect(completed.status).toBe(201);
      expect(completed.body.data ?? completed.body).toMatchObject({
        status: 'COMPLETED',
      });
      const replay = await complete();
      expect(replay.status).toBe(201);
      expect(replay.body.data ?? replay.body).toEqual(
        completed.body.data ?? completed.body,
      );
      const recorded = await as('financeA').get(workflowPath).expect(200);
      expect(recorded.body).toMatchObject({
        archived: true,
        snapshot: { side: 'SOURCE', company_id: co.A, employee_id: emp.emp },
      });
      expect(recorded.body.snapshot.items).toContainEqual(
        expect.objectContaining({ kind: 'payroll', status: 'RETAINED' }),
      );
      await as('hrB').get(workflowPath).expect(403);
    } finally {
      cutover.mockRestore();
    }
    const [events] = await ds.query(
      `SELECT COUNT(*)::int AS count FROM employee_employment_events WHERE source_entity_type = 'INTERCOMPANY_HANDOFF' AND source_entity_id = $1`,
      [handoff.id],
    );
    expect(events.count).toBe(2);
    const links = await ds.query<{ person_id: string; employee_id: number }[]>(
      `SELECT person_id, employee_id FROM organization_person_employments WHERE organization_id = $1 ORDER BY employee_id`,
      [organization],
    );
    expect(links.map(({ employee_id }) => employee_id)).toEqual([
      emp.emp,
      receivingEmployee,
    ]);
    expect(links[0].person_id).toBe(links[1].person_id);
  });

  it.each([
    'SAME_EMPLOYER',
    'EMPLOYER_CHANGE',
    'SEPARATION_AND_REHIRE',
  ] as const)(
    'preserves each company record when completing %s',
    async (mode) => {
      const day = payrollDates.payrollBusinessDate();
      const priorDay = addDaysToDateOnly(day, -1);
      const requiresNewEmployment = mode !== 'SAME_EMPLOYER';
      const registration = requiresNewEmployment
        ? 'B-REGISTRAR'
        : 'A-REGISTRAR';
      const setBrand = (tagline: string) =>
        ds.query(`UPDATE companies SET metadata = $2::json WHERE id = $1`, [
          co.B,
          JSON.stringify({
            legal: {
              legal_name: 'Receiving employer',
              registration_number: registration,
            },
            contract_branding: { tagline },
          }),
        ]);
      await setBrand('Approved brand');
      const employee = (company: number, date: string) =>
        id(
          `INSERT INTO employees(company_id,employee_no,first_name,last_name,gender,version,hire_date,employment_status,employment_type)
         VALUES($1,$2,'Transfer','Fixture','female',1,$3,'active','full_time') RETURNING id`,
          [company, `TEST-${mode}`, date],
        );
      const source = await employee(co.A, '2020-01-01');
      const target = await employee(co.B, day);
      const branch = await id(
        'INSERT INTO branches (company_id,name) VALUES ($1,$2) RETURNING id',
        [co.B, `Branch ${mode}`],
      );
      await ds.query(
        'UPDATE employees SET primary_branch_id = $2 WHERE id = $1',
        [target, branch],
      );
      const endpoint = '/api/intercompany-employment-handoffs';
      const created = await as('hr')
        .post(endpoint, {
          source_employee_id: source,
          receiving_company_id: co.B,
          mode,
          effective_date: day,
          legal_employer_reference: 'A-REGISTRAR',
          evidence_reference: 'Approved movement',
          reason: 'Staffing',
        })
        .expect(201);
      const caseId = created.body.id as number;
      const path = `${endpoint}/${caseId}/decisions`;
      await as('hr2')
        .post(path, {
          action: 'APPROVE_SOURCE',
          evidence_reference: 'Source signoff',
        })
        .expect(201);
      const acceptance = {
        action: 'ACCEPT_RECEIVING',
        evidence_reference: 'Receiver signoff',
        receiving_employee_id: target,
        legal_employer_reference: registration,
        verified_same_person: true,
      };
      let separation: number | undefined;
      let contract: number | undefined;
      let obligationRecords:
        | { leave: number; settlement: number; loan: number; hold: number }
        | undefined;
      if (requiresNewEmployment) {
        await as('hrB').post(path, acceptance).expect(400);
        const signatory = await id(
          `INSERT INTO contract_signatories (company_id,employee_id,display_name,job_title,designated_by_company_user_id)
          VALUES ($1,$2,'Receiver Signatory','Director',$3) ON CONFLICT (company_id,employee_id) DO UPDATE SET display_name=EXCLUDED.display_name RETURNING id`,
          [co.B, emp.hrB, cu.hrB],
        );
        const snapshot = {
          values: {},
          legal: { registration_number: registration },
          signatory_name: 'Receiver Signatory',
        };
        contract = await id(
          `INSERT INTO employment_contracts(company_id,employee_id,version,contract_type,start_date,particulars,status,issued_by_company_user_id,assigned_signatory_id)
          VALUES ($1,$2,1,'PERMANENT',$3,$4::jsonb,'SIGNED',$5,$6) RETURNING id`,
          [
            co.B,
            target,
            day,
            JSON.stringify({ snapshot, snapshot_sha256: sha256Json(snapshot) }),
            cu.hrB,
            signatory,
          ],
        );
        const hash = 'f'.repeat(64);
        const document = await id(
          `INSERT INTO documents(company_id,entity_type,entity_id,module,document_type,title,file_name,original_file_name,file_path,metadata)
          VALUES ($1,'CONTRACT',$2,'CONTRACT','CONTRACT_FINAL','Signed','signed.pdf','signed.pdf','fixture/signed.pdf',$3::json) RETURNING id`,
          [co.B, contract, JSON.stringify({ sha256: hash })],
        );
        await ds.query(
          'UPDATE employment_contracts SET final_document_id = $2, final_sha256 = $3 WHERE id = $1',
          [contract, document, hash],
        );
        await as('hrB')
          .post(path, {
            ...acceptance,
            receiving_contract_id: contract,
            evidence_document_id: document,
          })
          .expect(409);
        separation = await id(
          `INSERT INTO offboarding_requests(company_id,employee_id,offboarding_code,title,offboarding_type,reason,notice_date,last_working_date,status,version,completed_at)
          VALUES ($1,$2,$3,'Source separation','resignation','Approved', $4,$4,'completed',1,now()) RETURNING id`,
          [co.A, source, `${mode}-${suffix}`, priorDay],
        );
        await ds.query(
          `UPDATE employees SET employment_status = 'resigned', exit_date = $2 WHERE id = $1`,
          [source, priorDay],
        );
        if (mode === 'EMPLOYER_CHANGE') {
          const sourceCalendar = await id(
            `INSERT INTO payroll_calendars(company_id,code,name,start_date,end_date,payment_day,cutoff_day,version)
             VALUES($1,'SOURCE-EXIT','Source calendar',$2,$2,20,15,1) RETURNING id`,
            [co.A, priorDay],
          );
          const sourcePeriod = await id(
            `INSERT INTO payroll_periods(company_id,calendar_id,sequence,code,name,start_date,end_date,cutoff_date,payment_date,version)
             VALUES($1,$2,1,'EXIT','Source exit',$3,$3,$3,$3,1) RETURNING id`,
            [co.A, sourceCalendar, priorDay],
          );
          await ds.query(
            `INSERT INTO employee_payroll_enrollments(company_id,employee_id,calendar_id,salary_structure_code,payment_method,effective_from,effective_to,status,version)
             VALUES($1,$2,$3,'SOURCE','BANK',$4,$4,'ENDED',1)`,
            [co.A, source, sourceCalendar, priorDay],
          );
          const policy = await id(
            `INSERT INTO payroll_exit_settlement_policies(company_id,effective_from,authority_reference,rules,prepared_by)
             VALUES($1,$2,'Fixture policy','{}'::jsonb,$3) RETURNING id`,
            [co.A, priorDay, cu.hr],
          );
          const settlement = await id(
            `INSERT INTO payroll_exit_settlements(company_id,case_id,employee_id,policy_id,period_id,revision,reference,route,exit_date,due_date,currency,net_amount,inputs,calculation,fingerprint,prepared_by)
             VALUES($1,$2,$3,$4,$5,1,'FIXTURE-EXIT','INDEPENDENT',$6,$6,'TZS',500000,'{}','{}',repeat('b',64),$7) RETURNING id`,
            [co.A, separation, source, policy, sourcePeriod, priorDay, cu.hr],
          );
          const leaveType = await id(
            `INSERT INTO leave_types(company_id,name,code) VALUES($1,'Fixture exit leave','TEST-X') RETURNING id`,
            [co.A],
          );
          const leave = await id(
            `INSERT INTO leave_exit_settlements(company_id,employee_id,leave_type_id,offboarding_request_id,exit_date,earned_to_exit_days,carried_forward_days,adjusted_days,used_days,deducted_days,settlement_days,status)
             VALUES($1,$2,$3,$4,$5,3,0,0,0,0,3,'draft') RETURNING id`,
            [co.A, source, leaveType, separation, priorDay],
          );
          const product = await id(
            `INSERT INTO employee_finance_products(company_id,product_type,code,name,minimum_amount,maximum_term_months,maximum_installment_percentage,eligibility_configuration,approval_configuration,effective_from,version)
             VALUES($1,'STAFF_LOAN','FIXTURE-LOAN','Source loan',10,12,50,'{}','{}',$2,1) RETURNING id`,
            [co.A, priorDay],
          );
          const application = await id(
            `INSERT INTO employee_finance_applications(company_id,employee_id,product_id,application_no,product_type,requested_amount,requested_term_months,purpose,eligibility_snapshot,eligibility_snapshot_hash,product_snapshot,product_snapshot_hash,employee_snapshot,created_by_company_user_id,version)
             VALUES($1,$2,$3,'FIXTURE-APP','STAFF_LOAN',350000,2,'Test loan','{}',repeat('a',64),'{}',repeat('b',64),'{}',$4,1) RETURNING id`,
            [co.A, source, product, cu.hr],
          );
          const loan = await id(
            `INSERT INTO employee_finance_accounts(company_id,employee_id,application_id,product_id,account_no,product_type,status,principal_amount,total_payable,outstanding_principal,outstanding_total,scheduled_monthly_installment,term_months,first_repayment_date,maturity_date,product_snapshot,agreement_snapshot,version)
             VALUES($1,$2,$3,$4,'FIXTURE-ACCOUNT','STAFF_LOAN','ACTIVE',350000,350000,350000,350000,175000,2,$5,$5,'{}','{}',1) RETURNING id`,
            [co.A, source, application, product, priorDay],
          );
          const hold = await id(
            `INSERT INTO payroll_wage_adjustments(company_id,employee_id,period_id,status,entry_mode,value,currency,reference,reason,authority_reference,requested_by,decided_by)
             VALUES($1,$2,$3,'APPROVED','AMOUNT',20000,'TZS','FIXTURE-HOLD','Test data','Fixture authority',$4,$5) RETURNING id`,
            [co.A, source, sourcePeriod, cu.hr, cu.financeA],
          );
          obligationRecords = { leave, settlement, loan, hold };
        }
      }
      const accepted = await as('hrB')
        .post(path, { ...acceptance, receiving_contract_id: contract })
        .expect(201);
      expect(accepted.body.receiving_placement.branch.id).toBe(branch);
      const finance = {
        action: 'CONFIRM_FINANCE',
        evidence_reference: 'Finance-only approval',
        leave_disposition: 'Source',
        loan_advance_disposition: 'Source',
        wage_hold_disposition: 'None',
        payroll_disposition: 'Approved cutoff',
      };
      if (requiresNewEmployment)
        await as('financeA').post(path, finance).expect(409);
      await as('financeA')
        .post(path, { ...finance, source_offboarding_id: separation })
        .expect(201);
      await as('financeB').post(path, finance).expect(201);
      const complete = {
        action: 'COMPLETE',
        evidence_reference: 'Payroll cutover complete',
      };
      await as('financeA').post(path, complete).expect(409);
      const calendar = await id(
        `INSERT INTO payroll_calendars(company_id,code,name,start_date,end_date,payment_day,cutoff_day,version)
        VALUES($1,$2,'Receiving payroll',$3,$3,20,15,1) RETURNING id`,
        [co.B, mode, day],
      );
      const enrollment = await id(
        `INSERT INTO employee_payroll_enrollments(company_id,employee_id,calendar_id,salary_structure_code,payment_method,effective_from,status,version)
        VALUES($1,$2,$3,'TEST','BANK',$4,'APPROVED',1) RETURNING id`,
        [co.B, target, calendar, day],
      );
      const overlapping = await id(
        `INSERT INTO employee_payroll_enrollments(company_id,employee_id,calendar_id,salary_structure_code,payment_method,effective_from,status,version)
         VALUES($1,$2,$3,'PREVIOUS','BANK',$4,'ACTIVE',1) RETURNING id`,
        [co.B, target, calendar, priorDay],
      );
      await as('financeA').post(path, complete).expect(409);
      await ds.query(
        "UPDATE employee_payroll_enrollments SET effective_to = $2, status = 'ENDED' WHERE id = $1",
        [overlapping, priorDay],
      );
      const workflowPath = `${endpoint}/${caseId}/workflows`;
      if (obligationRecords) {
        const { leave, settlement, loan, hold } = obligationRecords;
        const blocked = await as('financeA').get(workflowPath).expect(200);
        expect(blocked.body).toMatchObject({
          can_complete: false,
          blockers: [
            { side: 'SOURCE', kind: 'leave' },
            { side: 'SOURCE', kind: 'final_settlement' },
          ],
        });
        expect(blocked.body.snapshot.items).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              kind: 'loan_advance',
              status: 'RETAINED',
              records: [expect.objectContaining({ id: loan })],
            }),
            expect.objectContaining({
              kind: 'wage_hold',
              status: 'RETAINED',
              records: [expect.objectContaining({ id: hold })],
            }),
          ]),
        );
        expect(JSON.stringify(blocked.body)).not.toMatch(
          /350000|500000|Fixture authority/,
        );
        const localOnly = await as('financeB').get(workflowPath).expect(200);
        expect(localOnly.body.snapshot).toMatchObject({
          company_id: co.B,
          employee_id: target,
        });
        expect(localOnly.body.snapshot.items).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ kind: 'loan_advance', records: [] }),
            expect.objectContaining({ kind: 'wage_hold', records: [] }),
          ]),
        );
        await as('financeA').post(path, complete).expect(409);
        await ds.query(
          "UPDATE leave_exit_settlements SET status = 'final_settlement' WHERE id = $1",
          [leave],
        );
        await as('financeA').post(path, complete).expect(409);
        await ds.query(
          "UPDATE payroll_exit_settlements SET status = 'APPROVED', approved_by = $2, approved_at = now() WHERE id = $1",
          [settlement, cu.financeA],
        );
        const cleared = await as('financeA').get(workflowPath).expect(200);
        expect(cleared.body).toMatchObject({
          can_complete: true,
          blockers: [],
        });
      }
      await setBrand('New brand');
      await as('financeA').post(path, complete).expect(201);
      const receiving = await as('hrB').get(endpoint).expect(200);
      const record = (receiving.body as { id: number }[]).find(
        ({ id: value }) => value === caseId,
      );
      expect(record).toMatchObject({
        status: 'COMPLETED',
        employee_id: target,
        issuer: { tagline: 'Approved brand' },
        identity_verified: true,
      });
      expect(JSON.stringify(record)).not.toContain('Finance-only approval');
      expect(
        await ds.query(
          'SELECT company_id,employee_id,status FROM employee_payroll_enrollments WHERE id = $1',
          [enrollment],
        ),
      ).toEqual([
        { company_id: co.B, employee_id: target, status: 'APPROVED' },
      ]);
      expect(
        await ds.query(
          'SELECT company_id,employee_no FROM employees WHERE id = $1',
          [source],
        ),
      ).toEqual([{ company_id: co.A, employee_no: `TEST-${mode}` }]);
      if (obligationRecords) {
        const { settlement, loan, hold } = obligationRecords;
        const archive = await as('financeA').get(workflowPath).expect(200);
        expect(archive.body).toMatchObject({
          archived: true,
          snapshot: { company_id: co.A, employee_id: source },
        });
        await ds.query(
          "UPDATE payroll_exit_settlements SET status = 'IN_PAYMENT' WHERE id = $1",
          [settlement],
        );
        expect(
          (await as('financeA').get(workflowPath).expect(200)).body,
        ).toEqual(archive.body);
        expect(
          await ds.query(
            'SELECT company_id, employee_id, outstanding_total FROM employee_finance_accounts WHERE id = $1',
            [loan],
          ),
        ).toEqual([
          {
            company_id: co.A,
            employee_id: source,
            outstanding_total: '350000.00',
          },
        ]);
        expect(
          await ds.query(
            'SELECT company_id, employee_id, status FROM payroll_wage_adjustments WHERE id = $1',
            [hold],
          ),
        ).toEqual([
          { company_id: co.A, employee_id: source, status: 'APPROVED' },
        ]);
      }
    },
  );

  it('requires independent legal review and schedules a linked return for a temporary demotion', async () => {
    await person('legalA', 'A', [
      'employee_movements:legal-review',
      'employee_movements:read',
      'data_scope:company',
    ]);
    await person('appealA', 'A', [
      'employee_movements:appeal-review',
      'employee_movements:read',
      'data_scope:company',
    ]);
    await ds.query(
      `INSERT INTO employee_movement_policies(company_id,require_management_approval,allow_backdating,max_backdate_days)
      VALUES($1,false,false,30)`,
      [co.A],
    );
    const high = await id(
      `INSERT INTO employee_grades(company_id,code,name,level) VALUES($1,'G5','Grade five',5) RETURNING id`,
      [co.A],
    );
    const low = await id(
      `INSERT INTO employee_grades(company_id,code,name,level) VALUES($1,'G4','Grade four',4) RETURNING id`,
      [co.A],
    );
    await ds.query(`UPDATE employees SET grade_id = $1 WHERE id = $2`, [
      high,
      emp.peer,
    ]);
    await ds.query(
      `INSERT INTO employee_grade_histories(company_id,employee_id,grade_id,effective_from,status) VALUES($1,$2,$3,'2020-01-01','ACTIVE')`,
      [co.A, emp.peer, high],
    );
    const date = (offset: number) =>
      new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Africa/Dar_es_Salaam',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(new Date(Date.now() + offset * 86_400_000));
    const created = await as('hr').post('/api/employee-movements', {
      employee_id: emp.peer,
      movement_type: 'DEMOTION',
      title: 'Temporary grade change',
      reason: 'Approved test fixture',
      effective_date: date(0),
      new_grade_id: low,
      case_terms: {
        demotion_category: 'GRADE',
        legal_basis: 'Authorized grade and duties review',
        consultation_reference: 'HR-CONSULT-001',
        temporary_end_date: date(2),
      },
    });
    expect(created.status).toBe(201);
    const movement = created.body.data ?? created.body;
    const endpoint = `/api/employee-movements/${movement.id}`;
    expect((await as('hr').post(`${endpoint}/submit`)).status).toBe(201);
    const approved = await as('hr2').post(`${endpoint}/approve`);
    expect(approved.status).toBe(201);
    expect(approved.body.data ?? approved.body).toMatchObject({
      status: 'SCHEDULED',
    });
    expect((await as('hr').post(`${endpoint}/apply`)).status).toBe(409);
    expect(
      (
        await as('hr2').post(`${endpoint}/case-decisions`, {
          action: 'LEGAL_APPROVED',
          evidence_reference: 'LEGAL-001',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await as('legalA').post(`${endpoint}/case-decisions`, {
          action: 'LEGAL_APPROVED',
          evidence_reference: 'LEGAL-001',
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await as('emp').post(`/api/me/movements/${movement.id}/appeals`, {
          reason: 'Not my movement',
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await as('peer').post(`/api/me/movements/${movement.id}/appeals`, {
          reason: 'Please review the grade evidence',
        })
      ).status,
    ).toBe(201);
    expect((await as('hr').post(`${endpoint}/apply`)).status).toBe(409);
    expect(
      (
        await as('appealA').post(`${endpoint}/case-decisions`, {
          action: 'APPEAL_DISMISSED',
          evidence_reference: 'APPEAL-DECISION-001',
        })
      ).status,
    ).toBe(201);
    const applied = await as('hr').post(`${endpoint}/apply`);
    if (applied.status !== 201)
      throw new Error(
        `Movement apply returned ${applied.status}: ${JSON.stringify(applied.body)}`,
      );
    expect((await as('hr').post(`${endpoint}/apply`)).status).toBe(201);
    const [employee] = await ds.query(
      `SELECT grade_id FROM employees WHERE id = $1`,
      [emp.peer],
    );
    expect(employee.grade_id).toBe(low);
    const returns = await ds.query(
      `SELECT status, effective_date::text FROM employee_movements WHERE reverses_movement_id = $1`,
      [movement.id],
    );
    expect(returns).toEqual([{ status: 'SCHEDULED', effective_date: date(3) }]);
  });

  it('employee reads own request; a colleague is refused', async () => {
    expect(
      (await as('emp').get(`/api/leave/requests/${sickRequest}`)).status,
    ).toBe(200);
    expect(
      (await as('peer').get(`/api/leave/requests/${sickRequest}`)).status,
    ).toBe(403);
  });

  it('medical detail: employee and HR see it, the manager gets it redacted', async () => {
    const body = (who: string) =>
      as(who)
        .get(`/api/leave/requests/${sickRequest}`)
        .then((r) => r.body.data ?? r.body);
    expect((await body('emp')).medical_detail.sickness_nature).toBe('Malaria');
    expect((await body('hr')).medical_detail.sickness_nature).toBe('Malaria');
    const m = (await body('mgr')).medical_detail;
    expect(m).toMatchObject({
      sickness_nature: null,
      doctor_name: null,
      hospital_name: null,
      redacted: true,
    });
    expect(String(m.treatment_start_date)).toContain('2026-11-02');
  });

  it('manager cannot write medical detail', async () => {
    expect(
      (
        await as('mgr').patch(
          `/api/leave/requests/${sickRequest}/medical-detail`,
          { sickness_nature: 'x' },
        )
      ).status,
    ).toBe(403);
  });

  it('another company cannot see the request or its PDF', async () => {
    expect([403, 404]).toContain(
      (await as('hrB').get(`/api/leave/requests/${sickRequest}`)).status,
    );
    expect([403, 404]).toContain(
      (await as('hrB').get(`/api/leave/requests/${sickRequest}/pdf`)).status,
    );
    expect(
      (await as('peer').get(`/api/leave/requests/${sickRequest}/pdf`)).status,
    ).toBe(403);
  });

  it('employee cannot approve (no permission); rejection needs a reason', async () => {
    expect(
      (
        await as('emp').post(
          `/api/leave/requests/${sickRequest}/approval-action`,
          { action: 'APPROVE' },
        )
      ).status,
    ).toBe(403);
    const res = await as('mgr').post(
      `/api/leave/requests/${sickRequest}/approval-action`,
      { action: 'REJECT' },
    );
    expect(res.status).toBe(400);
  });

  it('encashment list is scoped; balance adjustment and reports need HR permissions', async () => {
    expect((await as('emp').get('/api/leave/encashments')).status).toBe(200);
    expect(
      (await as('emp').patch('/api/leave/balances/adjust', {})).status,
    ).toBe(403);
    expect(
      (await as('emp').get('/api/leave/reports/balances?format=json')).status,
    ).toBe(403);
    expect(
      (await as('hr').get('/api/leave/reports/balances?format=json')).status,
    ).toBe(200);
  });

  describe('comp-off API', () => {
    it('is disabled until HR approves a policy (four-eyes)', async () => {
      const body = { leave_type_id: coType, overtime_request_id: overtimeId };
      expect(
        (await as('emp').post('/api/leave/comp-off/credits', body)).status,
      ).toBe(400);
      await ds.query(
        `UPDATE leave_types SET comp_off_enabled=true WHERE id=$1`,
        [coType],
      );
      const eligibility = await as('emp').get(
        '/api/leave/comp-off/eligibility',
      );
      expect(eligibility.status).toBe(200);
      const t = (eligibility.body.data ?? eligibility.body).types.find(
        (x: { id: number }) => x.id === coType,
      );
      expect(t).toMatchObject({ earning_enabled: false });
      expect(
        (
          await as('emp').put('/api/leave/comp-off/policies', {
            leave_type_id: coType,
            hours_per_day: 8,
            requires_approval: true,
            expiry_days: 90,
          })
        ).status,
      ).toBe(403);
      const saved = await as('hr').put('/api/leave/comp-off/policies', {
        leave_type_id: coType,
        hours_per_day: 8,
        requires_approval: true,
        expiry_days: 90,
      });
      expect(saved.status).toBe(200);
      const policyId = (saved.body.data ?? saved.body).id;
      expect(
        (await as('emp').post('/api/leave/comp-off/credits', body)).status,
      ).toBe(400);
      expect(
        (
          await as('hr').post(
            `/api/leave/comp-off/policies/${policyId}/approve`,
          )
        ).status,
      ).toBe(403);
      expect([200, 201]).toContain(
        (
          await as('hr2').post(
            `/api/leave/comp-off/policies/${policyId}/approve`,
          )
        ).status,
      );
    });

    it('employee requests for own overtime only; manager approves; scoping holds', async () => {
      const own = await as('emp').post('/api/leave/comp-off/credits', {
        leave_type_id: coType,
        overtime_request_id: overtimeId,
      });
      expect(own.status).toBe(201);
      const creditId = (own.body.data ?? own.body).credit.id;
      expect(
        (
          await as('emp').post('/api/leave/comp-off/credits', {
            leave_type_id: coType,
            overtime_request_id: overtimeId,
            employee_id: emp.peer,
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await as('emp').post(
            `/api/leave/comp-off/credits/${creditId}/decision`,
            { approve: true },
          )
        ).status,
      ).toBe(403);
      expect(
        (
          await as('hrB').post(
            `/api/leave/comp-off/credits/${creditId}/decision`,
            { approve: true },
          )
        ).status,
      ).toBe(404);
      const pending = await as('mgr').get('/api/leave/comp-off/pending');
      expect(
        (pending.body.data ?? pending.body).map((c: { id: number }) => c.id),
      ).toContain(creditId);
      const approved = await as('mgr').post(
        `/api/leave/comp-off/credits/${creditId}/decision`,
        { approve: true },
      );
      expect([200, 201]).toContain(approved.status);
      expect((approved.body.data ?? approved.body).status).toBe('credited');
      expect(
        (
          await as('peer').get(
            `/api/leave/comp-off/credits?employee_id=${emp.emp}`,
          )
        ).status,
      ).toBe(403);
      const mine = await as('emp').get('/api/leave/comp-off/credits');
      expect(
        (mine.body.data ?? mine.body).map((c: { id: number }) => c.id),
      ).toEqual([creditId]);
      const other = await as('hrB').get('/api/leave/comp-off/credits');
      expect(other.body.data ?? other.body).toEqual([]);
      const history = await as('emp').get(
        `/api/leave/comp-off/credits/${creditId}/history`,
      );
      expect(history.status).toBe(200);
      expect(
        (history.body.data ?? history.body).audit.map(
          (a: { action: string }) => a.action,
        ),
      ).toEqual(
        expect.arrayContaining([
          'leave_comp_off.requested',
          'leave_comp_off.approved',
        ]),
      );
      expect(
        (
          await as('emp').post(
            `/api/leave/comp-off/credits/${creditId}/reverse`,
            { reason: 'Not allowed' },
          )
        ).status,
      ).toBe(403);
    });
  });
});
