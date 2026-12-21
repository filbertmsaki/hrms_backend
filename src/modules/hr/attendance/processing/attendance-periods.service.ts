import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { HrAccessService } from '../../shared/hr-access.service';
import { normalizeDateInput } from '../../shared/hr.utils';
import { lockPayrollLifecycle } from '../../payroll/services/payroll-change-window';
import { AttendancePeriodTransitionDto } from './dtos/attendance-period.dto';
import { buildDateOnlyRange } from '../../shared/hr.utils';

type Period = {
  id: number;
  company_id: number;
  start_date: string;
  end_date: string;
  status: 'OPEN' | 'UNDER_REVIEW' | 'APPROVED' | 'LOCKED' | 'REOPENED';
  snapshot_version: number;
};

type Blocker = { reason: string; count: number };
type PeriodAction = {
  id: number;
  period_id: number;
  actor_id: number;
  action: string;
  summary_id: number | null;
  summary_updated_at: Date | null;
  note: string | null;
  created_at: Date;
};
type UnconfirmedAbsence = {
  id: number;
  employee_no: string;
  employee_name: string;
  attendance_date: string;
};
type PayrollTarget = {
  id: number;
  name: string;
  start_date: string;
  end_date: string;
};

const expectedStatuses: Record<
  AttendancePeriodTransitionDto['action'],
  Period['status'][]
> = {
  review: ['OPEN', 'REOPENED', 'APPROVED'],
  approve: ['UNDER_REVIEW'],
  lock: ['APPROVED'],
  reopen: ['LOCKED'],
};

