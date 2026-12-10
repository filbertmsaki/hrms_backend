import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { In, IsNull, Repository } from 'typeorm';
import { recordImportedGroupChange } from './record-imported-group-change';
import { CompanyUser } from '../../companies/entities/company-user.entity';
import { AttendanceDevice } from '../../access-control/attendance-devices/entities/attendance-device.entity';
import { AttendanceDeviceStatusEnum } from '../attendance-devices/enums/attendance-device-status.enum';
import { readDeviceHealth } from '../attendance-devices/utils/device-health.util';
import { EmployeeDeviceIdentity } from '../../hr/attendance/processing/entities/employee-device-identity.entity';
import { Employee } from '../../hr/employees/entities/employee.entity';
import { HikvisionAccessControlService } from '../../hikvision/hikvision-access-control.service';
import { HikvisionHelperService } from '../../hikvision/helpers/hikvision-helper.service';
import { AccessDoor } from '../access-doors/entity/access-door.entity';
import { AccessDoorSourceEnum } from '../access-doors/enum/access-door-source.enum';
import { AccessDoorSyncStatusEnum } from '../access-doors/enum/access-door-sync-status.enum';
import { AccessGroupDevice } from '../access-group-devices/entity/access-group-device.entity';
import { AccessGroupDoor } from '../access-group-doors/entity/access-group-door.entity';
import { AccessGroupEmployee } from '../access-group-employees/entity/access-group-employee.entity';
import { AccessGroupEmployeeStatusEnum } from '../access-group-employees/enum/access-group-employee-status.enum';
import { AccessGroupEmployeeSourceEnum } from '../access-group-employees/enum/access-group-employee-source.enum';
import { AccessGroupStatusEnum } from '../access-groups/enum/access-group-status.enum';
import { AccessGroup } from '../access-groups/entity/access-group.entity';
import { AccessGroupSourceEnum } from '../access-groups/enum/access-group-source.enum';
import { AccessOrganizationEmployee } from '../access-organization-employees/entity/access-organization-employee.entity';
import { AccessOrganization } from '../access-organizations/entity/access-organization.entity';
import { AccessOrganizationSourceEnum } from '../access-organizations/enum/access-organization-source.enum';
import { AccessScheduleTemplate } from '../access-schedule-templates/entity/access-schedule-template.entity';
import { AccessScheduleTemplateStatusEnum } from '../access-schedule-templates/enum/access-schedule-template-status.enum';
import { AccessWeekPlan } from '../access-week-plans/entity/access-week-plan.entity';
import { AccessWeekPlanSourceEnum } from '../access-week-plans/enum/access-week-plan-source.enum';
import { AccessScheduleTemplateSourceEnum } from '../access-schedule-templates/enum/access-schedule-template-source.enum';
import { AccessWeekPlanSegment } from '../access-week-plan-segments/entity/access-week-plan-segment.entity';
import { EmployeeAccessCredential } from '../employee-access-credentials/entity/employee-access-credential.entity';
import { EmployeeAccessCredentialStatusEnum } from '../employee-access-credentials/enum/employee-access-credential-status.enum';
import { EmployeeAccessCredentialTypeEnum } from '../employee-access-credentials/enum/employee-access-credential-type.enum';
import { EmployeeDeviceAssignment } from '../employee-device-assignments/entity/employee-device-assignment.entity';
import { EmployeeDeviceAssignmentSyncStatusEnum } from '../employee-device-assignments/enum/employee-device-assignment-sync-status.enum';
import { EmployeeDeviceRightPlan } from '../employee-device-right-plans/entity/employee-device-right-plan.entity';
import { EmployeeDeviceAccessActionEnum } from '../employee-device-access-audit-logs/enum/employee-device-access-action.enum';
import { EmployeeDeviceAccessAuditStatusEnum } from '../employee-device-access-audit-logs/enum/employee-device-access-audit-status.enum';
import { EmployeeDeviceAccessAuditLogService } from '../employee-device-access-audit-logs/service/employee-device-access-audit-log.service';
import { HikvisionSyncLog } from '../hikvision-sync-logs/entity/hikvision-sync-log.entity';
import { HikvisionSyncLogDirectionEnum } from '../hikvision-sync-logs/enum/hikvision-sync-log-direction.enum';
import { HikvisionSyncLogStatusEnum } from '../hikvision-sync-logs/enum/hikvision-sync-log-status.enum';
import { HikvisionSyncLogTypeEnum } from '../hikvision-sync-logs/enum/hikvision-sync-log-type.enum';
import {
  AccessGrant,
  calculateEffectiveAccess,
} from './effective-access-calculator';

@Injectable()
export class AccessControlSyncService {
  private readonly logger = new Logger(AccessControlSyncService.name);

  constructor(
    @InjectRepository(AccessGroup)
    private readonly accessGroupRepository: Repository<AccessGroup>,
    @InjectRepository(AccessGroupDoor)
    private readonly accessGroupDoorRepository: Repository<AccessGroupDoor>,
    @InjectRepository(AccessGroupDevice)
    private readonly accessGroupDeviceRepository: Repository<AccessGroupDevice>,
    @InjectRepository(AccessGroupEmployee)
    private readonly accessGroupEmployeeRepository: Repository<AccessGroupEmployee>,
    @InjectRepository(AccessDoor)
    private readonly accessDoorRepository: Repository<AccessDoor>,
    @InjectRepository(AccessScheduleTemplate)
    private readonly accessScheduleTemplateRepository: Repository<AccessScheduleTemplate>,
    @InjectRepository(AccessWeekPlan)
    private readonly accessWeekPlanRepository: Repository<AccessWeekPlan>,
    @InjectRepository(AccessWeekPlanSegment)
    private readonly accessWeekPlanSegmentRepository: Repository<AccessWeekPlanSegment>,
    @InjectRepository(AccessOrganization)
    private readonly accessOrganizationRepository: Repository<AccessOrganization>,
    @InjectRepository(AccessOrganizationEmployee)
    private readonly accessOrganizationEmployeeRepository: Repository<AccessOrganizationEmployee>,
    @InjectRepository(EmployeeAccessCredential)
    private readonly employeeAccessCredentialRepository: Repository<EmployeeAccessCredential>,
    @InjectRepository(EmployeeDeviceAssignment)
    private readonly employeeDeviceAssignmentRepository: Repository<EmployeeDeviceAssignment>,
    @InjectRepository(EmployeeDeviceRightPlan)
    private readonly employeeDeviceRightPlanRepository: Repository<EmployeeDeviceRightPlan>,
    @InjectRepository(HikvisionSyncLog)
    private readonly hikvisionSyncLogRepository: Repository<HikvisionSyncLog>,
    @InjectRepository(Employee)
    private readonly employeeRepository: Repository<Employee>,
    @InjectRepository(AttendanceDevice)
    private readonly attendanceDeviceRepository: Repository<AttendanceDevice>,
    @InjectRepository(EmployeeDeviceIdentity)
    private readonly employeeDeviceIdentityRepository: Repository<EmployeeDeviceIdentity>,
    private readonly hikvisionAccessControlService: HikvisionAccessControlService,
    private readonly employeeDeviceAccessAuditLogService: EmployeeDeviceAccessAuditLogService,
    private readonly hikvisionHelper: HikvisionHelperService,
  ) {}

  async previewScheduleImpact(
    companyId: number,
    kind: 'template' | 'week-plan',
    id: number,
  ) {
    let templates: AccessScheduleTemplate[];
    let name: string;
    let ownerDeviceId: number | null = null;
    if (kind === 'template') {
      const template = await this.accessScheduleTemplateRepository.findOne({
        where: { id, companyId },
      });
      if (!template)
        throw new NotFoundException('Access schedule template not found');
      templates = [template];
      name = template.templateName;
      ownerDeviceId = template.deviceId;
    } else {
      const plan = await this.accessWeekPlanRepository.findOne({
        where: { id, companyId },
      });
      if (!plan) throw new NotFoundException('Access week plan not found');
      templates = await this.accessScheduleTemplateRepository.find({
        where: { companyId, weekPlanId: id },
      });
      name = plan.name ?? plan.hikvisionPlanNo;
      ownerDeviceId = plan.deviceId;
    }
    const templateIds = templates.map((item) => item.id);
    const doors = templateIds.length
      ? await this.accessGroupDoorRepository.find({
          where: { scheduleTemplateId: In(templateIds) },
        })
      : ([] as AccessGroupDoor[]);
    const groupIds = [...new Set(doors.map((door) => door.accessGroupId))];
    const groups = groupIds.length
      ? await this.accessGroupRepository.find({
          where: { companyId, id: In(groupIds) },
        })
      : ([] as AccessGroup[]);
    const allowedGroupIds = new Set(groups.map((group) => group.id));
    const relevantDoors = doors.filter((door) =>
      allowedGroupIds.has(door.accessGroupId),
    );
    const directPlans = templateIds.length
      ? await this.employeeDeviceRightPlanRepository.find({
          where: { scheduleTemplateId: In(templateIds), isActive: true },
          relations: ['assignment'],
        })
      : ([] as EmployeeDeviceRightPlan[]);
    const companyPlans = directPlans.filter(
      (plan) => plan.assignment?.companyId === companyId,
    );
    const deviceIds = [
      ...new Set([
        ...(ownerDeviceId ? [ownerDeviceId] : []),
        ...templates.flatMap((item) => (item.deviceId ? [item.deviceId] : [])),
        ...relevantDoors.flatMap((door) =>
          door.deviceId ? [door.deviceId] : [],
        ),
        ...companyPlans.map((plan) => plan.deviceId),
      ]),
    ];
    const [devices, members] = await Promise.all([
      deviceIds.length
        ? this.attendanceDeviceRepository.find({
            where: { companyId, id: In(deviceIds) },
            select: ['id', 'companyId', 'deviceName', 'status'],
          })
        : ([] as AttendanceDevice[]),
      groups.length
        ? this.accessGroupEmployeeRepository.find({
            where: {
              accessGroupId: In(groups.map((group) => group.id)),
              status: AccessGroupEmployeeStatusEnum.ACTIVE,
            },
          })
        : ([] as AccessGroupEmployee[]),
    ]);
    return {
      kind,
      id,
      name,
      templates: templates.map((template) => ({
        id: template.id,
        name: template.templateName,
        device_id: template.deviceId,
      })),
      devices: devices.map((device) => ({
        id: device.id,
        name: device.deviceName,
        status: device.status,
      })),
      groups: groups.map((group) => ({
        id: group.id,
        name: group.name,
        status: group.status,
      })),
      linked_employee_count: new Set([
        ...members.flatMap((member) =>
          member.employeeId ? [member.employeeId] : [],
        ),
        ...companyPlans.flatMap((plan) =>
          plan.assignment.employeeId ? [plan.assignment.employeeId] : [],
        ),
      ]).size,
      recorded_right_plan_count: companyPlans.length,
      warning:
        'This is a read-only dependency preview of HRMS records. It does not check physical device configuration, detect unmanaged access, or synchronize changes.',
    };
  }

