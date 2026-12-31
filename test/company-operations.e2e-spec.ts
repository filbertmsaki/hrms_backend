import './setup-e2e';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { INestApplication } from '@nestjs/common';
import { DataSource, In } from 'typeorm';
import { Company } from '../src/modules/companies/entities/company.entity';
import { CompanyUser } from '../src/modules/companies/entities/company-user.entity';
import { CompanyUserPermission } from '../src/modules/companies/entities/company-user-permission.entity';
import { User } from '../src/modules/users/entities/user.entity';
import { Permission } from '../src/modules/permissions/entities/permission.entity';
import { AttendanceDevice } from '../src/modules/access-control/attendance-devices/entities/attendance-device.entity';
import { AttendanceDeviceStatusEnum } from '../src/modules/access-control/attendance-devices/enums/attendance-device-status.enum';
import { HikvisionAttendanceSyncService } from '../src/modules/hikvision/hikvision-attendance-sync.service';
import { AttendanceRecalculationService } from '../src/modules/hr/attendance/processing/attendance-recalculation.service';
import { CompanyOperationsService } from '../src/modules/hr/shared/company-operations.service';
import { createE2eApp } from './helpers/create-e2e-app';

describe('Company operations business dates (PostgreSQL)', () => {
  let app: INestApplication;
  let db: DataSource;
  let operations: CompanyOperationsService;
  let companies: Company[];
  let userId: number | undefined;
  const key = randomUUID();

  beforeAll(async () => {
    app = await createE2eApp();
    db = app.get(DataSource);
    operations = app.get(CompanyOperationsService);
    companies = await db.getRepository(Company).save([
      {
        name: 'East',
        slug: `east-${key}`,
        status: 'active',
        metadata: { timezone: 'Africa/Dar_es_Salaam' },
      },
      {
        name: 'West',
        slug: `west-${key}`,
        status: 'active',
        metadata: { timezone: 'America/Los_Angeles' },
      },
      {
        name: 'Suspended',
        slug: `suspended-${key}`,
        status: 'suspended',
        metadata: { timezone: 'UTC' },
      },
    ]);
  });

  afterAll(async () => {
    try {
      if (db?.isInitialized) {
        await db.query('DELETE FROM company_operations_runs WHERE job = $1', [
          key,
        ]);
        if (companies?.length)
          await db
            .getRepository(Company)
            .delete({ id: In(companies.map(({ id }) => id)) });
        if (userId) await db.getRepository(User).delete(userId);
      }
    } finally {
      await app?.close();
    }
  });

  it('claims each active company and local date once and retries unfinished work', async () => {
    const now = new Date('2027-01-01T00:30:00Z');
    const [east, west, suspended] = companies;
    const expected = new Map([
      [east.id, '2027-01-01'],
      [west.id, '2026-12-31'],
    ]);
    const attempts = new Map<number, number>();
    const work = async ({
      companyId,
      date,
    }: {
      companyId: number;
      date: string;
    }) => {
      expect(companyId).not.toBe(suspended.id);
      if (!expected.has(companyId)) return;
      expect(date).toBe(expected.get(companyId));
      const attempt = (attempts.get(companyId) ?? 0) + 1;
      attempts.set(companyId, attempt);
      if (companyId === east.id && attempt === 1)
        throw new Error('Simulated restart');
    };

    await operations.runDaily(key, '01:00', work, now);
    await Promise.all([
      operations.runDaily(key, '01:00', work, now),
      operations.runDaily(key, '01:00', work, now),
    ]);
    await operations.runDaily(key, '01:00', work, now);

    expect(attempts).toEqual(
      new Map([
        [east.id, 2],
        [west.id, 1],
      ]),
    );
    const rows = await db.query<
      { company_id: number; business_date: string }[]
    >(
      'SELECT company_id, business_date::text FROM company_operations_runs WHERE job = $1 AND company_id = ANY($2::int[]) ORDER BY company_id',
      [key, companies.map(({ id }) => id)],
    );
    expect(rows).toEqual([
      { company_id: east.id, business_date: '2027-01-01' },
      { company_id: west.id, business_date: '2026-12-31' },
    ]);
  });

  it('cuts off attendance cleanup at each company midnight and skips suspended companies', async () => {
    const [east, west, suspended] = companies;
    await db.query(
      `INSERT INTO attendance_recalculation_jobs (company_id, date_from, date_to, reason, status, created_at, processed_at)
       SELECT company_id, '2026-12-31', '2026-12-31', $2, 'SUCCESS', stamp, stamp
       FROM unnest($1::int[]) company_id
       CROSS JOIN LATERAL (SELECT '2026-12-31T23:00:00Z'::timestamptz AT TIME ZONE current_setting('TimeZone') AS stamp) t`,
      [companies.map(({ id }) => id), key],
    );
    const recalculation = app.get(AttendanceRecalculationService);
    await expect(
      recalculation.deletePreviousDaySuccessfulJobs(east.id, '2027-01-01'),
    ).resolves.toBe(0);
    await expect(
      recalculation.deletePreviousDaySuccessfulJobs(west.id, '2027-01-01'),
    ).resolves.toBe(1);
    await expect(
      recalculation.deletePreviousDaySuccessfulJobs(suspended.id, '2027-01-01'),
    ).resolves.toBe(0);
  });
  it('runs the selected device transport through the persisted company job', async () => {
    const [east, west] = companies;
    const user = await db.getRepository(User).save({
      user_no: `OPS-${key.slice(0, 12)}`,
      first_name: 'Job',
      last_name: 'Fixture',
      email: `${key}@example.test`,
      phone:
        '+2558' +
        (Number.parseInt(key.slice(0, 8), 16) % 100_000_000)
          .toString()
          .padStart(8, '0'),
      password: 'fixture-unused',
      status: 'active',
      user_type: 'COMPANY_USER',
    });
    userId = user.id;
    const member = await db
      .getRepository(CompanyUser)
      .save({ company_id: east.id, user_id: user.id, status: 'active' });
    const permission = await db
      .getRepository(Permission)
      .findOneByOrFail({ name: 'access_control_sync:execute' });
    await db.getRepository(CompanyUserPermission).save({
      company_user_id: member.id,
      permission_id: permission.id,
      scope_type: 'company',
    });
    const device = await db.getRepository(AttendanceDevice).save({
      companyId: east.id,
      deviceCode: key,
      deviceName: 'Mock reader',
      ipAddress: '127.0.0.1',
      integrationType: 'hikvision',
      apiUsername: 'fixture',
      apiPassword: 'fixture-unused',
      status: AttendanceDeviceStatusEnum.ACTIVE,
    });
    const service = app.get(HikvisionAttendanceSyncService);
    const now = new Date().toISOString();
    const pull = jest.spyOn(service, 'syncAttendance').mockResolvedValue({
      success: true,
      deviceId: device.id,
      startTime: null,
      endTime: null,
      status: 'SUCCESS',
      errorMessage: null,
      totalMatches: 0,
      pagesProcessed: 1,
      recordsReceived: 0,
      totalFetched: 0,
      validPunchRecords: 0,
      skippedSystemEvents: 0,
      recordsCreated: 0,
      recordsUpdated: 0,
      recordsSkipped: 0,
      recordsFailed: 0,
      duplicatesSkipped: 0,
      unmappedEmployees: 0,
      inserted: 0,
      startedAt: now,
      completedAt: now,
    });
    const from = '2026-12-30T05:00:00Z';
    const to = '2026-12-30T06:00:00Z';
    try {
      await expect(
        service.queueAttendanceSync(
          west.id,
          device.id,
          from,
          to,
          undefined,
          25,
          user.id,
          member.id,
        ),
      ).rejects.toThrow('Hikvision device not found');
      const queued = await service.queueAttendanceSync(
        east.id,
        device.id,
        from,
        to,
        undefined,
        25,
        user.id,
        member.id,
      );
      expect(queued.sync_started).toBe(true);
      if (process.env.USE_REDIS !== 'true')
        await service.dispatchLocalAttendanceJobs();
      for (let attempts = 0; attempts < 100; attempts++) {
        if (
          (await service.getLatestAttendanceSyncStatus(east.id, device.id))
            .status === 'completed'
        )
          break;
        await delay(50);
      }
      await expect(
        service.getLatestAttendanceSyncStatus(east.id, device.id),
      ).resolves.toMatchObject({ status: 'completed' });
      expect(pull).toHaveBeenCalledTimes(1);
      expect(pull).toHaveBeenCalledWith(
        east.id,
        device.id,
        from,
        to,
        undefined,
        25,
        member.id,
      );
    } finally {
      pull.mockRestore();
    }
  });
});
