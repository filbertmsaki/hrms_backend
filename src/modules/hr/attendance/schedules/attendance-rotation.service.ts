import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { NotificationCategoryEnum } from '../../../notifications/enums/notification-category.enum';
import { NotificationOrchestratorService } from '../../../notifications/notification-orchestrator.service';
import { HrAccessService } from '../../shared/hr-access.service';
import { buildDateOnlyRange, normalizeDateInput } from '../../shared/hr.utils';
import { AttendanceScheduleResolverService } from '../processing/attendance-schedule-resolver.service';
import { AttendanceScheduleAuditService } from './attendance-schedule-audit.service';
import {
  AttendanceScheduleChangeDto,
  PublishSaturdayRotationDto,
  ReviewAttendanceScheduleChangeDto,
  SaturdayRotationQueryDto,
  SaturdayRotationRowDto,
} from './attendance-rotation.dto';

type Employee = { id: number; name: string };
type Candidate = Employee & { dates: string[] };
type RotationScope = {
  type: NonNullable<SaturdayRotationQueryDto['scope_type']>;
  id: number | null;
};
type RotationAccess = {
  companyId: number;
  employees: number[] | null;
  branches: number[];
  departments: number[];
};
type ScheduleRequest = {
  id: number;
  employee_id: number;
  request_type: AttendanceScheduleChangeDto['request_type'];
  schedule_date: string;
  replacement_date: string | null;
  shift_id: number | null;
  status: string;
};
type Rota = {
  id: number;
  department_id: number | null;
  scope_type?: RotationScope['type'];
  scope_id?: number | null;
  weekdays?: number[];
  rest_days_per_employee?: number;
  week_interval?: number;
  minimum_staff: number;
  assignments: SaturdayRotationRowDto[];
};
type RotationListRow = Rota & {
  company_id: number;
  month: string;
  department: string;
  published_by: number;
  published_at: Date;
};
type ScheduleRequestListRow = ScheduleRequest & { employee_name: string };

type RotationProposal = {
  id: number;
  scope_type: RotationScope['type'];
  scope_id: number | null;
  month: string;
  payload: PublishSaturdayRotationDto;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'PUBLISHED';
  submitted_by: number;
  reviewed_by: number | null;
  decision_note: string | null;
};

