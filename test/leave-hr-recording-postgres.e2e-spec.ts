import './setup-e2e';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  type INestApplication,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { DataSource } from 'typeorm';
import { Employee } from '../src/modules/hr/employees/entities/employee.entity';
import { LeaveBalanceService } from '../src/modules/hr/leave/services/leave-balance.service';
import type { AuthenticatedUser } from '../src/common/interfaces/authenticated-user.interface';
import { AttendanceDailySummaryService } from '../src/modules/hr/attendance/processing/attendance-daily-summary.service';
import { LeaveBalance } from '../src/modules/hr/leave/entities/leave-balance.entity';
import { LeaveBalanceTransaction } from '../src/modules/hr/leave/entities/leave-balance-transaction.entity';
import { LeaveRequest } from '../src/modules/hr/leave/entities/leave-request.entity';
import { LeaveApprovalActionTypeEnum } from '../src/modules/hr/leave/enums/leave-approval-action-type.enum';
import { LeaveApproverTypeEnum } from '../src/modules/hr/leave/enums/leave-approver-type.enum';
import { LeaveDayCountingMethod } from '../src/modules/hr/leave/enums/leave-day-counting-method.enum';
import { LeaveService } from '../src/modules/hr/leave/leave.service';
import { LeaveHrRecordingSettingsService } from '../src/modules/hr/leave/services/leave-hr-recording-settings.service';
import { LeaveHrRecordingService } from '../src/modules/hr/leave/services/leave-hr-recording.service';
import { calculateAvailableLeaveDays } from '../src/modules/hr/leave/utils/leave-balance-rules.util';
import { leaveBusinessDate } from '../src/modules/hr/leave/utils/leave-request-execution.util';
import { addDaysToDateOnly } from '../src/modules/hr/shared/hr.utils';
import { createE2eApp } from './helpers/create-e2e-app';