  async previewDeviceSetup(companyId: number, deviceId: number) {
    const device = await this.attendanceDeviceRepository.findOne({
      where: { id: deviceId, companyId },
      select: [
        'id',
        'companyId',
        'deviceName',
        'branchId',
        'status',
        'ipAddress',
        'port',
        'protocol',
        'timezone',
        'integrationType',
        'vendorName',
        'metadata',
      ],
    });
    if (!device) throw new NotFoundException('Attendance device not found');
    const links = await this.accessGroupDeviceRepository.find({
      where: { deviceId },
    });
    const ids = [...new Set(links.map((link) => link.accessGroupId))];
    const groups = ids.length
      ? await this.accessGroupRepository.find({
          where: { companyId, id: In(ids) },
        })
      : ([] as AccessGroup[]);
    const previews = await Promise.all(
      groups.map(async (group) => {
        const preview = await this.previewGroup(companyId, group.id);
        return {
          id: group.id,
          name: group.name,
          ready: preview.ready,
          issues: preview.issues,
          employees: preview.access
            .filter((row) => row.device_id === deviceId && row.included)
            .map((row) => Number(row.employee_id)),
        };
      }),
    );
    const employees = [
      ...new Set(previews.flatMap((preview) => preview.employees)),
    ];
    return {
      device: {
        id: device.id,
        name: device.deviceName,
        branch_id: device.branchId,
        status: device.status,
        ip_address: device.ipAddress,
        port: device.port,
        protocol: device.protocol,
        timezone: device.timezone,
        health: readDeviceHealth(device.metadata),
      },
      groups: previews.map(({ employees: groupEmployees, ...preview }) => ({
        ...preview,
        included_employee_count: new Set(groupEmployees).size,
      })),
      included_employee_count: employees.length,
      notes: [
        'Device purpose and physical capabilities must be confirmed; access groups may not be required for attendance-only devices.',
        'Group readiness is evaluated for the whole group, including its other devices.',
        'The summary does not verify credentials or rights on the device and does not perform synchronization.',
      ],
    };
  }

  async previewEffectiveAccess(
    companyId: number,
    employeeId: number,
    deviceId: number,
    excludedGroupId?: number,
  ) {
    if (excludedGroupId !== undefined && excludedGroupId < 1)
      throw new BadRequestException('exclude_group_id must be positive');
    const employee = await this.findEmployeeOrFail(companyId, employeeId);
    const device = await this.attendanceDeviceRepository.findOne({
      where: { id: deviceId, companyId },
      select: ['id', 'companyId', 'deviceName', 'status', 'branchId'],
    });
    if (!device) throw new NotFoundException('Attendance device not found');
    const memberships = await this.accessGroupEmployeeRepository.find({
      where: { employeeId, status: AccessGroupEmployeeStatusEnum.ACTIVE },
    });
    const membershipGroupIds = [
      ...new Set(memberships.map((membership) => membership.accessGroupId)),
    ];
    const groups = membershipGroupIds.length
      ? await this.accessGroupRepository.find({
          where: {
            companyId,
            id: In(membershipGroupIds),
            status: AccessGroupStatusEnum.ACTIVE,
            isActive: true,
          },
        })
      : [];
    if (
      excludedGroupId &&
      (!membershipGroupIds.includes(excludedGroupId) ||
        (!groups.some((group) => group.id === excludedGroupId) &&
          !(await this.accessGroupRepository.exists({
            where: { companyId, id: excludedGroupId },
          }))))
    ) {
      throw new NotFoundException(
        'Active group membership not found for this employee',
      );
    }
    const includedGroups = groups.filter(
      (group) => group.id !== excludedGroupId,
    );
    const groupIds = includedGroups.map((group) => group.id);
    const [groupDoors, groupDevices, assignment] = await Promise.all([
      groupIds.length
        ? this.accessGroupDoorRepository.find({
            where: [
              { accessGroupId: In(groupIds), deviceId },
              { accessGroupId: In(groupIds), deviceId: IsNull() },
            ],
          })
        : ([] as AccessGroupDoor[]),
      groupIds.length
        ? this.accessGroupDeviceRepository.find({
            where: { accessGroupId: In(groupIds), deviceId },
          })
        : ([] as AccessGroupDevice[]),
      this.employeeDeviceAssignmentRepository.findOne({
        where: { companyId, employeeId, deviceId },
      }),
    ]);
    const doorIds = [...new Set(groupDoors.map((row) => row.doorId))];
    const templateIds = [
      ...new Set(groupDoors.map((row) => row.scheduleTemplateId)),
    ];
    const [doors, templates, organizationMemberships, recordedPlans] =
      await Promise.all([
        doorIds.length
          ? this.accessDoorRepository.find({
              where: { companyId, id: In(doorIds) },
            })
          : ([] as AccessDoor[]),
        templateIds.length
          ? this.accessScheduleTemplateRepository.find({
              where: { companyId, id: In(templateIds) },
            })
          : ([] as AccessScheduleTemplate[]),
        groupIds.length
          ? this.accessOrganizationEmployeeRepository.find({
              where: { employeeId },
            })
          : ([] as AccessOrganizationEmployee[]),
        assignment
          ? this.employeeDeviceRightPlanRepository.find({
              where: {
                employeeDeviceAssignmentId: assignment.id,
                deviceId,
                isActive: true,
              },
            })
          : ([] as EmployeeDeviceRightPlan[]),
      ]);
    const planIds = [
      ...new Set(templates.map((template) => template.weekPlanId)),
    ];
    const plans = planIds.length
      ? await this.accessWeekPlanRepository.find({
          where: { companyId, id: In(planIds) },
        })
      : ([] as AccessWeekPlan[]);
    const issues: string[] = [];
    const grants: AccessGrant[] = [];
    if (!['active', 'onboarding'].includes(employee.employment_status))
      issues.push(
        `Employee is ${employee.employment_status}; access changes require review.`,
      );
    if (device.status !== AttendanceDeviceStatusEnum.ACTIVE)
      issues.push('Device is not active.');
    const readerDoors = groupDoors.filter(
      (row) =>
        row.deviceId === deviceId ||
        (row.deviceId === null &&
          doors.some(
            (door) => door.id === row.doorId && door.deviceId === deviceId,
          )),
    );
    if (readerDoors.length && !assignment?.employeeNo?.trim())
      issues.push('Employee needs a device-specific employee number.');
    for (const row of readerDoors) {
      const group = includedGroups.find(
        (entry) => entry.id === row.accessGroupId,
      );
      const door = doors.find((entry) => entry.id === row.doorId);
      const template = templates.find(
        (entry) => entry.id === row.scheduleTemplateId,
      );
      const weekPlan =
        template && plans.find((entry) => entry.id === template.weekPlanId);
      if (!group || !door || !template || !weekPlan) {
        issues.push(
          `Group door assignment ${row.id} has missing configuration.`,
        );
        continue;
      }
      if (!groupDevices.some((entry) => entry.accessGroupId === group.id))
        issues.push(`Group ${group.name} is not linked to this device.`);
      if (
        !group.organizationId ||
        !organizationMemberships.some(
          (entry) => entry.organizationId === group.organizationId,
        )
      )
        issues.push(
          `Employee is not in the organization for group ${group.name}.`,
        );
      if (
        door.deviceId !== deviceId ||
        row.doorNo !== door.doorNo ||
        (template.deviceId !== null && template.deviceId !== deviceId) ||
        (weekPlan.deviceId !== null && weekPlan.deviceId !== deviceId)
      )
        issues.push(`Door ${door.doorName} has a device or schedule mismatch.`);
      if (
        !door.isActive ||
        !template.enable ||
        template.status !== AccessScheduleTemplateStatusEnum.ACTIVE ||
        !weekPlan.enable ||
        !template.hikvisionTemplateNo?.trim() ||
        !weekPlan.hikvisionPlanNo?.trim() ||
        row.hikvisionTemplateNo !== template.hikvisionTemplateNo
      )
        issues.push(
          `Door ${door.doorName} has inactive or invalid schedule configuration.`,
        );
      grants.push({
        groupId: group.id,
        groupName: group.name,
        doorId: door.id,
        doorNo: door.doorNo,
        doorName: door.doorName,
        templateId: template.id,
        templateNo: template.hikvisionTemplateNo,
        templateName: template.templateName,
      });
    }
    const effective = calculateEffectiveAccess(grants);
    if (effective.conflicts.length)
      issues.push(
        'A door has conflicting schedule templates across active groups.',
      );
    return {
      employee_id: employeeId,
      employment_status: employee.employment_status,
      employee_no: assignment?.employeeNo ?? null,
      device_id: deviceId,
      device_name: device.deviceName,
      device_branch_id: device.branchId,
      excluded_group_id: excludedGroupId ?? null,
      desired_version: effective.version,
      desired_rights: effective.rights,
      conflicts: effective.conflicts,
      issues: [...new Set(issues)],
      ready: issues.length === 0,
      recorded_rights: recordedPlans.map((plan) => ({
        door_no: plan.doorNo,
        template_no: plan.hikvisionTemplateNo,
        origin:
          typeof plan.metadata?.source === 'string'
            ? plan.metadata.source
            : null,
      })),
      recorded_sync_status: assignment?.syncStatus ?? null,
      device_state: 'NOT_VERIFIED',
      warning:
        'This is a read-only HRMS calculation. It does not verify actual device rights or authorize a device update. Configuration may change after this preview.',
    };
  }

