import { EntityManager } from 'typeorm';
import { AccessGroupDevice } from '../../../../modules/access-control/access-group-devices/entity/access-group-device.entity';
import { AccessGroup } from '../../../../modules/access-control/access-groups/entity/access-group.entity';
import { AccessGroupSourceEnum } from '../../../../modules/access-control/access-groups/enum/access-group-source.enum';
import { AccessGroupStatusEnum } from '../../../../modules/access-control/access-groups/enum/access-group-status.enum';
import { AccessOrganization } from '../../../../modules/access-control/access-organizations/entity/access-organization.entity';
import { AccessOrganizationSourceEnum } from '../../../../modules/access-control/access-organizations/enum/access-organization-source.enum';
import { AccessOrganizationSyncStatusEnum } from '../../../../modules/access-control/access-organizations/enum/access-organization-sync-status.enum';
import { AttendanceDevice } from '../../../../modules/access-control/attendance-devices/entities/attendance-device.entity';
import { AttendanceDeviceStatusEnum } from '../../../../modules/access-control/attendance-devices/enums/attendance-device-status.enum';
import { AttendanceDeviceSyncModeEnum } from '../../../../modules/access-control/attendance-devices/enums/attendance-device-sync-mode.enum';
import { TemplateCompany } from '../../../../modules/companies/templates/template-types';
import { Branch } from '../../../../modules/hr/branches/entities/branch.entity';
import { SeedContext } from '../../seed-context';

/** Earlier code for the HQ controller; an existing device under it is reused. */
const LEGACY_DEVICE_CODES = ['ALLIANCE-HQ-MAIN'];

/**
 * HQ access controller. The API login is fixed here by decision of the
 * Alliance team (stored encrypted in the database). If the password is
 * changed on the device, update it here and in the application.
 */
const HQ_DEVICE = {
  deviceCode: '255',
  deviceName: 'T&A Access Controller',
  deviceModel: 'DS-K1T201AMF',
  deviceSerialNumber: 'AA4693697',
  ipAddress: '192.168.1.216',
  port: 80,
  branchCode: 'HQ',
  vendorName: 'Hikvision',
  integrationType: 'hikvision',
  apiUsername: 'admin',
  apiPassword: 'Hikvision12',
  locationDescription: 'HQ 8th Floor Main Entrance',
};

const ROOT_ORG_NAME = 'Alliance staff';
const ACCESS_GROUP_NAME = 'ALL ACCESS';

/**
 * Creates the HQ device if no device with its code, legacy code or serial
 * number exists, and returns the device id.
 */
export async function seedHqDevice(
  manager: EntityManager,
  company: TemplateCompany,
  context: SeedContext,
): Promise<number> {
  const deviceRepo = manager.getRepository(AttendanceDevice);
  const existing =
    (await deviceRepo.findOne({
      select: { id: true },
      where: { deviceCode: HQ_DEVICE.deviceCode },
    })) ??
    (await deviceRepo.findOne({
      select: { id: true },
      where: LEGACY_DEVICE_CODES.map((deviceCode) => ({ deviceCode })),
    })) ??
    (await deviceRepo.findOne({
      select: { id: true },
      where: { deviceSerialNumber: HQ_DEVICE.deviceSerialNumber },
    }));
  if (existing) {
    context.log(
      'AttendanceDevices',
      `Created 0 new device(s) (1 already existed, left unchanged) for company "${company.name}"`,
    );
    return existing.id;
  }

  const branch = await manager.getRepository(Branch).findOne({
    where: { company_id: company.id, code: HQ_DEVICE.branchCode },
  });
  const device = await deviceRepo.save(
    deviceRepo.create({
      deviceCode: HQ_DEVICE.deviceCode,
      companyId: company.id,
      branchId: branch?.id ?? null,
      deviceName: HQ_DEVICE.deviceName,
      deviceModel: HQ_DEVICE.deviceModel,
      deviceSerialNumber: HQ_DEVICE.deviceSerialNumber,
      ipAddress: HQ_DEVICE.ipAddress,
      port: HQ_DEVICE.port,
      protocol: 'http',
      vendorName: HQ_DEVICE.vendorName,
      integrationType: HQ_DEVICE.integrationType,
      authType: 'basic',
      apiUsername: HQ_DEVICE.apiUsername,
      apiPassword: HQ_DEVICE.apiPassword,
      syncMode: AttendanceDeviceSyncModeEnum.PULL,
      status: AttendanceDeviceStatusEnum.ACTIVE,
      timezone: 'Africa/Dar_es_Salaam',
      locationDescription: HQ_DEVICE.locationDescription,
      metadata: { seeded: true, source: '021-attendance-devices' },
    }),
  );
  context.log(
    'AttendanceDevices',
    `Created 1 new device(s) (0 already existed, left unchanged) for company "${company.name}"`,
  );
  return device.id;
}