@Injectable()
export class AttendancePeriodsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly access: HrAccessService,
  ) {}

  async list(actor: AuthenticatedUser) {
    const { companyId } = await this.companyContext(actor);
    return this.dataSource.query<Period[]>(
      `SELECT p.*, start_date::text AS start_date, end_date::text AS end_date
       FROM attendance_periods p WHERE company_id = $1 ORDER BY p.start_date DESC, id DESC`,
      [companyId],
    );
  }

  async create(actor: AuthenticatedUser, start: string, end: string) {
    const { companyId, actorId } = await this.companyContext(actor);
    const from = normalizeDateInput(start, 'start_date');
    const to = normalizeDateInput(end, 'end_date');
    const dayCount = (Date.parse(to) - Date.parse(from)) / 86400000 + 1;
    if (dayCount < 1 || dayCount > 62) {
      throw new BadRequestException(
        'Select an attendance period of 1 to 62 days.',
      );
    }

    return this.dataSource.transaction(async (manager) => {
      await this.lockCompany(manager, companyId);
      const [overlap] = await manager.query<Period[]>(
        `SELECT p.*, start_date::text AS start_date, end_date::text AS end_date FROM attendance_periods p
         WHERE company_id = $1 AND start_date <= $3 AND end_date >= $2
           AND (start_date = end_date) = ($2::date = $3::date)`,
        [companyId, from, to],
      );
      if (overlap?.start_date === from && overlap.end_date === to)
        return overlap;
      if (overlap)
        throw new ConflictException(
          'These dates overlap an existing attendance period.',
        );

      const [period] = await manager.query<Period[]>(
        `INSERT INTO attendance_periods (company_id, start_date, end_date)
         VALUES ($1, $2, $3) RETURNING *, start_date::text AS start_date, end_date::text AS end_date`,
        [companyId, from, to],
      );
      await this.recordAction(manager, period.id, actorId, 'create');
      return period;
    });
  }

  async get(actor: AuthenticatedUser, id: number) {
    const { companyId } = await this.companyContext(actor);
    const manager = this.dataSource.manager;
    const period = await this.findPeriod(manager, companyId, id);
    const [blockers, actions, absences] = await Promise.all([
      period.status === 'LOCKED' ? [] : this.findBlockers(manager, period),
      manager.query<PeriodAction[]>(
        `SELECT * FROM attendance_period_actions WHERE period_id = $1 ORDER BY id DESC`,
        [id],
      ),
      period.status === 'LOCKED'
        ? []
        : manager.query<UnconfirmedAbsence[]>(
            `SELECT s.id, e.employee_no, concat_ws(' ', e.first_name, e.last_name) AS employee_name, s.attendance_date::text AS attendance_date
         FROM attendance_daily_summaries s JOIN employees e ON e.id = s.employee_id
         WHERE s.company_id = $1 AND s.attendance_date BETWEEN $2 AND $3 AND s.attendance_status = 'ABSENT'
           AND COALESCE(s.punch_status, '') <> 'IN_PROGRESS'
           AND COALESCE(s.primary_status, 'ABSENT') = 'ABSENT'
           AND NOT EXISTS (SELECT 1 FROM attendance_period_actions a WHERE a.period_id = $4 AND a.summary_id = s.id
             AND a.summary_updated_at = s.updated_at AND a.action = 'confirm_absence')
         ORDER BY s.attendance_date, s.employee_id LIMIT 100`,
            [companyId, period.start_date, period.end_date, id],
          ),
    ]);
    return { period, blockers, actions, absences };
  }

  async payrollTargets(actor: AuthenticatedUser, id: number) {
    const { companyId } = await this.companyContext(actor);
    const period = await this.findPeriod(
      this.dataSource.manager,
      companyId,
      id,
    );
    return this.dataSource.query<PayrollTarget[]>(
      `SELECT id, name, start_date::text AS start_date, end_date::text AS end_date FROM payroll_periods WHERE company_id = $1 AND status = 'OPEN'
       AND start_date <= $2 AND end_date >= $3 ORDER BY start_date, id`,
      [companyId, period.start_date, period.end_date],
    );
  }

  async confirmAbsence(
    actor: AuthenticatedUser,
    id: number,
    summaryId: number,
    note?: string,
  ) {
    const { companyId, actorId } = await this.companyContext(actor);
    if (!note?.trim())
      throw new BadRequestException(
        'Enter the reason for confirming the absence.',
      );
    return this.dataSource.transaction(async (manager) => {
      await this.lockCompany(manager, companyId);
      const period = await this.findPeriod(manager, companyId, id);
      if (period.status !== 'UNDER_REVIEW')
        throw new ConflictException(
          'Start period review before confirming an absence.',
        );
      const rows = await manager.query<{ id: number }[]>(
        `INSERT INTO attendance_period_actions
          (period_id, actor_id, action, note, summary_id, summary_updated_at)
         SELECT $1, $2, 'confirm_absence', $3, id, updated_at
         FROM attendance_daily_summaries
         WHERE id = $4 AND company_id = $5 AND attendance_date BETWEEN $6 AND $7
           AND attendance_status = 'ABSENT' AND COALESCE(is_provisional, false) = false
           AND COALESCE(punch_status, '') <> 'IN_PROGRESS'
           AND COALESCE(primary_status, 'ABSENT') = 'ABSENT'
         RETURNING id`,
        [
          id,
          actorId,
          note.trim(),
          summaryId,
          companyId,
          period.start_date,
          period.end_date,
        ],
      );
      if (!rows.length)
        throw new NotFoundException(
          'An absence eligible for review was not found.',
        );
      return rows[0];
    });
  }

  async snapshot(
    actor: AuthenticatedUser,
    id: number,
    after: number,
    limit: number,
  ) {
    const { companyId } = await this.companyContext(actor);
    const period = await this.findPeriod(
      this.dataSource.manager,
      companyId,
      id,
    );
    const rows = await this.dataSource.query<
      { result: Record<string, unknown> }[]
    >(
      `SELECT result FROM attendance_period_snapshots
       WHERE period_id = $1 AND version = $2 AND (result->>'id')::integer > $3
       ORDER BY (result->>'id')::integer LIMIT $4`,
      [id, period.snapshot_version, after, limit],
    );
    return {
      version: period.snapshot_version,
      data: rows.map((row) => row.result),
    };
  }

  async report(
    actor: AuthenticatedUser,
    id: number,
    view: 'register' | 'payroll',
  ) {
    const { companyId } = await this.companyContext(actor);
    const period = await this.findPeriod(
      this.dataSource.manager,
      companyId,
      id,
    );
    if (period.status !== 'LOCKED')
      throw new ConflictException(
        'Lock attendance before exporting finalized results.',
      );
    const records = await this.dataSource.query<
      {
        employee_id: number;
        attendance_date: string;
        result: {
          employee_no: string;
          employee_name: string;
          attendance_status: string;
          primary_status: string | null;
          punch_status: string | null;
          work_minutes: number;
          late_minutes: number;
          early_departure_minutes: number;
          approved_overtime_minutes: number;
          confirmed_absence: boolean;
        };
      }[]
    >(
      `SELECT employee_id, attendance_date::text AS attendance_date, result FROM attendance_period_snapshots
       WHERE period_id = $1 AND version = $2 ORDER BY result->>'employee_no', employee_id, attendance_date`,
      [id, period.snapshot_version],
    );
    if (view === 'payroll') {
      return {
        headers: [
          'Employee number',
          'Employee',
          'Date',
          'Attendance',
          'Punch status',
          'Worked minutes',
          'Late minutes',
          'Early departure minutes',
          'Approved overtime minutes',
          'Confirmed absence',
        ],
        rows: records.map(({ attendance_date, result: row }) => [
          row.employee_no,
          row.employee_name,
          attendance_date,
          row.attendance_status,
          row.punch_status ?? '',
          row.work_minutes,
          row.late_minutes,
          row.early_departure_minutes,
          row.approved_overtime_minutes,
          row.confirmed_absence ? 'Yes' : '',
        ]),
        filename: `attendance-payroll-${period.start_date}-v${period.snapshot_version}`,
      };
    }
    const dates = buildDateOnlyRange(period.start_date, period.end_date);
    const employees = new Map<
      number,
      { number: string; name: string; statuses: Map<string, string> }
    >();
    for (const record of records) {
      let employee = employees.get(record.employee_id);
      if (!employee) {
        employee = {
          number: record.result.employee_no,
          name: record.result.employee_name,
          statuses: new Map(),
        };
        employees.set(record.employee_id, employee);
      }
      employee.statuses.set(
        record.attendance_date,
        record.result.primary_status ?? record.result.attendance_status,
      );
    }
    return {
      headers: ['Employee number', 'Employee', ...dates],
      rows: [...employees.values()].map(({ number, name, statuses }) => [
        number,
        name,
        ...dates.map((date) => statuses.get(date) ?? ''),
      ]),
      filename: `attendance-register-${period.start_date}-v${period.snapshot_version}`,
    };
  }

  async transition(
    actor: AuthenticatedUser,
    id: number,
    dto: AttendancePeriodTransitionDto,
  ) {
    const { companyId, actorId } = await this.companyContext(actor);
    return this.dataSource.transaction(async (manager) => {
      await this.lockCompany(manager, companyId);
      const period = await this.findPeriod(manager, companyId, id);
      if (!expectedStatuses[dto.action].includes(period.status)) {
        throw new ConflictException(
          `Cannot ${dto.action} a period in ${period.status} status.`,
        );
      }

      if (dto.action === 'review') {
        await manager.query(
          `UPDATE attendance_periods SET status = 'UNDER_REVIEW' WHERE id = $1`,
          [id],
        );
      }
      if (dto.action === 'approve') {
        await this.assertReady(manager, period);
        await manager.query(
          `INSERT INTO attendance_period_snapshots (period_id, version, employee_id, attendance_date, result)
           SELECT $1, $2, s.employee_id, s.attendance_date, to_jsonb(s) || jsonb_build_object(
             'employee_no', e.employee_no,
             'employee_name', concat_ws(' ', e.first_name, e.middle_name, e.last_name),
             'department_id', CASE WHEN org.branch_id IS NOT NULL OR org.department_id IS NOT NULL
               THEN org.department_id ELSE e.primary_department_id END,
             'approved_overtime_minutes', COALESCE(overtime.approved_minutes, 0),
             'overtime_request_id', overtime.request_id,
             'overtime_pay_kind', COALESCE(overtime.pay_kind,'ORDINARY'),
             'overtime_requests', COALESCE(overtime.items,'[]'::jsonb),
             'processing_lifecycle', 'APPROVED',
             'confirmed_absence', closing_evidence.confirmed_absence,
             'payroll_metrics', jsonb_build_object(
               'scheduled_working_minutes', schedule_minutes.minutes,
               'scheduled_working_day', schedule_minutes.minutes > 0 AND NOT COALESCE((s.flags->>'isOffDay')::boolean, false)
                 AND NOT COALESCE((s.flags->>'isHoliday')::boolean, false),
               'actual_worked_minutes', COALESCE((s.flags->>'actualWorkedMinutes')::integer, s.work_minutes),
               'credited_worked_minutes', s.work_minutes,
               'attendance_status', COALESCE(s.primary_status, s.attendance_status),
               'confirmed_absence', closing_evidence.confirmed_absence,
               'paid_leave_minutes', CASE WHEN s.attendance_status IN ('LEAVE','SICK_LEAVE','ANNUAL_LEAVE') THEN schedule_minutes.minutes
                 ELSE GREATEST(0, COALESCE((s.flags->>'approvedTimeOffMinutes')::integer, 0) - COALESCE((s.flags->>'unpaidTimeOffMinutes')::integer, 0)) END,
               'unpaid_leave_minutes', CASE WHEN s.attendance_status = 'UNPAID_LEAVE' THEN schedule_minutes.minutes
                 ELSE COALESCE((s.flags->>'unpaidTimeOffMinutes')::integer, 0) END,
               'official_duty_minutes', CASE WHEN COALESCE((s.flags->>'coveredByDuty')::boolean, false) THEN schedule_minutes.minutes
                 ELSE COALESCE((s.flags->>'approvedOfficialDutyMinutes')::integer, 0) END,
               'holiday_work_minutes', CASE WHEN COALESCE((s.flags->>'isHoliday')::boolean, false)
                 THEN COALESCE((s.flags->>'actualWorkedMinutes')::integer, s.work_minutes) ELSE 0 END,
               'rest_day_work_minutes', CASE WHEN COALESCE((s.flags->>'isOffDay')::boolean, false)
                 OR COALESCE((s.flags->>'worksOnRestDay')::boolean, false)
                 THEN COALESCE((s.flags->>'actualWorkedMinutes')::integer, s.work_minutes) ELSE 0 END,
               'night_work_minutes', COALESCE((s.flags->>'nightWorkMinutes')::integer,0),
               'on_call_minutes', COALESCE(availability.on_call_minutes, 0),
               'standby_minutes', COALESCE(availability.standby_minutes, 0),
               'qualifying_shift_work', COALESCE((s.flags->>'qualifyingShiftWork')::boolean,false),
               'approved_overtime_minutes', COALESCE(overtime.approved_minutes, 0),
               'approved_night_overtime_minutes', overtime.approved_night_minutes,
               'late_minutes', s.late_minutes,
               'early_departure_minutes', s.early_departure_minutes,
               'adjustment', s.flags->'manualAdjustment'
             )
           )
           FROM attendance_daily_summaries s JOIN employees e ON e.id = s.employee_id AND e.company_id = s.company_id
           LEFT JOIN LATERAL workforce_employee_organization_on(s.company_id, s.employee_id, s.attendance_date) org ON true
           LEFT JOIN LATERAL (
             SELECT FLOOR((SUM(EXTRACT(EPOCH FROM (a.ends_at - a.starts_at))) FILTER (WHERE a.kind='ON_CALL')) / 60)::integer AS on_call_minutes,
               FLOOR((SUM(EXTRACT(EPOCH FROM (a.ends_at - a.starts_at))) FILTER (WHERE a.kind='STANDBY')) / 60)::integer AS standby_minutes
             FROM workforce_day_assignments a
             WHERE a.company_id=s.company_id AND a.employee_id=s.employee_id AND a.attendance_date=s.attendance_date
               AND a.kind IN ('ON_CALL','STANDBY') AND a.cancelled_at IS NULL
           ) availability ON true
           CROSS JOIN LATERAL (SELECT COALESCE(
             (s.schedule_snapshot #>> '{scheduled,workingMinutes}')::integer,
             (s.flags->>'expectedWorkMinutes')::integer, 0
           ) AS minutes) schedule_minutes
           CROSS JOIN LATERAL (SELECT EXISTS (
               SELECT 1 FROM attendance_period_actions a
               WHERE a.period_id = $1 AND a.summary_id = s.id AND a.summary_updated_at = s.updated_at
                 AND a.action = 'confirm_absence'
             ) AS confirmed_absence) closing_evidence
           LEFT JOIN LATERAL (
             SELECT LEAST(s.overtime_minutes, COALESCE(SUM(o.requested_minutes), 0)) AS approved_minutes,
               MAX(o.id) AS request_id,
               MAX(o.pay_kind) AS pay_kind,
               jsonb_agg(jsonb_build_object('id',o.id,'minutes',o.requested_minutes,'kind',o.pay_kind,
                 'nightMinutes',o.approved_night_minutes) ORDER BY o.id) AS items,
               CASE WHEN COUNT(*) = COUNT(o.approved_night_minutes) AND SUM(o.requested_minutes) <= s.overtime_minutes
                 THEN SUM(o.approved_night_minutes)::integer END AS approved_night_minutes
             FROM payroll_overtime_requests o
             WHERE o.company_id = s.company_id AND o.employee_id = s.employee_id
               AND o.work_date = s.attendance_date AND o.status = 'APPROVED'
               AND o.historical_period_id IS NULL
           ) overtime ON true
           WHERE s.company_id = $3 AND s.attendance_date BETWEEN $4 AND $5`,
          [
            id,
            period.snapshot_version + 1,
            companyId,
            period.start_date,
            period.end_date,
          ],
        );
        await manager.query(
          `UPDATE attendance_periods SET status = 'APPROVED', snapshot_version = snapshot_version + 1,
             approved_at = now(), approved_by = $2 WHERE id = $1`,
          [id, actorId],
        );
      }
      if (dto.action === 'lock') {
        await this.assertReady(manager, period);
        await this.assertSnapshotCurrent(manager, period);
        await manager.query(
          `UPDATE attendance_daily_summaries SET finalized_at = now()
           WHERE company_id = $1 AND attendance_date BETWEEN $2 AND $3 AND finalized_at IS NULL`,
          [companyId, period.start_date, period.end_date],
        );
        await manager.query(
          `UPDATE attendance_periods SET status = 'LOCKED', locked_at = now() WHERE id = $1`,
          [id],
        );
      }
      if (dto.action === 'reopen') {
        if (!dto.note?.trim())
          throw new BadRequestException(
            'A reason is required to reopen attendance.',
          );
        const [exit] = await manager.query<{ found: boolean }[]>(
          `SELECT EXISTS(SELECT 1 FROM attendance_payroll_inputs WHERE attendance_period_id = $1) AS found`,
          [id],
        );
        if (exit.found)
          throw new ConflictException(
            'Attendance has been handed to payroll. Record a payroll adjustment.',
          );
        const [parent] = await manager.query<{ found: boolean }[]>(
          `SELECT EXISTS(SELECT 1 FROM attendance_periods p
           WHERE p.company_id = $1 AND p.id <> $2 AND p.status = 'LOCKED'
             AND p.start_date <= $3 AND p.end_date >= $4) AS found`,
          [companyId, id, period.start_date, period.end_date],
        );
        if (parent.found)
          throw new ConflictException(
            'Reopen the enclosing attendance period before reopening this day.',
          );
        await manager.query(
          `UPDATE attendance_periods SET status = 'REOPENED', locked_at = NULL WHERE id = $1`,
          [id],
        );
        await manager.query(
          `UPDATE attendance_daily_summaries SET finalized_at = NULL
           WHERE company_id = $1 AND attendance_date BETWEEN $2 AND $3
             AND NOT EXISTS (SELECT 1 FROM attendance_periods p WHERE p.company_id = $1 AND p.status = 'LOCKED'
               AND attendance_daily_summaries.attendance_date BETWEEN p.start_date AND p.end_date)`,
          [companyId, period.start_date, period.end_date],
        );
      }

      await this.recordAction(
        manager,
        id,
        actorId,
        dto.action,
        dto.note?.trim(),
      );
      return this.findPeriod(manager, companyId, id);
    });
  }

  async handoff(actor: AuthenticatedUser, id: number, payrollPeriodId: number) {
    const { companyId, actorId } = await this.companyContext(actor);
    return this.dataSource.transaction(async (manager) => {
      await lockPayrollLifecycle(manager, companyId);
      await this.lockCompany(manager, companyId);
      const period = await this.findPeriod(manager, companyId, id);
      if (period.status !== 'LOCKED')
        throw new ConflictException(
          'Lock attendance before sending results to payroll.',
        );
      const [payrollPeriod] = await manager.query<{ status: string }[]>(
        `SELECT status FROM payroll_periods WHERE id = $1 AND company_id = $2
           AND start_date <= $3 AND end_date >= $4 FOR UPDATE`,
        [payrollPeriodId, companyId, period.start_date, period.end_date],
      );
      if (!payrollPeriod)
        throw new NotFoundException(
          'A payroll period covering these attendance dates was not found.',
        );
      if (payrollPeriod.status !== 'OPEN')
        throw new ConflictException('Select an open payroll period.');
      const [duplicate] = await manager.query<{ found: boolean }[]>(
        `SELECT EXISTS(SELECT 1 FROM attendance_period_snapshots snap
          JOIN attendance_payroll_inputs prior USING (employee_id, attendance_date)
          WHERE snap.period_id = $1 AND snap.version = $2 AND prior.attendance_period_id <> $1) AS found`,
        [id, period.snapshot_version],
      );
      if (duplicate.found)
        throw new ConflictException(
          'Some dates were already sent to payroll through another attendance period.',
        );

      const [handoff] = await manager.query<{ count: number }[]>(
        `WITH inserted AS (
           INSERT INTO attendance_payroll_inputs
             (attendance_period_id, snapshot_version, payroll_period_id, employee_id, attendance_date, reference_data, imported_by)
           SELECT period_id, version, $3, employee_id, attendance_date, result, $4
           FROM attendance_period_snapshots WHERE period_id = $1 AND version = $2
             AND NOT EXISTS (
               SELECT 1 FROM attendance_payroll_inputs prior
               WHERE prior.attendance_period_id = $1 AND prior.payroll_period_id <> $3
             )
           ON CONFLICT DO NOTHING RETURNING 1
         ) SELECT count(*)::integer AS count FROM inserted`,
        [id, period.snapshot_version, payrollPeriodId, actorId],
      );
      if (handoff.count)
        await this.recordAction(
          manager,
          id,
          actorId,
          'payroll_handoff',
          `Payroll period ${payrollPeriodId}`,
        );
      else {
        const [existing] = await manager.query<{ count: number }[]>(
          `SELECT count(*)::integer AS count FROM attendance_payroll_inputs
           WHERE attendance_period_id = $1 AND payroll_period_id = $2`,
          [id, payrollPeriodId],
        );
        if (!existing.count)
          throw new ConflictException(
            'This attendance period has already been handed to a different payroll period.',
          );
      }
      return {
        attendance_period_id: id,
        payroll_period_id: payrollPeriodId,
        inserted: handoff.count,
      };
    });
  }

  private async findBlockers(
    manager: EntityManager,
    period: Period,
  ): Promise<Blocker[]> {
    return manager.query<Blocker[]>(
      `WITH company_clock AS (
         SELECT COALESCE(
           (SELECT name FROM pg_timezone_names WHERE name = c.metadata->>'timezone'),
           'Africa/Dar_es_Salaam'
         ) AS timezone FROM companies c WHERE c.id = $1
       ), summaries AS (
         SELECT s.*, EXISTS (
           SELECT 1 FROM attendance_period_actions a WHERE a.period_id = $4 AND a.summary_id = s.id
             AND a.summary_updated_at = s.updated_at AND a.action = 'confirm_absence'
         ) AS absence_confirmed
         FROM attendance_daily_summaries s
         WHERE s.company_id = $1 AND s.attendance_date BETWEEN $2 AND $3
       )
       SELECT * FROM (
         SELECT 'PERIOD_NOT_ENDED' AS reason, count(*)::integer AS count
           FROM company_clock WHERE $3::date >= (now() AT TIME ZONE timezone)::date
         UNION ALL SELECT 'INCOMPLETE_SUMMARY', count(*)::integer FROM employees e
           CROSS JOIN generate_series($2::date, $3::date, '1 day') AS days(work_date)
           CROSS JOIN LATERAL workforce_employment_on(e.company_id,e.id,days.work_date::date) employment
           WHERE e.company_id = $1 AND (employment.employment_status = 'active' OR employment.exit_date >= days.work_date::date)
             AND (employment.hire_date IS NULL OR employment.hire_date <= days.work_date::date)
             AND (employment.exit_date IS NULL OR employment.exit_date >= days.work_date::date)
             AND (e.attendance_exempt_from IS NULL OR e.attendance_exempt_from > days.work_date::date)
             AND NOT EXISTS (SELECT 1 FROM summaries s WHERE s.employee_id = e.id AND s.attendance_date = days.work_date::date)
         UNION ALL SELECT 'NO_ATTENDANCE_RECORDS', 1 WHERE NOT EXISTS (SELECT 1 FROM summaries)
         UNION ALL SELECT 'MISSING_SCHEDULE', count(*)::integer FROM summaries WHERE COALESCE(primary_status, attendance_status) = 'NO_SHIFT_SCHEDULE'
         UNION ALL SELECT 'PROCESSING_WINDOW_OPEN', count(*)::integer FROM summaries
           WHERE primary_status IN ('PENDING', 'NOT_YET_CHECKED_IN')
               OR (primary_status = 'PRESENT' AND attendance_status = 'PENDING')
         UNION ALL SELECT 'ABSENCE_TO_CONFIRM', count(*)::integer FROM summaries
           WHERE attendance_status = 'ABSENT' AND NOT absence_confirmed
             AND COALESCE(punch_status, '') <> 'IN_PROGRESS'
             AND COALESCE(primary_status, 'ABSENT') = 'ABSENT'
         UNION ALL SELECT 'INCOMPLETE_PUNCHES', count(*)::integer FROM summaries
           WHERE NOT absence_confirmed AND (is_provisional OR punch_status IN ('MISSING_CHECK_IN', 'MISSING_CHECK_OUT', 'MISSING_BOTH', 'IN_PROGRESS', 'INVALID', 'PENDING_REVIEW'))
         UNION ALL SELECT 'OPEN_PROCESSING_EXCEPTION', count(*)::integer FROM attendance_processing_exceptions x
           WHERE x.company_id = $1 AND x.attendance_date BETWEEN $2 AND $3 AND x.status = 'OPEN'
         UNION ALL SELECT 'PENDING_CORRECTION', count(*)::integer FROM attendance_correction_requests
           WHERE company_id = $1 AND attendance_date BETWEEN $2 AND $3
             AND status IN ('submitted', 'pending_manager_approval', 'pending_hr_approval', 'returned_for_correction')
         UNION ALL SELECT 'PENDING_LEAVE', count(*)::integer FROM leave_requests
           WHERE company_id = $1 AND start_date <= $3 AND end_date >= $2
             AND status IN ('submitted', 'pending_department_manager', 'pending_hr', 'in_review', 'returned_for_correction')
         UNION ALL SELECT 'PENDING_OVERTIME', count(*)::integer FROM payroll_overtime_requests
           WHERE company_id = $1 AND work_date BETWEEN $2 AND $3 AND status IN ('PENDING_MANAGER', 'PENDING_HR')
             AND historical_period_id IS NULL
         UNION ALL SELECT 'OVERTIME_NIGHT_ALLOCATION', count(*)::integer FROM summaries s
           CROSS JOIN LATERAL (SELECT count(*) AS requests,count(o.approved_night_minutes) AS verified,
             sum(o.approved_night_minutes) AS night,sum(o.requested_minutes) AS overtime
             FROM payroll_overtime_requests o WHERE o.company_id=s.company_id AND o.employee_id=s.employee_id
               AND o.work_date=s.attendance_date AND o.status='APPROVED'
               AND o.historical_period_id IS NULL) split
           CROSS JOIN LATERAL (SELECT COALESCE((s.flags->>'nightWorkMinutes')::int,0) AS night,
             COALESCE((s.flags->>'actualWorkedMinutes')::int,s.work_minutes) AS worked) hours
           WHERE split.requests>1 AND hours.night>0 AND hours.night<hours.worked AND (
             split.verified<>split.requests OR split.night<GREATEST(0,hours.night+split.overtime-hours.worked)
             OR split.night>LEAST(hours.night,split.overtime))
         UNION ALL SELECT 'UNREVIEWED_OVERTIME', count(*)::integer FROM summaries s
           WHERE s.overtime_minutes > 0 AND COALESCE((s.flags->>'overtimeRequiresApproval')::boolean, false)
             AND NOT EXISTS (SELECT 1 FROM payroll_overtime_requests o WHERE o.company_id = s.company_id
               AND o.employee_id = s.employee_id AND o.work_date = s.attendance_date
               AND o.status IN ('PENDING_MANAGER', 'PENDING_HR', 'APPROVED', 'REJECTED'))
         UNION ALL SELECT 'UNPROCESSED_EVENTS', count(*)::integer FROM hikvision_attendance_logs h
           CROSS JOIN company_clock c
           WHERE h.company_id = $1 AND (h.event_time AT TIME ZONE 'UTC' AT TIME ZONE c.timezone)::date BETWEEN $2 AND $3
             AND h.processing_status IN ('PENDING', 'FAILED')
         UNION ALL SELECT 'MOBILE_PUNCHES_TO_REVIEW', count(*)::integer FROM attendance_mobile_punches m
           WHERE m.company_id = $1 AND m.attendance_date BETWEEN $2 AND $3 AND
             (m.validation_status = 'PENDING_OVERRIDE' OR (m.validation_status IN ('APPROVED','OVERRIDE_APPROVED') AND NOT m.is_processed))
         UNION ALL SELECT 'RECALCULATION_REQUIRED', count(*)::integer FROM attendance_recalculation_jobs
           WHERE company_id = $1 AND date_from <= $3 AND date_to >= $2 AND status IN ('PENDING', 'PROCESSING', 'FAILED')
         UNION ALL SELECT 'WORKING_TIME_LIMIT', count(*)::integer FROM workforce_working_time_issues($1,$2::date,$3::date)
           WHERE block_period
         UNION ALL SELECT 'STALE_DAILY_PLAN', count(*)::integer FROM workforce_daily_plans p
           JOIN summaries s USING (employee_id,attendance_date)
           WHERE p.company_id=$1 AND p.attendance_date BETWEEN $2 AND $3 AND p.stale
       ) blockers WHERE count > 0`,
      [period.company_id, period.start_date, period.end_date, period.id],
    );
  }

  private async assertReady(manager: EntityManager, period: Period) {
    const blockers = await this.findBlockers(manager, period);
    if (blockers.length)
      throw new ConflictException({
        message: 'Resolve attendance closing blockers first.',
        blockers,
      });
  }

  private async assertSnapshotCurrent(manager: EntityManager, period: Period) {
    const [result] = await manager.query<{ changed: boolean }[]>(
      `WITH live AS (
         SELECT * FROM attendance_daily_summaries WHERE company_id = $3 AND attendance_date BETWEEN $4 AND $5
       ), approved AS (
         SELECT * FROM attendance_period_snapshots WHERE period_id = $1 AND version = $2
       ) SELECT EXISTS (
         SELECT 1 FROM live s FULL JOIN approved a USING (employee_id, attendance_date)
         WHERE s.id IS NULL OR a.result IS NULL OR NOT (a.result @> to_jsonb(s))
           OR (a.result->>'approved_overtime_minutes')::integer <> LEAST(s.overtime_minutes, COALESCE((
             SELECT SUM(o.requested_minutes) FROM payroll_overtime_requests o
               WHERE o.company_id = s.company_id AND o.employee_id = s.employee_id
                 AND o.work_date = s.attendance_date AND o.status = 'APPROVED'
                 AND o.historical_period_id IS NULL
           ), 0))
           OR (a.result ? 'overtime_requests' AND a.result->'overtime_requests' IS DISTINCT FROM COALESCE((
             SELECT jsonb_agg(jsonb_build_object('id',o.id,'minutes',o.requested_minutes,'kind',o.pay_kind,
               'nightMinutes',o.approved_night_minutes) ORDER BY o.id) FROM payroll_overtime_requests o
             WHERE o.company_id=s.company_id AND o.employee_id=s.employee_id AND o.work_date=s.attendance_date AND o.status='APPROVED'
               AND o.historical_period_id IS NULL
           ),'[]'::jsonb))
       ) AS changed`,
      [
        period.id,
        period.snapshot_version,
        period.company_id,
        period.start_date,
        period.end_date,
      ],
    );
    if (result.changed)
      throw new ConflictException(
        'Attendance changed after approval. Return the period to review and approve it again.',
      );
  }

  private async findPeriod(
    manager: EntityManager,
    companyId: number,
    id: number,
  ) {
    const [period] = await manager.query<Period[]>(
      `SELECT p.*, start_date::text AS start_date, end_date::text AS end_date FROM attendance_periods p WHERE company_id = $1 AND id = $2`,
      [companyId, id],
    );
    if (!period) throw new NotFoundException('Attendance period not found.');
    return period;
  }

  private async companyContext(actor: AuthenticatedUser) {
    if (
      !actor.companyId ||
      !actor.companyMembershipId ||
      (await this.access.getAccessibleEmployeeIds(actor)) !== null
    ) {
      throw new ForbiddenException(
        'Company-wide attendance access is required.',
      );
    }
    return { companyId: actor.companyId, actorId: actor.companyMembershipId };
  }

  private async lockCompany(manager: EntityManager, companyId: number) {
    await manager.query('SELECT pg_advisory_xact_lock(41951, $1)', [companyId]);
  }

  private async recordAction(
    manager: EntityManager,
    id: number,
    actorId: number,
    action: string,
    note?: string,
  ) {
    await manager.query(
      `INSERT INTO attendance_period_actions (period_id, actor_id, action, note) VALUES ($1, $2, $3, $4)`,
      [id, actorId, action, note ?? null],
    );
  }
}