  async previewGroup(companyId: number, groupId: number) {
    const group = await this.accessGroupRepository.findOne({
      where: { id: groupId, companyId },
    });
    if (!group) throw new NotFoundException('Access group not found');
    const [doorRows, deviceRows, members] = await Promise.all([
      this.accessGroupDoorRepository.find({
        where: { accessGroupId: groupId },
      }),
      this.accessGroupDeviceRepository.find({
        where: { accessGroupId: groupId },
      }),
      this.accessGroupEmployeeRepository.find({
        where: {
          accessGroupId: groupId,
          status: AccessGroupEmployeeStatusEnum.ACTIVE,
        },
        relations: ['employee'],
      }),
    ]);
    const issues: Array<{ severity: 'error' | 'warning'; message: string }> =
      [];
    const error = (message: string) =>
      issues.push({ severity: 'error', message });
    const warning = (message: string) =>
      issues.push({ severity: 'warning', message });
    if (group.status !== AccessGroupStatusEnum.ACTIVE)
      error('The group must be active before synchronization.');
    if (!group.organizationId) error('Assign an organization to the group.');
    if (!deviceRows.length) error('Assign at least one device to the group.');
    if (!doorRows.length)
      error('Assign a door and schedule template to the group.');
    if (!members.length)
      error('Assign at least one active employee to the group.');
    const employeeIds = [
      ...new Set(
        members.flatMap((member) =>
          member.employeeId ? [member.employeeId] : [],
        ),
      ),
    ];
    const doorIds = [...new Set(doorRows.map((row) => row.doorId))];
    const templateIds = [
      ...new Set(doorRows.map((row) => row.scheduleTemplateId)),
    ];
    const deviceIds = [
      ...new Set([
        ...deviceRows.map((row) => row.deviceId),
        ...doorRows.flatMap((row) => (row.deviceId ? [row.deviceId] : [])),
      ]),
    ];
    const [
      doors,
      templates,
      devices,
      assignments,
      memberships,
      otherMemberships,
      credentials,
    ] = await Promise.all([
      doorIds.length
        ? this.accessDoorRepository.find({
            where: { companyId, id: In(doorIds) },
          })
        : ([] as AccessDoor[]),
      templateIds.length
        ? this.accessScheduleTemplateRepository.find({
            where: { companyId, id: In(templateIds) },
          })
        : ([] as AccessScheduleTemplate[]),
      deviceIds.length
        ? this.attendanceDeviceRepository.find({
            where: { companyId, id: In(deviceIds) },
            select: [
              'id',
              'companyId',
              'deviceName',
              'status',
              'integrationType',
              'vendorName',
              'metadata',
            ],
          })
        : ([] as AttendanceDevice[]),
      employeeIds.length
        ? this.employeeDeviceAssignmentRepository.find({
            where: { companyId, employeeId: In(employeeIds) },
          })
        : ([] as EmployeeDeviceAssignment[]),
      employeeIds.length && group.organizationId
        ? this.accessOrganizationEmployeeRepository.find({
            where: {
              organizationId: group.organizationId,
              employeeId: In(employeeIds),
            },
          })
        : ([] as AccessOrganizationEmployee[]),
      employeeIds.length
        ? this.accessGroupEmployeeRepository.find({
            where: {
              employeeId: In(employeeIds),
              status: AccessGroupEmployeeStatusEnum.ACTIVE,
            },
          })
        : ([] as AccessGroupEmployee[]),
      employeeIds.length
        ? this.employeeAccessCredentialRepository.find({
            where: { companyId, employeeId: In(employeeIds) },
          })
        : ([] as EmployeeAccessCredential[]),
    ]);
    const planIds = [
      ...new Set(templates.map((template) => template.weekPlanId)),
    ];
    const plans = planIds.length
      ? await this.accessWeekPlanRepository.find({
          where: { companyId, id: In(planIds) },
        })
      : ([] as AccessWeekPlan[]);
    const otherGroupIds = [
      ...new Set(
        otherMemberships
          .map((m) => m.accessGroupId)
          .filter((id) => id !== groupId),
      ),
    ];
    const otherGroups = otherGroupIds.length
      ? await this.accessGroupRepository.find({
          where: {
            id: In(otherGroupIds),
            companyId,
            status: AccessGroupStatusEnum.ACTIVE,
          },
        })
      : ([] as AccessGroup[]);
    const activeOtherIds = otherGroups.map((g) => g.id);
    const otherDoors = activeOtherIds.length
      ? await this.accessGroupDoorRepository.find({
          where: { accessGroupId: In(activeOtherIds) },
        })
      : ([] as AccessGroupDoor[]);
    const groupDevices = new Set(deviceRows.map((row) => row.deviceId));
    const templateSets = new Map<number, Set<number>>();
    const rows: Array<Record<string, unknown>> = [];
    for (const row of doorRows) {
      const door = doors.find((item) => item.id === row.doorId);
      const template = templates.find(
        (item) => item.id === row.scheduleTemplateId,
      );
      const device = devices.find((item) => item.id === row.deviceId);
      const plan =
        template && plans.find((item) => item.id === template.weekPlanId);
      if (!door || !device || !template || !plan) {
        error(
          `Door assignment ${row.id} has missing device, door, template or week plan.`,
        );
        continue;
      }
      if (!groupDevices.has(device.id))
        error(`Device ${device.deviceName} is not assigned to this group.`);
      if (door.deviceId !== device.id || row.doorNo !== door.doorNo)
        error(`Door ${door.doorName} does not match its assigned device.`);
      if (template.deviceId !== null && template.deviceId !== device.id)
        error(
          `Template ${template.templateName} belongs to a different device.`,
        );
      if (plan.deviceId !== null && plan.deviceId !== device.id)
        error(
          `Week plan for ${template.templateName} belongs to a different device.`,
        );
      if (
        !door.isActive ||
        !template.enable ||
        template.status !== AccessScheduleTemplateStatusEnum.ACTIVE ||
        !plan.enable
      )
        error(`Door ${door.doorName} or its schedule is inactive.`);
      if (
        !template.hikvisionTemplateNo?.trim() ||
        !plan.hikvisionPlanNo?.trim()
      )
        error(
          `Template ${template.templateName} or its week plan is missing a device number.`,
        );
      if (row.hikvisionTemplateNo !== template.hikvisionTemplateNo)
        error(
          `Door ${door.doorName} has an outdated template number; reassign the door.`,
        );
      if (device.status !== AttendanceDeviceStatusEnum.ACTIVE)
        error(`Device ${device.deviceName} is not active.`);
      if (readDeviceHealth(device.metadata).status !== 'ONLINE')
        warning(
          `Device ${device.deviceName} has not been confirmed online recently.`,
        );
      if (
        device.integrationType?.toLowerCase() !== 'hikvision' &&
        !device.vendorName?.toLowerCase().includes('hikvision')
      )
        error(`Device ${device.deviceName} is not configured as Hikvision.`);
      if (!templateSets.has(device.id)) templateSets.set(device.id, new Set());
      templateSets.get(device.id)!.add(template.id);
      for (const member of members) {
        if (!member.employeeId) {
          error(`A group member has no linked HRMS employee.`);
          continue;
        }
        if (!member.employee)
          error(
            `Employee ${member.employeeName ?? member.employeeId} no longer exists.`,
          );
        else if (
          !['active', 'onboarding'].includes(member.employee.employment_status)
        )
          error(
            `Employee ${member.employeeName ?? member.employeeId} is ${member.employee.employment_status} and cannot be synchronized.`,
          );
        if (
          group.organizationId &&
          !memberships.some((m) => m.employeeId === member.employeeId)
        )
          error(
            `Employee ${member.employeeName ?? member.employeeId} is not in the group's organization.`,
          );
        const employeeAssignments = assignments.filter(
          (a) => a.employeeId === member.employeeId && a.deviceId !== null,
        );
        const assignment = employeeAssignments.find(
          (a) => a.deviceId === device.id,
        );
        const included = !employeeAssignments.length || Boolean(assignment);
        if (included && assignment?.validEnabled === false)
          warning(
            `Employee ${member.employeeName ?? member.employeeId} has disabled validity on ${device.deviceName}.`,
          );
        if (
          included &&
          assignment?.validEndTime &&
          new Date(assignment.validEndTime).getTime() < Date.now()
        )
          warning(
            `Employee ${member.employeeName ?? member.employeeId} has expired device validity on ${device.deviceName}.`,
          );
        if (included) {
          const bundle = this.buildCredentialBundle(
            credentials.filter(
              (credential) => credential.employeeId === member.employeeId,
            ),
            device.id,
          );
          const modes = this.extractSupportedUserVerifyModesFromDeviceMetadata(
            device.metadata,
          );
          const candidates = this.buildUserVerifyModeCandidates(
            Boolean(bundle.password),
            bundle.hasFingerprint,
            Boolean(bundle.cardNo),
          );
          if (!bundle.password && !bundle.cardNo && !bundle.hasFingerprint)
            warning(
              `Employee ${member.employeeName ?? member.employeeId} has no active HRMS credential for ${device.deviceName}; a credential may already exist on the device.`,
            );
          if (
            modes.length &&
            bundle.explicitUserVerifyMode &&
            !modes.includes(bundle.explicitUserVerifyMode)
          )
            error(
              `Employee ${member.employeeName ?? member.employeeId} has a verification mode unsupported by ${device.deviceName}.`,
            );
          if (
            modes.length &&
            !bundle.explicitUserVerifyMode &&
            !candidates.some((candidate) => modes.includes(candidate))
          )
            error(
              `No supported verification mode is available for employee ${member.employeeName ?? member.employeeId} on ${device.deviceName}.`,
            );
        }
        if (included && !assignment?.employeeNo?.trim())
          error(
            `Employee ${member.employeeName ?? member.employeeId} needs a device-specific employee number on ${device.deviceName}.`,
          );
        if (!included)
          warning(
            `Employee ${member.employeeName ?? member.employeeId} will be skipped on ${device.deviceName} due to device assignments.`,
          );
        if (
          included &&
          otherMemberships.some(
            (m) =>
              m.employeeId === member.employeeId &&
              activeOtherIds.includes(m.accessGroupId) &&
              otherDoors.some(
                (d) =>
                  d.accessGroupId === m.accessGroupId &&
                  d.deviceId === device.id,
              ),
          )
        )
          error(
            `Employee ${member.employeeName ?? member.employeeId} also has another active group on ${device.deviceName}; syncing may overwrite rights.`,
          );
        rows.push({
          employee_id: member.employeeId,
          employee_name: member.employeeName,
          employee_no: assignment?.employeeNo ?? null,
          device_id: device.id,
          device_name: device.deviceName,
          door_id: door.id,
          door_name: door.doorName,
          door_no: door.doorNo,
          schedule_template_id: template.id,
          schedule_template_name: template.templateName,
          week_plan_id: plan.id,
          week_plan_name: plan.name,
          included,
        });
      }
    }
    for (const [deviceId, ids] of templateSets)
      if (ids.size > 1)
        error(
          `Device ${deviceId} has multiple schedule templates in this group; syncing would overwrite earlier rights.`,
        );
    if (rows.length && !rows.some((row) => row.included))
      error('All employee and device combinations would be skipped.');
    for (const device of devices)
      if (
        groupDevices.has(device.id) &&
        !doorRows.some((d) => d.deviceId === device.id)
      )
        warning(
          `Device ${device.deviceName} has no door assignment and will not receive group access.`,
        );
    warning(
      'This preview does not verify device connectivity, supported verification modes, or installed card and fingerprint credentials.',
    );
    const uniqueIssues = [
      ...new Map(
        issues.map((issue) => [`${issue.severity}:${issue.message}`, issue]),
      ).values(),
    ];
    return {
      group_id: groupId,
      ready: !uniqueIssues.some((issue) => issue.severity === 'error'),
      issues: uniqueIssues,
      access: rows,
    };
  }

