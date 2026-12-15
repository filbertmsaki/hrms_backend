import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { normalizeDateInput } from '../../shared/hr.utils';
import { CreateAttendanceScopeAssignmentDto } from '../processing/dtos/create-attendance-scope-assignment.dto';
import type { ScopeAssignmentRow } from '../processing/attendance-scope-assignments.service';

const assignmentScopeTables = {
  BRANCH: 'branches',
  DEPARTMENT: 'departments',
  GROUP: 'workforce_groups',
  EMPLOYEE: 'employees',
} as const;

type ExistingAssignment = {
  id: number;
  origin: string;
  effective_from: string;
  effective_to: string | null;
  shift_id: number | null;
  timetable_id: number | null;
  policy_id: number | null;
};

export async function writeWorkforceAssignment(
  manager: EntityManager,
  companyId: number,
  assignedBy: number | null,
  dto: CreateAttendanceScopeAssignmentDto,
  mode: 'create' | 'onboarding' | 'default' = 'create',
) {
  const from = normalizeDateInput(dto.effective_from, 'effective_from');
  const to = dto.effective_to
    ? normalizeDateInput(dto.effective_to, 'effective_to')
    : null;
  const scopeId = dto.scope_type === 'COMPANY' ? 0 : dto.scope_id;
  const hasSchedule = Boolean(dto.shift_id || dto.timetable_id);
  if (
    !dto.reason.trim() ||
    (dto.scope_type !== 'COMPANY' && !scopeId) ||
    (!hasSchedule && !dto.policy_id) ||
    (dto.shift_id && dto.timetable_id) ||
    (to && to < from)
  ) {
    throw new BadRequestException(
      'Choose a scope, a shift, work schedule or policy, valid dates, and a reason.',
    );
  }

  await manager.query('SELECT pg_advisory_xact_lock(41952, $1)', [companyId]);
  if (dto.scope_type !== 'COMPANY') {
    const table = assignmentScopeTables[dto.scope_type];
    const [target] = await manager.query<{ id: number }[]>(
      `SELECT id FROM ${table} WHERE company_id = $1 AND id = $2`,
      [companyId, scopeId],
    );
    if (!target)
      throw new NotFoundException(
        'The assignment scope was not found in this company.',
      );
  }

  const [references] = await manager.query<
    { shift: boolean; policy: boolean; timetable: boolean }[]
  >(
    `SELECT
       ($2::integer IS NULL OR EXISTS (SELECT 1 FROM shifts WHERE company_id=$1 AND id=$2 AND deleted_at IS NULL)) AS shift,
       ($3::integer IS NULL OR EXISTS (SELECT 1 FROM attendance_policies WHERE company_id=$1 AND id=$3)) AS policy,
       ($4::integer IS NULL OR EXISTS (SELECT 1 FROM timetables WHERE company_id=$1 AND id=$4)) AS timetable`,
    [
      companyId,
      dto.shift_id ?? null,
      dto.policy_id ?? null,
      dto.timetable_id ?? null,
    ],
  );
  if (!references.shift)
    throw new NotFoundException('Shift not found in this company.');
  if (!references.policy)
    throw new NotFoundException('Attendance policy not found in this company.');
  if (!references.timetable)
    throw new NotFoundException('Work schedule not found in this company.');

  const overlaps = await manager.query<ExistingAssignment[]>(
    `SELECT id, origin, effective_from::text, effective_to::text, shift_id, timetable_id, policy_id
     FROM workforce_assignments
     WHERE company_id=$1 AND scope_type=$2 AND scope_id=$3 AND status='ACTIVE'
       AND ($8 <> 'create' OR origin='SCOPED')
       AND daterange(effective_from,effective_to,'[]') && daterange($4::date,$5::date,'[]')
       AND (($6::boolean AND (shift_id IS NOT NULL OR timetable_id IS NOT NULL)) OR ($7::integer IS NOT NULL AND policy_id IS NOT NULL))`,
    [
      companyId,
      dto.scope_type,
      scopeId,
      from,
      to,
      hasSchedule,
      dto.policy_id ?? null,
      mode,
    ],
  );

  if (mode === 'default' && overlaps.length) return null;
  if (mode === 'onboarding') {
    if (
      overlaps.some(
        (assignment) =>
          assignment.shift_id === (dto.shift_id ?? null) &&
          assignment.timetable_id === (dto.timetable_id ?? null) &&
          assignment.policy_id === (dto.policy_id ?? null) &&
          assignment.effective_from === from &&
          assignment.effective_to === to,
      )
    )
      return null;

    const previousOverrides = await manager.query<
      {
        shift_id: number;
        effective_from: string;
        effective_to: string | null;
      }[]
    >(
      `SELECT shift_id, effective_from::text, effective_to::text FROM workforce_schedule_overrides
         WHERE company_id=$1 AND employee_id=$2 AND revoked_at IS NULL
           AND daterange(effective_from,effective_to,'[]') && daterange($3::date,$4::date,'[]')
           AND origin='SHIFT_SCHEDULE' AND remarks='Provisioned from onboarding workflow as centralized shift override'
        `,
      [companyId, scopeId, from, to],
    );
    if (previousOverrides.length) {
      if (
        previousOverrides.every(
          (override) =>
            override.shift_id === dto.shift_id &&
            override.effective_from === from &&
            override.effective_to === to,
        )
      )
        return null;
      throw new ConflictException(
        'A previous onboarding shift override already covers these dates. Reconcile it before assigning a different schedule.',
      );
    }
  }

  if (overlaps.length) {
    const [previous] = overlaps;
    if (
      !dto.supersede_open_assignment ||
      overlaps.length !== 1 ||
      previous.origin !== 'SCOPED' ||
      previous.effective_to !== null ||
      from <= previous.effective_from ||
      Boolean(previous.shift_id || previous.timetable_id) !== hasSchedule ||
      Boolean(previous.policy_id) !== Boolean(dto.policy_id)
    ) {
      throw new ConflictException(
        'An assignment of this kind already covers part of the dates for this scope.',
      );
    }
    await manager.query(
      `UPDATE workforce_assignments SET effective_to=$3::date - 1, updated_at=now()
       WHERE company_id=$1 AND id=$2 AND origin='SCOPED'`,
      [companyId, previous.id, from],
    );
  }

  const origin =
    mode === 'create'
      ? 'SCOPED'
      : dto.shift_id
        ? 'SHIFT_ASSIGNMENT'
        : 'EMPLOYEE_TIMETABLE';
  const [assignment] = await manager.query<ScopeAssignmentRow[]>(
    `INSERT INTO workforce_assignments
      (company_id,scope_type,scope_id,effective_from,effective_to,shift_id,policy_id,working_days,reason,assigned_by,timetable_id,origin)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     RETURNING *, effective_from::text, effective_to::text`,
    [
      companyId,
      dto.scope_type,
      scopeId,
      from,
      to,
      dto.shift_id ?? null,
      dto.policy_id ?? null,
      dto.working_days ??
        (mode === 'create' ? [1, 2, 3, 4, 5] : [0, 1, 2, 3, 4, 5, 6]),
      dto.reason.trim(),
      assignedBy,
      dto.timetable_id ?? null,
      origin,
    ],
  );
  return assignment;
}
