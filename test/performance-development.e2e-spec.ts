import './setup-e2e';
import type { INestApplication } from '@nestjs/common';
import { generateKeyPairSync, sign } from 'node:crypto';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { hashPassword } from '../src/common/utils/hash.util';
import { createE2eApp } from './helpers/create-e2e-app';
import { TrainingRemindersService } from '../src/modules/hr/training/training-reminders.service';
import { payrollBusinessDate } from '../src/modules/hr/payroll/services/payroll-setup.helpers';
import { RewardHandoffService } from '../src/modules/hr/engagement/reward-handoff.service';
import { EngagementService } from '../src/modules/hr/engagement/engagement.service';
import { HrEvidencePollService } from '../src/modules/hr/shared/hr-evidence-poll.service';

function testIssuer() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    sign: (record: Record<string, unknown>) => {
      const bytes = Buffer.from(
        JSON.stringify({ issuedAt: new Date().toISOString(), ...record }),
      );
      return (
        bytes.toString('base64url') +
        '.' +
        sign(null, bytes, privateKey).toString('base64url')
      );
    },
  };
}

describe('Performance and development HTTP workflows', () => {
  let application: INestApplication;
  let db: DataSource;
  let http: ReturnType<typeof request>;
  const suffix = String(Date.now());
  const password = 'Development!2026';
  const accounts: Record<
    string,
    {
      companyId: number;
      employeeId: number;
      membership: number;
      userId: number;
      token: string;
    }
  > = {};
  const companies: number[] = [];
  let index = 0;
  const engagement = '/api/hr/engagement';
  const training = '/api/hr/training';
  const kpi = '/api/hr/kpi';
  const get = (who: string, path: string) =>
    http.get(path).set('Authorization', `Bearer ${accounts[who].token}`);
  const post = (who: string, path: string, body: unknown = {}) =>
    http
      .post(path)
      .set('Authorization', `Bearer ${accounts[who].token}`)
      .send(body as object);
  const id = async (sql: string, args: unknown[]) =>
    (await db.query<{ id: number }[]>(sql, args))[0].id;

  async function account(
    name: string,
    companyId: number,
    permissions: string[],
  ) {
    const number = ++index;
    const email = `${name}-${suffix}@example.test`;
    const userId = await id(
      `INSERT INTO users (user_no, first_name, last_name, phone, email, password, status, user_type, is_email_verified, auth_token_version)
      VALUES ($1,$2,'Test',$3,$4,$5,'active','COMPANY_USER',true,1) RETURNING id`,
      [
        `PD-${number}-${suffix}`,
        name,
        `+25574${number}${suffix.slice(-6)}`,
        email,
        await hashPassword(password),
      ],
    );
    const membership = await id(
      "INSERT INTO company_users (company_id,user_id,status,is_default) VALUES ($1,$2,'active',true) RETURNING id",
      [companyId, userId],
    );
    const employeeId = await id(
      `INSERT INTO employees (company_id,company_user_id,employee_no,first_name,last_name,gender,version,hire_date,employment_status,employment_type)
      VALUES ($1,$2,$3,$4,'Test','female',1,'2020-01-01','active','full_time') RETURNING id`,
      [companyId, membership, `PD-${number}`, name],
    );
    for (const permission of permissions) {
      await db.query(
        'INSERT INTO company_user_permissions (company_user_id,permission_id) SELECT $1,id FROM permissions WHERE name=$2',
        [membership, permission],
      );
    }
    const login = await http.post('/api/auth/login').send({ email, password });
    expect(login.body.access_token).toBeTruthy();
    accounts[name] = {
      companyId,
      employeeId,
      membership,
      userId,
      token: login.body.access_token,
    };
  }

  beforeAll(async () => {
    application = await createE2eApp();
    db = application.get(DataSource);
    http = request(application.getHttpServer() as App);
    for (const key of ['tz', 'other']) {
      const companyId = await id(
        "INSERT INTO companies (name, slug, status) VALUES ($1,$2,'active') RETURNING id",
        [`Performance ${key}`, `pd-${key}-${suffix}`],
      );
      companies.push(companyId);
    }
    const hr = [
      'data_scope:company',
      'engagement:configure',
      'engagement:nominate',
      'engagement:read',
      'engagement:review',
      'engagement:approve',
      'engagement:publish',
      'engagement:export',
      'training:configure',
      'training:manage',
      'training:approve',
      'training:verify',
      'training:certify',
      'training:export',
      'training:budget',
      'kpi:manage',
      'kpi:administer',
      'kpi:read',
      'kpi_reports:export',
      'kpi_assignments:create',
      'kpi_assignments:read',
      'kpi_assignments:update',
      'kpi_evaluations:hr-review',
      'kpi_evaluations:read-confidential',
    ];
    await account('maker', companies[0], hr);
    await account('reviewer', companies[0], hr);
    await account('approver', companies[0], [...hr, 'training:read-feedback']);
    await account('trainingFinance', companies[0], [
      'data_scope:company',
      'training:budget',
    ]);
    await account('learner', companies[0], [
      'data_scope:self',
      'engagement:own',
      'training:own',
      'kpi:self-service',
    ]);
    await account('finance', companies[0], [
      'data_scope:company',
      'engagement:finance',
      'engagement:reward-export',
    ]);
    await account('scheduler', companies[0], [
      'data_scope:company',
      'engagement:schedule',
      'engagement:configure',
      'payroll:inputs',
    ]);
    await account('inputApprover', companies[0], [
      'data_scope:company',
      'payroll:inputs-approve',
    ]);
    await account('panel', companies[0], [
      'data_scope:self',
      'kpi:self-service',
    ]);
    await account('outsider', companies[1], hr);
  }, 150_000);

  afterAll(async () => {
    await application?.close();
  });

  it('publishes an approved individual recognition and keeps its audit reason private', async () => {
    const category = await post('maker', `${engagement}/categories`, {
      kind: 'RECOGNITION',
      code: 'SERVICE',
      name: 'Customer service',
      description: 'Service recognition',
      effective_from: '2025-01-01',
      certificate_text: 'For excellent service',
    }).expect(201);
    const created = await post('maker', `${engagement}/cases`, {
      kind: 'RECOGNITION',
      category_id: category.body.id,
      title: 'Customer service recognition',
      reason: 'Confidential nomination',
      effective_date: '2025-04-15',
      visibility: 'COMPANY',
      recipients: [{ employee_id: accounts.learner.employeeId }],
    }).expect(201);
    const path = `${engagement}/cases/${created.body.id}/decisions`;
    const next = await post('maker', path, {
      action: 'SUBMIT',
      version: created.body.version,
    }).expect(201);
    const reviewed = await post('reviewer', path, {
      action: 'REVIEW',
      version: next.body.version,
    }).expect(201);
    await post('maker', path, {
      action: 'APPROVE',
      version: reviewed.body.version,
    }).expect(403);
    const approved = await post('approver', path, {
      action: 'APPROVE',
      version: reviewed.body.version,
    }).expect(201);
    const queued = await post('reviewer', path, {
      action: 'PUBLISH',
      version: approved.body.version,
      comment: 'Excellent customer service',
      announce_on: '2099-01-01',
    }).expect(201);
    expect(queued.body).toMatchObject({
      status: 'APPROVED',
      announceOn: '2099-01-01',
    });
    expect(
      JSON.stringify(
        (await get('learner', `${engagement}/my-cases`).expect(200)).body,
      ),
    ).not.toContain('Excellent customer service');
    await db.query(
      'UPDATE engagement_cases SET announce_on = $2::date WHERE id = $1',
      [created.body.id, payrollBusinessDate()],
    );
    const service = application.get(EngagementService);
    const executed = await Promise.all([
      service.publishScheduledAnnouncements(),
      service.publishScheduledAnnouncements(),
    ]);
    expect(executed.reduce((total, count) => total + count, 0)).toBe(1);
    const mine = await get('learner', `${engagement}/my-cases`).expect(200);
    const trend = await get(
      'maker',
      engagement +
        '/reports/json?kind=RECOGNITION&report=trend&from=2025-04-01&to=2025-04-30',
    ).expect(200);
    expect(trend.body.sections[0].rows).toContainEqual({
      Month: '2025-04',
      Type: 'RECOGNITION',
      Status: 'PUBLISHED',
      Cases: 1,
    });
    expect(JSON.stringify(mine.body)).toContain('Excellent customer service');
    expect(JSON.stringify(mine.body)).not.toContain('Confidential nomination');
    await get(
      'learner',
      `${engagement}/cases/${created.body.id}/certificate.pdf`,
    )
      .expect(200)
      .expect('Content-Type', /pdf/);
    await get(
      'outsider',
      `${engagement}/cases/${created.body.id}/certificate.pdf`,
    ).expect(404);
    await get('maker', `${engagement}/cases.csv?kind=RECOGNITION`)
      .expect(200)
      .expect('Content-Type', /csv/);
  });

  it('schedules recurring training with independent approval, budget control, and scoped access', async () => {
    const provider = await post('maker', `${training}/providers`, {
      name: 'Arusha Learning Centre',
    }).expect(201);
    const program = await post('maker', `${training}/programs`, {
      title: 'Customer service coaching',
      code: 'SVC-101',
      category: 'Customer service',
      objectives: 'Practise complaint resolution',
      providerId: provider.body.id,
      effectiveFrom: '2025-01-01',
      minimumAttendance: 75,
    }).expect(201);
    await post('outsider', `${training}/programs`, {
      title: 'Wrong provider',
      code: 'OUT-101',
      category: 'Training',
      objectives: 'Validate company scope',
      providerId: provider.body.id,
      effectiveFrom: '2025-01-01',
      minimumAttendance: 75,
    }).expect(404);
    const year = new Date().getUTCFullYear() + 1;
    const from = `${year}-02-01`;
    const to = `${year}-02-28`;
    const budget = await post('maker', `${training}/budgets`, {
      title: 'Development budget',
      startsOn: from,
      endsOn: to,
      currency: 'TZS',
      limit: '150000',
    }).expect(201);
    const session = await post('maker', `${training}/sessions`, {
      programId: program.body.id,
      startsAt: `${year}-02-08T09:00:00+03:00`,
      endsAt: `${year}-02-08T12:00:00+03:00`,
      delivery: 'ONLINE',
      trainer: 'Asha Mushi',
      venue: 'Training portal',
      capacity: 1,
      budgetId: budget.body.id,
      estimatedCost: '80000',
      occurrenceCount: 2,
      meetingUrl: 'https://learning.example.test/session',
    }).expect(201);
    expect(session.body).toHaveLength(2);
    const [first, second] = session.body;
    const page = `${training}/calendar?from=${from}&to=${to}&pageSize=1`;
    const firstPage = await get('maker', page + '&page=1').expect(200);
    const secondPage = await get('maker', page + '&page=2').expect(200);
    expect(firstPage.body).toMatchObject({
      page: 1,
      hasNext: true,
      rows: [{ id: first.id }],
    });
    expect(secondPage.body).toMatchObject({
      page: 2,
      hasNext: false,
      rows: [{ id: second.id }],
    });
    const firstPath = `${training}/sessions/${first.id}/decisions`;
    const secondPath = `${training}/sessions/${second.id}/decisions`;
    const submitted = await post('maker', firstPath, {
      action: 'SUBMIT',
      version: first.version,
    }).expect(201);
    await post('maker', firstPath, {
      action: 'APPROVE',
      version: submitted.body.version,
    }).expect(403);
    const approved = await post('reviewer', firstPath, {
      action: 'APPROVE',
      version: submitted.body.version,
    }).expect(201);
    await post('maker', secondPath, {
      action: 'RESCHEDULE',
      version: second.version,
      reason: 'Move session to the first occurrence',
      startsAt: `${year}-02-08T10:00:00+03:00`,
      endsAt: `${year}-02-08T11:00:00+03:00`,
    }).expect(409);
    const next = await post('maker', secondPath, {
      action: 'SUBMIT',
      version: second.version,
    }).expect(201);
    await post('reviewer', secondPath, {
      action: 'APPROVE',
      version: next.body.version,
    }).expect(409);
    const personal = await get(
      'learner',
      `${training}/my-calendar?from=${from}&to=${to}`,
    ).expect(200);
    expect(personal.body).toHaveLength(1);
    expect(personal.body[0]).not.toHaveProperty('meetingUrl');
    expect(personal.body[0]).not.toHaveProperty('estimatedCost');
    const outside = await get(
      'outsider',
      `${training}/calendar?from=${from}&to=${to}`,
    ).expect(200);
    expect(outside.body).toEqual([]);
    await post('learner', `${training}/sessions/${first.id}/request`).expect(
      409,
    );
    const companyId = accounts.maker.companyId;
    const shiftId = await id(
      `INSERT INTO shifts (company_id,name,code,shift_type,start_time,end_time,expected_work_minutes,minimum_work_minutes)
      VALUES ($1,'Training calendar shift','RECURRENCE-AM','FIXED','08:00','17:00',480,420) RETURNING id`,
      [companyId],
    );
    await id(
      `INSERT INTO workforce_schedule_entries (entry_kind,company_id,employee_id,shift_id,schedule_date,effective_from,effective_to)
      VALUES ('SHIFT_SCHEDULE',$1,$2,$3,$4,$4,$4) RETURNING id`,
      [companyId, accounts.learner.employeeId, shiftId, `${year}-02-08`],
    );
    await post('learner', `${training}/sessions/${first.id}/request`).expect(
      201,
    );
    const cancel = await post('maker', firstPath, {
      action: 'CANCEL',
      version: approved.body.version,
      reason: 'Provider cancelled',
    }).expect(201);
    expect(cancel.body.status).toBe('CANCELLED');
    await post('reviewer', secondPath, {
      action: 'APPROVE',
      version: next.body.version,
    }).expect(201);
    await get('maker', `${training}/report/xlsx?from=${from}&to=${to}`).expect(
      200,
    );
    await get('learner', `${training}/report/csv?from=${from}&to=${to}`).expect(
      403,
    );
  });

  it('generates a position KPI pending approval and preserves the approved target and acknowledgement', async () => {
    const { companyId, userId } = accounts.maker;
    const employee = accounts.learner.employeeId;
    const positionId = await id(
      "INSERT INTO positions (company_id,name,code,description) VALUES ($1,'Service Officer','SERVICE-OFFICER','Resolve customer issues') RETURNING id",
      [companyId],
    );
    await db.query(
      'UPDATE employees SET primary_position_id = $1, reports_to = $2 WHERE id = $3',
      [positionId, accounts.reviewer.employeeId, employee],
    );
    const periodId = await id(
      `INSERT INTO phase1a_kpi_periods (company_id,frequency,label,start_date,end_date,created_by)
      VALUES ($1,'monthly','January 2027','2027-01-01','2027-01-31',$2) RETURNING id`,
      [companyId, userId],
    );
    const definitionId = await id(
      `INSERT INTO phase1a_kpi_definitions (company_id,code,status,created_by)
      VALUES ($1,'CUSTOMER-SLA','published',$2) RETURNING id`,
      [companyId, userId],
    );
    await id(
      `INSERT INTO phase1a_kpi_definition_versions (company_id,definition_id,version,name,category,measurement_type,measurement_unit,direction,frequency,published_at,created_by)
      VALUES ($1,$2,1,'Complaints resolved within SLA','Customer service','percentage','%','higher','monthly',now(),$3) RETURNING id`,
      [companyId, definitionId, userId],
    );
    const templateId = await id(
      `INSERT INTO phase2_scorecard_templates (company_id,code,name,mode,items,status,created_by)
      VALUES ($1,'SVC-SCORE','Customer service scorecard','strategic',$2::jsonb,'published',$3) RETURNING id`,
      [companyId, JSON.stringify([{ definitionId, weight: '100' }]), userId],
    );
    await post('maker', `${kpi}/position-mappings`, {
      positionId,
      templateId,
      effectiveFrom: '2027-01-01',
      jobPurpose: 'Improve the resolution of customer issues',
      responsibilities: [
        {
          definitionId,
          responsibility: 'Triage customer complaints',
          deliverable: 'Resolve recorded tickets within SLA',
          target: { value: 95 },
        },
      ],
    }).expect(201);
    const body = { periodId, employeeIds: [employee] };
    await db.query(
      "UPDATE phase1a_kpi_definitions SET status = 'archived' WHERE id = $1",
      [definitionId],
    );
    expect(
      (
        await post('maker', `${kpi}/position-suggestions/preview`, body).expect(
          201,
        )
      ).body[0],
    ).toMatchObject({
      status: 'MAPPING_REVIEW_REQUIRED',
      reason: expect.stringContaining('no published version'),
    });
    await db.query(
      "UPDATE phase1a_kpi_definitions SET status = 'published' WHERE id = $1",
      [definitionId],
    );
    const preview = await post(
      'maker',
      `${kpi}/position-suggestions/preview`,
      body,
    ).expect(201);
    expect(preview.body[0]).toMatchObject({
      status: 'SUGGESTED',
      source: { target: { value: 95 } },
    });
    const submitted = await post(
      'maker',
      `${kpi}/position-suggestions`,
      body,
    ).expect(201);
    expect(submitted.body[0].status).toBe('pending_approval');
    const assignmentId = submitted.body[0].assignmentId;
    const duplicate = await post(
      'maker',
      `${kpi}/position-suggestions`,
      body,
    ).expect(201);
    expect(duplicate.body[0].status).toBe('EXISTS');
    await post(
      'learner',
      `${kpi}/me/assignments/${assignmentId}/acknowledge`,
    ).expect(404);
    await post('maker', `${kpi}/proposals/${assignmentId}/approve`, {
      expectedRevision: 1,
    }).expect(403);
    const approved = await post(
      'reviewer',
      `${kpi}/proposals/${assignmentId}/approve`,
      { expectedRevision: 1, target: { value: 96 } },
    ).expect(201);
    expect(approved.body).toMatchObject({
      status: 'active',
      currentTarget: { revision: 2, target: { value: 96 } },
    });
    const first = await post(
      'learner',
      `${kpi}/me/assignments/${assignmentId}/acknowledge`,
    ).expect(201);
    const repeated = await post(
      'learner',
      `${kpi}/me/assignments/${assignmentId}/acknowledge`,
    ).expect(201);
    expect(repeated.body.acknowledgedAt).toBe(first.body.acknowledgedAt);
    await post('outsider', `${kpi}/position-suggestions/preview`, body).expect(
      404,
    );
    for (const [kind, code] of [
      ['PROMOTION', 'PROM'],
      ['DEPARTMENT_TRANSFER', 'TRF'],
      ['DEMOTION', 'DEM'],
    ]) {
      const movement = await id(
        `INSERT INTO employee_movements (company_id,employee_id,movement_no,movement_type,title,reason,effective_date,current_snapshot,proposed_snapshot,snapshot_hash,version)
        VALUES ($1,$2,$3,$4,'Service desk reassignment','Verified development move','2027-01-03','{}','{}','fixture',1) RETURNING id`,
        [companyId, employee, code, kind],
      );
      await db.query(
        "UPDATE employee_movements SET status='APPLIED', applied_at = now() WHERE id=$1",
        [movement],
      );
    }
    const movements = await get(
      'maker',
      `${kpi}/position-suggestions/movements`,
    ).expect(200);
    expect(
      movements.body.filter(
        (row: { employeeId: number; sourceType: string }) =>
          row.employeeId === employee && row.sourceType === 'MOVEMENT',
      ),
    ).toHaveLength(3);
    expect(
      await db.query(
        "SELECT COUNT(*)::int AS count FROM phase1a_kpi_assignments WHERE company_id=$1 AND subject_type='employee' AND subject_id=$2",
        [companyId, employee],
      ),
    ).toEqual([{ count: 1 }]);
    const initiative = await post('maker', `${kpi}/initiatives`, {
      type: 'project',
      code: 'ARUSHA-SERVICE',
      name: 'Arusha service improvements',
      description: 'Reduce the time to resolve complaints',
      startDate: '2027-01-01',
    }).expect(201);
    const project = await post('maker', `${kpi}/assignments`, {
      definitionId,
      periodId,
      subjectType: 'project',
      subjectId: initiative.body.id,
      target: { value: 97 },
      managerEmployeeId: accounts.reviewer.employeeId,
    }).expect(201);
    expect(project.body.organizationSnapshot.subjectName).toBe(
      'Arusha service improvements',
    );
    expect(project.body.status).toBe('pending_approval');
    const projectReview = kpi + '/proposals/' + project.body.id + '/approve';
    await post('maker', projectReview, {
      expectedRevision: project.body.proposalRevision,
    }).expect(403);
    const projectApproval = await post('reviewer', projectReview, {
      expectedRevision: project.body.proposalRevision,
      target: { value: 98 },
    }).expect(201);
    expect(projectApproval.body.status).toBe('active');
    const scorecard = await post('maker', `${kpi}/scorecards`, {
      code: 'REPLACEMENT-SCORECARD',
      name: 'Service scorecard',
      subjectType: 'employee',
      subjectId: employee,
      periodId,
      mode: 'strategic',
      entries: [{ assignmentId, weight: '0', required: true }],
    }).expect(201);
    await post(
      'maker',
      `${kpi}/scorecards/${scorecard.body.id}/publish`,
    ).expect(201);
    const replacementRequest = {
      ...body,
      replacementReason: 'Review updated service responsibilities',
    };
    const replacementPreview = await post(
      'maker',
      kpi + '/position-suggestions/preview',
      replacementRequest,
    ).expect(201);
    expect(replacementPreview.body[0]).toMatchObject({
      status: 'REPLACEMENT_SUGGESTED',
      source: { replacesAssignmentId: assignmentId },
    });
    const replacement = await post(
      'maker',
      kpi + '/position-suggestions',
      replacementRequest,
    ).expect(201);
    const replacementId = replacement.body[0].assignmentId;
    const assignmentStatus = (id: number) =>
      db.query('SELECT status FROM phase1a_kpi_assignments WHERE id = $1', [
        id,
      ]);
    expect(await assignmentStatus(assignmentId)).toEqual([
      { status: 'active' },
    ]);
    await post('maker', kpi + '/proposals/' + replacementId + '/approve', {
      expectedRevision: 1,
    }).expect(403);
    await post('reviewer', kpi + '/proposals/' + replacementId + '/approve', {
      expectedRevision: 1,
    }).expect(201);
    expect(await assignmentStatus(assignmentId)).toEqual([
      { status: 'inactive' },
    ]);
    expect(await assignmentStatus(replacementId)).toEqual([
      { status: 'active' },
    ]);
    const draft = await get(
      'maker',
      `${kpi}/scorecards/${scorecard.body.id}`,
    ).expect(200);
    expect(draft.body).toMatchObject({
      status: 'draft',
      currentVersion: {
        version: 2,
        publishedAt: null,
        entries: [{ assignmentId: replacementId, weight: '0', required: true }],
      },
    });
    const original = await db.query(
      'SELECT published_at, entries FROM phase2_scorecard_versions WHERE scorecard_id=$1 AND version=1',
      [scorecard.body.id],
    );
    expect(original[0]).toMatchObject({
      published_at: expect.any(Date),
      entries: [{ assignmentId }],
    });
    await post(
      'maker',
      `${kpi}/scorecards/${scorecard.body.id}/publish`,
    ).expect(201);
    await get('learner', `${kpi}/initiatives`).expect(403);
  });

  it('posts verified training to attendance, restores it on correction, and certifies a passing outcome', async () => {
    const { companyId, employeeId } = accounts.learner;
    const activeDate = new Date(Date.now() + 7 * 86400000)
      .toISOString()
      .slice(0, 10);
    const trainingDate = new Date(Date.now() - 7 * 86400000)
      .toISOString()
      .slice(0, 10);
    const shiftId = await id(
      `INSERT INTO shifts (company_id,name,code,shift_type,start_time,end_time,expected_work_minutes,minimum_work_minutes)
      VALUES ($1,'Dar office shift','DAR-TRAIN','FIXED','08:00','17:00',480,420) RETURNING id`,
      [companyId],
    );
    // The shift must already have been effective on the historical session date.
    await db.query(
      `UPDATE workforce_configuration_versions SET effective_on=$3::date
       WHERE company_id=$1 AND kind='SHIFT' AND configuration_id=$2`,
      [companyId, shiftId, trainingDate],
    );
    for (const date of [activeDate, trainingDate]) {
      await id(
        `INSERT INTO workforce_schedule_entries (entry_kind,company_id,employee_id,shift_id,schedule_date,effective_from,effective_to)
        VALUES ('SHIFT_SCHEDULE',$1,$2,$3,$4,$4,$4) RETURNING id`,
        [companyId, employeeId, shiftId, date],
      );
    }
    const provider = await post('maker', `${training}/providers`, {
      name: 'Dar Safety Institute',
    }).expect(201);
    const program = await post('maker', `${training}/programs`, {
      title: 'Safe workplace orientation',
      code: 'SAFETY-101',
      category: 'Workplace safety',
      providerId: provider.body.id,
      effectiveFrom: '2025-01-01',
      objectives: 'Complete workplace orientation',
      minimumAttendance: 75,
      passMark: 70,
      certificateMonths: 12,
      mandatory: true,
    }).expect(201);
    const created = await post('maker', `${training}/sessions`, {
      programId: program.body.id,
      startsAt: `${activeDate}T09:00:00+03:00`,
      endsAt: `${activeDate}T12:00:00+03:00`,
      delivery: 'CLASSROOM',
      trainer: 'Asha Mushi',
      venue: 'Dar classroom',
      capacity: 1,
    }).expect(201);
    const session = created.body[0];
    const pending = await post(
      'maker',
      `${training}/sessions/${session.id}/decisions`,
      { action: 'SUBMIT', version: session.version },
    ).expect(201);
    await post('reviewer', `${training}/sessions/${session.id}/decisions`, {
      action: 'APPROVE',
      version: pending.body.version,
    }).expect(201);
    const leaveType = await id(
      "INSERT INTO leave_types (company_id,name,code) VALUES ($1,'Annual Leave','AL') RETURNING id",
      [companyId],
    );
    const leave = await id(
      `
      INSERT INTO leave_requests (company_id,employee_id,leave_type_id,leave_no,start_date,end_date,total_days,reason,
        created_by_company_user_id,version,status,duration_type,half_day_session)
      VALUES ($1,$2,$3,'TRN-LEAVE',$4,$4,0.5,'Approved afternoon leave',$5,1,'approved','HALF_DAY','FIRST_HALF') RETURNING id
    `,
      [companyId, employeeId, leaveType, activeDate, accounts.maker.membership],
    );
    await post('maker', `${training}/sessions/${session.id}/assignments`, {
      employeeIds: [employeeId],
    }).expect(409);
    await db.query(
      "UPDATE leave_requests SET half_day_session = 'SECOND_HALF' WHERE company_id = $1 AND id = $2",
      [companyId, leave],
    );
    const assigned = await post(
      'maker',
      `${training}/sessions/${session.id}/assignments`,
      { employeeIds: [employeeId] },
    ).expect(201);
    const person = assigned.body[0];
    expect(person).toMatchObject({ status: 'CONFIRMED', mandatory: true });
    // Move the scheduled fixture into the past so the same test can record actual attendance.
    await db.query(
      `UPDATE training_sessions SET starts_at=$1::timestamptz, ends_at=$2::timestamptz WHERE company_id=$3 AND id=$4`,
      [
        `${trainingDate}T09:00:00+03:00`,
        `${trainingDate}T12:00:00+03:00`,
        companyId,
        session.id,
      ],
    );
    const path = `${training}/participants/${person.id}/decisions`;
    const partial = await post('reviewer', path, {
      action: 'ATTENDANCE',
      version: person.version,
      verifiedFrom: `${trainingDate}T09:00:00+03:00`,
      verifiedTo: `${trainingDate}T10:00:00+03:00`,
    }).expect(201);
    expect(partial.body.status).toBe('PARTIAL');
    expect(
      await db.query(
        'SELECT status, metadata FROM attendance_business_trips WHERE id=$1',
        [partial.body.officialDutyId],
      ),
    ).toEqual([
      {
        status: 'approved',
        metadata: {
          training_participant_id: person.id,
          training_partial: true,
        },
      },
    ]);
    const corrected = await post('reviewer', path, {
      action: 'CORRECT',
      version: partial.body.version,
      reason: 'Signed attendance attendance record received',
    }).expect(201);
    expect(
      await db.query(
        'SELECT status FROM attendance_business_trips WHERE id=$1',
        [partial.body.officialDutyId],
      ),
    ).toEqual([{ status: 'cancelled' }]);
    const attended = await post('reviewer', path, {
      action: 'ATTENDANCE',
      version: corrected.body.version,
      verifiedFrom: `${trainingDate}T09:00:00+03:00`,
      verifiedTo: `${trainingDate}T12:00:00+03:00`,
    }).expect(201);
    const completed = await post('reviewer', path, {
      action: 'ASSESS',
      version: attended.body.version,
      score: 82,
    }).expect(201);
    expect(completed.body.status).toBe('COMPLETED');
    const learnerFeedback = await post('learner', path, {
      action: 'LEARNER_FEEDBACK',
      version: completed.body.version,
      reason: 'The drill was practical.',
      learnerSatisfaction: 5,
    }).expect(201);
    const managerFeedback = await post('reviewer', path, {
      action: 'MANAGER_FEEDBACK',
      version: learnerFeedback.body.version,
      reason: 'Verified task performance after the course.',
      baselineScore: 65,
      followupScore: 85,
    }).expect(201);
    expect(managerFeedback.body).not.toHaveProperty('managerFeedback');
    expect(managerFeedback.body).not.toHaveProperty('followupScore');
    const calendarPath =
      training + '/calendar?from=' + trainingDate + '&to=' + trainingDate;
    const budgetCalendar = await get('trainingFinance', calendarPath).expect(
      200,
    );
    const budgetSession = budgetCalendar.body.find(
      (entry: { id: number }) => entry.id === session.id,
    );
    expect(budgetSession).toMatchObject({
      participants: [],
      metrics: { completed: 1 },
    });
    const scopedCalendar = await get('reviewer', calendarPath).expect(200);
    const assessor = scopedCalendar.body.find(
      (entry: { id: number }) => entry.id === session.id,
    ).participants[0];
    expect(assessor).toMatchObject({
      hasManagerFeedback: true,
      assessmentScore: '82.00',
    });
    expect(assessor).not.toHaveProperty('learnerFeedback');
    const privateCalendar = await get('approver', calendarPath).expect(200);
    const privateSession = privateCalendar.body.find(
      (entry: { id: number }) => entry.id === session.id,
    );
    expect(privateSession.participants[0]).toMatchObject({
      baselineScore: '65.00',
      followupScore: '85.00',
      learnerSatisfaction: 5,
    });
    const sourcedKpi = await id(
      `
      WITH definition AS (
        INSERT INTO phase1a_kpi_definitions (company_id, code, status, created_by)
        VALUES ($1, 'VERIFIED-SAFETY', 'published', $2) RETURNING id
      ), version AS (
        INSERT INTO phase1a_kpi_definition_versions
          (company_id, definition_id, version, name, category, measurement_type, direction, frequency, published_at, created_by)
        SELECT $1, id, 1, 'Verified workplace training', 'Safety', 'numeric', 'higher', 'monthly', now(), $2 FROM definition
        RETURNING id
      ), period AS (
        INSERT INTO phase1a_kpi_periods (company_id, frequency, label, start_date, end_date, created_by)
        VALUES ($1, 'monthly', 'Workplace training reporting period', $4::date, $4::date + 29, $2) RETURNING id
      )
      INSERT INTO phase1a_kpi_assignments
        (company_id, definition_version_id, period_id, subject_type, subject_id, organization_snapshot, status, created_by)
      SELECT $1, version.id, period.id, 'employee', $3, '{"generation":{"trainingProgramCode":"SAFETY-101"}}', 'active', $2
      FROM version, period RETURNING id
    `,
      [companyId, accounts.maker.userId, employeeId, trainingDate],
    );
    const verifiedProgress =
      kpi + '/assignments/' + sourcedKpi + '/verified-training';
    expect(
      (await get('learner', verifiedProgress).expect(200)).body,
    ).toMatchObject({ value: null, evidence: [] });
    await post('maker', training + '/sessions/' + session.id + '/decisions', {
      action: 'FINISH',
      version: privateSession.version,
    }).expect(201);
    expect(
      (await get('learner', verifiedProgress).expect(200)).body,
    ).toMatchObject({
      programCode: 'SAFETY-101',
      value: 1,
      evidence: [{ id: person.id, trainingDate }],
    });
    await get('outsider', verifiedProgress).expect(404);
    const certificate = await post(
      'reviewer',
      `${training}/participants/${person.id}/certificates`,
    ).expect(201);
    expect(certificate.body.expiresOn).toBeTruthy();
    const reportBase =
      training +
      '/report/json?from=' +
      trainingDate +
      '&to=' +
      payrollBusinessDate();
    const hours = await get('maker', reportBase + '&report=hours').expect(200);
    expect(hours.body.sections[0].rows).toContainEqual({
      Employee: 'learner Test',
      Sessions: 1,
      Hours: 3,
    });
    const compliance = await get(
      'maker',
      reportBase + '&report=compliance',
    ).expect(200);
    expect(compliance.body.sections[0].rows).toContainEqual(
      expect.objectContaining({
        Employee: 'learner Test',
        Program: 'Safe workplace orientation',
        Status: 'COMPLIANT',
      }),
    );
    await get('maker', reportBase + '&report=effectiveness').expect(403);
    const effectiveness = await get(
      'approver',
      reportBase + '&report=effectiveness',
    ).expect(200);
    expect(effectiveness.body.sections[0].rows).toContainEqual(
      expect.objectContaining({
        Program: 'Safe workplace orientation',
        'Learner responses': 1,
        'Mean change (percentage points)': 20,
      }),
    );
    await get(
      'learner',
      `${training}/certificates/${certificate.body.id}/download`,
    )
      .expect(200)
      .expect('Content-Type', /pdf/);
    await get(
      'outsider',
      `${training}/certificates/${certificate.body.id}/download`,
    ).expect(404);
    await get('learner', `${training}/my-needs`).expect(200);
    const history = await get('learner', `${training}/my-history`).expect(200);
    expect(history.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: person.id,
          certificateId: certificate.body.id,
          status: 'COMPLETED',
        }),
      ]),
    );
    await get('outsider', `${training}/employees/${employeeId}/history`).expect(
      404,
    );
    await db.query(
      'UPDATE training_certificates SET expires_on = $1::date + 7 WHERE company_id = $2 AND id = $3',
      [payrollBusinessDate(), companyId, certificate.body.id],
    );
    const reminders = application.get(TrainingRemindersService);
    await reminders.run();
    await reminders.run();
    const notices = await db.query<Array<{ id: number }>>(
      `SELECT id FROM notifications WHERE company_id = $1
      AND receiver_company_user_id = $2 AND dedupe_key LIKE $3`,
      [
        companyId,
        accounts.learner.membership,
        `training:EXPIRY:${certificate.body.id}:%`,
      ],
    );
    expect(notices).toHaveLength(1);
  });

  it('requires a scoped credential review and rechecks renewed evidence', async () => {
    const { employeeId, companyId } = accounts.learner;
    const qualificationId = await id(
      `
      INSERT INTO employee_professional_qualifications
        (employee_id,country_of_residence,institution_name,programme_name,issuing_organization,issue_date,expiry_date)
      VALUES ($1,'Tanzania','Dar Safety Institute','Workplace safety licence','Example licensing authority',$2::date,$2::date + 30)
      RETURNING id`,
      [employeeId, payrollBusinessDate()],
    );
    const list = training + '/employees/' + employeeId + '/credentials';
    const review = list + '/' + qualificationId + '/reviews';
    const fields = {
      action: 'VERIFY',
      credentialType: 'LICENSE',
      issuerReference: 'REGISTER-TEST-104',
      evidenceReference: 'HRMS-TEST-EVIDENCE-104',
      renewalLeadDays: 30,
    };
    await post('learner', review, fields).expect(403);
    await post('outsider', review, fields).expect(404);
    const before = await get('reviewer', list).expect(200);
    expect(before.body).toContainEqual(
      expect.objectContaining({ id: qualificationId, status: 'UNVERIFIED' }),
    );
    const verified = await post('reviewer', review, fields).expect(201);
    const mine = await get('learner', training + '/my-credentials').expect(200);
    expect(mine.body).toContainEqual(
      expect.objectContaining({
        id: qualificationId,
        status: 'VERIFIED',
        evidenceReference: null,
      }),
    );
    await application.get(TrainingRemindersService).run();
    await application.get(TrainingRemindersService).run();
    const notices = await db.query(
      'SELECT id FROM notifications WHERE company_id = $1 AND dedupe_key LIKE $2',
      [companyId, 'training:CREDENTIAL:' + verified.body.id + ':%'],
    );
    expect(notices).toHaveLength(1);
    await db.query(
      'UPDATE employee_professional_qualifications SET expiry_date = expiry_date + 365, updated_at = now() WHERE id = $1',
      [qualificationId],
    );
    const changed = await get('reviewer', list).expect(200);
    expect(changed.body).toContainEqual(
      expect.objectContaining({ id: qualificationId, status: 'UNVERIFIED' }),
    );
    await post('reviewer', review, {
      ...fields,
      evidenceReference: 'HRMS-TEST-RENEWAL-104',
    }).expect(201);
    await post('reviewer', review, {
      ...fields,
      action: 'REVOKE',
      renewalLeadDays: undefined,
      reason: 'Issuer withdrew the licence.',
    }).expect(201);
    const revoked = await get('reviewer', list).expect(200);
    expect(revoked.body).toContainEqual(
      expect.objectContaining({ id: qualificationId, status: 'REVOKED' }),
    );
    const issuer = testIssuer();
    await post('maker', '/api/hr/evidence/providers', {
      purpose: 'CREDENTIAL',
      code: 'DAR-ISSUER',
      issuerName: 'Example licensing authority',
      publicKey: issuer.publicKey,
    }).expect(201);
    const [dates] = await db.query(
      'SELECT issue_date::text AS issue_date, expiry_date::text AS expiry_date FROM employee_professional_qualifications WHERE id = $1',
      [qualificationId],
    );
    const attestation = {
      purpose: 'CREDENTIAL',
      companyId,
      providerCode: 'DAR-ISSUER',
      reference: 'ISSUER-VERIFICATION-1',
      employeeId,
      qualificationId,
      issuer: 'Example licensing authority',
      issuerReference: fields.issuerReference,
      credentialType: 'LICENSE',
      status: 'VALID',
      issuedOn: dates.issue_date,
      expiresOn: dates.expiry_date,
    };
    const signedEvidence = issuer.sign(attestation);
    const appeal = {
      ...fields,
      evidenceReference: undefined,
      providerCode: 'DAR-ISSUER',
      signedEvidence,
    };
    const fromIssuer = await post('reviewer', review, appeal).expect(201);
    const replay = await post('reviewer', review, appeal).expect(201);
    expect(replay.body.id).toBe(fromIssuer.body.id);
    await post('reviewer', review, {
      ...appeal,
      signedEvidence: signedEvidence + '-invalid',
    }).expect(400);
    await post('reviewer', review, {
      ...appeal,
      signedEvidence: issuer.sign({
        ...attestation,
        issuer: 'Unrelated licensing authority',
        reference: 'WRONG-ISSUER',
      }),
    }).expect(400);
    await post('reviewer', review, {
      ...appeal,
      action: 'REVOKE',
      renewalLeadDays: undefined,
      reason: 'The issuer revoked the credential.',
      signedEvidence: issuer.sign({
        ...attestation,
        status: 'REVOKED',
        reference: 'ISSUER-REVOCATION-1',
      }),
    }).expect(201);
    await post('reviewer', review, {
      ...appeal,
      signedEvidence: issuer.sign({
        ...attestation,
        issuedAt: new Date(Date.now() - 3600_000).toISOString(),
        reference: 'OUTDATED-VERIFICATION',
      }),
    }).expect(409);
    const previous = process.env.HR_EVIDENCE_CONNECTIONS;
    process.env.HR_EVIDENCE_CONNECTIONS = JSON.stringify({
      'ISSUER-LOOKUP': {
        companyId,
        providerCode: 'DAR-ISSUER',
        purpose: 'CREDENTIAL',
        url: 'https://registry.example.test/verify',
      },
    });
    const issuerFetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          evidence: issuer.sign({
            ...attestation,
            reference: 'DIRECT-VERIFICATION',
          }),
        }),
      ),
    );
    try {
      await post('maker', '/api/hr/evidence/providers', {
        purpose: 'CREDENTIAL',
        code: 'DAR-ISSUER',
        issuerName: 'Example licensing authority',
        publicKey: issuer.publicKey,
        connectionCode: 'ISSUER-LOOKUP',
      }).expect(201);
      await post('outsider', review, {
        ...fields,
        providerCode: 'DAR-ISSUER',
        lookupIssuer: true,
      }).expect(404);
      expect(issuerFetch).not.toHaveBeenCalled();
      await post('reviewer', review, {
        ...fields,
        providerCode: 'DAR-ISSUER',
        lookupIssuer: true,
      }).expect(201);
      expect(issuerFetch).toHaveBeenCalledTimes(1);
      const requestBody = issuerFetch.mock.calls[0][1]?.body;
      if (typeof requestBody !== 'string')
        throw new Error('Expected a JSON request body');
      expect(JSON.parse(requestBody)).toMatchObject({
        companyId,
        qualificationId,
        issuerReference: fields.issuerReference,
      });
    } finally {
      issuerFetch.mockRestore();
      if (previous === undefined) delete process.env.HR_EVIDENCE_CONNECTIONS;
      else process.env.HR_EVIDENCE_CONNECTIONS = previous;
    }
  });

  it('imports signed daily KPI evidence once and returns the verified period result', async () => {
    const { companyId, employeeId } = accounts.learner;
    const date = payrollBusinessDate();
    const provider = testIssuer();
    const signed = provider.sign({
      purpose: 'KPI',
      companyId,
      providerCode: 'SERVICE-DATA',
      reference: 'CASES-001',
      employeeId,
      metricCode: 'VALID-CASES',
      observedOn: date,
      value: '12.5000',
    });
    const evidencePath = '/api/hr/evidence/kpi-observations';
    await post('maker', '/api/hr/evidence/providers', {
      purpose: 'KPI',
      code: 'SERVICE-DATA',
      publicKey: provider.publicKey,
    }).expect(201);
    await post('learner', evidencePath, {
      providerCode: 'SERVICE-DATA',
      evidence: signed,
    }).expect(403);
    await post('outsider', evidencePath, {
      providerCode: 'SERVICE-DATA',
      evidence: signed,
    }).expect(400);
    const definitionId = await id(
      `INSERT INTO phase1a_kpi_definitions (company_id, code, status, created_by)
      VALUES ($1,'VERIFIED-EXTERNAL','published',$2) RETURNING id`,
      [companyId, accounts.maker.userId],
    );
    const versionId = await id(
      `INSERT INTO phase1a_kpi_definition_versions
      (company_id,definition_id,version,name,category,measurement_type,direction,frequency,published_at,created_by)
      VALUES ($1,$2,1,'Recorded cases','Service','numeric','higher','monthly',now(),$3) RETURNING id`,
      [companyId, definitionId, accounts.maker.userId],
    );
    const periodId = await id(
      `INSERT INTO phase1a_kpi_periods (company_id,frequency,label,start_date,end_date,created_by)
      VALUES ($1,'monthly','Daily metric test',$2,$2,$3) RETURNING id`,
      [companyId, date, accounts.maker.userId],
    );
    const assignmentId = await id(
      `INSERT INTO phase1a_kpi_assignments
      (company_id,definition_version_id,period_id,subject_type,subject_id,organization_snapshot,status,created_by)
      VALUES ($1,$2,$3,'employee',$4,'{"generation":{"operationalSource":{"type":"EXTERNAL_DAILY_METRIC","providerCode":"SERVICE-DATA","metricCode":"VALID-CASES"}}}','active',$5) RETURNING id`,
      [companyId, versionId, periodId, employeeId, accounts.maker.userId],
    );
    const progress =
      kpi + '/assignments/' + assignmentId + '/verified-operational';
    expect((await get('learner', progress).expect(200)).body.value).toBeNull();
    const imported = await post('maker', evidencePath, {
      providerCode: 'SERVICE-DATA',
      evidence: signed,
    }).expect(201);
    expect(imported.body.recorded).toBe(true);
    expect(
      (
        await post('maker', evidencePath, {
          providerCode: 'SERVICE-DATA',
          evidence: signed,
        }).expect(201)
      ).body,
    ).toEqual({ id: imported.body.id, recorded: false });
    await post('maker', evidencePath, {
      providerCode: 'SERVICE-DATA',
      evidence: signed + '-bad',
    }).expect(400);
    expect((await get('learner', progress).expect(200)).body).toMatchObject({
      value: 12.5,
      evidence: [{ reference: 'CASES-001' }],
    });
    await get('outsider', progress).expect(404);
    await db.query(
      `UPDATE phase1a_kpi_assignments SET organization_snapshot =
      '{"generation":{"operationalSource":{"type":"ATTENDANCE_HOURS"}}}' WHERE company_id = $1 AND id = $2`,
      [companyId, assignmentId],
    );
    const attendancePeriod = await id(
      `INSERT INTO attendance_periods (company_id, start_date, end_date, status, snapshot_version)
      VALUES ($1,$2,$2,'APPROVED',1) RETURNING id`,
      [companyId, date],
    );
    await db.query(
      `INSERT INTO attendance_period_snapshots (period_id,version,employee_id,attendance_date,result)
      VALUES ($1,1,$2,$3,'{"work_minutes":450,"is_provisional":false}')`,
      [attendancePeriod, employeeId, date],
    );
    expect((await get('learner', progress).expect(200)).body.value).toBeNull();
    await db.query(
      "UPDATE attendance_periods SET status = 'LOCKED' WHERE id = $1",
      [attendancePeriod],
    );
    expect((await get('learner', progress).expect(200)).body).toMatchObject({
      value: 7.5,
      evidence: [{ id: attendancePeriod + ':1:' + date }],
    });

    await db.query(
      'UPDATE phase1a_kpi_assignments SET manager_employee_id = $2 WHERE id = $1',
      [assignmentId, accounts.reviewer.employeeId],
    );
    await db.query(
      `INSERT INTO phase1a_kpi_target_revisions (company_id, assignment_id, revision, target, changed_by)
      VALUES ($1,$2,1,'{"value":20}',$3)`,
      [companyId, assignmentId, accounts.maker.userId],
    );
    const courseProvider = await post('maker', `${training}/providers`, {
      name: 'Service Quality Academy',
    }).expect(201);
    const course = await post('maker', `${training}/programs`, {
      code: 'CASE-COACHING',
      title: 'Service case coaching',
      category: 'Operations',
      providerId: courseProvider.body.id,
      effectiveFrom: date,
      minimumAttendance: 75,
      objectives: 'Improve verified case resolution.',
      gapRules: [
        { type: 'KPI', code: 'VERIFIED-EXTERNAL', minimumPercent: 80 },
      ],
    }).expect(201);
    const result = await post('learner', `${kpi}/achievements`, {
      assignmentId,
      actual: 12.5,
    }).expect(201);
    const submitted = await post(
      'learner',
      `${kpi}/achievements/${result.body.id}/submit`,
      { rowVersion: result.body.current.rowVersion },
    ).expect(201);
    const recommendation = async () =>
      (await get('maker', `${training}/needs`).expect(200)).body.find(
        (row: { programId: number }) => row.programId === course.body.id,
      );
    expect(await recommendation()).toBeUndefined();
    const approved = await post(
      'reviewer',
      `${kpi}/achievements/${result.body.id}/approve`,
      { rowVersion: submitted.body.current.rowVersion },
    ).expect(201);
    const sourceKey = `ACHIEVEMENT:${approved.body.current.id}:VERIFIED-EXTERNAL`;
    expect(await recommendation()).toMatchObject({
      employeeId,
      programId: course.body.id,
      status: 'GAP_REVIEW',
      sourceKey,
    });
    await post('reviewer', `${training}/needs/decisions`, {
      employeeId,
      programId: course.body.id,
      sourceKey,
      decision: 'APPROVED',
      reason: 'Practise case resolution and record the outcomes.',
    }).expect(201);
    expect(
      (await get('learner', `${training}/my-needs`).expect(200)).body,
    ).toContainEqual(
      expect.objectContaining({ sourceKey, status: 'APPROVED' }),
    );
  });

  it('polls signed KPI pages on schedule and retains the cursor on validation failure', async () => {
    const { companyId, employeeId } = accounts.learner;
    const signer = testIssuer();
    const date = payrollBusinessDate();
    const signed = signer.sign({
      companyId,
      employeeId,
      purpose: 'KPI',
      providerCode: 'WORK-QUEUE',
      metricCode: 'CASES',
      reference: 'SERVICE-QUEUE-001',
      observedOn: date,
      value: '18',
    });
    const previous = process.env.HR_EVIDENCE_CONNECTIONS;
    process.env.HR_EVIDENCE_CONNECTIONS = JSON.stringify({
      'OPERATIONS-FEED': {
        companyId,
        providerCode: 'WORK-QUEUE',
        purpose: 'KPI',
        url: 'https://operations.example.test/observations',
      },
    });
    const body = {
      purpose: 'KPI',
      code: 'WORK-QUEUE',
      publicKey: signer.publicKey,
      connectionCode: 'OPERATIONS-FEED',
    };
    const fetch = jest.spyOn(globalThis, 'fetch');
    try {
      await post('outsider', '/api/hr/evidence/providers', body).expect(400);
      await post('maker', '/api/hr/evidence/providers', body).expect(201);
      fetch.mockResolvedValueOnce(
        new Response(
          JSON.stringify({ observations: [signed], nextCursor: 'daily-1' }),
        ),
      );
      await application.get(HrEvidencePollService).run();
      expect(fetch).toHaveBeenCalledTimes(1);
      const requestBody = fetch.mock.calls[0][1]?.body;
      if (typeof requestBody !== 'string')
        throw new Error('Expected a JSON request body');
      expect(JSON.parse(requestBody)).toMatchObject({
        companyId,
        cursor: null,
      });
      expect(
        await db.query(
          'SELECT count(*)::int AS count FROM kpi_external_observations WHERE company_id=$1 AND provider_code=$2',
          [companyId, body.code],
        ),
      ).toEqual([{ count: 1 }]);
      const api = '/api/hr/development/kpi-connections/WORK-QUEUE/sync';
      await post('learner', api).expect(403);
      fetch.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            observations: [signed + 'tampered'],
            nextCursor: 'daily-2',
          }),
        ),
      );
      expect((await post('maker', api).expect(201)).body).toEqual({
        status: 'RETRY',
      });
      expect(
        await db.query(
          `SELECT poll_cursor FROM hr_evidence_providers WHERE company_id=$1 AND code=$2`,
          [companyId, body.code],
        ),
      ).toEqual([{ poll_cursor: 'daily-1' }]);
      fetch.mockResolvedValueOnce(
        new Response(
          JSON.stringify({ observations: [signed], nextCursor: 'daily-2' }),
        ),
      );
      expect((await post('maker', api).expect(201)).body).toEqual({
        status: 'SYNCED',
        imported: 0,
      });
      expect(
        await db.query(
          `SELECT poll_cursor FROM hr_evidence_providers WHERE company_id=$1 AND code=$2`,
          [companyId, body.code],
        ),
      ).toEqual([{ poll_cursor: 'daily-2' }]);
    } finally {
      fetch.mockRestore();
      if (previous === undefined) delete process.env.HR_EVIDENCE_CONNECTIONS;
      else process.env.HR_EVIDENCE_CONNECTIONS = previous;
    }
  });

  it('shares template versions and consolidated reports only across authorized company memberships', async () => {
    const { companyId, userId } = accounts.maker;
    const target = accounts.outsider.companyId;
    const development = '/api/hr/development';
    const date = payrollBusinessDate();
    const filters = `from=${date.slice(0, 4)}-01-01&to=${date}`;
    const templateId = await id(
      `INSERT INTO phase1a_kpi_templates
      (company_id, code, name, category, measurement_type, direction, frequency, status, created_by)
      VALUES ($1,'QUALITY-RESPONSE','Service quality response','Operations','numeric','higher','monthly','published',$2) RETURNING id`,
      [companyId, userId],
    );
    await post('maker', `${development}/templates`, {
      kind: 'KPI',
      templateId,
      companyIds: [target],
    }).expect(403);
    await get(
      'maker',
      `${development}/overview?${filters}&companyId=${target}`,
    ).expect(403);
    const membership = await id(
      `INSERT INTO company_users (company_id, user_id, status, is_default)
      VALUES ($1,$2,'active',false) RETURNING id`,
      [target, userId],
    );
    await db.query(
      `INSERT INTO company_user_permissions (company_user_id, permission_id) SELECT $1,id FROM permissions
      WHERE name IN ('kpi:administer', 'kpi:read', 'kpi_reports:export', 'data_scope:company')`,
      [membership],
    );
    const shared = await post('maker', `${development}/templates`, {
      kind: 'KPI',
      templateId,
      companyIds: [target],
    }).expect(201);
    expect(
      (await get('outsider', `${development}/templates`).expect(200)).body
        .templates,
    ).toContainEqual(
      expect.objectContaining({ id: shared.body.id, version: 1 }),
    );
    const adopt = `${development}/templates/${shared.body.id}/adoptions`;
    await post('learner', adopt, { code: 'LOCAL-QUALITY' }).expect(403);
    const adopted = await post('outsider', adopt, {
      code: 'LOCAL-QUALITY',
      name: 'Quality response local draft',
    }).expect(201);
    expect(
      (await post('outsider', adopt, { code: 'LOCAL-QUALITY' }).expect(201))
        .body,
    ).toEqual(adopted.body);
    expect(
      await db.query(
        'SELECT code, status, company_id FROM phase1a_kpi_templates WHERE id=$1',
        [adopted.body.templateId],
      ),
    ).toEqual([{ code: 'LOCAL-QUALITY', status: 'draft', company_id: target }]);
    const versionTwo = await post('maker', `${development}/templates`, {
      kind: 'KPI',
      templateId,
      companyIds: [target],
    }).expect(201);
    expect(versionTwo.body.version).toBe(2);
    await post(
      'maker',
      `${development}/templates/${versionTwo.body.id}/withdraw`,
    ).expect(201);
    await post(
      'outsider',
      `${development}/templates/${versionTwo.body.id}/adoptions`,
      { code: 'LOCAL-QUALITY-2' },
    ).expect(404);

    const appraisalId = await id(
      `INSERT INTO phase4_evaluation_templates (company_id, code, created_by)
      VALUES ($1,'BRANCH-APPRAISAL',$2) RETURNING id`,
      [companyId, userId],
    );
    const scoring = {
      competencies: [{ code: 'SERVICE', name: 'Customer communication' }],
      scale: [
        { value: 1, label: 'Developing' },
        { value: 2, label: 'Proficient' },
      ],
      requireHrReview: true,
    };
    await db.query(
      `INSERT INTO phase4_evaluation_template_versions (company_id, template_id, version, name, config, created_by, published_at)
      VALUES ($1,$2,1,'Branch performance appraisal',$3,$4,now())`,
      [companyId, appraisalId, scoring, userId],
    );
    const sharedAppraisal = await post('maker', `${development}/templates`, {
      kind: 'APPRAISAL',
      templateId: appraisalId,
      companyIds: [target],
    }).expect(201);
    const adoptedAppraisal = await post(
      'outsider',
      `${development}/templates/${sharedAppraisal.body.id}/adoptions`,
      { code: 'LOCAL-APPRAISAL' },
    ).expect(201);
    expect(
      await db.query(
        'SELECT config, published_at FROM phase4_evaluation_template_versions WHERE company_id=$1 AND template_id=$2',
        [target, adoptedAppraisal.body.templateId],
      ),
    ).toEqual([{ config: scoring, published_at: null }]);

    const overview = await get(
      'maker',
      `${development}/overview?${filters}`,
    ).expect(200);
    expect(
      overview.body.companies
        .map((row: { companyId: number }) => row.companyId)
        .sort(),
    ).toEqual([companyId, target].sort());
    const own = overview.body.companies.find(
      (row: { companyId: number }) => row.companyId === companyId,
    );
    expect(own.sections.map((row: { title: string }) => row.title)).toEqual(
      expect.arrayContaining([
        'KPI overview',
        'Performance overview',
        'Recognition and awards overview',
        'Training overview',
      ]),
    );
    expect(JSON.stringify(overview.body)).not.toMatch(
      /Confidential|recipientId|employeeId/,
    );
    await get('learner', `${development}/overview?${filters}`).expect(403);
    await get(
      'outsider',
      `${development}/overview?${filters}&companyId=${companyId}`,
    ).expect(403);
    const report = await get(
      'maker',
      `${development}/overview/csv?${filters}&area=kpi`,
    ).expect(200);
    expect(report.text).toContain('KPI overview');
    await get('maker', `${development}/overview/xlsx?${filters}&area=training`)
      .expect(200)
      .expect('Content-Type', /spreadsheet/);
    await get(
      'maker',
      `${development}/overview/pdf?${filters}&area=recognition`,
    )
      .expect(200)
      .expect('Content-Type', /pdf/);
    const finance = await get(
      'finance',
      `${development}/overview?${filters}&area=rewards`,
    ).expect(200);
    expect(finance.body.companies[0].sections[0].title).toBe('Reward overview');
  });

  it('keeps additional assessment, appeal and approved improvement-plan evidence scoped', async () => {
    const { companyId, employeeId } = accounts.learner;
    const maker = accounts.maker.userId;
    const reviewDate = '2027-03-31';
    const period = await id(
      `INSERT INTO phase1a_kpi_periods (company_id,frequency,label,start_date,end_date,created_by)
      VALUES ($1,'monthly','February review','2027-02-01','2027-02-28',$2) RETURNING id`,
      [companyId, maker],
    );
    const config = {
      competencies: [{ code: 'SERVICE', name: 'Customer service' }],
      scale: [
        { value: 1, label: 'Improvement' },
        { value: 5, label: 'Excellent' },
      ],
      requireHrReview: true,
      sectionWeights: { kpi: 60, competency: 40 },
      compositeRatingBands: [{ from: 0, to: 100, label: 'Result' }],
    };
    const template = await id(
      "INSERT INTO phase4_evaluation_templates (company_id,code,created_by) VALUES ($1,'APPRAISAL',$2) RETURNING id",
      [companyId, maker],
    );
    const version = await id(
      `INSERT INTO phase4_evaluation_template_versions (company_id,template_id,version,name,config,published_at,created_by)
      VALUES ($1,$2,1,'Annual appraisal',$3::jsonb,now(),$4) RETURNING id`,
      [companyId, template, JSON.stringify(config), maker],
    );
    const cycle = await id(
      `INSERT INTO phase4_evaluation_cycles (company_id,code,name,frequency,period_id,template_version_id,start_date,end_date,created_by)
      VALUES ($1,'SERVICE-EVAL','Service evaluation','monthly',$2,$3,'2027-02-01','2027-02-28',$4) RETURNING id`,
      [companyId, period, version, maker],
    );
    const scorecard = await id(
      `INSERT INTO phase2_scorecards (company_id,code,subject_type,subject_id,period_id,organization_snapshot,created_by)
      VALUES ($1,'SERVICE-APPRAISAL','employee',$2,$3,'{}',$4) RETURNING id`,
      [companyId, employeeId, period, maker],
    );
    const evaluation = await id(
      `INSERT INTO phase4_evaluations (company_id,cycle_id,employee_id,manager_employee_id,hr_reviewer_company_user_id,scorecard_id,template_version_id,organization_snapshot,created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,'{}',$8) RETURNING id`,
      [
        companyId,
        cycle,
        employeeId,
        accounts.reviewer.employeeId,
        accounts.maker.membership,
        scorecard,
        version,
        maker,
      ],
    );
    const path = `${kpi}/evaluations/${evaluation}`;
    await post('maker', `${path}/additional-evaluators`, {
      employeeId: accounts.panel.employeeId,
      weight: 25,
    }).expect(201);
    await get('panel', `${kpi}/evaluations/additional-assessments`).expect(200);
    await post('learner', `${path}/additional-assessments`, {
      ratings: { SERVICE: 5 },
    }).expect(404);
    await post('panel', `${path}/additional-assessments`, {
      ratings: { SERVICE: 3 },
    }).expect(400);
    await post('panel', `${path}/additional-assessments`, {
      ratings: { SERVICE: 5 },
    }).expect(201);
    await post('panel', `${path}/additional-assessments`, {
      ratings: { SERVICE: 5 },
    }).expect(409);
    await db.query(
      `UPDATE phase4_evaluations SET status = 'approved' WHERE company_id = $1 AND id = $2`,
      [companyId, evaluation],
    );
    await post('approver', `${path}/development`, {
      action: 'CALIBRATION',
      notes: 'Confidential calibration evidence',
    }).expect(201);
    await db.query(
      `UPDATE phase4_evaluations SET status = 'finalized', finalized_at = now(), ack_status = 'disputed', ack_at = now(), hr_comment = 'Confidential HR evidence',
      final_snapshot = jsonb_build_object('finalizedBy', $3::int, 'hrComment', 'Confidential HR evidence',
        'scorecard', jsonb_build_object('entries', jsonb_build_array(jsonb_build_object(
          'definitionId', (SELECT id FROM phase1a_kpi_definitions WHERE company_id = $1 AND code = 'CUSTOMER-SLA'),
          'approvedRevisionId', 18, 'achievement', '64.5'))),
        'composite', '{"competencyScaleMaximum":5,"criteria":[{"code":"SERVICE","rating":2}]}'::jsonb)
      WHERE company_id = $1 AND id = $2`,
      [companyId, evaluation, maker],
    );
    const personal = await get('learner', path).expect(200);
    const provider = await post('maker', training + '/providers', {
      name: 'Service coaching centre',
    }).expect(201);
    const gapProgram = await post('maker', training + '/programs', {
      code: 'SERVICE-CLINIC',
      title: 'Service recovery clinic',
      category: 'Customer service',
      objectives: 'Practise customer complaint resolution',
      providerId: provider.body.id,
      effectiveFrom: '2025-01-01',
      minimumAttendance: 75,
      gapRules: [
        { type: 'COMPETENCY', code: 'SERVICE', minimumPercent: 70 },
        { type: 'KPI', code: 'CUSTOMER-SLA', minimumPercent: 80 },
      ],
    }).expect(201);
    const proposedNeeds = await get('maker', training + '/needs').expect(200);
    const gap = proposedNeeds.body.find(
      ({ programId, sourceType }: { programId: number; sourceType: string }) =>
        programId === gapProgram.body.id && sourceType === 'COMPETENCY',
    );
    expect(gap).toMatchObject({
      employeeId,
      sourceType: 'COMPETENCY',
      status: 'GAP_REVIEW',
    });
    expect(proposedNeeds.body).toContainEqual(
      expect.objectContaining({
        employeeId,
        programId: gapProgram.body.id,
        sourceType: 'KPI',
        status: 'GAP_REVIEW',
      }),
    );
    expect(
      (await get('learner', training + '/my-needs').expect(200)).body,
    ).not.toContainEqual(
      expect.objectContaining({ programId: gapProgram.body.id }),
    );
    const decision = {
      employeeId,
      programId: gapProgram.body.id,
      sourceKey: gap.sourceKey,
      decision: 'APPROVED',
      reason: 'Approved coaching intervention for the finalized assessment',
    };
    await post('outsider', training + '/needs/decisions', decision).expect(404);
    await post('maker', training + '/needs/decisions', decision).expect(201);
    await post('maker', training + '/needs/decisions', decision).expect(409);
    expect(
      (await get('learner', training + '/my-needs').expect(200)).body,
    ).toContainEqual(
      expect.objectContaining({
        programId: gapProgram.body.id,
        status: 'APPROVED',
      }),
    );
    expect(JSON.stringify(personal.body)).not.toContain(
      'Confidential HR evidence',
    );
    expect(JSON.stringify(personal.body)).not.toContain(
      'Confidential calibration evidence',
    );
    await get('outsider', `${path}/development`).expect(404);
    const filed = await post('learner', `${path}/development`, {
      action: 'OPEN_APPEAL',
      notes: 'Please review the submitted work record',
    }).expect(201);
    const appealId = filed.body.rows.find(
      (row: { action: string }) => row.action === 'OPEN_APPEAL',
    ).id;
    await post('maker', `${path}/development`, {
      action: 'RESOLVE_APPEAL',
      relatedId: appealId,
      notes: 'Reviewer conflict',
      outcome: 'UPHELD',
    }).expect(403);
    await post('approver', `${path}/development`, {
      action: 'RESOLVE_APPEAL',
      relatedId: appealId,
      notes: 'Review the evidence in an amendment',
      outcome: 'REVIEW_REQUIRED',
    }).expect(201);
    const proposed = await post('reviewer', `${path}/development`, {
      action: 'PROPOSE_PLAN',
      dueOn: reviewDate,
      notes: 'Complete two coached service observations',
    }).expect(201);
    const planId = proposed.body.rows.find(
      (row: { action: string }) => row.action === 'PROPOSE_PLAN',
    ).id;
    const unreleased = await get('learner', `${path}/development`).expect(200);
    expect(JSON.stringify(unreleased.body)).not.toContain(
      'coached service observations',
    );
    await post('approver', `${path}/development`, {
      action: 'APPROVE_PLAN',
      relatedId: planId,
      notes: 'Support and time approved',
    }).expect(201);
    await post('learner', `${path}/development`, {
      action: 'PLAN_UPDATE',
      relatedId: planId,
      notes: 'First observation completed',
    }).expect(201);
  });

  it('keeps award and noncash reward approval independent and enforces the reward budget', async () => {
    const date = new Date().toISOString().slice(0, 10);
    const award = await post('maker', `${engagement}/categories`, {
      kind: 'AWARD',
      code: 'SERVICE_AWARD',
      name: 'Service excellence award',
      description: 'Annual award',
      effective_from: '2025-01-01',
    }).expect(201);
    const campaign = await post('maker', `${engagement}/campaigns`, {
      category_id: award.body.id,
      title: 'Service excellence',
      opens_on: '2025-01-01',
      closes_on: '2035-12-31',
      panel_ids: [accounts.reviewer.membership],
      criteria: [{ label: 'Service impact', weight: 100 }],
    }).expect(201);
    const createAward = () =>
      post('maker', `${engagement}/cases`, {
        kind: 'AWARD',
        category_id: award.body.id,
        campaign_id: campaign.body.id,
        title: 'Service award nomination',
        reason: 'Verified customer feedback',
        effective_date: date,
        visibility: 'PRIVATE',
        recipients: [{ employee_id: accounts.learner.employeeId }],
      }).expect(201);
    async function reviewAward() {
      const draft = await createAward();
      const path = `${engagement}/cases/${draft.body.id}/decisions`;
      const submitted = await post('maker', path, {
        action: 'SUBMIT',
        version: draft.body.version,
      }).expect(201);
      await post('approver', path, {
        action: 'REVIEW',
        version: submitted.body.version,
        scores: [93],
      }).expect(403);
      const reviewed = await post('reviewer', path, {
        action: 'REVIEW',
        version: submitted.body.version,
        scores: [93],
      }).expect(201);
      return { id: draft.body.id, path, version: reviewed.body.version };
    }
    const nomination = await reviewAward();
    await post('approver', nomination.path, {
      action: 'APPROVE',
      version: nomination.version,
    }).expect(201);
    expect(
      await db.query(
        'SELECT id FROM engagement_cases WHERE related_case_id = $1',
        [nomination.id],
      ),
    ).toEqual([]);
    const duplicate = await reviewAward();
    await post('approver', duplicate.path, {
      action: 'APPROVE',
      version: duplicate.version,
    }).expect(409);
    const policy = {
      kind: 'REWARD',
      code: 'SUPPORT',
      name: 'Noncash development support',
      description: 'Illustrative policy',
      effective_from: '2025-01-01',
      reward_mode: 'NON_CASH',
      currency: 'TZS',
    };
    await post('maker', `${engagement}/categories`, policy).expect(400);
    const reward = await post('maker', `${engagement}/categories`, {
      ...policy,
      non_payroll_authority: 'Fixture finance and tax decision TR-001',
    }).expect(201);
    const budget = await post('finance', `${engagement}/budgets`, {
      title: 'Reward budget',
      starts_on: '2025-01-01',
      ends_on: '2035-12-31',
      currency: 'TZS',
      limit: '150000',
    }).expect(201);
    async function reviewReward() {
      const draft = await post('maker', `${engagement}/cases`, {
        kind: 'REWARD',
        category_id: reward.body.id,
        budget_id: budget.body.id,
        title: 'Approved learning support',
        reason: 'Independent reward nomination',
        effective_date: date,
        visibility: 'PRIVATE',
        related_case_id: nomination.id,
        recipients: [
          { employee_id: accounts.learner.employeeId, amount: '80000' },
        ],
      }).expect(201);
      const path = `${engagement}/cases/${draft.body.id}/decisions`;
      const submitted = await post('maker', path, {
        action: 'SUBMIT',
        version: draft.body.version,
      }).expect(201);
      const reviewed = await post('reviewer', path, {
        action: 'REVIEW',
        version: submitted.body.version,
      }).expect(201);
      return { path, version: reviewed.body.version };
    }
    const first = await reviewReward();
    await post('approver', first.path, {
      action: 'APPROVE',
      version: first.version,
    }).expect(403);
    const approved = await post('finance', first.path, {
      action: 'APPROVE',
      version: first.version,
    }).expect(201);
    await post('finance', first.path, {
      action: 'DELIVER',
      version: approved.body.version,
      delivery_reference: 'TR-DS-2027-01',
    }).expect(201);
    const second = await reviewReward();
    await post('finance', second.path, {
      action: 'APPROVE',
      version: second.version,
    }).expect(409);
  });

  it('groups cash reward allocations into one approved payroll input and prevents scheduling twice', async () => {
    const { companyId, employeeId } = accounts.learner;
    const year = new Date().getUTCFullYear() + 1;
    const calendar = await id(
      `INSERT INTO payroll_calendars (company_id,code,name,start_date,end_date,payment_day,cutoff_day,status,version)
      VALUES ($1,'REWARDS','Monthly payroll',$2,$3,28,20,'ACTIVE',1) RETURNING id`,
      [companyId, `${year}-01-01`, `${year}-12-31`],
    );
    const periodId = await id(
      `INSERT INTO payroll_periods (company_id,calendar_id,sequence,code,name,start_date,end_date,cutoff_date,payment_date,status,version)
      VALUES ($1,$2,3,$3,'March payroll',$4,$5,$6,$7,'SCHEDULED',1) RETURNING id`,
      [
        companyId,
        calendar,
        `${year}-03`,
        `${year}-03-01`,
        `${year}-03-31`,
        `${year}-03-20`,
        `${year}-03-28`,
      ],
    );
    await id(
      `INSERT INTO employee_payroll_profiles (company_id,employee_id,effective_from,version) VALUES ($1,$2,'2025-01-01',1) RETURNING id`,
      [companyId, employeeId],
    );
    await id(
      `INSERT INTO employee_payroll_enrollments (company_id,employee_id,calendar_id,salary_structure_code,payment_method,effective_from,status,version)
      VALUES ($1,$2,$3,'MAIN','BANK_TRANSFER','2025-01-01','ACTIVE',1) RETURNING id`,
      [companyId, employeeId, calendar],
    );
    await id(
      `INSERT INTO salary_components (company_id,code,name,category,calculation_method,frequency,include_in_gross,include_in_paye,include_in_pension,include_in_sdl,include_in_wcf,version)
      VALUES ($1,'REWARD_BONUS','Reward bonus','EARNING','VARIABLE','ONE_OFF',true,true,true,true,true,1) RETURNING id`,
      [companyId],
    );
    const category = await post('maker', `${engagement}/categories`, {
      kind: 'REWARD',
      code: 'BONUS',
      name: 'Service performance bonus',
      description: 'Cash award through payroll',
      effective_from: '2025-01-01',
      reward_mode: 'CASH',
      currency: 'TZS',
      component_code: 'REWARD_BONUS',
      carry_forward_days: 45,
    }).expect(201);
    const budget = await post('finance', `${engagement}/budgets`, {
      title: 'Branch service rewards',
      starts_on: '2025-01-01',
      ends_on: '2035-12-31',
      currency: 'TZS',
      limit: '300000',
    }).expect(201);
    const cases: number[] = [];
    for (const [title, amount] of [
      ['Service improvement', '50000'],
      ['Customer retention', '75000'],
    ]) {
      const nomination = await post('maker', `${engagement}/cases`, {
        kind: 'REWARD',
        category_id: category.body.id,
        budget_id: budget.body.id,
        title,
        reason: 'Reviewed performance evidence',
        effective_date: new Date().toISOString().slice(0, 10),
        visibility: 'PRIVATE',
        recipients: [{ employee_id: employeeId, amount }],
      }).expect(201);
      const path = `${engagement}/cases/${nomination.body.id}/decisions`;
      const submitted = await post('maker', path, {
        action: 'SUBMIT',
        version: nomination.body.version,
      }).expect(201);
      const reviewed = await post('reviewer', path, {
        action: 'REVIEW',
        version: submitted.body.version,
      }).expect(201);
      await post('finance', path, {
        action: 'APPROVE',
        version: reviewed.body.version,
      }).expect(201);
      cases.push(nomination.body.id);
    }
    const schedulePath = `${engagement}/rewards/schedule`;
    await post('finance', schedulePath, {
      period_id: periodId,
      case_ids: cases,
    }).expect(403);
    const staged = await post('scheduler', schedulePath, {
      period_id: periodId,
      case_ids: cases,
    }).expect(201);
    expect(staged.body.inputIds).toHaveLength(1);
    const repeated = await post('scheduler', schedulePath, {
      period_id: periodId,
      case_ids: cases,
    }).expect(201);
    expect(repeated.body.inputIds).toEqual(staged.body.inputIds);
    const [input] = await db.query<
      Array<{ amount: string; status: string; version: number }>
    >(
      'SELECT amount::text,status,version FROM employee_payroll_period_inputs WHERE id = $1',
      staged.body.inputIds,
    );
    expect(input).toMatchObject({ amount: '125000.00', status: 'DRAFT' });
    const approvalPath = `/api/payroll/runs/employees/${employeeId}/inputs/${staged.body.inputIds[0]}/approve`;
    await post('scheduler', approvalPath, {
      expected_version: input.version,
    }).expect(403);
    await post('inputApprover', approvalPath, {
      expected_version: input.version,
    }).expect(201);
    const personal = await get('learner', `${engagement}/my-cases`).expect(200);
    expect(
      personal.body.rows.filter((row: { id: number }) =>
        cases.includes(row.id),
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          recipients: [expect.objectContaining({ paymentStatus: 'APPROVED' })],
        }),
      ]),
    );
    const nextPeriod = await id(
      `INSERT INTO payroll_periods
      (company_id,calendar_id,sequence,code,name,start_date,end_date,cutoff_date,payment_date,status,version)
      VALUES ($1,$2,4,$3,'April payroll',$4,$5,$6,$7,'SCHEDULED',1) RETURNING id`,
      [
        companyId,
        calendar,
        year + '-04',
        year + '-04-01',
        year + '-04-30',
        year + '-04-20',
        year + '-04-28',
      ],
    );
    await db.query(
      "UPDATE payroll_periods SET status = 'CLOSED' WHERE company_id = $1 AND id = $2",
      [companyId, periodId],
    );
    await post('scheduler', schedulePath, {
      period_id: periodId,
      case_ids: cases.slice(0, 1),
      carry_forward: true,
    }).expect(409);
    const carry = { period_id: periodId, case_ids: cases, carry_forward: true };
    const moved = await post('scheduler', schedulePath, carry).expect(201);
    expect(moved.body).toMatchObject({
      periodId: nextPeriod,
      inputIds: [expect.any(Number)],
    });
    expect(moved.body.inputIds).not.toEqual(staged.body.inputIds);
    const retried = await post('scheduler', schedulePath, carry).expect(201);
    expect(retried.body).toEqual(moved.body);
    expect(
      await db.query(
        'SELECT status FROM employee_payroll_period_inputs WHERE id = $1',
        staged.body.inputIds,
      ),
    ).toEqual([{ status: 'CANCELLED' }]);
    expect(
      await db.query(
        'SELECT status, amount::text FROM employee_payroll_period_inputs WHERE id = $1',
        moved.body.inputIds,
      ),
    ).toEqual([{ status: 'DRAFT', amount: '125000.00' }]);
    const automaticPeriod = await id(
      `INSERT INTO payroll_periods
      (company_id,calendar_id,sequence,code,name,start_date,end_date,cutoff_date,payment_date,status,version)
      VALUES ($1,$2,5,$3,'May payroll',$4,$5,$6,$7,'SCHEDULED',1) RETURNING id`,
      [
        companyId,
        calendar,
        year + '-05',
        year + '-05-01',
        year + '-05-31',
        year + '-05-20',
        year + '-05-28',
      ],
    );
    const automaticPolicy = await post(
      'scheduler',
      engagement + '/categories',
      {
        kind: 'REWARD',
        code: 'AUTO_BONUS',
        name: 'Automatic service bonus',
        description: 'Queue after independent approval',
        effective_from: '2025-01-01',
        reward_mode: 'CASH',
        currency: 'TZS',
        component_code: 'REWARD_BONUS',
        automatic_payroll_calendar_id: calendar,
        carry_forward_days: 45,
      },
    ).expect(201);
    const automatic = await post('maker', engagement + '/cases', {
      kind: 'REWARD',
      category_id: automaticPolicy.body.id,
      budget_id: budget.body.id,
      title: 'Service quality bonus',
      reason: 'Approved quality assessment',
      visibility: 'PRIVATE',
      effective_date: year + '-05-03',
      recipients: [{ employee_id: employeeId, amount: '25000' }],
    }).expect(201);
    const automaticPath =
      engagement + '/cases/' + automatic.body.id + '/decisions';
    const sent = await post('maker', automaticPath, {
      action: 'SUBMIT',
      version: automatic.body.version,
    }).expect(201);
    const checked = await post('reviewer', automaticPath, {
      action: 'REVIEW',
      version: sent.body.version,
    }).expect(201);
    await post('finance', automaticPath, {
      action: 'APPROVE',
      version: checked.body.version,
    }).expect(201);
    const handoff = application.get(RewardHandoffService);
    await handoff.run();
    await handoff.run();
    expect(
      await db.query(
        'SELECT status, payroll_period_id FROM engagement_reward_handoffs WHERE company_id = $1 AND case_id = $2',
        [companyId, automatic.body.id],
      ),
    ).toEqual([{ status: 'STAGED', payroll_period_id: automaticPeriod }]);
    expect(
      await db.query(
        'SELECT status, amount::text FROM employee_payroll_period_inputs WHERE company_id = $1 AND period_id = $2',
        [companyId, automaticPeriod],
      ),
    ).toEqual([{ status: 'DRAFT', amount: '25000.00' }]);
    const departmental = await get(
      'finance',
      engagement +
        '/rewards/reconciliation/json?report=department&from=' +
        year +
        '-05-01&to=' +
        year +
        '-05-31',
    ).expect(200);
    expect(departmental.body.sections[0].rows).toContainEqual(
      expect.objectContaining({
        Currency: 'TZS',
        Approved: '25000.00',
        'Confirmed cash': '0.00',
      }),
    );
    const rolloverPeriod = await id(
      `INSERT INTO payroll_periods
      (company_id,calendar_id,sequence,code,name,start_date,end_date,cutoff_date,payment_date,status,version)
      VALUES ($1,$2,6,$3,'June payroll',$4,$5,$6,$7,'SCHEDULED',1) RETURNING id`,
      [
        companyId,
        calendar,
        year + '-06',
        year + '-06-01',
        year + '-06-30',
        year + '-06-20',
        year + '-06-28',
      ],
    );
    await db.query(
      "UPDATE payroll_periods SET status = 'CLOSED' WHERE company_id = $1 AND id = $2",
      [companyId, automaticPeriod],
    );
    await handoff.run();
    expect(
      await db.query(
        'SELECT status, payroll_period_id FROM engagement_reward_handoffs WHERE company_id = $1 AND case_id = $2',
        [companyId, automatic.body.id],
      ),
    ).toEqual([{ status: 'STAGED', payroll_period_id: rolloverPeriod }]);
    expect(
      await db.query(
        'SELECT status FROM employee_payroll_period_inputs WHERE company_id = $1 AND period_id = $2',
        [companyId, automaticPeriod],
      ),
    ).toEqual([{ status: 'CANCELLED' }]);
  });
});
