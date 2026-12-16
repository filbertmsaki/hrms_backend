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
import {
  CreateAttendanceScopeAssignmentDto,
  ReconcileWorkforceAssignmentDto,
  WorkforceAssignmentOrigin,
} from './dtos/create-attendance-scope-assignment.dto';
import { AddWorkforceGroupMembershipDto } from './dtos/workforce-group.dto';
import { writeWorkforceAssignment } from '../shared/write-workforce-assignment';
import { hasPermission } from '../../../../common/utils/permission.util';
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import { AttendanceScheduleAuditLog } from '../schedules/entities/attendance-schedule-audit-log.entity';

export type ScopedAssignment = {
  id: number;
  scope_type: CreateAttendanceScopeAssignmentDto['scope_type'];
  shift_id: number | null;
  timetable_id: number | null;
  effective_from: string;
  effective_to: string | null;
  policy_id: number | null;
  working_days: number[];
  origin?: 'SCOPED' | 'SHIFT_ASSIGNMENT' | 'EMPLOYEE_TIMETABLE';
  rotation_group_id?: number | null;
  precedence?: number;
};
export type ScopeAssignmentRow = ScopedAssignment & {
  company_id: number;
  scope_id: number;
  effective_to: string | null;
  reason: string;
  assigned_by: number | null;
  created_at: Date;
};
type ScopeAssignmentDetail = ScopeAssignmentRow & {
  shift_name: string | null;
  timetable_name: string | null;
  policy_name: string | null;
  scope_name: string | null;
};
type NamedOption = { id: number; name: string };
type GroupMembership = {
  id: string;
  employee_id: number;
  effective_from: string;
  effective_to: string | null;
};
type AssignmentConflict = {
  origin: WorkforceAssignmentOrigin;
  preferred_id: number;
  overlapping_id: number;
  shared_dates: string;
  employee_no: string;
  employee_name: string;
};
type OverrideConflict = {
  preferred_origin: string;
  preferred_source_id: number;
  overlapping_origin: string;
  overlapping_source_id: number;
  shared_dates: string;
  employee_no: string;
  employee_name: string;
};