@Injectable()
export class AttendanceRotationService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly resolver: AttendanceScheduleResolverService,
    private readonly audit: AttendanceScheduleAuditService,
    private readonly access: HrAccessService,
    @Optional()
    private readonly notifications?: NotificationOrchestratorService,
  ) {}

  async scopes(actor: AuthenticatedUser) {
    const access = await this.rotationAccess(actor);
    return this.dataSource.query<
      { id: number; name: string; type: RotationScope['type'] }[]
    >(
      `SELECT id, name, 'DEPARTMENT' AS type FROM departments WHERE company_id = $1 AND ($2 OR id = ANY($3::int[]))
       UNION ALL SELECT id, name, 'BRANCH' FROM branches WHERE company_id = $1 AND ($2 OR id = ANY($4::int[]))
       UNION ALL SELECT id, name, 'GROUP' FROM workforce_groups WHERE company_id = $1 AND $2
       UNION ALL SELECT 0, 'Company', 'COMPANY' WHERE $2
       ORDER BY type, name`,
      [
        access.companyId,
        access.employees === null,
        access.departments,
        access.branches,
      ],
    );
  }

  async list(actor: AuthenticatedUser) {
    const access = await this.rotationAccess(actor);
    return this.dataSource.query<RotationListRow[]>(
      `SELECT r.*, r.month::text AS month, COALESCE(d.name, b.name, g.name, c.name) AS department
       FROM attendance_saturday_rotations r JOIN companies c ON c.id = r.company_id
       LEFT JOIN departments d ON r.scope_type = 'DEPARTMENT' AND d.id = r.scope_id AND d.company_id = r.company_id
       LEFT JOIN branches b ON r.scope_type = 'BRANCH' AND b.id = r.scope_id AND b.company_id = r.company_id
       LEFT JOIN workforce_groups g ON r.scope_type = 'GROUP' AND g.id = r.scope_id AND g.company_id = r.company_id
       WHERE r.company_id = $1 AND ($2 OR (
         ((r.scope_type = 'DEPARTMENT' AND r.scope_id = ANY($3::int[]))
          OR (r.scope_type = 'BRANCH' AND r.scope_id = ANY($4::int[])))
         AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r.assignments::jsonb) item
                         WHERE NOT ((item->>'employee_id')::integer = ANY($5::int[])))
       )) ORDER BY r.month DESC, department`,
      [
        access.companyId,
        access.employees === null,
        access.departments,
        access.branches,
        access.employees,
      ],
    );
  }

  async preview(actor: AuthenticatedUser, dto: SaturdayRotationQueryDto) {
    const access = await this.rotationAccess(actor);
    const calendar = await this.calendar(access, dto);
    const quota = dto.rest_days_per_employee ?? 1;
    const slots = new Map(
      calendar.staff.map(({ date, working }) => [
        date,
        Math.max(0, working - dto.minimum_staff),
      ]),
    );
    const choices = new Map<string, number[]>();
    const byEmployee = new Map(
      calendar.employees.map((employee) => [employee.id, employee]),
    );
    const assign = (employee: Candidate, visited: Set<string>): boolean => {
      for (const date of employee.dates) {
        if (visited.has(date)) continue;
        visited.add(date);
        const assigned = choices.get(date) ?? [];
        if (assigned.includes(employee.id)) continue;
        if (assigned.length < (slots.get(date) ?? 0)) {
          choices.set(date, [...assigned, employee.id]);
          return true;
        }
        for (const incumbent of assigned) {
          if (!assign(byEmployee.get(incumbent)!, visited)) continue;
          choices.set(
            date,
            assigned.map((id) => (id === incumbent ? employee.id : id)),
          );
          return true;
        }
      }
      return false;
    };
    const unassigned = [...calendar.employees]
      .sort((a, b) => a.dates.length - b.dates.length || a.id - b.id)
      .filter((employee) => {
        for (let granted = 0; granted < quota; granted++)
          if (!assign(employee, new Set())) return true;
        return false;
      });
    const assignments = [...choices].flatMap(([date, employees]) =>
      employees.map((employee_id) => ({ employee_id, date })),
    );
    return { ...calendar, assignments, unassigned };
  }

  async proposals(actor: AuthenticatedUser) {
    const access = await this.rotationAccess(actor);
    return this.dataSource.query<RotationProposal[]>(
      `SELECT r.*,r.month::text AS month, r.submitted_by<>$6::int AS can_review,
         COALESCE(d.name,b.name,g.name,c.name) AS scope_name
       FROM workforce_rest_rotation_proposals r JOIN companies c ON c.id=r.company_id
       LEFT JOIN departments d ON r.scope_type='DEPARTMENT' AND d.id=r.scope_id AND d.company_id=r.company_id
       LEFT JOIN branches b ON r.scope_type='BRANCH' AND b.id=r.scope_id AND b.company_id=r.company_id
       LEFT JOIN workforce_groups g ON r.scope_type='GROUP' AND g.id=r.scope_id AND g.company_id=r.company_id
       WHERE r.company_id=$1 AND ($2 OR (
         ((r.scope_type='DEPARTMENT' AND r.scope_id=ANY($3::int[]))
          OR (r.scope_type='BRANCH' AND r.scope_id=ANY($4::int[])))
         AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r.payload->'assignments') item
                         WHERE NOT ((item->>'employee_id')::int=ANY($5::int[])))
       )) ORDER BY (r.status IN ('PENDING','APPROVED')) DESC,r.submitted_at DESC LIMIT 100`,
      [
        access.companyId,
        access.employees === null,
        access.departments,
        access.branches,
        access.employees,
        actor.companyMembershipId,
      ],
    );
  }

  async propose(actor: AuthenticatedUser, dto: PublishSaturdayRotationDto) {
    const access = await this.rotationAccess(actor);
    const scope = this.rotationScope(dto);
    return this.dataSource.transaction(async (manager) => {
      await this.lockSchedules(manager, access.companyId);
      await this.validateRotation(access, dto, manager);
      const [proposal] = await manager.query<RotationProposal[]>(
        `INSERT INTO workforce_rest_rotation_proposals (company_id,scope_type,scope_id,month,payload,submitted_by)
         VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING *`,
        [
          access.companyId,
          scope.type,
          scope.id,
          `${dto.month}-01`,
          dto,
          actor.companyMembershipId,
        ],
      );
      if (!proposal)
        throw new ConflictException(
          'A rotation proposal is already open for this scope and month.',
        );
      await this.audit.log(
        {
          companyId: access.companyId,
          entityType: 'REST_ROTATION_PROPOSAL',
          entityId: proposal.id,
          action: 'SUBMIT',
          actorUserId: actor.id,
          afterState: { status: proposal.status },
        },
        manager,
      );
      return proposal;
    });
  }

  async decideProposal(
    actor: AuthenticatedUser,
    id: number,
    decision: ReviewAttendanceScheduleChangeDto,
  ) {
    const access = await this.rotationAccess(actor);
    return this.dataSource.transaction(async (manager) => {
      await this.lockSchedules(manager, access.companyId);
      const before = await this.proposalForUpdate(access, id, manager);
      if (before.submitted_by === actor.companyMembershipId) {
        throw new ForbiddenException(
          'A different user must review the rotation proposal.',
        );
      }
      if (
        before.status !== 'PENDING' &&
        !(before.status === 'APPROVED' && decision.status === 'REJECTED')
      ) {
        throw new ConflictException(
          'The rotation proposal is no longer awaiting this decision.',
        );
      }
      const note = decision.note?.trim() || null;
      if (decision.status === 'REJECTED' && !note)
        throw new BadRequestException('Enter a rejection reason.');
      if (decision.status === 'APPROVED')
        await this.validateRotation(access, before.payload, manager);
      const [after] = await manager.query<RotationProposal[]>(
        `WITH changed AS (
           UPDATE workforce_rest_rotation_proposals
           SET status=$3,reviewed_by=$4,reviewed_at=clock_timestamp(),decision_note=$5
           WHERE company_id=$1 AND id=$2 RETURNING *
         ) SELECT * FROM changed`,
        [
          access.companyId,
          id,
          decision.status,
          actor.companyMembershipId,
          note,
        ],
      );
      await this.audit.log(
        {
          companyId: access.companyId,
          entityType: 'REST_ROTATION_PROPOSAL',
          entityId: id,
          action: decision.status,
          actorUserId: actor.id,
          beforeState: { status: before.status },
          afterState: { status: after.status, note },
        },
        manager,
      );
      return after;
    });
  }

  private async proposalForUpdate(
    access: RotationAccess,
    id: number,
    manager: EntityManager,
  ) {
    const [proposal] = await manager.query<RotationProposal[]>(
      `SELECT * FROM workforce_rest_rotation_proposals r WHERE r.company_id=$1 AND r.id=$2
       AND ($3 OR (
         ((r.scope_type='DEPARTMENT' AND r.scope_id=ANY($4::int[]))
          OR (r.scope_type='BRANCH' AND r.scope_id=ANY($5::int[])))
         AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r.payload->'assignments') item
                         WHERE NOT ((item->>'employee_id')::int=ANY($6::int[])))
       )) FOR UPDATE`,
      [
        access.companyId,
        id,
        access.employees === null,
        access.departments,
        access.branches,
        access.employees,
      ],
    );
    if (!proposal)
      throw new NotFoundException('Rest-day rotation proposal not found.');
    return proposal;
  }

  private async validateRotation(
    access: RotationAccess,
    dto: PublishSaturdayRotationDto,
    manager: EntityManager,
  ) {
    const { companyId } = access;
    const scope = this.rotationScope(dto);
    const quota = dto.rest_days_per_employee ?? 1;
    const calendar = await this.calendar(access, dto, manager);
    const [existing] = await manager.query<{ id: number }[]>(
      `SELECT id FROM attendance_saturday_rotations
         WHERE company_id = $1 AND scope_type = $2 AND scope_id IS NOT DISTINCT FROM $3 AND month = $4`,
      [companyId, scope.type, scope.id, `${dto.month}-01`],
    );
    if (existing)
      throw new ConflictException(
        'A rotation is already published for this scope and month.',
      );
    const seen = new Set<string>();
    const granted = new Map<number, number>();
    const totals = new Map<string, number>();
    for (const row of dto.assignments) {
      if (
        seen.has(`${row.employee_id}:${row.date}`) ||
        !calendar.employees
          .find((employee) => employee.id === row.employee_id)
          ?.dates.includes(row.date)
      ) {
        throw new BadRequestException(
          'Allocate distinct rest days from the employee’s eligible dates.',
        );
      }
      seen.add(`${row.employee_id}:${row.date}`);
      granted.set(row.employee_id, (granted.get(row.employee_id) ?? 0) + 1);
      totals.set(row.date, (totals.get(row.date) ?? 0) + 1);
    }
    if (
      !seen.size ||
      calendar.employees.some(
        (employee) => granted.get(employee.id) !== quota,
      ) ||
      calendar.staff.some(
        (day) =>
          totals.has(day.date) &&
          day.working - totals.get(day.date)! < dto.minimum_staff,
      )
    ) {
      throw new ConflictException(
        'The selected rest days do not meet the employee quota and minimum staffing requirement.',
      );
    }
  }

  async publish(actor: AuthenticatedUser, proposalId: number) {
    const access = await this.rotationAccess(actor);
    const { companyId } = access;
    return this.dataSource.transaction(async (manager) => {
      await this.lockSchedules(manager, companyId);
      const proposal = await this.proposalForUpdate(
        access,
        proposalId,
        manager,
      );
      if (proposal.status !== 'APPROVED')
        throw new ConflictException(
          'Approve the rotation proposal before publishing it.',
        );
      const dto = proposal.payload;
      const scope = this.rotationScope(dto);
      const quota = dto.rest_days_per_employee ?? 1;
      await this.validateRotation(access, dto, manager);
      const [rota] = await manager.query<Rota[]>(
        `INSERT INTO attendance_saturday_rotations (company_id, department_id, month, minimum_staff, assignments, published_by,
           scope_type, scope_id, weekdays, rest_days_per_employee, week_interval)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
        [
          companyId,
          scope.type === 'DEPARTMENT' ? scope.id : null,
          `${dto.month}-01`,
          dto.minimum_staff,
          JSON.stringify(dto.assignments),
          actor.companyMembershipId,
          scope.type,
          scope.id,
          dto.weekdays ?? [6],
          quota,
          dto.week_interval ?? 1,
        ],
      );
      for (const row of dto.assignments)
        await this.publishRest(
          manager,
          actor,
          row.employee_id,
          row.date,
          rota.id,
        );
      await this.audit.log(
        {
          companyId,
          entityType: 'SATURDAY_ROTATION',
          entityId: rota.id,
          action: 'PUBLISH',
          actorUserId: actor.id,
          afterState: { assignments: dto.assignments },
        },
        manager,
      );
      for (const row of dto.assignments) {
        await this.notice(
          manager,
          companyId,
          row.employee_id,
          'attendance.saturday_rotation_published',
          rota.id,
          'Rest-day rotation published',
          `Your rest day is scheduled for ${row.date}.`,
          row.date,
        );
      }
      await manager.query(
        `UPDATE workforce_rest_rotation_proposals SET status='PUBLISHED',published_rotation_id=$3
         WHERE company_id=$1 AND id=$2`,
        [companyId, proposalId, rota.id],
      );
      return rota;
    });
  }

  async request(actor: AuthenticatedUser, dto: AttendanceScheduleChangeDto) {
    const { companyId, employeeId } = actor;
    if (!companyId || !employeeId || !actor.companyMembershipId)
      throw new ForbiddenException('An employee account is required.');
    const date = normalizeDateInput(dto.schedule_date, 'schedule_date');
    const replacement = dto.replacement_date
      ? normalizeDateInput(dto.replacement_date, 'replacement_date')
      : null;
    const today = await this.today(companyId);
    if (
      !dto.reason.trim() ||
      date <= today ||
      (replacement && replacement <= today)
    ) {
      throw new BadRequestException(
        'Choose future schedule dates and enter a reason.',
      );
    }
    if (dto.request_type === 'SHIFT_CHANGE') {
      if (!dto.shift_id || replacement)
        throw new BadRequestException('Choose a shift for the requested date.');
      await this.verifyShift(companyId, dto.shift_id);
    } else if (
      !replacement ||
      dto.shift_id ||
      replacement === date ||
      replacement.slice(0, 7) !== date.slice(0, 7)
    ) {
      throw new BadRequestException(
        'Choose two different dates in the same rotation month.',
      );
    }
    const [row] = await this.dataSource.query<ScheduleRequest[]>(
      `INSERT INTO attendance_schedule_change_requests (company_id, employee_id, request_type, schedule_date, replacement_date, shift_id, reason)
       VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING
       RETURNING *, schedule_date::text AS schedule_date, replacement_date::text AS replacement_date`,
      [
        companyId,
        employeeId,
        dto.request_type,
        date,
        replacement,
        dto.shift_id ?? null,
        dto.reason.trim(),
      ],
    );
    if (!row)
      throw new ConflictException(
        'A request is already pending for this date.',
      );
    return row;
  }

  async requests(actor: AuthenticatedUser, own: boolean) {
    if (!actor.companyId || (own && !actor.employeeId))
      throw new ForbiddenException('Select a company or employee account.');
    const employeeIds = own
      ? [actor.employeeId!]
      : await this.access.getAccessibleEmployeeIds(actor);
    return this.dataSource.query<ScheduleRequestListRow[]>(
      `SELECT r.*, r.schedule_date::text AS schedule_date, r.replacement_date::text AS replacement_date,
        concat_ws(' ', e.first_name, e.last_name) AS employee_name
      FROM attendance_schedule_change_requests r JOIN employees e ON e.id = r.employee_id
      WHERE r.company_id = $1 AND ($2::integer[] IS NULL OR r.employee_id = ANY($2)) ORDER BY r.created_at DESC`,
      [actor.companyId, employeeIds],
    );
  }

  async requestableShifts(actor: AuthenticatedUser) {
    if (!actor.companyId || !actor.employeeId)
      throw new ForbiddenException('An employee account is required.');
    return this.dataSource.query<Employee[]>(
      `SELECT id, name FROM shifts WHERE company_id = $1 AND status = 'ACTIVE'
       AND deleted_at IS NULL ORDER BY name`,
      [actor.companyId],
    );
  }

  async review(
    actor: AuthenticatedUser,
    id: number,
    dto: ReviewAttendanceScheduleChangeDto,
  ) {
    const companyId = actor.companyId!;
    const allowed = await this.access.getAccessibleEmployeeIds(actor);
    if (!actor.companyMembershipId)
      throw new ForbiddenException('Company membership is required.');
    if (dto.status === 'REJECTED' && !dto.note?.trim())
      throw new BadRequestException('Enter a reason for the rejection.');
    await this.dataSource.transaction(async (manager) => {
      await this.lockSchedules(manager, companyId);
      const [request] = await manager.query<ScheduleRequest[]>(
        `SELECT r.*, r.schedule_date::text AS schedule_date, r.replacement_date::text AS replacement_date
         FROM attendance_schedule_change_requests r WHERE company_id = $1 AND id = $2 FOR UPDATE`,
        [companyId, id],
      );
      if (!request || (allowed && !allowed.includes(request.employee_id)))
        throw new NotFoundException('Schedule request not found.');
      if (actor.employeeId === request.employee_id)
        throw new ForbiddenException(
          'You cannot review your own schedule request.',
        );
      if (request.status !== 'PENDING')
        throw new ConflictException('This request has already been reviewed.');
      if (dto.status === 'APPROVED') {
        const today = await this.today(companyId, manager);
        if (
          request.schedule_date <= today ||
          (request.replacement_date && request.replacement_date <= today)
        ) {
          throw new ConflictException(
            'The requested schedule date has already started.',
          );
        }
        if (request.request_type === 'SATURDAY_SWAP')
          await this.applySwap(manager, actor, request);
        else {
          await this.verifyShift(companyId, request.shift_id!);
          const existing = await this.resolver.resolveForDate(
            companyId,
            request.employee_id,
            request.schedule_date,
          );
          if (
            existing.source === 'SHIFT_SCHEDULE' ||
            existing.source === 'PUBLISHED_EMPLOYEE_SCHEDULE'
          ) {
            throw new ConflictException(
              'An existing roster entry or override must be revised before approving the request.',
            );
          }
          const rows = await manager.query<{ id: number }[]>(
            `INSERT INTO workforce_schedule_entries (company_id, employee_id, schedule_date, shift_id, status, source, published_by, published_at)
             VALUES ($1,$2,$3,$4,'PUBLISHED','SHIFT_CHANGE_REQUEST',$5,now()) ON CONFLICT DO NOTHING RETURNING id`,
            [
              companyId,
              request.employee_id,
              request.schedule_date,
              request.shift_id,
              actor.companyMembershipId,
            ],
          );
          if (!rows.length)
            throw new ConflictException(
              'A roster entry already exists for this date.',
            );
        }
      }
      await manager.query(
        `UPDATE attendance_schedule_change_requests SET status = $2, decision_note = $3, reviewed_at = now(), reviewed_by = $4 WHERE id = $1`,
        [id, dto.status, dto.note?.trim() ?? null, actor.companyMembershipId],
      );
      const date = request.replacement_date ?? request.schedule_date;
      const status = dto.status.toLowerCase();
      await this.notice(
        manager,
        companyId,
        request.employee_id,
        'attendance.schedule_change_decided',
        id,
        `Schedule request ${status}`,
        `Your schedule request for ${date} was ${status}.`,
        date,
        status,
      );
    });
    return { id, status: dto.status };
  }

  private async applySwap(
    manager: EntityManager,
    actor: AuthenticatedUser,
    request: ScheduleRequest,
  ) {
    const companyId = actor.companyId!;
    const [rota] = await manager.query<Rota[]>(
      `SELECT * FROM attendance_saturday_rotations
      WHERE company_id = $1 AND month = $2 AND assignments @> $3::jsonb FOR UPDATE`,
      [
        companyId,
        `${request.schedule_date.slice(0, 7)}-01`,
        JSON.stringify([
          { employee_id: request.employee_id, date: request.schedule_date },
        ]),
      ],
    );
    if (!rota)
      throw new ConflictException(
        'The existing rest day is no longer assigned to the employee.',
      );
    const replacement = request.replacement_date!;
    if (
      !(rota.weekdays ?? [6]).includes(
        new Date(`${replacement}T00:00:00Z`).getUTCDay(),
      )
    ) {
      throw new ConflictException(
        'The replacement is outside this rotation’s weekdays.',
      );
    }
    if (
      Math.floor((Number(replacement.slice(8)) - 1) / 7) %
        (rota.week_interval ?? 1) !==
      0
    ) {
      throw new ConflictException(
        'The replacement is outside this rotation’s frequency.',
      );
    }
    const staff = await this.staff(
      companyId,
      {
        type: rota.scope_type ?? 'DEPARTMENT',
        id: rota.scope_id ?? rota.department_id,
      },
      [replacement],
    );
    const away = await this.approvedTimeOff(companyId, staff, [replacement]);
    const schedules = await Promise.all(
      staff.map((employee) =>
        this.resolver.resolveForDate(companyId, employee.id, replacement),
      ),
    );
    const working = schedules.filter(
      (schedule) =>
        !schedule.isOffDay &&
        !schedule.isHoliday &&
        schedule.scheduleStartAt &&
        schedule.scheduleEndAt &&
        !away.has(`${schedule.employeeId}:${replacement}`),
    );
    if (
      !working.some(
        (schedule) =>
          schedule.employeeId === request.employee_id &&
          schedule.source !== 'SHIFT_SCHEDULE' &&
          schedule.source !== 'PUBLISHED_EMPLOYEE_SCHEDULE',
      ) ||
      working.length - 1 < rota.minimum_staff
    ) {
      throw new ConflictException(
        'The requested date is a holiday, an off day, or would leave staffing below the minimum.',
      );
    }
    const [, removed] = await manager.query<[unknown[], number]>(
      `DELETE FROM workforce_schedule_entries WHERE company_id = $1 AND employee_id = $2 AND schedule_date = $3
       AND entry_kind = 'PUBLISHED_EMPLOYEE_SCHEDULE' AND source = 'SATURDAY_ROTATION'`,
      [companyId, request.employee_id, request.schedule_date],
    );
    if (removed !== 1)
      throw new ConflictException(
        'The original rest day is no longer available.',
      );
    await this.publishRest(
      manager,
      actor,
      request.employee_id,
      replacement,
      rota.id,
    );
    const assignments = rota.assignments.map((row) =>
      row.employee_id === request.employee_id &&
      row.date === request.schedule_date
        ? { ...row, date: replacement }
        : row,
    );
    await manager.query(
      `UPDATE attendance_saturday_rotations SET assignments = $2 WHERE id = $1`,
      [rota.id, JSON.stringify(assignments)],
    );
    await this.audit.log(
      {
        companyId,
        entityType: 'SATURDAY_ROTATION',
        entityId: rota.id,
        action: 'APPROVE_SWAP',
        actorUserId: actor.id,
        beforeState: { assignments: rota.assignments },
        afterState: { assignments, request_id: request.id },
      },
      manager,
    );
  }

  private async calendar(
    { companyId, employees: allowed, branches, departments }: RotationAccess,
    dto: SaturdayRotationQueryDto,
    reader: DataSource | EntityManager = this.dataSource,
  ) {
    const scope = this.rotationScope(dto);
    if (
      allowed !== null &&
      !(
        scope.id &&
        ((scope.type === 'BRANCH' && branches.includes(scope.id)) ||
          (scope.type === 'DEPARTMENT' && departments.includes(scope.id)))
      )
    ) {
      throw new ForbiddenException(
        'You do not have scheduling access to this rotation scope.',
      );
    }
    const first = `${dto.month}-01`;
    const last = new Date(
      Date.UTC(Number(dto.month.slice(0, 4)), Number(dto.month.slice(5)), 0),
    )
      .toISOString()
      .slice(0, 10);
    const today = await this.today(companyId, reader);
    const dates = buildDateOnlyRange(first, last).filter(
      (date) =>
        date > today &&
        (dto.weekdays ?? [6]).includes(
          new Date(`${date}T00:00:00Z`).getUTCDay(),
        ) &&
        Math.floor((Number(date.slice(8)) - 1) / 7) %
          (dto.week_interval ?? 1) ===
          0,
    );
    if (!dates.length)
      throw new BadRequestException(
        'Select a month with eligible future dates on the rotation calendar.',
      );
    const staff = await this.staff(companyId, scope, dates, reader);
    if (
      allowed !== null &&
      staff.some((employee) => !allowed.includes(employee.id))
    ) {
      throw new ForbiddenException(
        'The rotation includes employees outside your scheduling access.',
      );
    }
    const away = await this.approvedTimeOff(companyId, staff, dates);
    const counts = new Map(
      dates.map((date) => [
        date,
        { date, working: 0, remote: 0, officialDuty: 0, leave: 0, resting: 0 },
      ]),
    );
    const employees: Candidate[] = [];
    for (const employee of staff) {
      const schedules = await this.resolver.resolveForDateRange(
        companyId,
        employee.id,
        dates,
      );
      const eligible: string[] = [];
      for (const schedule of schedules) {
        const count = counts.get(schedule.scheduleDate);
        if (!count || !employee.dates.includes(schedule.scheduleDate)) continue;
        const absence = away.get(`${employee.id}:${schedule.scheduleDate}`);
        if (schedule.isHoliday || schedule.isOffDay) {
          count.resting++;
          continue;
        }
        if (absence) {
          count[absence]++;
          continue;
        }
        if (!schedule.scheduleStartAt || !schedule.scheduleEndAt) continue;
        count.working++;
        if (
          schedule.source !== 'SHIFT_SCHEDULE' &&
          schedule.source !== 'PUBLISHED_EMPLOYEE_SCHEDULE'
        )
          eligible.push(schedule.scheduleDate);
      }
      if (eligible.length) employees.push({ ...employee, dates: eligible });
    }
    return {
      employees,
      staff: [...counts.values()],
    };
  }

  private rotationScope(dto: SaturdayRotationQueryDto): RotationScope {
    const type = dto.scope_type ?? 'DEPARTMENT';
    const id = type === 'COMPANY' ? null : (dto.scope_id ?? dto.department_id);
    if (type !== 'COMPANY' && !id)
      throw new BadRequestException('Choose the rotation scope.');
    return { type, id: id ?? null };
  }

  private async staff(
    companyId: number,
    scope: RotationScope,
    dates: string[],
    reader: DataSource | EntityManager = this.dataSource,
  ) {
    const employees = await reader.query<Candidate[]>(
      `SELECT e.id, concat_ws(' ', e.first_name, e.last_name) AS name, array_agg(d.work_date::text ORDER BY d.work_date) AS dates
       FROM employees e CROSS JOIN unnest($4::date[]) d(work_date)
       LEFT JOIN LATERAL workforce_employee_organization_on(e.company_id, e.id, d.work_date) org ON true
       WHERE e.company_id = $1 AND (e.hire_date IS NULL OR e.hire_date <= d.work_date)
         AND (e.employment_status = 'active' OR e.exit_date >= d.work_date)
         AND (e.exit_date IS NULL OR e.exit_date >= d.work_date)
         AND ($2 = 'COMPANY' OR ($2 = 'DEPARTMENT' AND org.department_id = $3)
           OR ($2 = 'BRANCH' AND org.branch_id = $3) OR ($2 = 'GROUP' AND EXISTS (
             SELECT 1 FROM workforce_group_memberships gm WHERE gm.company_id = e.company_id
               AND gm.group_id = $3 AND gm.employee_id = e.id AND gm.effective_from <= d.work_date
               AND (gm.effective_to IS NULL OR gm.effective_to >= d.work_date))))
       GROUP BY e.id ORDER BY e.id LIMIT 501`,
      [companyId, scope.type, scope.id, dates],
    );
    if (employees.length > 500)
      throw new BadRequestException(
        'A rotation can contain up to 500 employees.',
      );
    return employees;
  }

  private async publishRest(
    manager: EntityManager,
    actor: AuthenticatedUser,
    employeeId: number,
    date: string,
    rotaId: number,
  ) {
    const rows = await manager.query<{ id: number }[]>(
      `INSERT INTO workforce_schedule_entries (company_id, employee_id, schedule_date, is_off_day, status, source, published_by, published_at, remarks)
       VALUES ($1,$2,$3,true,'PUBLISHED','SATURDAY_ROTATION',$4,now(),$5) ON CONFLICT DO NOTHING RETURNING id`,
      [
        actor.companyId,
        employeeId,
        date,
        actor.companyMembershipId,
        `Rest-day rotation ${rotaId}`,
      ],
    );
    if (!rows.length)
      throw new ConflictException(
        'A roster entry already exists on one of the proposed rest days.',
      );
  }

  private async verifyShift(companyId: number, shiftId: number) {
    const [shift] = await this.dataSource.query<{ id: number }[]>(
      `SELECT id FROM shifts WHERE company_id = $1 AND id = $2 AND deleted_at IS NULL AND status = 'ACTIVE'`,
      [companyId, shiftId],
    );
    if (!shift)
      throw new NotFoundException('An active company shift was not found.');
  }

  private async approvedTimeOff(
    companyId: number,
    employees: Employee[],
    dates: string[],
  ) {
    const rows = await this.dataSource.query<
      {
        employee_id: number;
        absent_date: string;
        kind: 'leave' | 'officialDuty' | 'remote';
      }[]
    >(
      `SELECT l.employee_id, days.absent_date::text AS absent_date, 'leave' AS kind
       FROM leave_requests l CROSS JOIN unnest($3::date[]) AS days(absent_date)
       WHERE l.company_id = $1 AND l.employee_id = ANY($2::int[]) AND l.status = 'approved'
         AND days.absent_date BETWEEN l.start_date AND l.end_date
       UNION ALL SELECT duty.employee_id, days.absent_date::text, 'officialDuty'
       FROM attendance_business_trips duty CROSS JOIN unnest($3::date[]) AS days(absent_date)
       WHERE duty.company_id = $1 AND duty.employee_id = ANY($2::int[]) AND duty.status = 'approved'
         AND days.absent_date BETWEEN duty.start_date AND duty.end_date
       UNION ALL SELECT remote.employee_id, days.absent_date::text, 'remote'
       FROM attendance_work_from_home_requests remote CROSS JOIN unnest($3::date[]) AS days(absent_date)
       WHERE remote.company_id = $1 AND remote.employee_id = ANY($2::int[]) AND remote.status = 'APPROVED'
         AND days.absent_date BETWEEN remote.start_date AND remote.end_date
       ORDER BY kind DESC`,
      [companyId, employees.map((employee) => employee.id), dates],
    );
    return new Map(
      rows.map((row) => [`${row.employee_id}:${row.absent_date}`, row.kind]),
    );
  }

  private async notice(
    manager: EntityManager,
    companyId: number,
    employeeId: number,
    event: string,
    entityId: number,
    title: string,
    message: string,
    date: string,
    decision?: string,
  ) {
    if (!this.notifications) return;
    const [recipient] = await manager.query<{ id: number }[]>(
      `SELECT cu.id FROM employees e JOIN company_users cu ON cu.id = e.company_user_id AND cu.company_id = e.company_id
       WHERE e.company_id = $1 AND e.id = $2 AND cu.status = 'active'`,
      [companyId, employeeId],
    );
    if (!recipient) return;
    await this.notifications.create(
      {
        company_id: companyId,
        receiver_company_user_id: recipient.id,
        category: NotificationCategoryEnum.HR,
        title,
        message,
        related_module: 'attendance',
        action_url: '/dashboard/attendance/schedule-preview',
        entity_id: entityId,
        event_key: event,
        template_code: event,
        dedupe_key: `${event}:${entityId}:${employeeId}:${date}`,
        payload: { schedule_date: date, ...(decision && { decision }) },
      },
      manager,
    );
  }

  private async rotationAccess(
    actor: AuthenticatedUser,
  ): Promise<RotationAccess> {
    if (!actor.companyId || !actor.companyMembershipId) {
      throw new ForbiddenException('Company scheduling access is required.');
    }
    const employees = await this.access.getAccessibleEmployeeIds(actor);
    const [branches, departments] =
      employees === null
        ? [[], []]
        : await Promise.all([
            this.access.getAccessibleBranchIds(actor),
            this.access.getAccessibleDepartmentIds(actor),
          ]);
    return {
      companyId: actor.companyId,
      employees,
      branches: branches ?? [],
      departments: departments ?? [],
    };
  }

  private async lockSchedules(manager: EntityManager, companyId: number) {
    await manager.query('SELECT pg_advisory_xact_lock(41953, $1)', [companyId]);
  }

  private async today(
    companyId: number,
    reader: DataSource | EntityManager = this.dataSource,
  ) {
    const [day] = await reader.query<{ today: string }[]>(
      `SELECT ((CURRENT_TIMESTAMP AT TIME ZONE COALESCE(z.name, 'UTC'))::date)::text AS today
       FROM companies c LEFT JOIN pg_timezone_names z ON z.name = c.metadata->>'timezone'
       WHERE c.id = $1`,
      [companyId],
    );
    if (!day) throw new NotFoundException('Company not found.');
    return day.today;
  }
}