export async function seedAccessOrganization(
  manager: EntityManager,
  company: TemplateCompany,
  context: SeedContext,
): Promise<AccessOrganization> {
  const orgRepo = manager.getRepository(AccessOrganization);
  const existing = await orgRepo.findOne({
    where: { companyId: company.id, orgName: ROOT_ORG_NAME },
  });
  if (existing) {
    context.log(
      'AccessOrganizations',
      `Root org "${ROOT_ORG_NAME}" already existed for company "${company.name}"; left unchanged`,
    );
    return existing;
  }
  const org = await orgRepo.save(
    orgRepo.create({
      companyId: company.id,
      orgName: ROOT_ORG_NAME,
      orgCode: 'ROOT',
      description: 'Root access organization for all company staff',
      source: AccessOrganizationSourceEnum.MANUAL,
      syncStatus: AccessOrganizationSyncStatusEnum.PENDING,
      isActive: true,
      branchId: null,
      departmentId: null,
      parentId: null,
      metadata: { seeded: true, source: '022-access-organizations' },
    }),
  );
  context.log(
    'AccessOrganizations',
    `Created root org "${ROOT_ORG_NAME}" for company "${company.name}"`,
  );
  return org;
}

/** Virtual all-access group on the HQ device. */
export async function seedAllAccessGroup(
  manager: EntityManager,
  company: TemplateCompany,
  context: SeedContext,
  deviceId: number,
  org: AccessOrganization,
): Promise<void> {
  const groupRepo = manager.getRepository(AccessGroup);
  const groupDeviceRepo = manager.getRepository(AccessGroupDevice);
  const groupingKey = `device:${deviceId}|all-access`;
  let group = await groupRepo.findOne({
    where: { companyId: company.id, groupingKey },
  });
  const groupAlreadyExisted = !!group;
  if (!group) {
    group = await groupRepo.save(
      groupRepo.create({
        companyId: company.id,
        groupingKey,
        name: ACCESS_GROUP_NAME,
        groupCode: 'ALL-ACCESS',
        description:
          'Virtual group granting all-access to all enrolled employees',
        organizationId: org.id,
        source: AccessGroupSourceEnum.BACKEND,
        status: AccessGroupStatusEnum.ACTIVE,
        isVirtual: true,
        isActive: true,
        metadata: { seeded: true, source: '023-access-groups' },
      }),
    );
  }
  const existingGroupDevice = await groupDeviceRepo.findOne({
    where: { accessGroupId: group.id, deviceId },
  });
  if (!existingGroupDevice) {
    await groupDeviceRepo.save(
      groupDeviceRepo.create({
        accessGroupId: group.id,
        deviceId,
        metadata: { seeded: true, source: '023-access-groups' },
      }),
    );
  }
  context.log(
    'AccessGroups',
    groupAlreadyExisted
      ? `Group "${ACCESS_GROUP_NAME}" already existed; left unchanged`
      : `Created group "${ACCESS_GROUP_NAME}" linked to device "${HQ_DEVICE.deviceCode}"`,
  );
}