  async syncGroup(companyId: number, groupId: number) {
    const preview = await this.previewGroup(companyId, groupId);
    if (!preview.ready)
      throw new BadRequestException({
        message: 'Access group is not ready to sync',
        issues: preview.issues,
      });
    const group = await this.accessGroupRepository.findOne({
      where: { id: groupId, companyId },
    });

    if (!group) {
      throw new NotFoundException('Access group not found');
    }

    if (group.status !== AccessGroupStatusEnum.ACTIVE) {
      throw new BadRequestException('Only active groups can be synced');
    }

    const groupDoorAssignments = await this.accessGroupDoorRepository.find({
      where: { accessGroupId: group.id },
    });

    const groupEmployeeAssignments =
      await this.accessGroupEmployeeRepository.find({
        where: {
          accessGroupId: group.id,
          status: AccessGroupEmployeeStatusEnum.ACTIVE,
        },
      });

    if (!groupDoorAssignments.length) {
      throw new BadRequestException('Group has no assigned doors');
    }

    if (!groupEmployeeAssignments.length) {
      throw new BadRequestException('Group has no assigned employees');
    }

    const doorIds = [
      ...new Set(groupDoorAssignments.map((item) => item.doorId)),
    ];
    const templateIds = [
      ...new Set(groupDoorAssignments.map((item) => item.scheduleTemplateId)),
    ];

    const [doors, templates] = await Promise.all([
      this.accessDoorRepository.find({
        where: { id: In(doorIds), companyId },
      }),
      this.accessScheduleTemplateRepository.find({
        where: { id: In(templateIds), companyId },
      }),
    ]);

    const doorById = new Map(doors.map((door) => [door.id, door]));
    const templateById = new Map(
      templates.map((template) => [template.id, template]),
    );

    const weekPlanIds = [
      ...new Set(templates.map((template) => template.weekPlanId)),
    ];
    const weekPlans = await this.accessWeekPlanRepository.find({
      where: { id: In(weekPlanIds), companyId },
    });
    const weekPlanById = new Map(
      weekPlans.map((weekPlan) => [weekPlan.id, weekPlan]),
    );

    const weekPlanSegments = weekPlanIds.length
      ? await this.accessWeekPlanSegmentRepository.find({
          where: { weekPlanId: In(weekPlanIds) },
        })
      : [];
    const weekPlanSegmentsByPlanId = new Map<number, AccessWeekPlanSegment[]>();
    for (const segment of weekPlanSegments) {
      if (!weekPlanSegmentsByPlanId.has(segment.weekPlanId)) {
        weekPlanSegmentsByPlanId.set(segment.weekPlanId, []);
      }
      weekPlanSegmentsByPlanId.get(segment.weekPlanId)!.push(segment);
    }

    const doorTemplateMap = new Map<
      string,
      {
        deviceId: number;
        template: AccessScheduleTemplate;
        doors: AccessDoor[];
      }
    >();
    for (const assignment of groupDoorAssignments) {
      const door = doorById.get(assignment.doorId);
      const template = templateById.get(assignment.scheduleTemplateId);
      if (!door || !template || door.deviceId === null) {
        continue;
      }

      const key = `${door.deviceId}|${template.id}`;
      if (!doorTemplateMap.has(key)) {
        doorTemplateMap.set(key, {
          deviceId: door.deviceId,
          template,
          doors: [],
        });
      }
      doorTemplateMap.get(key)!.doors.push(door);
    }

    if (!doorTemplateMap.size) {
      throw new NotFoundException(
        'No valid door/template assignments found for group',
      );
    }

    const results: Array<Record<string, unknown>> = [];

    for (const groupEmployee of groupEmployeeAssignments) {
      if (!groupEmployee.employeeId) {
        results.push({
          employee_id: null,
          status: 'SKIPPED',
          reason: 'group employee does not have employee_id',
        });
        continue;
      }

      const employee = await this.findEmployeeOrFail(
        companyId,
        groupEmployee.employeeId,
      );
      const credentials = await this.employeeAccessCredentialRepository.find({
        where: { companyId, employeeId: employee.id },
      });

      const employeeAssignments =
        await this.employeeDeviceAssignmentRepository.find({
          where: { employeeId: employee.id },
        });
      const assignedDeviceIds = new Set(
        employeeAssignments
          .map((item) => item.deviceId)
          .filter((deviceId): deviceId is number => deviceId !== null),
      );
      const assignmentByDeviceId = new Map(
        employeeAssignments
          .filter(
            (
              assignment,
            ): assignment is EmployeeDeviceAssignment & { deviceId: number } =>
              assignment.deviceId !== null,
          )
          .map((assignment) => [assignment.deviceId, assignment]),
      );

      for (const assignmentEntry of doorTemplateMap.values()) {
        const deviceId = assignmentEntry.deviceId;
        const scheduleTemplate = assignmentEntry.template;
        const weekPlan = weekPlanById.get(scheduleTemplate.weekPlanId) ?? null;
        const deviceDoors = assignmentEntry.doors;

        if (assignedDeviceIds.size > 0 && !assignedDeviceIds.has(deviceId)) {
          results.push({
            employee_id: employee.id,
            device_id: deviceId,
            schedule_template_id: scheduleTemplate.id,
            status: 'SKIPPED',
            reason: 'employee not assigned to this device',
          });
          continue;
        }

        const syncResult = await this.syncEmployeeToDevice({
          companyId,
          group,
          scheduleTemplate,
          weekPlan,
          weekPlanSegments: weekPlan
            ? (weekPlanSegmentsByPlanId.get(weekPlan.id) ?? [])
            : [],
          employee,
          credentials,
          deviceId,
          doors: deviceDoors,
          assignment: assignmentByDeviceId.get(deviceId) ?? null,
        });

        results.push(syncResult);
      }
    }

    return {
      message: 'Access group sync completed',
      group_id: groupId,
      results,
    };
  }

  async syncEmployee(companyId: number, employeeId: number) {
    await this.findEmployeeOrFail(companyId, employeeId);

    const memberships = await this.accessGroupEmployeeRepository.find({
      where: {
        employeeId,
        status: AccessGroupEmployeeStatusEnum.ACTIVE,
      },
    });

    const groupIds = [
      ...new Set(memberships.map((item) => item.accessGroupId)),
    ];

    const results: Array<Record<string, unknown>> = [];
    for (const groupId of groupIds) {
      try {
        const response = await this.syncGroup(companyId, groupId);
        const groupResults = Array.isArray(response.results)
          ? response.results
          : [];
        const hasFailedResult = groupResults.some(
          (result) => this.toObject(result).status === 'FAILED',
        );
        results.push({
          group_id: groupId,
          status: hasFailedResult ? 'FAILED' : 'SYNCED',
          response,
        });
      } catch (error) {
        results.push({
          group_id: groupId,
          status: 'FAILED',
          reason: (error as Error).message,
        });
      }
    }

    return {
      message: 'Employee sync completed',
      employee_id: employeeId,
      results,
    };
  }

  async syncFullDevice(companyId: number, deviceId: number) {
    const device = await this.attendanceDeviceRepository.findOne({
      where: { id: deviceId, companyId },
      select: ['id'],
    });

    if (!device) {
      throw new NotFoundException('Attendance device not found');
    }

    const groupIdsRaw = await this.accessGroupDoorRepository
      .createQueryBuilder('groupDoor')
      .innerJoin(AccessDoor, 'door', 'door.id = groupDoor.door_id')
      .innerJoin(AccessGroup, 'group', 'group.id = groupDoor.access_group_id')
      .where('door.device_id = :deviceId', { deviceId })
      .andWhere('door.company_id = :companyId', { companyId })
      .andWhere('group.company_id = :companyId', { companyId })
      .andWhere('group.status = :status', {
        status: AccessGroupStatusEnum.ACTIVE,
      })
      .select(['group.id as group_id'])
      .getRawMany<{ group_id: number }>();

    const groupIds = [
      ...new Set(
        groupIdsRaw.map((item) => Number(item.group_id)).filter(Boolean),
      ),
    ];
    const results: Array<Record<string, unknown>> = [];

    for (const groupId of groupIds) {
      try {
        const response = await this.syncGroup(companyId, groupId);
        results.push({ group_id: groupId, status: 'SYNCED', response });
      } catch (error) {
        results.push({
          group_id: groupId,
          status: 'FAILED',
          reason: (error as Error).message,
        });
      }
    }

    return {
      message: 'Full device sync completed',
      device_id: deviceId,
      total_groups: groupIds.length,
      results,
    };
  }

  async syncFullCompany(companyId: number, targetCompanyId: number) {
    if (companyId !== targetCompanyId) {
      throw new BadRequestException('Company mismatch for full-company sync');
    }

    const groups = await this.accessGroupRepository.find({
      where: { companyId, status: AccessGroupStatusEnum.ACTIVE },
      select: ['id'],
    });

    const results: Array<Record<string, unknown>> = [];
    for (const group of groups) {
      try {
        const response = await this.syncGroup(companyId, group.id);
        results.push({ group_id: group.id, status: 'SYNCED', response });
      } catch (error) {
        results.push({
          group_id: group.id,
          status: 'FAILED',
          reason: (error as Error).message,
        });
      }
    }

    return {
      message: 'Full company sync completed',
      company_id: companyId,
      total_groups: groups.length,
      results,
    };
  }

  async disableEmployeeAccess(
    companyId: number,
    employeeId: number,
    deviceId: number,
  ) {
    const employee = await this.findEmployeeOrFail(companyId, employeeId);
    const assignment = await this.employeeDeviceAssignmentRepository.findOne({
      where: { employeeId: employee.id, deviceId },
    });
    if (!assignment) {
      throw new NotFoundException(
        'Employee is not assigned to the target device',
      );
    }

    try {
      const deviceEmployeeNo = this.resolveDeviceEmployeeNo(
        employee,
        assignment,
      );
      const payload = {
        UserInfo: {
          employeeNo: deviceEmployeeNo,
          Valid: {
            enable: false,
          },
        },
      };
      await this.hikvisionAccessControlService.modifyUserInfo(
        companyId,
        deviceId,
        payload,
      );

      assignment.syncStatus = EmployeeDeviceAssignmentSyncStatusEnum.SYNCED;
      assignment.metadata = {
        ...(assignment.metadata ?? {}),
        access_disabled: true,
        disabled_at: new Date().toISOString(),
      };
      assignment.lastSyncedAt = new Date();
      await this.employeeDeviceAssignmentRepository.save(assignment);

      await this.employeeDeviceRightPlanRepository.delete({
        employeeDeviceAssignmentId: assignment.id,
      });

      await this.employeeDeviceAccessAuditLogService.create({
        company_id: companyId,
        employee_id: employee.id,
        employee_no: employee.employee_no,
        employee_name: `${employee.first_name} ${employee.last_name}`.trim(),
        device_id: deviceId,
        action: EmployeeDeviceAccessActionEnum.DISABLE_ACCESS,
        status: EmployeeDeviceAccessAuditStatusEnum.SUCCESS,
        request_payload: payload,
        new_values: {
          assignment_sync_status: assignment.syncStatus,
          right_plans_removed: true,
        },
      });

      return {
        message: 'Employee access disabled on device',
        employee_id: employeeId,
        device_id: deviceId,
      };
    } catch (error) {
      await this.employeeDeviceAccessAuditLogService.create({
        company_id: companyId,
        employee_id: employee.id,
        employee_no: employee.employee_no,
        employee_name: `${employee.first_name} ${employee.last_name}`.trim(),
        device_id: deviceId,
        action: EmployeeDeviceAccessActionEnum.DISABLE_ACCESS,
        status: EmployeeDeviceAccessAuditStatusEnum.FAILED,
        error_message: (error as Error).message,
      });
      throw error;
    }
  }

