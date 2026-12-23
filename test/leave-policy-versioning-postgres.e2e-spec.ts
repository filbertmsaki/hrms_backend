import './setup-e2e';
import type { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { AuthenticatedUser } from '../src/common/interfaces/authenticated-user.interface';
import { LeaveBalanceTransaction } from '../src/modules/hr/leave/entities/leave-balance-transaction.entity';
import { LeaveRequest } from '../src/modules/hr/leave/entities/leave-request.entity';
import { LeaveDayCountingMethod } from '../src/modules/hr/leave/enums/leave-day-counting-method.enum';
import { LeaveApproverTypeEnum } from '../src/modules/hr/leave/enums/leave-approver-type.enum';
import { LeaveApprovalActionTypeEnum } from '../src/modules/hr/leave/enums/leave-approval-action-type.enum';
import { LeaveService } from '../src/modules/hr/leave/leave.service';
import { createE2eApp } from './helpers/create-e2e-app';

describe('Leave policy changes in PostgreSQL', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let service: LeaveService;
  let companyId: number;
  let employeeId: number;
  let leaveTypeId: number;
  let actor: AuthenticatedUser;

  beforeAll(async () => {
    app = await createE2eApp();
    dataSource = app.get(DataSource);
    service = app.get(LeaveService);
    const suffix = Date.now();
    const insert = async (sql: string, values: unknown[]) =>
      (await dataSource.query<{ id: number }[]>(sql, values))[0].id;
    companyId = await insert(
      'INSERT INTO companies (name, slug) VALUES ($1, $2) RETURNING id',
      ['Policy history', `policy-history-${suffix}`],
    );
    const email = `policy-audit-${suffix}@example.test`;
    const userId = await insert(
      `INSERT INTO users (user_no, first_name, last_name, phone, email, password)
       VALUES ($1, 'Policy', 'Editor', $2, $3, 'unused') RETURNING id`,
      [`LP${suffix}`, `+1${suffix}`, email],
    );
    actor = {
      id: userId,
      email,
      scope: 'company',
      userType: 'COMPANY_USER',
      companyId,
      companyMembershipId: await insert(
        'INSERT INTO company_users (company_id, user_id) VALUES ($1, $2) RETURNING id',
        [companyId, userId],
      ),
      roles: ['HR_MANAGER'],
      permissions: [
        'data_scope:company',
        'leave_policies:read',
        'leave_policies:update',
        'leave_policies:approve',
        'leave_requests:read',
        'leave_requests:create',
        'leave_requests:update',
        'leave_holidays:create',
      ],
    };
    employeeId = await insert(
      `INSERT INTO employees (company_id, employee_no, first_name, last_name, gender, version, hire_date, employment_status)
       VALUES ($1, 'LP-1', 'Test', 'Employee', 'female', 1, '2020-01-01', 'active') RETURNING id`,
      [companyId],
    );
    leaveTypeId = await insert(
      `INSERT INTO leave_types (company_id, name, code, max_days_per_year, sandwich_rule, auto_approve_after_days)
       VALUES ($1, 'Personal', 'LP', 40, true, 1) RETURNING id`,
      [companyId],
    );
    const roleId = await insert(
      "INSERT INTO roles (company_id, name, display_name) VALUES ($1, 'MANAGER', 'Manager') RETURNING id",
      [companyId],
    );
    await service.createLeaveWorkflow(
      companyId,
      {
        name: 'Personal leave approval',
        leave_type_id: leaveTypeId,
        steps: [
          {
            approval_level: 1,
            approver_type: LeaveApproverTypeEnum.ROLE,
            role_id: roleId,
            action_type: LeaveApprovalActionTypeEnum.RECOMMEND,
          },
          {
            approval_level: 2,
            approver_type: LeaveApproverTypeEnum.COMPANY_USER,
            company_user_id: actor.companyMembershipId,
            action_type: LeaveApprovalActionTypeEnum.APPROVE,
          },
        ],
      },
      actor,
    );
  }, 180000);

  afterAll(async () => {
    if (companyId && dataSource?.isInitialized) {
      await dataSource.query('DELETE FROM companies WHERE id = $1', [
        companyId,
      ]);
    }
    await app?.close();
  });

  it('counts under each submitted version and retains approved days, balances and provenance', async () => {
    const friday = new Date();
    friday.setUTCDate(
      friday.getUTCDate() + 7 + ((5 - friday.getUTCDay() + 7) % 7),
    );
    const date = (offset: number) =>
      new Date(friday.getTime() + offset * 86400000).toISOString().slice(0, 10);
    for (const offset of [3, 10]) {
      await service.createHoliday(
        companyId,
        {
          name: `Public holiday ${offset}`,
          holiday_date: date(offset),
        },
        actor,
      );
    }
    const calendar = await service.createLeavePolicy(
      companyId,
      {
        name: 'Personal leave',
        day_counting_method: LeaveDayCountingMethod.CALENDAR_DAYS,
        leave_types: [
          {
            leave_type_id: leaveTypeId,
            annual_quota_days: 40,
            requires_approval: true,
          },
        ],
      },
      actor,
    );
    const create = (offset: number, submit: boolean) =>
      service.createLeaveRequest(
        companyId,
        {
          employee_id: employeeId,
          leave_type_id: leaveTypeId,
          start_date: date(offset),
          end_date: date(offset + 4),
          reason: 'Personal leave',
          submit,
        },
        actor,
      );
    const approved = await create(0, true);
    const pendingRequest = await create(14, true);
    const draft = await create(7, false);
    const approve = (requestId: number) =>
      service.autoApproveOverdueRequest(
        requestId,
        new Date(Date.now() + 2 * 86400000),
      );
    expect(await approve(approved.id)).toBe(true);
    expect(approved.total_days).toBe('5.00');
    expect(pendingRequest).toMatchObject({
      status: 'pending_hr',
      total_days: '5.00',
    });
    expect(draft.total_days).toBe('5.00');

    const requests = dataSource.getRepository(LeaveRequest);
    const transactions = dataSource.getRepository(LeaveBalanceTransaction);
    const requestBefore = await requests.findOneByOrFail({ id: approved.id });
    const ledgerBefore = await transactions.find({
      where: { leave_request_id: approved.id },
      order: { id: 'ASC' },
    });
    expect(ledgerBefore).toHaveLength(2);

    const editor = {
      ...actor,
      permissions: actor.permissions.filter(
        (p) => p !== 'leave_policies:approve',
      ),
    };
    const pending = await service.updateLeavePolicy(
      companyId,
      calendar.id,
      {
        day_counting_method: LeaveDayCountingMethod.WORKING_DAYS,
      },
      editor,
    );
    expect(pending.lifecycle_status).toBe('pending_approval');
    expect(
      await service.approvePolicyVersion(companyId, pending.id, {}, actor),
    ).toMatchObject({
      version_no: 2,
      lifecycle_status: 'active',
    });
    await service.submitLeaveRequest(companyId, draft.id, actor);
    expect(await approve(draft.id)).toBe(true);
    expect(await approve(pendingRequest.id)).toBe(true);
    expect(
      await requests.findOneByOrFail({ id: pendingRequest.id }),
    ).toMatchObject({
      status: 'approved',
      total_days: '5.00',
      calculation_snapshot: { policy_id: calendar.id },
    });
    expect(await requests.findOneByOrFail({ id: draft.id })).toMatchObject({
      status: 'approved',
      total_days: '2.00',
      calculation_snapshot: {
        policy_id: pending.id,
        included_dates: [date(7), date(11)],
      },
    });

    expect(await requests.findOneByOrFail({ id: approved.id })).toEqual(
      requestBefore,
    );
    expect(
      await transactions.find({
        where: { leave_request_id: approved.id },
        order: { id: 'ASC' },
      }),
    ).toEqual(ledgerBefore);

    const earlier = await service.getPolicyVersionHistory(
      companyId,
      calendar.id,
      actor,
    );
    expect(earlier.employees).toEqual([
      expect.objectContaining({
        employee_id: employeeId,
        employee_no: 'LP-1',
        request_count: 2,
        total_days: '10.00',
      }),
    ]);
    const current = await service.getPolicyVersionHistory(
      companyId,
      pending.id,
      actor,
    );
    expect(current.audit).toContainEqual(
      expect.objectContaining({
        action: 'leave_policy.version_created',
        actor_name: 'Policy Editor',
        actor_email: actor.email,
        created_at: expect.any(Date),
        changes: expect.arrayContaining([
          {
            field: 'day_counting_method',
            before: LeaveDayCountingMethod.CALENDAR_DAYS,
            after: LeaveDayCountingMethod.WORKING_DAYS,
          },
        ]),
      }),
    );
  });
});
