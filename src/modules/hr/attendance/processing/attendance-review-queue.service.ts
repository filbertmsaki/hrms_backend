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
import { narrowActorToPermissions } from '../../../../common/utils/access-grants.util';
import { hasPermission } from '../../../../common/utils/permission.util';
import { EmployeeDeviceAccessAuditLog } from '../../../access-control/employee-device-access-audit-logs/entity/employee-device-access-audit-log.entity';
import { EmployeeDeviceAccessActionEnum } from '../../../access-control/employee-device-access-audit-logs/enum/employee-device-access-action.enum';
import { EmployeeDeviceAccessAuditStatusEnum } from '../../../access-control/employee-device-access-audit-logs/enum/employee-device-access-audit-status.enum';
import { EmployeeDeviceAssignment } from '../../../access-control/employee-device-assignments/entity/employee-device-assignment.entity';
import { HrAccessService } from '../../shared/hr-access.service';
import { compareAttendanceDeviceName } from './attendance-device-name-match';
import { AttendanceRecalculationService } from './attendance-recalculation.service';
import { LinkUnlinkedPersonDto } from './dtos/link-unlinked-person.dto';
import { EmployeeDeviceIdentity } from './entities/employee-device-identity.entity';

type UnlinkedPersonRow = {
  device_id: number;
  device_name: string | null;
  employee_no: string;
  person_name: string | null;
  punches: number;
  first_date: string;
  last_date: string;
};
type CandidateEmployee = {
  id: number;
  employee_no: string;
  first_name: string | null;
  middle_name: string | null;
  last_name: string | null;
  employment_status: string;
  linked_devices: number[];
};
type EmployeeOption = {
  id: number;
  employee_no: string;
  name: string;
  active: boolean;
  linked_devices: number[];
};
export type AttendanceReviewCounts = {
  schedule_requests?: number;
  mobile_punches?: number;
  punch_problems?: number;
  unlinked_people?: number;
};

// A device user someone unlinked on purpose stays off the list: linking it
// again needs the identity review on the device page.
const unlinkedPeople = `
  FROM attendance_processed_events event
  WHERE event.company_id=$1 AND event.employee_id IS NULL AND event.device_id IS NOT NULL
    AND btrim(event.employee_no)<>''
    AND NOT EXISTS (SELECT 1 FROM employee_device_assignments dismissed
      WHERE dismissed.company_id=$1 AND dismissed.device_id=event.device_id
        AND dismissed.employee_no=btrim(event.employee_no)
        AND dismissed.metadata->>'attendance_identity_unlinked'='true')`;

