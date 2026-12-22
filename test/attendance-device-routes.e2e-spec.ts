process.env.DB_NAME = process.env.DB_NAME ?? 'hrms_test_db';

let permissions: string[] = [];
jest.mock('@nestjs/passport', () => ({
  AuthGuard: () =>
    class {
      canActivate(context: {
        switchToHttp: () => { getRequest: () => Record<string, unknown> };
      }) {
        context.switchToHttp().getRequest().user = {
          id: 1,
          scope: 'company',
          userType: 'COMPANY_USER',
          companyId: 10,
          companyMembershipId: 33,
          roles: [],
          permissions,
        };
        return true;
      }
    },
}));

import 'reflect-metadata';
import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { PermissionsGuard } from '../src/common/guards/permissions.guard';
import { TenantGuard } from '../src/common/guards/tenant.guard';
import { SecurityEventsService } from '../src/modules/security/security-events.service';
import { AttendanceDevicesController } from '../src/modules/access-control/attendance-devices/controller/attendance-devices.controller';
import { AccessControlAttendanceDevicesService } from '../src/modules/access-control/attendance-devices/service/attendance-devices.service';
import { DeviceUserFingerprintsService } from '../src/modules/access-control/attendance-devices/service/device-user-fingerprints.service';
import { HikvisionPeopleCredentialSyncController } from '../src/modules/hikvision/hikvision-people-credential-sync.controller';
import { HikvisionPeopleCredentialSyncService } from '../src/modules/hikvision/hikvision-people-credential-sync.service';
import { HikvisionSyncJobsService } from '../src/modules/hikvision/hikvision-sync-jobs.service';
import { HikvisionDeviceMaintenanceService } from '../src/modules/hikvision/hikvision-device-maintenance.service';
import { HikvisionHelperService } from '../src/modules/hikvision/helpers/hikvision-helper.service';

describe('Attendance device route aliases', () => {
  let app: INestApplication;
  const enqueueFullSync = jest
    .fn()
    .mockResolvedValue({ job_id: '15', state: 'waiting' });
  const syncUsersFingerprintsAndCards = jest
    .fn()
    .mockResolvedValue({ status: 'SUCCESS' });
  const redisEnabled = jest.fn().mockReturnValue(true);
  const devices = {
    findAll: jest.fn().mockResolvedValue({ data: [{ id: 7 }] }),
    findOne: jest.fn().mockResolvedValue({ id: 7 }),
    create: jest.fn().mockResolvedValue({ id: 7 }),
    update: jest.fn().mockResolvedValue({ id: 7 }),
    remove: jest.fn().mockResolvedValue({ id: 7 }),
    findDeviceEmployees: jest.fn().mockResolvedValue([{ id: 9 }]),
    syncDeviceData: jest.fn().mockResolvedValue({ synced: true }),
    getSyncStatus: jest.fn().mockResolvedValue({ status: 'online' }),
    searchEmployeeDeviceAssignmentMatches: jest
      .fn()
      .mockResolvedValue([{ id: 8 }]),
  };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [
        AttendanceDevicesController,
        HikvisionPeopleCredentialSyncController,
      ],
      providers: [
        { provide: AccessControlAttendanceDevicesService, useValue: devices },
        {
          provide: HikvisionPeopleCredentialSyncService,
          useValue: { syncUsersFingerprintsAndCards },
        },
        { provide: HikvisionSyncJobsService, useValue: { enqueueFullSync } },
        {
          provide: HikvisionHelperService,
          useValue: { findHikvisionDeviceOrFail: jest.fn() },
        },
        { provide: HikvisionDeviceMaintenanceService, useValue: {} },
        { provide: ConfigService, useValue: { get: redisEnabled } },
        {
          provide: DeviceUserFingerprintsService,
          useValue: { list: jest.fn() },
        },
        {
          provide: SecurityEventsService,
          useValue: { logBestEffort: jest.fn() },
        },
        PermissionsGuard,
        TenantGuard,
        Reflector,
      ],
    }).compile();
    app = module.createNestApplication();
    app.use((req: { user?: unknown }, _res: unknown, next: () => void) => {
      req.user = {
        id: 1,
        scope: 'company',
        userType: 'COMPANY_USER',
        companyId: 10,
        companyMembershipId: 33,
        roles: [],
        permissions,
      };
      next();
    });
    await app.init();
  });
  afterAll(async () => {
    await app.close();
  });

  it('queues full Hikvision imports when requested and retains synchronous imports', async () => {
    permissions = ['access_control_sync:execute'];
    const manage = () =>
      request(app.getHttpServer() as App).post('/hikvision/devices/7/manage');

    await manage()
      .send({ action: 'SYNC_ALL', background: true })
      .expect(200, { job_id: '15', state: 'waiting' });
    expect(enqueueFullSync).toHaveBeenCalledWith(10, 7, 1, 33);
    expect(syncUsersFingerprintsAndCards).not.toHaveBeenCalled();

    await manage()
      .send({ action: 'SYNC_ALL' })
      .expect(200, { status: 'SUCCESS' });
    redisEnabled.mockReturnValueOnce(false);
    await manage()
      .send({ action: 'SYNC_ALL', background: true })
      .expect(200, { status: 'SUCCESS' });
    expect(enqueueFullSync).toHaveBeenCalledTimes(1);
    expect(syncUsersFingerprintsAndCards).toHaveBeenCalledTimes(2);
  });

  it('enforces permissions and serves both prefixes from the same handlers', async () => {
    for (const base of [
      '/attendance/devices',
      '/access-control/attendance-devices',
    ]) {
      permissions = [];
      await request(app.getHttpServer() as App)
        .get(base)
        .expect(403);
      permissions = [
        'attendance_devices:read',
        'employee_device_assignments:read',
      ];
      const list = await request(app.getHttpServer() as App).get(base);
      expect({ status: list.status, body: list.body }).toEqual({
        status: 200,
        body: { data: [{ id: 7 }] },
      });
      expect(
        (
          await request(app.getHttpServer() as App)
            .get(`${base}/7`)
            .expect(200)
        ).body,
      ).toEqual({ id: 7 });
      expect(
        (
          await request(app.getHttpServer() as App)
            .get(`${base}/7/sync-status`)
            .expect(200)
        ).body,
      ).toEqual({ status: 'online' });
      expect(
        (
          await request(app.getHttpServer() as App)
            .get(`${base}/employee-device-assignment-matches`)
            .expect(200)
        ).body,
      ).toEqual([{ id: 8 }]);
    }
    expect(devices.findOne).toHaveBeenCalledTimes(2);
    expect(devices.searchEmployeeDeviceAssignmentMatches).toHaveBeenCalledTimes(
      2,
    );
  });

  it('provides device management on both prefixes', async () => {
    permissions = [
      'attendance_devices:read',
      'attendance_devices:create',
      'attendance_devices:update',
      'attendance_devices:delete',
    ];
    for (const base of [
      '/attendance/devices',
      '/access-control/attendance-devices',
    ]) {
      await request(app.getHttpServer() as App)
        .post(base)
        .send({})
        .expect(201);
      await request(app.getHttpServer() as App)
        .patch(`${base}/7`)
        .send({})
        .expect(200);
      await request(app.getHttpServer() as App)
        .get(`${base}/7/employees`)
        .expect(200);
      await request(app.getHttpServer() as App)
        .post(`${base}/7/sync`)
        .expect(201);
      await request(app.getHttpServer() as App)
        .delete(`${base}/7`)
        .expect(200);
    }
    expect(devices.create).toHaveBeenCalledTimes(2);
    expect(devices.syncDeviceData).toHaveBeenCalledTimes(2);
  });
});