  async deleteEmployeeFromDevice(
    companyId: number,
    employeeId: number,
    deviceId: number,
  ) {
    const employee = await this.findEmployeeOrFail(companyId, employeeId);
    const assignment = await this.employeeDeviceAssignmentRepository.findOne({
      where: { employeeId: employee.id, deviceId },
    });
    if (!assignment) {
      throw new NotFoundException(
        'Employee is not assigned to the target device',
      );
    }

    const payload = {
      UserInfoDelCond: {
        EmployeeNoList: [
          {
            employeeNo: this.resolveDeviceEmployeeNo(employee, assignment),
          },
        ],
      },
    };

    try {
      await this.hikvisionAccessControlService.deleteUserInfo(
        companyId,
        deviceId,
        payload,
      );

      assignment.syncStatus = EmployeeDeviceAssignmentSyncStatusEnum.REMOVED;
      assignment.lastSyncedAt = new Date();
      assignment.metadata = {
        ...(assignment.metadata ?? {}),
        removed_from_device: true,
        removed_at: new Date().toISOString(),
      };
      await this.employeeDeviceAssignmentRepository.save(assignment);

      await this.employeeDeviceRightPlanRepository.delete({
        employeeDeviceAssignmentId: assignment.id,
      });

      await this.credentialRepositoryMarkRemoved(
        companyId,
        employee.id,
        deviceId,
      );

      await this.employeeDeviceAccessAuditLogService.create({
        company_id: companyId,
        employee_id: employee.id,
        employee_no: employee.employee_no,
        employee_name: `${employee.first_name} ${employee.last_name}`.trim(),
        device_id: deviceId,
        action: EmployeeDeviceAccessActionEnum.DELETE_USER,
        status: EmployeeDeviceAccessAuditStatusEnum.SUCCESS,
        request_payload: payload,
        new_values: {
          assignment_sync_status:
            EmployeeDeviceAssignmentSyncStatusEnum.REMOVED,
          credentials_marked: EmployeeAccessCredentialStatusEnum.DELETED,
        },
      });

      return {
        message: 'Employee removed from device',
        employee_id: employeeId,
        device_id: deviceId,
      };
    } catch (error) {
      await this.employeeDeviceAccessAuditLogService.create({
        company_id: companyId,
        employee_id: employee.id,
        employee_no: employee.employee_no,
        employee_name: `${employee.first_name} ${employee.last_name}`.trim(),
        device_id: deviceId,
        action: EmployeeDeviceAccessActionEnum.DELETE_USER,
        status: EmployeeDeviceAccessAuditStatusEnum.FAILED,
        request_payload: payload,
        error_message: (error as Error).message,
      });
      throw error;
    }
  }

  async syncDevice(companyId: number, deviceId: number) {
    const startedAt = new Date();
    const results = {
      doors: await this.syncDeviceDoors(companyId, deviceId),
      week_plans: await this.syncDeviceWeekPlans(companyId, deviceId),
      templates: await this.syncDeviceTemplates(companyId, deviceId),
      users: await this.syncDeviceUsers(companyId, deviceId),
      virtual_groups: await this.generateVirtualGroups(companyId, deviceId),
    };

    await this.hikvisionSyncLogRepository.save(
      this.hikvisionSyncLogRepository.create({
        companyId,
        deviceId,
        syncType: HikvisionSyncLogTypeEnum.FULL,
        direction: HikvisionSyncLogDirectionEnum.PULL,
        status: HikvisionSyncLogStatusEnum.SUCCESS,
        startedAt,
        completedAt: new Date(),
        recordsReceived: 0,
        recordsProcessed: 0,
        recordsCreated: 0,
        recordsUpdated: 0,
        recordsFailed: 0,
        metadata: results as Record<string, unknown>,
      }),
    );

    return {
      message: 'Full device sync workflow completed',
      device_id: deviceId,
      results,
    };
  }

  async syncDeviceDoors(companyId: number, deviceId: number) {
    let synced = 0;
    for (let doorNo = 1; doorNo <= 32; doorNo += 1) {
      const response =
        await this.hikvisionAccessControlService.getDoorConfiguration(
          companyId,
          deviceId,
          doorNo,
        );

      if (!response.ok) {
        continue;
      }

      const parsed = this.toObject(response.parsed);
      const doorParam = this.toObject(parsed.DoorParam ?? parsed);
      const doorName =
        this.toSafeString(
          doorParam.doorName ?? doorParam.name ?? `Door ${doorNo}`,
        ) || `Door ${doorNo}`;

      let door = await this.accessDoorRepository.findOne({
        where: { companyId, deviceId, doorNo },
      });

      if (!door) {
        door = this.accessDoorRepository.create({
          companyId,
          deviceId,
          doorNo,
          doorName,
          source: AccessDoorSourceEnum.DEVICE_SYNC,
          syncStatus: AccessDoorSyncStatusEnum.SYNCED,
        });
      } else {
        door.doorName = doorName;
      }

      door.lastSyncedAt = new Date();
      door.metadata = {
        ...(door.metadata ?? {}),
        hikvision: {
          ...this.toObject((door.metadata ?? {}).hikvision),
          pulled_at: new Date().toISOString(),
          raw: parsed,
        },
      };

      await this.accessDoorRepository.save(door);
      synced += 1;
    }

    return {
      message: 'Door pull completed',
      device_id: deviceId,
      synced,
    };
  }

  async syncDeviceWeekPlans(companyId: number, deviceId: number) {
    const syncedPlanNos: string[] = [];
    for (let planNo = 1; planNo <= 64; planNo += 1) {
      const planNoText = String(planNo);
      const response =
        await this.hikvisionAccessControlService.getUserRightWeekPlanCfg(
          companyId,
          deviceId,
          planNoText,
        );
      if (!response.ok) {
        continue;
      }

      const parsed = this.toObject(response.parsed);
      const cfg = this.toObject(parsed.UserRightWeekPlanCfg ?? parsed);
      const resolvedPlanNo = this.toSafeString(cfg.weekPlanNo ?? planNoText);

      let weekPlan = await this.accessWeekPlanRepository.findOne({
        where: { companyId, deviceId, hikvisionPlanNo: resolvedPlanNo },
      });

      if (!weekPlan) {
        weekPlan = this.accessWeekPlanRepository.create({
          companyId,
          deviceId,
          hikvisionPlanNo: resolvedPlanNo,
          source: AccessWeekPlanSourceEnum.DEVICE_SYNC,
          enable: true,
          isSystemDefault: false,
        });
      }

      weekPlan.lastSyncedAt = new Date();
      weekPlan.metadata = {
        ...(weekPlan.metadata ?? {}),
        hikvision: {
          pulled_at: new Date().toISOString(),
          raw: parsed,
        },
      };

      await this.accessWeekPlanRepository.save(weekPlan);
      syncedPlanNos.push(resolvedPlanNo);
    }

    return {
      message: 'Week plan pull completed',
      device_id: deviceId,
      synced: syncedPlanNos.length,
      plan_nos: syncedPlanNos,
    };
  }

  async syncDeviceTemplates(companyId: number, deviceId: number) {
    const syncedTemplateNos: string[] = [];
    for (let templateNo = 1; templateNo <= 64; templateNo += 1) {
      const templateNoText = String(templateNo);
      const response =
        await this.hikvisionAccessControlService.getUserRightPlanTemplate(
          companyId,
          deviceId,
          templateNoText,
        );
      if (!response.ok) {
        continue;
      }

      const parsed = this.toObject(response.parsed);
      const cfg = this.toObject(parsed.UserRightPlanTemplate ?? parsed);
      const hikvisionTemplateNo = this.toSafeString(
        cfg.planTemplateNo ?? templateNoText,
      );
      const templateName = this.toSafeString(
        cfg.planTemplateName ?? `Template ${hikvisionTemplateNo}`,
      );
      const hikvisionWeekPlanNo = this.toSafeString(cfg.weekPlanNo ?? '1');

      let weekPlan = await this.accessWeekPlanRepository.findOne({
        where: { companyId, deviceId, hikvisionPlanNo: hikvisionWeekPlanNo },
      });
      if (!weekPlan) {
        weekPlan = await this.accessWeekPlanRepository.save(
          this.accessWeekPlanRepository.create({
            companyId,
            deviceId,
            hikvisionPlanNo: hikvisionWeekPlanNo,
            enable: true,
            source: AccessWeekPlanSourceEnum.DEVICE_SYNC,
            isSystemDefault: false,
          }),
        );
      }

      let template = await this.accessScheduleTemplateRepository.findOne({
        where: { companyId, deviceId, hikvisionTemplateNo },
      });
      if (!template) {
        template = this.accessScheduleTemplateRepository.create({
          companyId,
          deviceId,
          hikvisionTemplateNo,
          templateName,
          weekPlanId: weekPlan.id,
          hikvisionWeekPlanNo,
          source: AccessScheduleTemplateSourceEnum.DEVICE_SYNC,
          enable: true,
        });
      }

      template.templateName = templateName;
      template.weekPlanId = weekPlan.id;
      template.hikvisionWeekPlanNo = hikvisionWeekPlanNo;
      template.lastSyncedAt = new Date();
      template.metadata = {
        ...(template.metadata ?? {}),
        hikvision: {
          pulled_at: new Date().toISOString(),
          raw: parsed,
        },
      };

      await this.accessScheduleTemplateRepository.save(template);
      syncedTemplateNos.push(hikvisionTemplateNo);
    }

    return {
      message: 'Template pull completed',
      device_id: deviceId,
      synced: syncedTemplateNos.length,
      template_nos: syncedTemplateNos,
    };
  }