@Injectable()
export class AttendanceReviewQueueService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly access: HrAccessService,
    private readonly recalculation: AttendanceRecalculationService,
  ) {}

  /** Items waiting in each queue this person can open. Others are left out. */
  async counts(actor: AuthenticatedUser): Promise<AttendanceReviewCounts> {
    const companyId = actor.companyId;
    if (!companyId) return {};
    const count = async (
      permission: string,
      sql: string,
      companyWideOnly = false,
    ) => {
      if (!hasPermission(actor.permissions, permission)) return undefined;
      const employees = await this.access.getAccessibleEmployeeIds(
        narrowActorToPermissions(actor, [permission]),
      );
      if (companyWideOnly && employees !== null) return undefined;
      const [row] = await this.dataSource.query<{ count: number }[]>(
        sql,
        companyWideOnly ? [companyId] : [companyId, employees],
      );
      return row.count;
    };
    const [scheduleRequests, mobilePunches, punchProblems, unlinked] =
      await Promise.all([
        count(
          'shift_change_requests:update',
          `SELECT COUNT(*)::int AS count FROM attendance_schedule_change_requests
           WHERE company_id=$1 AND status='PENDING' AND ($2::int[] IS NULL OR employee_id=ANY($2))`,
        ),
        count(
          'attendance_mobile_punches:read',
          `SELECT COUNT(*)::int AS count FROM attendance_mobile_punches
           WHERE company_id=$1 AND validation_status='PENDING_OVERRIDE' AND ($2::int[] IS NULL OR employee_id=ANY($2))`,
        ),
        count(
          'attendance_processing:read',
          `SELECT COUNT(*)::int AS count FROM attendance_processing_exceptions
           WHERE company_id=$1 AND status='OPEN' AND exception_type<>'UNRESOLVED_EMPLOYEE'
             AND ($2::int[] IS NULL OR employee_id=ANY($2))`,
        ),
        count(
          'attendance_processing:read',
          `SELECT COUNT(*)::int AS count FROM (SELECT 1 ${unlinkedPeople}
             GROUP BY event.device_id,btrim(event.employee_no)) people`,
          true,
        ),
      ]);
    return {
      schedule_requests: scheduleRequests,
      mobile_punches: mobilePunches,
      punch_problems: punchProblems,
      unlinked_people: unlinked,
    };
  }

  /** One row for each person a reader reported but HRMS could not name. */
  async unlinkedPeople(actor: AuthenticatedUser) {
    const companyId = await this.companyWide(
      actor,
      'attendance_processing:read',
    );
    const [people, candidates] = await Promise.all([
      this.dataSource.query<UnlinkedPersonRow[]>(
        `WITH people AS (
           SELECT event.device_id,btrim(event.employee_no) AS employee_no,COUNT(*)::int AS punches,
             MIN(event.attendance_date)::text AS first_date,MAX(event.attendance_date)::text AS last_date,
             MAX(event.raw_log_id) AS latest_log_id
           ${unlinkedPeople}
           GROUP BY event.device_id,btrim(event.employee_no)
         )
         SELECT people.device_id,device.device_name,people.employee_no,people.punches,
           people.first_date,people.last_date,
           COALESCE(NULLIF(btrim(assignment.employee_name),''),NULLIF(btrim(log.employee_name),'')) AS person_name
         FROM people
         LEFT JOIN attendance_devices device ON device.id=people.device_id
         LEFT JOIN employee_device_assignments assignment ON assignment.company_id=$1
           AND assignment.device_id=people.device_id AND assignment.employee_no=people.employee_no
         LEFT JOIN hikvision_attendance_logs log ON log.id=people.latest_log_id
         ORDER BY people.punches DESC,people.employee_no`,
        [companyId],
      ),
      this.dataSource.query<CandidateEmployee[]>(
        `SELECT e.id,e.employee_no,e.first_name,e.middle_name,e.last_name,e.employment_status,
           ARRAY(SELECT device_id FROM employee_device_assignments
                   WHERE company_id=$1 AND employee_id=e.id AND device_id IS NOT NULL
                 UNION
                 SELECT device_id FROM employee_device_identities
                   WHERE company_id=$1 AND employee_id=e.id AND is_active AND device_id IS NOT NULL) AS linked_devices
         FROM employees e WHERE e.company_id=$1 ORDER BY e.first_name,e.last_name`,
        [companyId],
      ),
    ]);
    const employees: EmployeeOption[] = candidates.map((employee) => ({
      id: employee.id,
      employee_no: employee.employee_no,
      name: [employee.first_name, employee.middle_name, employee.last_name]
        .filter(Boolean)
        .join(' '),
      active: employee.employment_status === 'active',
      linked_devices: employee.linked_devices,
    }));
    return {
      people: people.map((person) => {
        const matches = person.person_name
          ? candidates.filter(
              (employee) =>
                !employee.linked_devices.includes(person.device_id) &&
                compareAttendanceDeviceName(person.person_name, employee) ===
                  'MATCH',
            )
          : [];
        return {
          ...person,
          // Two people with the same name are left for a person to decide.
          suggested_employee_id: matches.length === 1 ? matches[0].id : null,
        };
      }),
      employees,
    };
  }

  /**
   * Records that a reader number belongs to an employee, then attaches their
   * past punches in the background. The reader itself is not changed.
   */
  async link(actor: AuthenticatedUser, dto: LinkUnlinkedPersonDto) {
    const companyId = await this.companyWide(
      actor,
      'attendance_processing:execute',
    );
    const employeeNo = dto.employee_no.trim();
    if (!employeeNo) throw new BadRequestException('Enter the device number.');
    const range = await this.dataSource.transaction(async (manager) => {
      await manager.query(
        'SELECT pg_advisory_xact_lock(hashtextextended($1,41959))',
        [`${companyId}:${dto.device_id}`],
      );
      await this.saveIdentity(manager, companyId, actor, dto, employeeNo);
      const [dates] = await manager.query<
        { punches: number; date_from: string | null; date_to: string | null }[]
      >(
        `SELECT COUNT(*)::int AS punches,MAX(attendance_date)::text AS date_to,
           GREATEST(MIN(attendance_date),(SELECT MAX(end_date)+1 FROM attendance_periods
             WHERE company_id=$1 AND status='LOCKED'))::text AS date_from
         FROM attendance_processed_events
         WHERE company_id=$1 AND device_id=$2 AND btrim(employee_no)=$3 AND employee_id IS NULL`,
        [companyId, dto.device_id, employeeNo],
      );
      return dates;
    });
    const job =
      range.date_to === null
        ? null
        : await this.recalculation.attachDevicePerson({
            companyId,
            employeeId: dto.employee_id,
            deviceId: dto.device_id,
            employeeNo,
            // With every punch inside locked periods there is nothing to
            // recalculate, but the punches still get their owner.
            dateFrom:
              range.date_from && range.date_from <= range.date_to
                ? range.date_from
                : range.date_to,
            dateTo: range.date_to,
            rebuildSummaries: Boolean(
              range.date_from && range.date_from <= range.date_to,
            ),
            requestedByCompanyUserId: actor.companyMembershipId ?? null,
          });
    return {
      device_id: dto.device_id,
      employee_no: employeeNo,
      employee_id: dto.employee_id,
      punches: range.punches,
      job_id: job?.id ?? null,
    };
  }

  private async saveIdentity(
    manager: EntityManager,
    companyId: number,
    actor: AuthenticatedUser,
    dto: LinkUnlinkedPersonDto,
    employeeNo: string,
  ) {
    const [target] = await manager.query<
      { employee: boolean; device: boolean }[]
    >(
      `SELECT EXISTS (SELECT 1 FROM employees WHERE company_id=$1 AND id=$2) AS employee,
              EXISTS (SELECT 1 FROM attendance_devices WHERE company_id=$1 AND id=$3) AS device`,
      [companyId, dto.employee_id, dto.device_id],
    );
    if (!target.employee || !target.device)
      throw new NotFoundException(
        'The employee or device does not belong to the active company.',
      );

    const assignments = manager.getRepository(EmployeeDeviceAssignment);
    const identities = manager.getRepository(EmployeeDeviceIdentity);
    const device = { companyId, deviceId: dto.device_id };
    const [byNumber, byEmployee, identityByNumber, identityByEmployee] =
      await Promise.all([
        assignments.findOneBy({ ...device, employeeNo }),
        assignments.findOneBy({ ...device, employeeId: dto.employee_id }),
        identities.findOneBy({ ...device, employeeNo }),
        identities.findOneBy({ ...device, employeeId: dto.employee_id }),
      ]);
    if (byNumber?.metadata?.attendance_identity_unlinked === true)
      throw new ConflictException(
        'This device user was unlinked on purpose. Review it on the device page before linking it again.',
      );
    if (
      (byNumber && byNumber.employeeId !== null) ||
      (identityByNumber && identityByNumber.employeeId !== dto.employee_id)
    ) {
      if (
        (byNumber?.employeeId ?? identityByNumber?.employeeId) !==
        dto.employee_id
      )
        throw new ConflictException(
          'This device number already belongs to another employee. Refresh the list.',
        );
    }
    const otherNumber = [byEmployee, identityByEmployee].find(
      (row) => row && row.employeeNo.trim() !== employeeNo,
    );
    if (otherNumber)
      throw new ConflictException(
        `This employee already uses number ${otherNumber.employeeNo} on this device.`,
      );

    await identities.save(
      identities.create({
        ...(identityByNumber ?? {}),
        ...device,
        employeeId: dto.employee_id,
        employeeNo,
        isActive: true,
      }),
    );
    if (byNumber && byNumber.employeeId === null) {
      await assignments.update(byNumber.id, { employeeId: dto.employee_id });
    }
    const logs = manager.getRepository(EmployeeDeviceAccessAuditLog);
    await logs.save(
      logs.create({
        ...device,
        employeeId: dto.employee_id,
        employeeNo,
        employeeName: byNumber?.employeeName ?? null,
        action: EmployeeDeviceAccessActionEnum.UPDATE_USER,
        status: EmployeeDeviceAccessAuditStatusEnum.SUCCESS,
        oldValues: { employee_id: null },
        newValues: { employee_id: dto.employee_id },
        requestPayload: { operation: 'link_hrms_only' },
        performedByUserId: actor.id,
        performedByCompanyUserId: actor.companyMembershipId ?? null,
      }),
    );
  }

  private async companyWide(actor: AuthenticatedUser, permission: string) {
    if (
      !actor.companyId ||
      !actor.companyMembershipId ||
      (await this.access.getAccessibleEmployeeIds(
        narrowActorToPermissions(actor, [permission]),
      )) !== null
    ) {
      throw new ForbiddenException(
        'Company-wide scope is required to review unlinked device people.',
      );
    }
    return actor.companyId;
  }
}