@Injectable()
export class AttendanceScopeAssignmentsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly access: HrAccessService,
  ) {}

  async list(actor: AuthenticatedUser) {
    const { companyId, employees } = await this.reach(
      actor,
      'shift_assignments:read',
    );
    const timetableEmployees = await this.timetableReaders(actor);
    return this.dataSource.query<ScopeAssignmentDetail[]>(
      `SELECT a.*, a.effective_from::text AS effective_from, a.effective_to::text AS effective_to,
       s.name AS shift_name, t.name AS timetable_name, p.name AS policy_name, CASE a.scope_type
         WHEN 'COMPANY' THEN 'Company default' WHEN 'BRANCH' THEN b.name WHEN 'DEPARTMENT' THEN d.name
         WHEN 'GROUP' THEN g.name WHEN 'EMPLOYEE' THEN concat_ws(' ', e.first_name, e.last_name)
       END AS scope_name
       FROM workforce_assignments a
       LEFT JOIN shifts s ON s.id = a.shift_id
       LEFT JOIN timetables t ON t.id = a.timetable_id
       LEFT JOIN attendance_policies p ON p.id = a.policy_id
       LEFT JOIN branches b ON a.scope_type = 'BRANCH' AND b.id = a.scope_id
       LEFT JOIN departments d ON a.scope_type = 'DEPARTMENT' AND d.id = a.scope_id
       LEFT JOIN workforce_groups g ON a.scope_type = 'GROUP' AND g.id = a.scope_id AND g.company_id = a.company_id
       LEFT JOIN employees e ON a.scope_type = 'EMPLOYEE' AND e.id = a.scope_id
       WHERE a.company_id = $1 AND a.status = 'ACTIVE'
         AND (a.origin <> 'EMPLOYEE_TIMETABLE' OR $2::int[] IS NULL OR a.scope_id = ANY($2::int[]))
         AND ($3::int[] IS NULL OR (a.scope_type = 'EMPLOYEE' AND a.scope_id = ANY($3::int[])))
       ORDER BY a.effective_from DESC, a.origin, a.id DESC`,
      [companyId, timetableEmployees, employees],
    );
  }

  async options(actor: AuthenticatedUser) {
    const { companyId, employees: accessible } = await this.reach(
      actor,
      'shift_assignments:read',
    );
    const companyWide = accessible === null;
    const [
      branches,
      departments,
      groups,
      employees,
      shifts,
      policies,
      timetables,
    ] = await Promise.all([
      ...(['branches', 'departments', 'workforce_groups'] as const).map(
        (table) =>
          this.dataSource.query<NamedOption[]>(
            `SELECT id, name FROM ${table} WHERE company_id = $1 AND $2::boolean ORDER BY name`,
            [companyId, companyWide],
          ),
      ),
      this.dataSource.query<NamedOption[]>(
        `SELECT id, concat(employee_no, ' · ', concat_ws(' ', first_name, last_name)) AS name FROM employees WHERE company_id = $1 AND employment_status = 'active' AND ($2::int[] IS NULL OR id = ANY($2)) ORDER BY first_name, last_name`,
        [companyId, accessible],
      ),
      this.dataSource.query<NamedOption[]>(
        `SELECT id, name FROM shifts WHERE company_id = $1 AND deleted_at IS NULL ORDER BY name`,
        [companyId],
      ),
      this.dataSource.query<NamedOption[]>(
        `SELECT id, name FROM attendance_policies WHERE company_id = $1 ORDER BY name`,
        [companyId],
      ),
      this.dataSource.query<NamedOption[]>(
        `SELECT id, name FROM timetables WHERE company_id = $1 ORDER BY name`,
        [companyId],
      ),
    ]);
    return {
      company_wide: companyWide,
      BRANCH: branches,
      DEPARTMENT: departments,
      GROUP: groups,
      EMPLOYEE: employees,
      shifts,
      policies,
      timetables,
    };
  }

  async createGroup(actor: AuthenticatedUser, name: string) {
    const companyId = await this.companyId(actor);
    const normalized = name.trim();
    if (!normalized) throw new BadRequestException('Enter a group name.');
    const [group] = await this.dataSource.query<NamedOption[]>(
      `INSERT INTO workforce_groups (company_id, name) VALUES ($1, $2)
       ON CONFLICT (company_id, name) DO UPDATE SET name = EXCLUDED.name RETURNING id, name`,
      [companyId, normalized],
    );
    return group;
  }

  async listMemberships(actor: AuthenticatedUser, groupId: number) {
    const companyId = await this.companyId(actor);
    return this.dataSource.query<
      (GroupMembership & { name: string; employee_no: string })[]
    >(
      `SELECT m.id::text, m.employee_id, m.effective_from::text, m.effective_to::text,
        concat_ws(' ', e.first_name, e.last_name) AS name, e.employee_no
       FROM workforce_group_memberships m JOIN employees e ON e.id = m.employee_id AND e.company_id = m.company_id
       WHERE m.company_id = $1 AND m.group_id = $2 ORDER BY m.effective_from DESC, name, m.id DESC`,
      [companyId, groupId],
    );
  }

  async addMembership(
    actor: AuthenticatedUser,
    groupId: number,
    dto: AddWorkforceGroupMembershipDto,
  ) {
    const companyId = await this.companyId(actor);
    const from = normalizeDateInput(dto.effective_from, 'effective_from');
    const to = dto.effective_to
      ? normalizeDateInput(dto.effective_to, 'effective_to')
      : null;
    if (to && to < from)
      throw new BadRequestException(
        'The membership end date must follow its start date.',
      );
    return this.dataSource.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(41952, $1)', [
        companyId,
      ]);
      const [targets] = await manager.query<{ allowed: boolean }[]>(
        `SELECT EXISTS (SELECT 1 FROM workforce_groups WHERE company_id = $1 AND id = $2)
             AND EXISTS (SELECT 1 FROM employees WHERE company_id = $1 AND id = $3) AS allowed`,
        [companyId, groupId, dto.employee_id],
      );
      if (!targets.allowed)
        throw new NotFoundException(
          'The group or employee does not belong to the active company.',
        );
      const [membership] = await manager.query<GroupMembership[]>(
        `INSERT INTO workforce_group_memberships (company_id, group_id, employee_id, effective_from, effective_to)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING
         RETURNING id::text, employee_id, effective_from::text, effective_to::text`,
        [companyId, groupId, dto.employee_id, from, to],
      );
      if (!membership)
        throw new ConflictException(
          'The employee already belongs to this group on some of those dates.',
        );
      return membership;
    });
  }

  async endMembership(
    actor: AuthenticatedUser,
    groupId: number,
    membershipId: string,
    date: string,
  ) {
    const companyId = await this.companyId(actor);
    if (!/^\d{1,18}$/.test(membershipId))
      throw new BadRequestException('Invalid membership ID.');
    const to = normalizeDateInput(date, 'effective_to');
    const rows = await this.dataSource.query<GroupMembership[]>(
      `WITH changed AS (
        UPDATE workforce_group_memberships SET effective_to = $4
        WHERE company_id = $1 AND group_id = $2 AND id = $3
          AND effective_from <= $4 AND (effective_to IS NULL OR effective_to >= $4)
        RETURNING id::text, employee_id, effective_from::text, effective_to::text
       ) SELECT * FROM changed`,
      [companyId, groupId, membershipId, to],
    );
    if (!rows.length)
      throw new NotFoundException(
        'No matching membership can end on that date.',
      );
    return rows[0];
  }

  async create(
    actor: AuthenticatedUser,
    dto: CreateAttendanceScopeAssignmentDto,
  ) {
    const { companyId, employees } = await this.reach(
      actor,
      'shift_assignments:create',
    );
    if (
      employees &&
      (dto.scope_type !== 'EMPLOYEE' || !employees.includes(dto.scope_id ?? 0))
    ) {
      throw new ForbiddenException(
        'You can assign schedules only to the employees you manage.',
      );
    }
    return this.dataSource.transaction(async (manager) => {
      if (
        dto.supersede_open_assignment &&
        dto.scope_type === 'EMPLOYEE' &&
        (dto.shift_id || dto.timetable_id)
      ) {
        await this.endEarlierDirectAssignments(manager, actor, companyId, dto);
      }
      return writeWorkforceAssignment(
        manager,
        companyId,
        actor.companyMembershipId!,
        dto,
      );
    });
  }

  /**
   * Direct shift and work-schedule assignments made before there was one form
   * are ended too, so a person is left with a single current assignment.
   */
  private async endEarlierDirectAssignments(
    manager: EntityManager,
    actor: AuthenticatedUser,
    companyId: number,
    dto: CreateAttendanceScopeAssignmentDto,
  ) {
    const from = normalizeDateInput(dto.effective_from, 'effective_from');
    await manager.query('SELECT pg_advisory_xact_lock(41952, $1)', [companyId]);
    const open = await manager.query<ScopeAssignmentRow[]>(
      `SELECT *, effective_from::text, effective_to::text FROM workforce_assignments
       WHERE company_id=$1 AND scope_type='EMPLOYEE' AND scope_id=$2 AND status='ACTIVE'
         AND origin IN ('SHIFT_ASSIGNMENT','EMPLOYEE_TIMETABLE')
         AND effective_to IS NULL AND effective_from < $3::date FOR UPDATE`,
      [companyId, dto.scope_id, from],
    );
    const audit = manager.getRepository(AttendanceScheduleAuditLog);
    for (const before of open) {
      const [after] = await manager.query<ScopeAssignmentRow[]>(
        `WITH changed AS (
           UPDATE workforce_assignments SET effective_to=$4::date - 1, updated_at=now()
           WHERE company_id=$1 AND origin=$2 AND id=$3
           RETURNING *, effective_from::text AS starts_on, effective_to::text AS ends_on
         ) SELECT * FROM changed`,
        [companyId, before.origin, before.id, from],
      );
      await audit.save(
        audit.create({
          companyId,
          entityType: before.origin!,
          entityId: before.id,
          action: 'END',
          actorUserId: actor.id,
          beforeState: before,
          afterState: { ...after, reconciliation_reason: dto.reason.trim() },
        }),
      );
    }
  }

  async conflicts(actor: AuthenticatedUser) {
    const { companyId, employees } = await this.reach(
      actor,
      'shift_assignments:read',
    );
    const timetableEmployees = await this.timetableReaders(actor);
    return this.dataSource.query<AssignmentConflict[]>(
      `SELECT c.origin, c.preferred_id, c.overlapping_id, c.shared_dates::text,
         e.employee_no, concat_ws(' ',e.first_name,e.last_name) AS employee_name
       FROM workforce_assignment_conflicts c JOIN employees e ON e.company_id=c.company_id AND e.id=c.employee_id
       WHERE c.company_id=$1 AND (c.origin='SHIFT_ASSIGNMENT' OR $2::int[] IS NULL OR c.employee_id = ANY($2::int[]))
         AND ($3::int[] IS NULL OR c.employee_id = ANY($3::int[]))
       ORDER BY e.employee_no, c.origin, c.preferred_id, c.overlapping_id`,
      [companyId, timetableEmployees, employees],
    );
  }

  private async timetableReaders(actor: AuthenticatedUser) {
    const permission = 'employee_timetables:read';
    return hasPermission(actor.permissions, permission)
      ? this.access.getAccessibleEmployeeIds(
          narrowActorToPermissions(actor, [permission]),
        )
      : [];
  }

  async overrideConflicts(actor: AuthenticatedUser) {
    if (!actor.companyId || !actor.companyMembershipId) {
      throw new ForbiddenException('An active company is required.');
    }
    const employees = await this.access.getAccessibleEmployeeIds(actor);
    return this.dataSource.query<OverrideConflict[]>(
      `SELECT c.preferred_origin,c.preferred_source_id,c.overlapping_origin,c.overlapping_source_id,
         c.shared_dates::text,e.employee_no,concat_ws(' ',e.first_name,e.last_name) AS employee_name
       FROM workforce_override_conflicts c JOIN employees e ON e.company_id=c.company_id AND e.id=c.employee_id
       WHERE c.company_id=$1 AND ($2::int[] IS NULL OR c.employee_id=ANY($2::int[]))
       ORDER BY e.employee_no,c.preferred_source_id,c.overlapping_source_id`,
      [actor.companyId, employees],
    );
  }

  async reconcile(
    actor: AuthenticatedUser,
    origin: WorkforceAssignmentOrigin,
    id: number,
    dto: ReconcileWorkforceAssignmentDto,
  ) {
    const permission =
      origin === WorkforceAssignmentOrigin.EMPLOYEE_TIMETABLE
        ? 'employee_timetables:update'
        : 'shift_assignments:update';
    if (!hasPermission(actor.permissions, permission)) {
      throw new ForbiddenException(
        'You do not have permission to change this assignment.',
      );
    }
    const { companyId, employees } = await this.reach(actor, permission);
    const end = dto.effective_to
      ? normalizeDateInput(dto.effective_to, 'effective_to')
      : null;
    const reason = dto.reason.trim();
    if (!reason || (dto.action === 'END' ? !end : end !== null)) {
      throw new BadRequestException(
        'Enter a reason and choose a last day when ending the assignment.',
      );
    }

    return this.dataSource.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(41952, $1)', [
        companyId,
      ]);
      await manager.query('SELECT pg_advisory_xact_lock_shared(41951, $1)', [
        companyId,
      ]);
      const [before] = await manager.query<
        (ScopeAssignmentRow & { status: string })[]
      >(
        `SELECT *, effective_from::text, effective_to::text FROM workforce_assignments
         WHERE company_id=$1 AND origin=$2 AND id=$3 AND status='ACTIVE'
           AND ($4::int[] IS NULL OR (scope_type='EMPLOYEE' AND scope_id=ANY($4::int[]))) FOR UPDATE`,
        [companyId, origin, id, employees],
      );
      if (!before)
        throw new NotFoundException('Active schedule assignment not found.');
      if (
        end &&
        (end < before.effective_from ||
          (before.effective_to && end >= before.effective_to))
      ) {
        throw new BadRequestException(
          'The new end date must shorten the active assignment.',
        );
      }
      const [locked] = await manager.query<{ found: boolean }[]>(
        `SELECT EXISTS (SELECT 1 FROM attendance_periods WHERE company_id=$1 AND status='LOCKED'
            AND daterange(start_date,end_date,'[]') &&
                daterange(COALESCE($2::date + 1,$3::date),$4::date,'[]')) AS found`,
        [companyId, end, before.effective_from, before.effective_to],
      );
      if (locked.found)
        throw new ConflictException(
          'The change covers a locked attendance period.',
        );

      const [after] = await manager.query<ScopeAssignmentRow[]>(
        `WITH changed AS (
           UPDATE workforce_assignments SET status=$4, effective_to=$5, updated_at=now()
           WHERE company_id=$1 AND origin=$2 AND id=$3
           RETURNING *, effective_from::text AS starts_on, effective_to::text AS ends_on
         ) SELECT * FROM changed`,
        [
          companyId,
          origin,
          id,
          end ? 'ACTIVE' : 'INACTIVE',
          end ?? before.effective_to,
        ],
      );
      const audit = manager.getRepository(AttendanceScheduleAuditLog);
      await audit.save(
        audit.create({
          companyId,
          entityType: origin,
          entityId: id,
          action: dto.action,
          actorUserId: actor.id,
          beforeState: before,
          afterState: { ...after, reconciliation_reason: reason },
        }),
      );
      return after;
    });
  }

  async resolve(companyId: number, employeeId: number, date: string) {
    const rows = await this.dataSource.query<ScopedAssignment[]>(
      `SELECT a.id, a.shift_id, a.timetable_id, a.policy_id, a.scope_type, a.working_days,
              a.effective_from::text AS effective_from, a.effective_to::text AS effective_to,
              a.origin, a.rotation_group_id, a.precedence
       FROM workforce_schedule_assignments a JOIN employees e ON e.company_id = a.company_id AND e.id = $2
       LEFT JOIN LATERAL workforce_employee_organization_on(e.company_id, e.id, $3::date) org ON true
       WHERE a.company_id = $1 AND a.effective_from <= $3 AND (a.effective_to IS NULL OR a.effective_to >= $3)
         AND (a.scope_type = 'COMPANY'
           OR (a.scope_type = 'EMPLOYEE' AND a.scope_id = e.id)
           OR (a.scope_type = 'BRANCH' AND a.scope_id = org.branch_id)
           OR (a.scope_type = 'DEPARTMENT' AND (a.scope_id = org.department_id OR a.scope_id = ANY(org.additional_departments)))
           OR (a.scope_type = 'GROUP' AND EXISTS (
             SELECT 1 FROM workforce_group_memberships gm
             WHERE gm.company_id = e.company_id AND gm.employee_id = e.id AND gm.group_id = a.scope_id
               AND gm.effective_from <= $3::date AND (gm.effective_to IS NULL OR gm.effective_to >= $3::date)
           )))
       ORDER BY a.precedence, a.is_primary DESC, a.effective_from DESC, a.id DESC`,
      [companyId, employeeId, date],
    );
    const [schedule, otherSchedule] = rows.filter(
      (row) => row.shift_id !== null || row.timetable_id !== null,
    );
    const [policy, otherPolicy] = rows.filter((row) => row.policy_id !== null);
    return {
      schedule,
      policy,
      scheduleConflict:
        schedule?.origin === 'SCOPED' &&
        schedule.precedence === otherSchedule?.precedence,
      policyConflict: !!policy && policy.scope_type === otherPolicy?.scope_type,
    };
  }

  /**
   * Company-wide administrators see every assignment (employees is null).
   * Anyone else works with the direct assignments of their own employees.
   */
  private async reach(actor: AuthenticatedUser, permission: string) {
    if (!actor.companyId || !actor.companyMembershipId)
      throw new ForbiddenException('An active company is required.');
    return {
      companyId: actor.companyId,
      employees: await this.access.getAccessibleEmployeeIds(
        narrowActorToPermissions(actor, [permission]),
      ),
    };
  }

  private async companyId(actor: AuthenticatedUser) {
    if (
      !actor.companyId ||
      !actor.companyMembershipId ||
      (await this.access.getAccessibleEmployeeIds(actor)) !== null
    ) {
      throw new ForbiddenException(
        'Company-wide attendance administration is required for scope assignments.',
      );
    }
    return actor.companyId;
  }
}