  async syncDeviceUsers(companyId: number, deviceId: number) {
    const searchId = `full-user-sync-${Date.now()}`;
    const users: Array<Record<string, unknown>> = [];
    const seenEmployeeNos = new Set<string>();
    let searchResultPosition = 0;

    for (let page = 0; page < 100; page += 1) {
      const response = await this.hikvisionAccessControlService.searchUserInfo(
        companyId,
        deviceId,
        {
          UserInfoSearchCond: {
            searchID: searchId,
            searchResultPosition,
            maxResults: 100,
          },
        },
      );
      const pageUsers = this.extractUsersFromSearch(response.parsed);
      let added = 0;
      for (const user of pageUsers) {
        const employeeNo = this.toSafeString(user.employeeNo ?? '');
        if (!employeeNo || seenEmployeeNos.has(employeeNo)) {
          continue;
        }
        seenEmployeeNos.add(employeeNo);
        users.push(user);
        added += 1;
      }

      const data = this.toObject(response.parsed);
      const search = this.toObject(
        data.UserInfoSearch ?? data.UserInfoSearchResult ?? data,
      );
      const totalMatches = Number(search.totalMatches ?? users.length);
      const hasMore =
        this.toSafeString(search.responseStatusStrg ?? '').toUpperCase() ===
          'MORE' || users.length < totalMatches;
      if (!pageUsers.length || !added || !hasMore) {
        break;
      }
      searchResultPosition += pageUsers.length;
    }

    let processed = 0;
    for (const user of users) {
      const employeeNo = this.toSafeString(user.employeeNo ?? '');
      if (!employeeNo) {
        continue;
      }
      const org = await this.resolveOrCreateOrganizationFromUser(
        companyId,
        deviceId,
        user,
      );
      let assignment = await this.employeeDeviceAssignmentRepository.findOne({
        where: { companyId, deviceId, employeeNo },
      });
      const identity = await this.employeeDeviceIdentityRepository.findOne({
        where: { companyId, deviceId, employeeNo, isActive: true },
      });
      const mappedEmployeeId =
        assignment?.employeeId ?? identity?.employeeId ?? null;
      const employee = mappedEmployeeId
        ? await this.employeeRepository.findOne({
            where: { id: mappedEmployeeId },
          })
        : null;

      if (!assignment) {
        assignment = this.employeeDeviceAssignmentRepository.create({
          companyId,
          employeeId: employee?.id ?? null,
          employeeNo,
          deviceId,
          organizationId: org?.id ?? null,
          syncStatus: EmployeeDeviceAssignmentSyncStatusEnum.SYNCED,
        });
      }

      assignment.employeeId = employee?.id ?? assignment.employeeId ?? null;
      assignment.employeeName =
        this.toSafeString(user.name ?? user.employeeName ?? '') ||
        assignment.employeeName ||
        null;
      assignment.organizationId = org?.id ?? assignment.organizationId ?? null;
      assignment.hikvisionUserType = this.toSafeString(
        user.userType ?? assignment.hikvisionUserType ?? '',
      );
      assignment.userVerifyMode = this.toSafeString(
        user.userVerifyMode ?? assignment.userVerifyMode ?? '',
      );
      assignment.doorRight = this.toSafeString(
        user.doorRight ?? assignment.doorRight ?? '',
      );
      assignment.lastSyncedAt = new Date();
      assignment.syncStatus = EmployeeDeviceAssignmentSyncStatusEnum.SYNCED;
      assignment.metadata = {
        ...(assignment.metadata ?? {}),
        hikvision_raw_user: user,
      };

      const savedAssignment =
        await this.employeeDeviceAssignmentRepository.save(assignment);
      if (employee?.id) {
        await this.hikvisionHelper.upsertDeviceIdentity(
          companyId,
          employee.id,
          savedAssignment.employeeNo,
          deviceId,
        );
      }
      await this.syncAssignmentRightPlans(
        companyId,
        deviceId,
        savedAssignment,
        user,
      );
      processed += 1;
    }

    return {
      message: 'User pull completed',
      device_id: deviceId,
      processed,
    };
  }

  async generateVirtualGroups(companyId: number, deviceId: number) {
    const rightPlans = await this.employeeDeviceRightPlanRepository.find({
      where: { deviceId },
      relations: ['assignment'],
    });

    const grouped = new Map<string, EmployeeDeviceRightPlan[]>();
    for (const plan of rightPlans) {
      const key = `device:${deviceId}|door:${plan.doorNo}|template:${plan.hikvisionTemplateNo}`;
      if (!grouped.has(key)) {
        grouped.set(key, []);
      }
      grouped.get(key)!.push(plan);
    }

    const results: Array<Record<string, unknown>> = [];
    for (const [key, plans] of grouped.entries()) {
      const sample = plans[0];
      let group = await this.accessGroupRepository.findOne({
        where: { companyId, groupingKey: key },
      });

      if (!group) {
        group = await this.accessGroupRepository.save(
          this.accessGroupRepository.create({
            companyId,
            name: `ALL ACCESS D${sample.doorNo} T${sample.hikvisionTemplateNo}`,
            organizationId: null,
            source: AccessGroupSourceEnum.IVMS_VIRTUAL,
            groupingKey: key,
            isVirtual: true,
            isActive: true,
            status: AccessGroupStatusEnum.ACTIVE,
          }),
        );
      }

      const groupId = group.id;

      const existingGroupDevice =
        await this.accessGroupDeviceRepository.findOne({
          where: { accessGroupId: group.id, deviceId },
        });
      if (!existingGroupDevice) {
        await this.accessGroupDeviceRepository.manager.transaction(
          async (manager) => {
            const links = manager.getRepository(AccessGroupDevice);
            await links.save(
              links.create({
                accessGroupId: groupId,
                deviceId,
                metadata: null,
              }),
            );
            await recordImportedGroupChange(
              manager,
              companyId,
              groupId,
              deviceId,
            );
          },
        );
      }

      for (const plan of plans) {
        const assignment = plan.assignment;
        if (!assignment) {
          continue;
        }

        await this.upsertOrganizationEmployeeMembership(assignment);

        const door = await this.accessDoorRepository.findOne({
          where: { companyId, deviceId, doorNo: plan.doorNo },
        });
        const template = await this.accessScheduleTemplateRepository.findOne({
          where: {
            companyId,
            deviceId,
            hikvisionTemplateNo: plan.hikvisionTemplateNo,
          },
        });

        if (door && template) {
          const existingDoor = await this.accessGroupDoorRepository.findOne({
            where: {
              accessGroupId: group.id,
              deviceId,
              doorNo: plan.doorNo,
              hikvisionTemplateNo: plan.hikvisionTemplateNo,
            },
          });

          if (!existingDoor) {
            await this.accessGroupDoorRepository.manager.transaction(
              async (manager) => {
                const doors = manager.getRepository(AccessGroupDoor);
                await doors.save(
                  doors.create({
                    accessGroupId: groupId,
                    deviceId,
                    doorId: door.id,
                    doorNo: plan.doorNo,
                    scheduleTemplateId: template.id,
                    hikvisionTemplateNo: plan.hikvisionTemplateNo,
                  }),
                );
                await recordImportedGroupChange(
                  manager,
                  companyId,
                  groupId,
                  deviceId,
                );
              },
            );
          }
        }

        const existingEmployee =
          await this.accessGroupEmployeeRepository.findOne({
            where: {
              accessGroupId: group.id,
              employeeNo: assignment.employeeNo,
            },
          });

        if (!existingEmployee) {
          await this.accessGroupEmployeeRepository.save(
            this.accessGroupEmployeeRepository.create({
              accessGroupId: group.id,
              employeeId: assignment.employeeId,
              employeeNo: assignment.employeeNo,
              employeeName: assignment.employeeNo,
              organizationId: assignment.organizationId,
              source: AccessGroupEmployeeSourceEnum.DEVICE_SYNC,
              assignedAt: new Date(),
            }),
          );
        } else {
          let shouldSave = false;
          if (existingEmployee.organizationId !== assignment.organizationId) {
            existingEmployee.organizationId = assignment.organizationId;
            shouldSave = true;
          }
          if (!existingEmployee.employeeId && assignment.employeeId) {
            existingEmployee.employeeId = assignment.employeeId;
            shouldSave = true;
          }
          if (shouldSave) {
            await this.accessGroupEmployeeRepository.save(existingEmployee);
          }
        }
      }

      results.push({
        grouping_key: key,
        members: plans.length,
      });
    }

    return {
      message: 'Virtual access groups generated',
      device_id: deviceId,
      groups: results,
    };
  }

  private async upsertOrganizationEmployeeMembership(
    assignment: EmployeeDeviceAssignment,
  ): Promise<void> {
    if (!assignment.employeeId || !assignment.organizationId) {
      return;
    }

    const employee = await this.employeeRepository.findOne({
      where: { id: assignment.employeeId },
      select: ['id', 'employee_no', 'first_name', 'middle_name', 'last_name'],
    });
    if (!employee) {
      return;
    }

    const employeeName = [
      employee.first_name,
      employee.middle_name,
      employee.last_name,
    ]
      .filter((value) => value?.trim())
      .join(' ')
      .trim();
    const existingMembership =
      await this.accessOrganizationEmployeeRepository.findOne({
        where: { employeeId: employee.id },
      });

    if (!existingMembership) {
      await this.accessOrganizationEmployeeRepository.save(
        this.accessOrganizationEmployeeRepository.create({
          organizationId: assignment.organizationId,
          employeeId: employee.id,
          employeeNo: employee.employee_no,
          employeeName: employeeName || null,
          metadata: {
            source: 'DEVICE_SYNC',
            device_id: assignment.deviceId,
          },
        }),
      );
      return;
    }

    let shouldSave = false;
    if (existingMembership.organizationId !== assignment.organizationId) {
      existingMembership.organizationId = assignment.organizationId;
      shouldSave = true;
    }
    if (existingMembership.employeeNo !== employee.employee_no) {
      existingMembership.employeeNo = employee.employee_no;
      shouldSave = true;
    }
    if ((existingMembership.employeeName ?? null) !== (employeeName || null)) {
      existingMembership.employeeName = employeeName || null;
      shouldSave = true;
    }

    const currentMetadata = existingMembership.metadata ?? {};
    if (
      currentMetadata.source !== 'DEVICE_SYNC' ||
      currentMetadata.device_id !== assignment.deviceId
    ) {
      existingMembership.metadata = {
        ...currentMetadata,
        source: 'DEVICE_SYNC',
        device_id: assignment.deviceId,
      };
      shouldSave = true;
    }

    if (shouldSave) {
      await this.accessOrganizationEmployeeRepository.save(existingMembership);
    }
  }