describe('HR-recorded leave in PostgreSQL', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let leave: LeaveService;
  let hr: LeaveHrRecordingService;
  let companyId: number;
  let employeeId: number;
  let ownEmployeeId: number;
  let leaveTypeId: number;
  let actor: AuthenticatedUser;
  const today = leaveBusinessDate();
  // Leave is charged to the year it falls in. Early in a year the past dates
  // below would cross into the previous one, so count back from its last day.
  const earliestOffset = -80;
  const anchor =
    addDaysToDateOnly(today, earliestOffset).slice(0, 4) === today.slice(0, 4)
      ? today
      : `${Number(today.slice(0, 4)) - 1}-12-31`;
  const leaveYear = anchor.slice(0, 4);
  const day = (offset: number) => addDaysToDateOnly(anchor, offset);
  const reason = 'Leave taken but never recorded';
  const override = 'Agreed with the line manager';

  const available = async () => {
    const employee = await dataSource
      .getRepository(Employee)
      .findOneByOrFail({ id: employeeId });
    // Creates the year's balance row on first use, as the balance screen does.
    const [balance] = await app
      .get(LeaveBalanceService)
      .ensureBalancesForEmployeeYear(
        companyId,
        employee,
        leaveYear,
        undefined,
        leaveTypeId,
      );
    return Math.round(calculateAvailableLeaveDays(balance) * 100) / 100;
  };
  const ledgerFor = (requestId: number) =>
    dataSource.getRepository(LeaveBalanceTransaction).find({
      where: { leave_request_id: requestId },
      order: { id: 'ASC' },
    });
  const summary = async (date: string) =>
    (
      await dataSource.query<
        Array<{
          attendance_status: string;
          leave_type_name: string | null;
          check_in_at: Date | null;
        }>
      >(
        `SELECT attendance_status, leave_type_name, check_in_at
           FROM attendance_daily_summaries
          WHERE company_id = $1 AND employee_id = $2 AND attendance_date = $3`,
        [companyId, employeeId, date],
      )
    )[0] ?? null;
  const create = (
    offsetFrom: number,
    offsetTo: number,
    extra: Record<string, unknown> = {},
  ) =>
    hr.create(
      companyId,
      {
        employee_id: employeeId,
        leave_type_id: leaveTypeId,
        start_date: day(offsetFrom),
        end_date: day(offsetTo),
        reason,
        status: 'active',
        balance_override_reason: override,
        ...extra,
      },
      actor,
    );

  beforeAll(async () => {
    app = await createE2eApp();
    dataSource = app.get(DataSource);
    leave = app.get(LeaveService);
    hr = app.get(LeaveHrRecordingService);
    const suffix = Date.now();
    const insert = async (sql: string, values: unknown[]) =>
      (await dataSource.query<{ id: number }[]>(sql, values))[0].id;
    companyId = await insert(
      'INSERT INTO companies (name, slug) VALUES ($1, $2) RETURNING id',
      ['HR recorded leave', `hr-recorded-leave-${suffix}`],
    );
    const email = `hr-recorder-${suffix}@example.test`;
    const userId = await insert(
      `INSERT INTO users (user_no, first_name, last_name, phone, email, password)
       VALUES ($1, 'Hana', 'Recorder', $2, $3, 'unused') RETURNING id`,
      [`HR${suffix}`, `+2${suffix}`, email],
    );
    const membershipId = await insert(
      'INSERT INTO company_users (company_id, user_id) VALUES ($1, $2) RETURNING id',
      [companyId, userId],
    );
    actor = {
      id: userId,
      email,
      scope: 'company',
      userType: 'COMPANY_USER',
      companyId,
      companyMembershipId: membershipId,
      roles: ['HR_ADMIN'],
      permissions: [
        'data_scope:company',
        'leave_policies:read',
        'leave_policies:update',
        'leave_policies:approve',
        'leave_requests:read',
        'leave_requests:create',
        'leave_requests:update',
        'leave_requests:approve',
        'leave_requests:cancel',
        'leave_requests:hr_record',
      ],
    };
    employeeId = await insert(
      `INSERT INTO employees (company_id, employee_no, first_name, last_name, gender, version, hire_date, employment_status)
       VALUES ($1, 'HRL-1', 'Asha', 'Worker', 'female', 1, '2020-01-01', 'active') RETURNING id`,
      [companyId],
    );
    ownEmployeeId = await insert(
      `INSERT INTO employees (company_id, employee_no, first_name, last_name, gender, version, hire_date, employment_status, company_user_id)
       VALUES ($1, 'HRL-2', 'Hana', 'Recorder', 'female', 1, '2020-01-01', 'active', $2) RETURNING id`,
      [companyId, membershipId],
    );
    leaveTypeId = await insert(
      `INSERT INTO leave_types (company_id, name, code, max_days_per_year)
       VALUES ($1, 'Annual Leave', 'ANNUAL', 2) RETURNING id`,
      [companyId],
    );
    await leave.createLeavePolicy(
      companyId,
      {
        name: 'Recorded leave policy',
        day_counting_method: LeaveDayCountingMethod.CALENDAR_DAYS,
        leave_types: [
          {
            leave_type_id: leaveTypeId,
            annual_quota_days: 2,
            requires_approval: true,
          },
        ],
      },
      actor,
    );
    const managerRoleId = await insert(
      "INSERT INTO roles (company_id, name, display_name) VALUES ($1, 'MANAGER', 'Manager') RETURNING id",
      [companyId],
    );
    // The employee has no department manager, so requests go straight to HR.
    await leave.createLeaveWorkflow(
      companyId,
      {
        name: 'Annual leave approval',
        leave_type_id: leaveTypeId,
        steps: [
          {
            approval_level: 1,
            approver_type: LeaveApproverTypeEnum.ROLE,
            role_id: managerRoleId,
            action_type: LeaveApprovalActionTypeEnum.RECOMMEND,
          },
          {
            approval_level: 2,
            approver_type: LeaveApproverTypeEnum.COMPANY_USER,
            company_user_id: membershipId,
            action_type: LeaveApprovalActionTypeEnum.APPROVE,
          },
        ],
      },
      actor,
    );
  }, 180000);

  afterAll(async () => {
    jest.restoreAllMocks();
    if (companyId && dataSource?.isInitialized) {
      await dataSource.query('DELETE FROM companies WHERE id = $1', [
        companyId,
      ]);
    }
    await app?.close();
  });

  it('saves a draft without touching the balance or attendance', async () => {
    const before = await available();
    const newLeave = await hr.preview(
      companyId,
      {
        employee_id: employeeId,
        leave_type_id: leaveTypeId,
        start_date: day(-25),
        end_date: day(-24),
      },
      actor,
    );
    expect(newLeave).toMatchObject({ total_days: 2, can_save_draft: true });
    await expect(
      create(-25, -24, { status: 'draft', reason: '   ' }),
    ).rejects.toThrow('reason is required');
    const draft = await create(-25, -24, { status: 'draft' });

    expect(draft).toMatchObject({
      status: 'draft',
      total_days: '2.00',
      reason,
    });
    expect(await ledgerFor(draft.id)).toHaveLength(0);
    expect(await available()).toBe(before);
    expect(await summary(day(-25))).toBeNull();

    // The draft does not block other leave, and activating it later works.
    const preview = await hr.preview(
      companyId,
      { leave_request_id: draft.id },
      actor,
    );
    expect(preview).toMatchObject({ total_days: 2, can_activate: true });
    await hr.cancel(
      companyId,
      draft.id,
      { reason: 'Entered by mistake' },
      actor,
    );
    expect(await ledgerFor(draft.id)).toHaveLength(0);
  });

  it('activates past leave beyond the balance, deducting the full days into a negative balance', async () => {
    const preview = await hr.preview(
      companyId,
      {
        employee_id: employeeId,
        leave_type_id: leaveTypeId,
        start_date: day(-20),
        end_date: day(-16),
        reason,
      },
      actor,
    );
    const before = await available();
    expect(preview.total_days).toBe(5);
    expect(preview.balance_impact).toEqual([
      expect.objectContaining({
        available_before: before,
        change_days: 5,
        available_after: before - 5,
      }),
    ]);
    expect(preview.requires_balance_override).toBe(before - 5 < 0);

    await expect(
      create(-20, -16, { balance_override_reason: undefined }),
    ).rejects.toThrow(/below zero/);

    const active = await create(-20, -16, { expected_total_days: 5 });
    expect(active).toMatchObject({ status: 'approved', total_days: '5.00' });
    expect(await available()).toBe(before - 5);

    const saved = await dataSource
      .getRepository(LeaveRequest)
      .findOneByOrFail({ id: active.id });
    expect(saved).toMatchObject({
      entry_mode: 'hr_recorded',
      balance_override_reason: override,
      activated_by_company_user_id: actor.companyMembershipId,
    });
    expect(saved.activated_at).toBeInstanceOf(Date);
    expect(
      (await ledgerFor(active.id)).map((row) => row.transaction_type),
    ).toEqual(['RESERVED', 'TAKEN']);
    // Attendance shows the leave on the past dates, in the same transaction.
    for (const offset of [-20, -18, -16])
      expect(await summary(day(offset))).toMatchObject({
        leave_type_name: 'Annual Leave',
      });

    const audit = await dataSource.query<
      Array<{ payload: Record<string, unknown> }>
    >(
      `SELECT payload FROM leave_audit_logs
        WHERE leave_request_id = $1 AND action = 'leave_request.hr_activated'`,
      [active.id],
    );
    expect(audit).toHaveLength(1);
    expect(audit[0].payload).toMatchObject({
      balance_override_reason: override,
      new_values: expect.objectContaining({ status: 'approved' }),
      balance: [
        expect.objectContaining({
          available_before: before,
          available_after: before - 5,
          available_after_saved: before - 5,
        }),
      ],
    });

    // Editing changes the balance only by the difference, each time.
    const afterTake = await available();
    // Adding days below zero is a new override and needs its own reason.
    await expect(
      hr.update(
        companyId,
        active.id,
        { end_date: day(-14), change_reason: 'Employee stayed two more days' },
        actor,
      ),
    ).rejects.toThrow(/below zero/);
    await hr.update(
      companyId,
      active.id,
      {
        end_date: day(-14),
        change_reason: 'Employee stayed two more days',
        balance_override_reason: override,
      },
      actor,
    );
    expect(await available()).toBe(afterTake - 2);
    expect(await summary(day(-14))).toMatchObject({
      leave_type_name: 'Annual Leave',
    });
    await hr.update(
      companyId,
      active.id,
      { end_date: day(-18), change_reason: 'Employee came back early' },
      actor,
    );
    expect(await available()).toBe(afterTake + 2);
    expect(await summary(day(-16))).not.toMatchObject({
      leave_type_name: 'Annual Leave',
    });
    expect(
      (await ledgerFor(active.id)).map((row) => [
        row.transaction_type,
        Number(row.amount_days),
      ]),
    ).toEqual([
      ['RESERVED', -5],
      ['TAKEN', 0],
      ['RESERVED', -2],
      ['TAKEN', 0],
      ['CANCELLED_REVERSAL', 4],
    ]);

    // Cancelling returns every day and restores attendance.
    await hr.cancel(
      companyId,
      active.id,
      { reason: 'Recorded against the wrong employee' },
      actor,
    );
    expect(await available()).toBe(before);
    expect(await summary(day(-20))).not.toMatchObject({
      leave_type_name: 'Annual Leave',
    });
    // A second cancel cannot refund the days again.
    await expect(
      hr.cancel(companyId, active.id, { reason: 'Cancel again' }, actor),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(await available()).toBe(before);
  });

  it('requires confirmation for dates with clock-ins and keeps the clock-ins', async () => {
    const clockIn = `${day(-10)} 08:05:00`;
    await dataSource.query(
      `INSERT INTO attendance_processed_events
         (company_id, employee_id, source_id, source_key, event_time, attendance_date, direction)
       VALUES ($1, $2, 1, $3, $4, $5, 'IN')`,
      [companyId, employeeId, `hr-leave-test-${Date.now()}`, clockIn, day(-10)],
    );

    const preview = await hr.preview(
      companyId,
      {
        employee_id: employeeId,
        leave_type_id: leaveTypeId,
        start_date: day(-10),
        end_date: day(-9),
        reason,
      },
      actor,
    );
    expect(preview.clock_in_dates).toEqual([day(-10)]);
    await expect(create(-10, -9)).rejects.toThrow(/clock-ins/);

    const active = await create(-10, -9, { confirm_clock_in_conflicts: true });
    expect(active.status).toBe('approved');
    const events = await dataSource.query<Array<{ count: string }>>(
      `SELECT count(*) FROM attendance_processed_events
        WHERE employee_id = $1 AND attendance_date = $2 AND is_valid`,
      [employeeId, day(-10)],
    );
    expect(Number(events[0].count)).toBe(1);
    expect(await summary(day(-10))).toMatchObject({
      leave_type_name: 'Annual Leave',
    });
    const saved = await dataSource
      .getRepository(LeaveRequest)
      .findOneByOrFail({ id: active.id });
    expect(saved.clock_in_conflicts_confirmed_at).toBeInstanceOf(Date);

    // Overlapping leave for the same employee is refused, draft or active.
    await expect(create(-9, -8)).rejects.toBeInstanceOf(ConflictException);
    await expect(create(-9, -8, { status: 'draft' })).rejects.toBeInstanceOf(
      ConflictException,
    );

    // Leave the balance as it was for the next test.
    await hr.cancel(companyId, active.id, { reason: 'Test clean-up' }, actor);
  });

  it('lets only one of two simultaneous activations for the same dates through', async () => {
    const before = await available();
    const results = await Promise.allSettled([
      create(-30, -29),
      create(-30, -29),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(
      (results.find((r) => r.status === 'rejected') as PromiseRejectedResult)
        .reason,
    ).toBeInstanceOf(ConflictException);
    expect(await available()).toBe(before - 2);

    const winner = results.find(
      (r) => r.status === 'fulfilled',
    ) as PromiseFulfilledResult<{ id: number }>;
    await hr.cancel(
      companyId,
      winner.value.id,
      { reason: 'Test clean-up' },
      actor,
    );
    expect(await available()).toBe(before);
  });

  it('completes and activates a request that is waiting for approval', async () => {
    const pending = await leave.createLeaveRequest(
      companyId,
      {
        employee_id: employeeId,
        leave_type_id: leaveTypeId,
        start_date: day(-45),
        end_date: day(-44),
        reason: 'Family matters',
      },
      actor,
    );
    // Employee-style submission still goes through the workflow.
    expect(['pending_department_manager', 'pending_hr']).toContain(
      pending.status,
    );
    await expect(create(-44, -43)).rejects.toThrow(/Complete & activate/);

    const before = await available();
    const preview = await hr.preview(
      companyId,
      { leave_request_id: pending.id, end_date: day(-43) },
      actor,
    );
    expect(preview.balance_impact[0]).toMatchObject({
      days_before: 2,
      days_after: 3,
      change_days: 1,
    });
    const activated = await hr.activate(
      companyId,
      pending.id,
      { end_date: day(-43), balance_override_reason: override },
      actor,
    );
    expect(activated).toMatchObject({ status: 'approved', total_days: '3.00' });
    expect(await available()).toBe(before - 1);

    const balance = await dataSource
      .getRepository(LeaveBalance)
      .findOneByOrFail({
        employee_id: employeeId,
        leave_type_id: leaveTypeId,
        fiscal_year: leaveYear,
      });
    expect(Number(balance.pending_days)).toBe(0);
    const approvals = await dataSource.query<Array<{ status: string }>>(
      'SELECT status FROM leave_request_approvals WHERE leave_request_id = $1',
      [pending.id],
    );
    expect(approvals.map((row) => row.status)).not.toContain('pending');
  });

  it('saves nothing when the attendance update fails', async () => {
    const before = await available();
    const requests = await dataSource
      .getRepository(LeaveRequest)
      .countBy({ employee_id: employeeId });
    const spy = jest
      .spyOn(
        AttendanceDailySummaryService.prototype,
        'rebuildSummariesForEmployeeDates',
      )
      .mockRejectedValueOnce(new Error('attendance write failed'));

    await expect(create(-60, -59)).rejects.toThrow('attendance write failed');
    spy.mockRestore();

    expect(
      await dataSource
        .getRepository(LeaveRequest)
        .countBy({ employee_id: employeeId }),
    ).toBe(requests);
    expect(await available()).toBe(before);
    expect(await summary(day(-60))).toBeNull();
  });

  it('refuses dates in a locked attendance period', async () => {
    await dataSource.query(
      `INSERT INTO attendance_periods
         (company_id, start_date, end_date, status, snapshot_version, approved_by, approved_at, locked_at)
       VALUES ($1, $2, $3, 'LOCKED', 1, $4, now(), now())`,
      [companyId, day(earliestOffset), day(-70), actor.id],
    );
    const preview = await hr.preview(
      companyId,
      {
        employee_id: employeeId,
        leave_type_id: leaveTypeId,
        start_date: day(-75),
        end_date: day(-75),
        reason,
      },
      actor,
    );
    expect(preview.can_activate).toBe(false);
    expect(preview.locked_period).toMatch(/finalized/);
    await expect(create(-75, -75)).rejects.toBeInstanceOf(ConflictException);
  });

  it('does not let HR record their own leave', async () => {
    await expect(
      hr.create(
        companyId,
        {
          employee_id: ownEmployeeId,
          leave_type_id: leaveTypeId,
          start_date: day(-3),
          end_date: day(-3),
          reason,
          status: 'active',
        },
        actor,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('lets HR record their own leave once the company allows it, with a reason, audit and notice to administrators', async () => {
    const settings = app.get(LeaveHrRecordingSettingsService);
    expect(await settings.get(companyId)).toEqual({
      allow_own_leave: false,
      reviewers: [],
    });
    const insert = async (sql: string, values: unknown[]) =>
      (await dataSource.query<{ id: number }[]>(sql, values))[0].id;
    const suffix = Date.now();
    const adminUserId = await insert(
      `INSERT INTO users (user_no, first_name, last_name, phone, email, password, status)
       VALUES ($1, 'Ada', 'Admin', $2, $3, 'unused', 'active') RETURNING id`,
      [`AD${suffix}`, `+3${suffix}`, `admin-${suffix}@example.test`],
    );
    const adminMembershipId = await insert(
      `INSERT INTO company_users (company_id, user_id, status) VALUES ($1, $2, 'active') RETURNING id`,
      [companyId, adminUserId],
    );
    const roleId = await insert(
      `INSERT INTO roles (company_id, name, display_name, default_scope_type)
       VALUES ($1, 'COMPANY_ADMIN', 'Company admin', 'company') RETURNING id`,
      [companyId],
    );
    await dataSource.query(
      `INSERT INTO permission_role ("rolesId", "permissionsId")
       SELECT $1, id FROM permissions WHERE name = 'leave_requests:hr_record_settings'`,
      [roleId],
    );
    // HR holds the role too: they must never be notified as their own reviewer.
    for (const id of [adminMembershipId, actor.companyMembershipId])
      await dataSource.query(
        'INSERT INTO company_user_roles (company_user_id, role_id) VALUES ($1, $2)',
        [id, roleId],
      );

    const enabled = await settings.update(companyId, true, actor);
    expect(enabled.allow_own_leave).toBe(true);
    expect(enabled.reviewers).toHaveLength(2);
    expect(enabled.reviewers).toContainEqual({
      company_user_id: adminMembershipId,
      name: 'Ada Admin',
    });
    await settings.update(companyId, true, actor); // no change, no audit row
    const changes = await dataSource.query<unknown[]>(
      `SELECT id FROM leave_audit_logs
        WHERE company_id = $1 AND action = 'leave_settings.hr_own_leave_changed'`,
      [companyId],
    );
    expect(changes).toHaveLength(1);

    const own = {
      employee_id: ownEmployeeId,
      leave_type_id: leaveTypeId,
      start_date: day(-3),
      end_date: day(-3),
      reason,
    };
    expect(await hr.preview(companyId, own, actor)).toMatchObject({
      own_leave: true,
      can_activate: true,
    });
    for (const status of ['draft', 'active'] as const)
      await expect(
        hr.create(companyId, { ...own, status }, actor),
      ).rejects.toThrow(/your own leave/);
    expect(
      await dataSource
        .getRepository(LeaveRequest)
        .countBy({ employee_id: ownEmployeeId }),
    ).toBe(0);

    const emit = jest.spyOn(app.get(EventEmitter2), 'emit');
    const notices = () =>
      emit.mock.calls
        .map((call) => (call[1] as { input?: { eventKey: string } })?.input)
        .filter((input) => input?.eventKey === 'leave.hr_record.self_recorded');

    // A draft has no effect, so nobody is told until it is activated.
    const ownReason = 'Only HR in the company';
    const draft = await hr.create(
      companyId,
      { ...own, status: 'draft', own_leave_reason: ownReason },
      actor,
    );
    expect(notices()).toHaveLength(0);
    await expect(hr.activate(companyId, draft.id, {}, actor)).rejects.toThrow(
      /your own leave/,
    );
    const active = await hr.activate(
      companyId,
      draft.id,
      { own_leave_reason: ownReason, balance_override_reason: override },
      actor,
    );
    expect(active.status).toBe('approved');
    await hr.update(
      companyId,
      draft.id,
      {
        end_date: day(-2),
        change_reason: 'Stayed one more day',
        balance_override_reason: override,
      },
      actor,
    );
    await hr.cancel(companyId, draft.id, { reason: 'Did not go' }, actor);

    expect(notices()).toHaveLength(3);
    for (const notice of notices())
      expect(notice).toMatchObject({
        recipientCompanyUserIds: [adminMembershipId],
      });
    emit.mockRestore();
    const audit = await dataSource.query<
      Array<{ action: string; payload: Record<string, unknown> }>
    >(
      `SELECT action, payload FROM leave_audit_logs
        WHERE leave_request_id = $1 AND action LIKE 'leave_request.hr_%' ORDER BY id`,
      [draft.id],
    );
    expect(
      audit.map((row) => [
        row.action,
        row.payload.self_recorded,
        row.payload.self_record_reason,
      ]),
    ).toEqual([
      ['leave_request.hr_recorded', true, ownReason],
      ['leave_request.hr_activated', true, ownReason],
      ['leave_request.hr_updated', true, 'Stayed one more day'],
      ['leave_request.hr_cancelled', true, 'Did not go'],
    ]);

    // Switching it off restores the rule.
    await settings.update(companyId, false, actor);
    await expect(hr.preview(companyId, own, actor)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });
});
