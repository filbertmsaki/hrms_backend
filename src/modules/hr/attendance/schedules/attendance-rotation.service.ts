import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { NotificationCategoryEnum } from '../../../notifications/enums/notification-category.enum';
import { NotificationOrchestratorService } from '../../../notifications/notification-orchestrator.service';
import { HrAccessService } from '../../shared/hr-access.service';
import {
  buildDateOnlyRange,
  formatDateInTimeZone,
  normalizeDateInput,
} from '../../shared/hr.utils';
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
  department_id: number;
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

@Injectable()
export class AttendanceRotationService {
  private readonly logger = new Logger(AttendanceRotationService.name);
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly resolver: AttendanceScheduleResolverService,
    private readonly audit: AttendanceScheduleAuditService,
    private readonly access: HrAccessService,
    @Optional()
    private readonly notifications?: NotificationOrchestratorService,
  ) {}

  async departments(actor: AuthenticatedUser) {
    const companyId = await this.companyWide(actor);
    return this.dataSource.query<Employee[]>(
      `SELECT id, name FROM departments WHERE company_id = $1 ORDER BY name`,
      [companyId],
    );
  }

  async list(actor: AuthenticatedUser) {
    const companyId = await this.companyWide(actor);
    return this.dataSource.query<RotationListRow[]>(
      `SELECT r.*, r.month::text AS month, d.name AS department FROM attendance_saturday_rotations r
      JOIN departments d ON d.id = r.department_id WHERE r.company_id = $1 ORDER BY r.month DESC, d.name`,
      [companyId],
    );
  }

  async preview(actor: AuthenticatedUser, dto: SaturdayRotationQueryDto) {
    const companyId = await this.companyWide(actor);
    const calendar = await this.calendar(companyId, dto);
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
      .filter((employee) => !assign(employee, new Set()));
    const assignments = [...choices].flatMap(([date, employees]) =>
      employees.map((employee_id) => ({ employee_id, date })),
    );
    return { ...calendar, assignments, unassigned };
  }

  async publish(actor: AuthenticatedUser, dto: PublishSaturdayRotationDto) {
    const companyId = await this.companyWide(actor);
    const published = await this.dataSource.transaction(async (manager) => {
      await this.lockSchedules(manager, companyId);
      const [existing] = await manager.query<{ id: number }[]>(
        `SELECT id FROM attendance_saturday_rotations WHERE company_id = $1 AND department_id = $2 AND month = $3`,
        [companyId, dto.department_id, `${dto.month}-01`],
      );
      if (existing)
        throw new ConflictException(
          'A rotation is already published for this department and month.',
        );
      const calendar = await this.calendar(companyId, dto);
      const seen = new Set<number>();
      const totals = new Map<string, number>();
      for (const row of dto.assignments) {
        if (
          seen.has(row.employee_id) ||
          !calendar.employees
            .find((employee) => employee.id === row.employee_id)
            ?.dates.includes(row.date)
        ) {
          throw new BadRequestException(
            'Each eligible employee needs one available Saturday.',
          );
        }
        seen.add(row.employee_id);
        totals.set(row.date, (totals.get(row.date) ?? 0) + 1);
      }
      if (
        !seen.size ||
        seen.size !== calendar.employees.length ||
        calendar.staff.some(
          (day) =>
            totals.has(day.date) &&
            day.working - totals.get(day.date)! < dto.minimum_staff,
        )
      ) {
        throw new ConflictException(
          'This rotation cannot give each employee a Saturday off while keeping the required staffing.',
        );
      }

      const [rota] = await manager.query<Rota[]>(
        `INSERT INTO attendance_saturday_rotations (company_id, department_id, month, minimum_staff, assignments, published_by)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [
          companyId,
          dto.department_id,
          `${dto.month}-01`,
          dto.minimum_staff,
          JSON.stringify(dto.assignments),
          actor.companyMembershipId,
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
      return rota;
    });
    if (this.notifications) {
      for (const row of published.assignments) {
        await this.notice(
          companyId,
          row.employee_id,
          'attendance.saturday_rotation_published',
          published.id,
          'Saturday rotation published',
          `Your Saturday off is scheduled for ${row.date}.`,
          row.date,
        );
      }
    }
    return published;
  }

  async request(actor: AuthenticatedUser, dto: AttendanceScheduleChangeDto) {
    const { companyId, employeeId } = actor;
    if (!companyId || !employeeId || !actor.companyMembershipId)
      throw new ForbiddenException('An employee account is required.');
    const date = normalizeDateInput(dto.schedule_date, 'schedule_date');
    const replacement = dto.replacement_date
      ? normalizeDateInput(dto.replacement_date, 'replacement_date')
      : null;
    if (
      !dto.reason.trim() ||
      date <= this.today() ||
      (replacement && replacement <= this.today())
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
      replacement.slice(0, 7) !== date.slice(0, 7) ||
      [date, replacement].some(
        (item) => new Date(`${item}T00:00:00Z`).getUTCDay() !== 6,
      )
    ) {
      throw new BadRequestException(
        'Choose two different Saturdays in the same month.',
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
    const decision = await this.dataSource.transaction(async (manager) => {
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
        if (
          request.schedule_date <= this.today() ||
          (request.replacement_date && request.replacement_date <= this.today())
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
            `INSERT INTO employee_work_schedules (company_id, employee_id, schedule_date, shift_id, status, source, published_by, published_at)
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
      return {
        employeeId: request.employee_id,
        date: request.replacement_date ?? request.schedule_date,
      };
    });
    await this.notice(
      companyId,
      decision.employeeId,
      'attendance.schedule_change_decided',
      id,
      `Schedule request ${dto.status.toLowerCase()}`,
      `Your schedule request for ${decision.date} was ${dto.status.toLowerCase()}.`,
      decision.date,
      dto.status.toLowerCase(),
    );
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
        'The existing Saturday off is no longer assigned to the employee.',
      );
    const replacement = request.replacement_date!;
    const staff = await this.staff(companyId, rota.department_id);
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
        'The requested Saturday is a holiday, off day, or would leave staffing below the minimum.',
      );
    }
    const [, removed] = await manager.query<[unknown[], number]>(
      `DELETE FROM employee_work_schedules WHERE company_id = $1 AND employee_id = $2 AND schedule_date = $3 AND source = 'SATURDAY_ROTATION'`,
      [companyId, request.employee_id, request.schedule_date],
    );
    if (removed !== 1)
      throw new ConflictException(
        'The original Saturday assignment is no longer available.',
      );
    await this.publishRest(
      manager,
      actor,
      request.employee_id,
      replacement,
      rota.id,
    );
    const assignments = rota.assignments.map((row) =>
      row.employee_id === request.employee_id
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

  private async calendar(companyId: number, dto: SaturdayRotationQueryDto) {
    const first = `${dto.month}-01`;
    const last = new Date(
      Date.UTC(Number(dto.month.slice(0, 4)), Number(dto.month.slice(5)), 0),
    )
      .toISOString()
      .slice(0, 10);
    const dates = buildDateOnlyRange(first, last).filter(
      (date) =>
        date > this.today() && new Date(`${date}T00:00:00Z`).getUTCDay() === 6,
    );
    if (!dates.length)
      throw new BadRequestException(
        'Select a month with available future Saturdays.',
      );
    const staff = await this.staff(companyId, dto.department_id);
    const away = await this.approvedTimeOff(companyId, staff, dates);
    const counts = new Map(dates.map((date) => [date, 0]));
    const employees: Candidate[] = [];
    for (const employee of staff) {
      const schedules = await this.resolver.resolveForDateRange(
        companyId,
        employee.id,
        dates,
      );
      const eligible: string[] = [];
      for (const schedule of schedules) {
        if (
          schedule.isHoliday ||
          schedule.isOffDay ||
          !schedule.scheduleStartAt ||
          !schedule.scheduleEndAt ||
          away.has(`${employee.id}:${schedule.scheduleDate}`)
        )
          continue;
        counts.set(
          schedule.scheduleDate,
          counts.get(schedule.scheduleDate)! + 1,
        );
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
      staff: [...counts].map(([date, working]) => ({ date, working })),
    };
  }

  private async staff(companyId: number, departmentId: number) {
    const [department] = await this.dataSource.query<{ id: number }[]>(
      `SELECT id FROM departments WHERE company_id = $1 AND id = $2`,
      [companyId, departmentId],
    );
    if (!department) throw new NotFoundException('Department not found.');
    const employees = await this.dataSource.query<Employee[]>(
      `SELECT id, concat_ws(' ', first_name, last_name) AS name FROM employees
      WHERE company_id = $1 AND primary_department_id = $2 AND employment_status = 'active' ORDER BY id LIMIT 501`,
      [companyId, departmentId],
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
      `INSERT INTO employee_work_schedules (company_id, employee_id, schedule_date, is_off_day, status, source, published_by, published_at, remarks)
       VALUES ($1,$2,$3,true,'PUBLISHED','SATURDAY_ROTATION',$4,now(),$5) ON CONFLICT DO NOTHING RETURNING id`,
      [
        actor.companyId,
        employeeId,
        date,
        actor.companyMembershipId,
        `Saturday rotation ${rotaId}`,
      ],
    );
    if (!rows.length)
      throw new ConflictException(
        'A roster entry already exists on one of the proposed Saturdays.',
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
      { employee_id: number; absent_date: string }[]
    >(
      `SELECT l.employee_id, days.absent_date::text AS absent_date
       FROM leave_requests l CROSS JOIN unnest($3::date[]) AS days(absent_date)
       WHERE l.company_id = $1 AND l.employee_id = ANY($2::int[]) AND l.status = 'approved'
         AND days.absent_date BETWEEN l.start_date AND l.end_date`,
      [companyId, employees.map((employee) => employee.id), dates],
    );
    return new Set(rows.map((row) => `${row.employee_id}:${row.absent_date}`));
  }

  private async notice(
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
    try {
      const [employee] = await this.dataSource.query<
        { company_user_id: number | null }[]
      >(
        `SELECT company_user_id FROM employees WHERE company_id = $1 AND id = $2`,
        [companyId, employeeId],
      );
      if (!employee?.company_user_id) return;
      await this.notifications.create({
        company_id: companyId,
        receiver_company_user_id: employee.company_user_id,
        category: NotificationCategoryEnum.HR,
        title,
        message,
        related_module: 'attendance',
        action_url: '/dashboard/attendance/schedule-preview',
        entity_id: entityId,
        event_key: event,
        template_code: event,
        dedupe_key: `${event}:${entityId}:${employeeId}`,
        payload: { schedule_date: date, ...(decision && { decision }) },
      });
    } catch (error) {
      this.logger.warn(
        `Could not send ${event} to employee ${employeeId}: ${(error as Error).message}`,
      );
    }
  }

  private async companyWide(actor: AuthenticatedUser) {
    if (
      !actor.companyId ||
      !actor.companyMembershipId ||
      (await this.access.getAccessibleEmployeeIds(actor)) !== null
    ) {
      throw new ForbiddenException(
        'Company-wide scheduling access is required.',
      );
    }
    return actor.companyId;
  }

  private async lockSchedules(manager: EntityManager, companyId: number) {
    await manager.query('SELECT pg_advisory_xact_lock(41953, $1)', [companyId]);
  }

  private today() {
    return (
      formatDateInTimeZone(new Date(), 'Africa/Dar_es_Salaam') ??
      new Date().toISOString().slice(0, 10)
    );
  }
}
