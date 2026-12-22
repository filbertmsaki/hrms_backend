import type { EntityManager } from 'typeorm';
import { AttendanceDeviceStatusEnum } from '../../access-control/attendance-devices/enums/attendance-device-status.enum';
import { EmployeeDeviceAssignmentSyncStatusEnum } from '../../access-control/employee-device-assignments/enum/employee-device-assignment-sync-status.enum';
import type { AttendanceDailySummary } from '../attendance/processing/entities/attendance-daily-summary.entity';
import { zonedDayBounds } from '../shared/hr.utils';

type ActiveDeviceLink = {
  employeeId: number;
  companyId: number;
  createdAt: Date;
  linkedAt: string | null;
  enabledAt: string | null;
  validFrom: Date | null;
};

export async function loadActiveAttendanceDeviceLinks(
  manager: EntityManager,
  employeeIds: number[],
) {
  const links = await manager.query<ActiveDeviceLink[]>(
    `SELECT a.employee_id AS "employeeId", a.company_id AS "companyId",
            GREATEST(a.created_at, i.created_at) AS "createdAt",
            a.metadata->'hikvision'->>'linked_backend_employee_at' AS "linkedAt",
            a.metadata->'hikvision'->>'enabled_at' AS "enabledAt",
            a.valid_begin_time AS "validFrom"
     FROM employee_device_assignments a
     JOIN attendance_devices d ON d.id = a.device_id AND d.company_id = a.company_id
     LEFT JOIN employee_device_identities i ON i.company_id = a.company_id
       AND i.device_id = a.device_id AND i.employee_id = a.employee_id AND i.employee_no = a.employee_no
     WHERE a.employee_id = ANY($1::int[]) AND d.deleted_at IS NULL AND d.status::text = ANY($2::text[])
       AND a.deleted_at IS NULL AND a.sync_status <> $3 AND a.valid_enabled
       AND a.metadata->>'attendance_identity_unlinked' IS DISTINCT FROM 'true'
       AND i.is_active IS DISTINCT FROM false
       AND (a.valid_end_time IS NULL OR a.valid_end_time >= LOCALTIMESTAMP)
     UNION ALL
     SELECT i.employee_id, i.company_id, i.created_at, NULL, NULL, NULL
     FROM employee_device_identities i
     JOIN attendance_devices d ON d.id = i.device_id AND d.company_id = i.company_id
     WHERE i.employee_id = ANY($1::int[]) AND i.is_active
       AND d.deleted_at IS NULL AND d.status::text = ANY($2::text[])
       AND NOT EXISTS (
         SELECT 1 FROM employee_device_assignments a
         WHERE a.company_id = i.company_id AND a.device_id = i.device_id
           AND (a.employee_id = i.employee_id OR a.employee_no = i.employee_no)
       )`,
    [
      employeeIds,
      [AttendanceDeviceStatusEnum.ACTIVE, AttendanceDeviceStatusEnum.OFFLINE],
      EmployeeDeviceAssignmentSyncStatusEnum.REMOVED,
    ],
  );
  const byEmployee = new Map<number, ActiveDeviceLink[]>();
  for (const link of links) {
    const employeeLinks = byEmployee.get(link.employeeId) ?? [];
    employeeLinks.push(link);
    byEmployee.set(link.employeeId, employeeLinks);
  }
  return byEmployee;
}

export function isLinkedToActiveDevice(
  summary: AttendanceDailySummary,
  links: ReadonlyMap<number, ActiveDeviceLink[]>,
  now: Date,
): boolean {
  const dayEnd = zonedDayBounds(summary.attendanceDate, summary.timezone).end;
  const cutoff = summary.flags?.attendanceProcessingClosesAt;
  const latestLinkTime = Math.min(
    dayEnd.getTime(),
    now.getTime(),
    typeof cutoff === 'number' ? cutoff : Number.POSITIVE_INFINITY,
  );
  // An hourly rescan can revisit dates before an imported reader user was linked.
  return (links.get(summary.employeeId) ?? []).some(
    (link) =>
      link.companyId === summary.companyId &&
      Math.max(
        link.createdAt.getTime(),
        Date.parse(link.linkedAt ?? '') || 0,
        Date.parse(link.enabledAt ?? '') || 0,
        link.validFrom?.getTime() ?? 0,
      ) <= latestLinkTime,
  );
}