  private async syncEmployeeToDevice(params: {
    companyId: number;
    group: AccessGroup;
    scheduleTemplate: AccessScheduleTemplate;
    weekPlan: AccessWeekPlan | null;
    weekPlanSegments: AccessWeekPlanSegment[];
    employee: Employee;
    credentials: EmployeeAccessCredential[];
    deviceId: number;
    doors: AccessDoor[];
    assignment: EmployeeDeviceAssignment | null;
  }): Promise<Record<string, unknown>> {
    const {
      companyId,
      group,
      scheduleTemplate,
      weekPlan,
      employee,
      credentials,
      deviceId,
      doors,
      assignment,
    } = params;
    const employeeNo = this.resolveDeviceEmployeeNo(employee, assignment);

    try {
      const doorNos = doors.map((door) => door.doorNo).sort((a, b) => a - b);
      const doorRight = doorNos.join(',');
      const rightPlan = doorNos.map((doorNo) => ({
        doorNo,
        planTemplateNo: scheduleTemplate.hikvisionTemplateNo,
      }));

      const userName = `${employee.first_name} ${employee.last_name}`.trim();
      const credentialBundle = this.buildCredentialBundle(
        credentials,
        deviceId,
      );
      const userVerifyMode = await this.resolveSupportedUserVerifyModeForDevice(
        companyId,
        deviceId,
        credentialBundle.explicitUserVerifyMode,
        this.buildUserVerifyModeCandidates(
          Boolean(credentialBundle.password),
          credentialBundle.hasFingerprint,
          Boolean(credentialBundle.cardNo),
        ),
        'access-control sync',
      );

      const userInfoPayload = {
        UserInfo: {
          employeeNo,
          name: userName,
          userType: 'normal',
          ...(credentialBundle.password
            ? { password: credentialBundle.password }
            : {}),
          userVerifyMode,
          Valid: {
            enable: assignment?.validEnabled ?? true,
            beginTime: this.formatHikvisionDateTime(
              assignment?.validBeginTime ?? this.startOfToday(),
            ),
            endTime: this.formatHikvisionDateTime(
              assignment?.validEndTime ??
                this.endOfDate(this.addYears(new Date(), 10)),
            ),
            timeType: 'local',
          },
          doorRight,
          RightPlan: rightPlan,
        },
      };

      const setupResponse =
        await this.hikvisionAccessControlService.setupUserInfo(
          companyId,
          deviceId,
          userInfoPayload,
        );
      this.ensureHikvisionSuccess('SetUpUserInfo', setupResponse);

      await this.saveEmployeeDeviceSyncStatus(
        companyId,
        employee.id,
        employeeNo,
        deviceId,
        {
          syncStatus: EmployeeDeviceAssignmentSyncStatusEnum.SYNCED,
          metadata: {
            last_group_id: group.id,
            last_synced_at: new Date().toISOString(),
            door_right: doorRight,
          },
        },
      );

      await this.employeeDeviceAccessAuditLogService.create({
        company_id: companyId,
        branch_id: group.branchId,
        employee_id: employee.id,
        employee_no: employee.employee_no,
        employee_name: `${employee.first_name} ${employee.last_name}`.trim(),
        device_id: deviceId,
        action: EmployeeDeviceAccessActionEnum.SYNC_ACCESS_GROUP,
        status: EmployeeDeviceAccessAuditStatusEnum.SUCCESS,
        request_payload: {
          group_id: group.id,
          schedule_template_id: scheduleTemplate.id,
          week_plan_id: weekPlan?.id ?? null,
          door_nos: doorNos,
          user_info: userInfoPayload,
        },
        response_payload: {
          user_sync: 'OK',
          password_sync: credentialBundle.password ? 'OK' : 'SKIPPED',
          fingerprint_mode: credentialBundle.hasFingerprint
            ? 'ENABLED'
            : 'SKIPPED',
          user_verify_mode: userVerifyMode,
        },
        old_values: null,
        new_values: {
          sync_status: EmployeeDeviceAssignmentSyncStatusEnum.SYNCED,
          door_right: doorRight,
        },
      });

      return {
        employee_id: employee.id,
        device_id: deviceId,
        status: 'SYNCED',
      };
    } catch (error) {
      await this.saveEmployeeDeviceSyncStatus(
        companyId,
        employee.id,
        employeeNo,
        deviceId,
        {
          syncStatus: EmployeeDeviceAssignmentSyncStatusEnum.FAILED,
          metadata: {
            last_group_id: group.id,
            last_error: (error as Error).message,
            failed_at: new Date().toISOString(),
          },
        },
      );

      this.logger.warn(
        `Failed syncing employee ${employee.id} to device ${deviceId}: ${(error as Error).message}`,
      );

      await this.employeeDeviceAccessAuditLogService.create({
        company_id: companyId,
        branch_id: group.branchId,
        employee_id: employee.id,
        employee_no: employee.employee_no,
        employee_name: `${employee.first_name} ${employee.last_name}`.trim(),
        device_id: deviceId,
        action: EmployeeDeviceAccessActionEnum.SYNC_ACCESS_GROUP,
        status: EmployeeDeviceAccessAuditStatusEnum.FAILED,
        request_payload: {
          group_id: group.id,
          schedule_template_id: scheduleTemplate.id,
          week_plan_id: weekPlan?.id ?? null,
        },
        error_message: (error as Error).message,
        new_values: {
          sync_status: EmployeeDeviceAssignmentSyncStatusEnum.FAILED,
        },
      });

      return {
        employee_id: employee.id,
        device_id: deviceId,
        status: 'FAILED',
        reason: (error as Error).message,
      };
    }
  }

  private searchResultContainsEmployeeNo(
    payload: unknown,
    employeeNo: string,
  ): boolean {
    const text = JSON.stringify(payload || {});
    return (
      text.includes(`"employeeNo":"${employeeNo}"`) || text.includes(employeeNo)
    );
  }

  private searchResultContainsCardNo(
    payload: unknown,
    cardNo: string,
  ): boolean {
    const text = JSON.stringify(payload || {});
    return text.includes(`"cardNo":"${cardNo}"`) || text.includes(cardNo);
  }

  private async saveEmployeeDeviceSyncStatus(
    companyId: number,
    employeeId: number,
    employeeNo: string,
    deviceId: number,
    input: {
      syncStatus: EmployeeDeviceAssignmentSyncStatusEnum;
      metadata: Record<string, unknown>;
    },
  ) {
    let item = await this.employeeDeviceAssignmentRepository.findOne({
      where: { employeeId, deviceId },
    });

    if (!item) {
      item = this.employeeDeviceAssignmentRepository.create({
        companyId,
        employeeId,
        employeeNo,
        deviceId,
      });
    }

    item.companyId = companyId;
    item.employeeId = employeeId;
    item.employeeNo = employeeNo;
    item.syncStatus = input.syncStatus;
    item.lastSyncedAt = new Date();
    item.metadata = {
      ...(item.metadata ?? {}),
      ...input.metadata,
    };

    await this.employeeDeviceAssignmentRepository.save(item);
  }

  private resolveDeviceEmployeeNo(
    employee: Employee,
    assignment: EmployeeDeviceAssignment | null,
  ): string {
    const fromAssignment = assignment?.employeeNo?.trim();
    if (fromAssignment) {
      return fromAssignment;
    }

    throw new BadRequestException(
      `Employee ${employee.id} is missing a device-specific Hikvision employee number for this assignment`,
    );
  }

  private async credentialRepositoryMarkRemoved(
    companyId: number,
    employeeId: number,
    deviceId: number,
  ) {
    const rows = await this.employeeAccessCredentialRepository.find({
      where: { companyId, employeeId, deviceId },
    });

    for (const row of rows) {
      row.credentialStatus = EmployeeAccessCredentialStatusEnum.DELETED;
      row.lastSyncedAt = new Date();
      row.metadata = {
        ...(row.metadata ?? {}),
        removed_from_device: true,
        removed_at: new Date().toISOString(),
      };
      await this.employeeAccessCredentialRepository.save(row);
    }
  }

  private extractUsersFromSearch(
    payload: unknown,
  ): Array<Record<string, unknown>> {
    const data = this.toObject(payload);
    const search = this.toObject(
      data.UserInfoSearch ?? data.UserInfoSearchResult ?? data,
    );
    const list =
      search.UserInfo ?? search.UserInfoList ?? search.userInfoList ?? [];
    if (Array.isArray(list)) {
      return list.map((item) => this.toObject(item));
    }

    if (list && typeof list === 'object') {
      return [this.toObject(list)];
    }

    return [];
  }

  private async resolveOrCreateOrganizationFromUser(
    companyId: number,
    deviceId: number,
    user: Record<string, unknown>,
  ): Promise<AccessOrganization | null> {
    const orgIndex =
      this.toSafeString(user.orgIndex ?? user.groupNo ?? '') || null;
    const orgName = this.toSafeString(user.orgName ?? '') || null;

    if (!orgIndex && !orgName) {
      return null;
    }

    const fallbackName = orgName ?? 'Default Organization';
    let organization = await this.accessOrganizationRepository.findOne({
      where: orgIndex
        ? { companyId, hikvisionOrgIndex: orgIndex }
        : { companyId, orgName: fallbackName },
    });

    if (!organization) {
      organization = this.accessOrganizationRepository.create({
        companyId,
        orgName: fallbackName,
        hikvisionOrgIndex: orgIndex,
        hikvisionGroupNo: orgIndex,
        source: AccessOrganizationSourceEnum.DEVICE_SYNC,
      });
    } else {
      organization.orgName = organization.orgName || fallbackName;
      organization.hikvisionOrgIndex =
        organization.hikvisionOrgIndex ?? orgIndex;
      organization.hikvisionGroupNo = organization.hikvisionGroupNo ?? orgIndex;
    }

    return this.accessOrganizationRepository.save(organization);
  }

  private async syncAssignmentRightPlans(
    companyId: number,
    deviceId: number,
    assignment: EmployeeDeviceAssignment,
    user: Record<string, unknown>,
  ) {
    const rawRightPlan = user.RightPlan ?? user.rightPlan ?? [];
    const rightPlans = Array.isArray(rawRightPlan)
      ? rawRightPlan
      : [rawRightPlan];

    await this.employeeDeviceRightPlanRepository.delete({
      employeeDeviceAssignmentId: assignment.id,
    });

    for (const entry of rightPlans) {
      const row = this.toObject(entry);
      const doorNo = Number(row.doorNo ?? row.doorID ?? 0);
      const hikvisionTemplateNo = this.toSafeString(
        row.planTemplateNo ?? row.templateNo ?? '',
      );
      if (!doorNo || !hikvisionTemplateNo) {
        continue;
      }

      const door = await this.accessDoorRepository.findOne({
        where: { companyId, deviceId, doorNo },
      });
      const template = await this.accessScheduleTemplateRepository.findOne({
        where: { companyId, deviceId, hikvisionTemplateNo },
      });

      await this.employeeDeviceRightPlanRepository.save(
        this.employeeDeviceRightPlanRepository.create({
          employeeDeviceAssignmentId: assignment.id,
          employeeNo: assignment.employeeNo,
          deviceId,
          doorId: door?.id ?? null,
          doorNo,
          scheduleTemplateId: template?.id ?? null,
          hikvisionTemplateNo,
          metadata: row,
        }),
      );
    }
  }

  private async findEmployeeOrFail(
    companyId: number,
    employeeId: number,
  ): Promise<Employee> {
    const employee = await this.employeeRepository
      .createQueryBuilder('employee')
      .innerJoinAndSelect(
        CompanyUser,
        'companyUser',
        'companyUser.id = employee.company_user_id',
      )
      .where('employee.id = :employeeId', { employeeId })
      .andWhere('companyUser.company_id = :companyId', { companyId })
      .getOne();

    if (!employee) {
      throw new NotFoundException('Employee not found for active company');
    }

    return employee;
  }

  private toObject(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return {};
    }

