import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import { HrAccessService } from '../../shared/hr-access.service';
import { normalizeDateInput } from '../../shared/hr.utils';
import { CreateAttendanceScopeAssignmentDto } from './dtos/create-attendance-scope-assignment.dto';

const scopeTables = {
  BRANCH: 'branches',
  DEPARTMENT: 'departments',
  GROUP: 'access_organizations',
  EMPLOYEE: 'employees',
} as const;

type ScopedAssignment = {
  id: number;
  scope_type: CreateAttendanceScopeAssignmentDto['scope_type'];
  shift_id: number | null;
  timetable_id: number | null;
  effective_from: string;
  policy_id: number | null;
  working_days: number[];
};
type ScopeAssignmentRow = ScopedAssignment & {
  company_id: number;
  scope_id: number;
  effective_to: string | null;
  reason: string;
  assigned_by: number;
  created_at: Date;
};
type ScopeAssignmentDetail = ScopeAssignmentRow & {
  shift_name: string | null;
  timetable_name: string | null;
  policy_name: string | null;
  scope_name: string | null;
};
type NamedOption = { id: number; name: string };

@Injectable()
export class AttendanceScopeAssignmentsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly access: HrAccessService,
  ) {}

  async list(actor: AuthenticatedUser) {
    const companyId = await this.companyId(actor);
    return this.dataSource.query<ScopeAssignmentDetail[]>(
      `SELECT a.*, a.effective_from::text AS effective_from, a.effective_to::text AS effective_to,
       s.name AS shift_name, t.name AS timetable_name, p.name AS policy_name, CASE a.scope_type
         WHEN 'COMPANY' THEN 'Company default' WHEN 'BRANCH' THEN b.name WHEN 'DEPARTMENT' THEN d.name
         WHEN 'GROUP' THEN g.org_name WHEN 'EMPLOYEE' THEN concat_ws(' ', e.first_name, e.last_name)
       END AS scope_name
       FROM attendance_scope_assignments a
       LEFT JOIN shifts s ON s.id = a.shift_id
       LEFT JOIN timetables t ON t.id = a.timetable_id
       LEFT JOIN attendance_policies p ON p.id = a.policy_id
       LEFT JOIN branches b ON a.scope_type = 'BRANCH' AND b.id = a.scope_id
       LEFT JOIN departments d ON a.scope_type = 'DEPARTMENT' AND d.id = a.scope_id
       LEFT JOIN access_organizations g ON a.scope_type = 'GROUP' AND g.id = a.scope_id
       LEFT JOIN employees e ON a.scope_type = 'EMPLOYEE' AND e.id = a.scope_id
       WHERE a.company_id = $1 ORDER BY a.effective_from DESC, a.id DESC`,
      [companyId],
    );
  }

  async options(actor: AuthenticatedUser) {
    const companyId = await this.companyId(actor);
    const [
      branches,
      departments,
      groups,
      employees,
      shifts,
      policies,
      timetables,
    ] = await Promise.all([
      ...(['branches', 'departments', 'access_organizations'] as const).map(
        (table) =>
          this.dataSource.query<NamedOption[]>(
            `SELECT id, ${table === 'access_organizations' ? 'org_name AS name' : 'name'} FROM ${table} WHERE company_id = $1 ORDER BY name`,
            [companyId],
          ),
      ),
      this.dataSource.query<NamedOption[]>(
        `SELECT id, concat(employee_no, ' · ', concat_ws(' ', first_name, last_name)) AS name FROM employees WHERE company_id = $1 AND employment_status = 'active' ORDER BY first_name, last_name`,
        [companyId],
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
      BRANCH: branches,
      DEPARTMENT: departments,
      GROUP: groups,
      EMPLOYEE: employees,
      shifts,
      policies,
      timetables,
    };
  }

  async create(
    actor: AuthenticatedUser,
    dto: CreateAttendanceScopeAssignmentDto,
  ) {
    const companyId = await this.companyId(actor);
    const from = normalizeDateInput(dto.effective_from, 'effective_from');
    const to = dto.effective_to
      ? normalizeDateInput(dto.effective_to, 'effective_to')
      : null;
    const scopeId = dto.scope_type === 'COMPANY' ? 0 : dto.scope_id;
    if (
      !dto.reason.trim() ||
      (dto.scope_type !== 'COMPANY' && !scopeId) ||
      (!dto.shift_id && !dto.policy_id && !dto.timetable_id) ||
      (dto.shift_id && dto.timetable_id) ||
      (to && to < from)
    ) {
      throw new BadRequestException(
        'Choose a scope, a shift, timetable or policy, valid dates, and a reason.',
      );
    }
    return this.dataSource.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(41952, $1)', [
        companyId,
      ]);
      if (dto.scope_type !== 'COMPANY') {
        const table = scopeTables[dto.scope_type];
        const [target] = await manager.query<{ id: number }[]>(
          `SELECT id FROM ${table} WHERE company_id = $1 AND id = $2`,
          [companyId, scopeId],
        );
        if (!target)
          throw new NotFoundException(
            'The assignment scope was not found in this company.',
          );
      }
      if (dto.shift_id) {
        const [shift] = await manager.query<{ id: number }[]>(
          `SELECT id FROM shifts WHERE company_id = $1 AND id = $2 AND deleted_at IS NULL`,
          [companyId, dto.shift_id],
        );
        if (!shift)
          throw new NotFoundException('Shift not found in this company.');
      }
      if (dto.policy_id) {
        const [policy] = await manager.query<{ id: number }[]>(
          `SELECT id FROM attendance_policies WHERE company_id = $1 AND id = $2`,
          [companyId, dto.policy_id],
        );
        if (!policy)
          throw new NotFoundException(
            'Attendance policy not found in this company.',
          );
      }
      if (dto.timetable_id) {
        const [timetable] = await manager.query<{ id: number }[]>(
          `SELECT id FROM timetables WHERE company_id = $1 AND id = $2`,
          [companyId, dto.timetable_id],
        );
        if (!timetable)
          throw new NotFoundException('Timetable not found in this company.');
      }
      const overlaps = await manager.query<
        (ScopedAssignment & { effective_to: string | null })[]
      >(
        `SELECT id, effective_from::text AS effective_from, effective_to::text AS effective_to,
         shift_id, timetable_id, policy_id FROM attendance_scope_assignments
         WHERE company_id = $1 AND scope_type = $2 AND scope_id = $3
           AND daterange(effective_from, effective_to, '[]') && daterange($4::date, $5::date, '[]')
           AND (($6::boolean AND (shift_id IS NOT NULL OR timetable_id IS NOT NULL)) OR ($7::integer IS NOT NULL AND policy_id IS NOT NULL))`,
        [
          companyId,
          dto.scope_type,
          scopeId,
          from,
          to,
          Boolean(dto.shift_id || dto.timetable_id),
          dto.policy_id ?? null,
        ],
      );
      if (overlaps.length) {
        const [previous] = overlaps;
        if (
          !dto.supersede_open_assignment ||
          overlaps.length !== 1 ||
          previous.effective_to !== null ||
          from <= previous.effective_from ||
          Boolean(previous.shift_id || previous.timetable_id) !==
            Boolean(dto.shift_id || dto.timetable_id) ||
          Boolean(previous.policy_id) !== Boolean(dto.policy_id)
        ) {
          throw new ConflictException(
            'An assignment of this kind already covers part of the dates for this scope.',
          );
        }
        await manager.query(
          `UPDATE attendance_scope_assignments SET effective_to = $2::date - 1 WHERE id = $1`,
          [previous.id, from],
        );
      }
      const [assignment] = await manager.query<ScopeAssignmentRow[]>(
        `INSERT INTO attendance_scope_assignments
           (company_id, scope_type, scope_id, effective_from, effective_to, shift_id, policy_id, working_days, reason, assigned_by, timetable_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         RETURNING *, effective_from::text AS effective_from, effective_to::text AS effective_to`,
        [
          companyId,
          dto.scope_type,
          scopeId,
          from,
          to,
          dto.shift_id ?? null,
          dto.policy_id ?? null,
          dto.working_days ?? [1, 2, 3, 4, 5],
          dto.reason.trim(),
          actor.companyMembershipId,
          dto.timetable_id ?? null,
        ],
      );
      return assignment;
    });
  }

  async resolve(companyId: number, employeeId: number, date: string) {
    const rows = await this.dataSource.query<ScopedAssignment[]>(
      `SELECT a.id, a.shift_id, a.timetable_id, a.policy_id, a.scope_type, a.working_days, a.effective_from::text AS effective_from
       FROM attendance_scope_assignments a JOIN employees e ON e.company_id = a.company_id AND e.id = $2
       WHERE a.company_id = $1 AND a.effective_from <= $3 AND (a.effective_to IS NULL OR a.effective_to >= $3)
         AND (a.scope_type = 'COMPANY'
           OR (a.scope_type = 'EMPLOYEE' AND a.scope_id = e.id)
           OR (a.scope_type = 'BRANCH' AND a.scope_id = e.primary_branch_id)
           OR (a.scope_type = 'DEPARTMENT' AND (a.scope_id = e.primary_department_id OR EXISTS (
             SELECT 1 FROM employee_departments ed WHERE ed.employee_id = e.id AND ed.department_id = a.scope_id
           )))
           OR (a.scope_type = 'GROUP' AND EXISTS (
             SELECT 1 FROM organization_employees oe WHERE oe.employee_id = e.id AND oe.organization_id = a.scope_id
           )))
       ORDER BY array_position(ARRAY['EMPLOYEE','GROUP','DEPARTMENT','BRANCH','COMPANY']::varchar[], a.scope_type),
         a.effective_from DESC, a.id DESC`,
      [companyId, employeeId, date],
    );
    return {
      schedule: rows.find(
        (row) => row.shift_id !== null || row.timetable_id !== null,
      ),
      policy: rows.find((row) => row.policy_id !== null),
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