    return value as Record<string, unknown>;
  }

  private toSafeString(value: unknown): string {
    if (value === null || value === undefined) {
      return '';
    }
    if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      typeof value === 'bigint'
    ) {
      return String(value).trim();
    }
    return JSON.stringify(value).trim();
  }

  private toNullableString(value: unknown): string | null {
    if (value === null || value === undefined) {
      return null;
    }

    const normalized = this.toSafeString(value);
    return normalized ? normalized : null;
  }

  private formatWeekDay(value: string): string {
    const normalized = String(value ?? '')
      .trim()
      .toLowerCase();
    return normalized
      ? `${normalized.charAt(0).toUpperCase()}${normalized.slice(1)}`
      : 'Monday';
  }

  private buildCredentialBundle(
    credentials: EmployeeAccessCredential[],
    deviceId: number,
  ) {
    const relevantCredentials = credentials.filter(
      (credential) =>
        credential.deviceId === null || credential.deviceId === deviceId,
    );

    const passwordCredential = relevantCredentials.find(
      (credential) =>
        credential.credentialStatus ===
          EmployeeAccessCredentialStatusEnum.ACTIVE &&
        (credential.credentialType ===
          EmployeeAccessCredentialTypeEnum.PASSWORD ||
          credential.credentialType === EmployeeAccessCredentialTypeEnum.PIN) &&
        Boolean(credential.pinPassword),
    );

    const cardCredential = relevantCredentials.find(
      (credential) =>
        credential.credentialStatus ===
          EmployeeAccessCredentialStatusEnum.ACTIVE &&
        credential.credentialType === EmployeeAccessCredentialTypeEnum.CARD &&
        Boolean(credential.cardNo),
    );

    const fingerprintCredential = relevantCredentials.find(
      (credential) =>
        credential.credentialStatus ===
          EmployeeAccessCredentialStatusEnum.ACTIVE &&
        (credential.credentialType ===
          EmployeeAccessCredentialTypeEnum.FINGERPRINT ||
          credential.hasFingerprint),
    );

    const password = passwordCredential?.pinPassword?.trim() || null;
    const cardNo = cardCredential?.cardNo?.trim() || null;
    const hasFingerprint = Boolean(
      fingerprintCredential?.hasFingerprint || fingerprintCredential,
    );
    const explicitUserVerifyMode =
      this.extractCredentialUserVerifyMode(passwordCredential) ??
      this.extractCredentialUserVerifyMode(cardCredential) ??
      this.extractCredentialUserVerifyMode(fingerprintCredential);

    return {
      password,
      cardNo,
      hasFingerprint,
      fingerprintCredential: fingerprintCredential ?? null,
      explicitUserVerifyMode,
      userVerifyMode: this.resolveUserVerifyMode(
        Boolean(password),
        hasFingerprint,
        Boolean(cardNo),
      ),
    };
  }

  private resolveUserVerifyMode(
    hasPassword: boolean,
    hasFingerprint: boolean,
    hasCard: boolean,
  ): string {
    return (
      this.buildUserVerifyModeCandidates(
        hasPassword,
        hasFingerprint,
        hasCard,
      )[0] ?? 'cardOrFpOrPw'
    );
  }

  private buildUserVerifyModeCandidates(
    hasPassword: boolean,
    hasFingerprint: boolean,
    hasCard: boolean,
  ): string[] {
    if (hasFingerprint && hasCard && hasPassword) {
      return ['fpAndCardAndPw', 'cardOrFpOrPw'];
    }
    if (hasFingerprint && hasPassword) {
      return ['fpAndPw', 'cardOrFpOrPw', 'fpAndCardAndPw'];
    }
    if (hasCard && hasPassword) {
      return ['cardAndPw', 'cardOrFpOrPw', 'fpAndCardAndPw'];
    }
    if (hasFingerprint && hasCard) {
      return ['fpAndCard', 'fpOrCard', 'cardOrFpOrPw'];
    }
    if (hasFingerprint) {
      return ['fp', 'fpOrCard', 'cardOrFpOrPw'];
    }
    if (hasCard) {
      return ['card', 'fpOrCard', 'cardOrFpOrPw'];
    }
    if (hasPassword) {
      return ['cardOrFpOrPw', 'cardAndPw', 'fpAndPw', 'fpAndCardAndPw'];
    }
    return ['cardOrFpOrPw'];
  }

  private async resolveSupportedUserVerifyModeForDevice(
    companyId: number,
    deviceId: number,
    explicitUserVerifyMode: string | null,
    candidateModes: string[],
    context: string,
  ): Promise<string> {
    const device = await this.attendanceDeviceRepository.findOne({
      where: { id: deviceId, companyId },
      select: ['id', 'companyId', 'metadata'],
    });
    if (!device) {
      throw new NotFoundException(
        'Device not found for verification-mode validation',
      );
    }

    const supportedModes =
      this.extractSupportedUserVerifyModesFromDeviceMetadata(device.metadata);
    const normalizedExplicit = this.toNullableString(explicitUserVerifyMode);
    if (normalizedExplicit) {
      if (
        supportedModes.length > 0 &&
        !supportedModes.includes(normalizedExplicit)
      ) {
        throw new BadRequestException(
          `Selected user_verify_mode "${normalizedExplicit}" is not supported by device ${deviceId} for ${context}. Supported modes: ${supportedModes.join(', ')}`,
        );
      }
      return normalizedExplicit;
    }

    const normalizedCandidates = [
      ...new Set(
        candidateModes.map((item) => String(item).trim()).filter(Boolean),
      ),
    ];
    if (supportedModes.length === 0) {
      return normalizedCandidates[0] ?? 'cardOrFpOrPw';
    }

    const matched = normalizedCandidates.find((item) =>
      supportedModes.includes(item),
    );
    if (matched) {
      return matched;
    }

    throw new BadRequestException(
      `Device ${deviceId} does not support any valid user_verify_mode for ${context}. Supported modes: ${supportedModes.join(', ')}`,
    );
  }

  private extractSupportedUserVerifyModesFromDeviceMetadata(
    metadata: Record<string, unknown> | null,
  ): string[] {
    const hikvisionMetadata = this.toObject(this.toObject(metadata).hikvision);
    const rawModes = hikvisionMetadata.supported_user_verify_modes;
    if (!Array.isArray(rawModes)) {
      return [];
    }

    return [
      ...new Set(
        rawModes.map((item) => String(item ?? '').trim()).filter(Boolean),
      ),
    ];
  }

  private extractCredentialUserVerifyMode(
    credential: EmployeeAccessCredential | null | undefined,
  ): string | null {
    if (!credential) {
      return null;
    }

    return this.toNullableString(
      this.toObject(this.toObject(credential.metadata).hikvision)
        .user_verify_mode,
    );
  }

  private startOfToday(): Date {
    const date = new Date();
    date.setHours(0, 0, 0, 0);
    return date;
  }

  private endOfDate(date: Date): Date {
    const value = new Date(date);
    value.setHours(23, 59, 59, 0);
    return value;
  }

  private addYears(date: Date, years: number): Date {
    const value = new Date(date);
    value.setFullYear(value.getFullYear() + years);
    return value;
  }

  private formatHikvisionDateTime(date: Date): string {
    const pad = (value: number) => String(value).padStart(2, '0');
    return (
      [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join(
        '-',
      ) +
      `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    );
  }

  private ensureHikvisionSuccess(
    operation: string,
    response: {
      ok: boolean;
      status: number;
      parsed: Record<string, unknown> | string;
      raw: string;
    },
  ) {
    if (!response.ok) {
      const detail =
        this.extractHikvisionFailureReason(response.parsed) ??
        this.formatHikvisionErrorDetail(response.parsed || response.raw);
      throw new BadRequestException(
        `${operation} failed with HTTP ${response.status}${detail ? `: ${detail}` : ''}`,
      );
    }

    const failureReason = this.extractHikvisionFailureReason(response.parsed);
    if (failureReason) {
      throw new BadRequestException(`${operation} failed: ${failureReason}`);
    }
  }

  private formatHikvisionErrorDetail(payload: unknown): string | null {
    if (!payload) {
      return null;
    }

    const text =
      typeof payload === 'string' ? payload : JSON.stringify(payload);
    const normalized = text.replace(/\s+/g, ' ').trim();
    if (!normalized) {
      return null;
    }

    return normalized.length > 500
      ? `${normalized.slice(0, 500)}...`
      : normalized;
  }

  private extractHikvisionFailureReason(payload: unknown): string | null {
    if (!payload || typeof payload !== 'object') {
      return null;
    }

    const root = payload as Record<string, unknown>;
    const statusString = this.findFirstStringDeep(root, [
      'statusString',
      'statusStrg',
      'status',
    ]);
    const statusCode = this.findFirstStringDeep(root, ['statusCode']);
    const subStatusCode = this.findFirstStringDeep(root, ['subStatusCode']);
    const errorCode = this.findFirstStringDeep(root, ['errorCode']);
    const errorMessage = this.findFirstStringDeep(root, [
      'errorMsg',
      'errorMessage',
      'message',
    ]);

    const hasStatusEnvelope =
      Boolean(statusString) ||
      Boolean(statusCode) ||
      Boolean(subStatusCode) ||
      Boolean(errorCode);
    if (!hasStatusEnvelope) {
      return null;
    }

    const normalizedStatusString = statusString.toLowerCase();
    const normalizedSubStatus = subStatusCode.toLowerCase();
    const normalizedErrorCode = errorCode.toLowerCase();
    const normalizedStatusCode = statusCode.toLowerCase();

    const successSubStatus = new Set(['ok', 'success', 'none']);
    const successStatusString = new Set([
      'ok',
      'success',
      'successful',
      'enabled',
      'completed',
    ]);
    const successStatusCode = new Set(['1', '200']);

    if (normalizedSubStatus && !successSubStatus.has(normalizedSubStatus)) {
      return `${subStatusCode}${errorMessage ? ` (${errorMessage})` : ''}`;
    }

    if (
      normalizedStatusString &&
      !successStatusString.has(normalizedStatusString)
    ) {
      return `${statusString}${errorMessage ? ` (${errorMessage})` : ''}`;
    }

    if (
      normalizedErrorCode &&
      normalizedErrorCode !== '0' &&
      normalizedErrorCode !== '1'
    ) {
      return `${errorCode}${errorMessage ? ` (${errorMessage})` : ''}`;
    }

    if (normalizedStatusCode && !successStatusCode.has(normalizedStatusCode)) {
      return `${statusCode}${errorMessage ? ` (${errorMessage})` : ''}`;
    }

    return null;
  }

  private findFirstStringDeep(
    source: Record<string, unknown>,
    candidateKeys: string[],
  ): string {
    const keySet = new Set(candidateKeys.map((key) => key.toLowerCase()));
    const stack: unknown[] = [source];
    let depth = 0;

    while (stack.length && depth < 8) {
      const node = stack.shift();
      if (Array.isArray(node)) {
        stack.push(...(node as unknown[]));
        depth += 1;
        continue;
      }

      if (!node || typeof node !== 'object') {
        depth += 1;
        continue;
      }

      const record = node as Record<string, unknown>;
      for (const [key, value] of Object.entries(record)) {
        if (keySet.has(key.toLowerCase())) {
          const normalized = this.toSafeString(value ?? '');
          if (normalized) {
            return normalized;
          }
        }
      }

      stack.push(...Object.values(record));
      depth += 1;
    }

    return '';
  }
}
