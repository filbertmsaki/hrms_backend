import { ConfigService } from '@nestjs/config';
import { EntityManager } from 'typeorm';
import { OffboardingAccessOperationExecutorService } from './offboarding-access-operation-executor.service';
import { OffboardingAccessOperationTypeEnum } from '../enums/offboarding-access-operation-type.enum';
import { CompanyUser } from '../../../companies/entities/company-user.entity';
import { Company } from '../../../companies/entities/company.entity';
import { SecurityEventsService } from '../../../security/security-events.service';
import { User } from '../../../users/entities/user.entity';
import { EmployeeDeviceAssignment } from '../../../access-control/employee-device-assignments/entity/employee-device-assignment.entity';
import { AccessGroupEmployee } from '../../../access-control/access-group-employees/entity/access-group-employee.entity';
import { EmployeeDeviceAssignmentSyncStatusEnum } from '../../../access-control/employee-device-assignments/enum/employee-device-assignment-sync-status.enum';
import type { EmployeeAssignmentService } from '../../employees/employee-assignment.service';
import type { AccessControlSyncService } from '../../../access-control/service/access-control-sync.service';
import type { OffboardingLetterService } from './offboarding-letter.service';
import type { OffboardingRequest } from '../entities/offboarding-request.entity';

const buildManager = (repoByEntity: Map<unknown, unknown>) =>
  ({
    getRepository: (entity: unknown) => repoByEntity.get(entity),
  }) as unknown as EntityManager;

describe('OffboardingAccessOperationExecutorService', () => {
  let executor: OffboardingAccessOperationExecutorService;
  let employeeAssignmentService: { endAssignmentsForExit: jest.Mock };
  let accessControlSyncService: { deleteEmployeeFromDevice: jest.Mock };
  let offboardingLetterService: {
    isLetterGenerated: jest.Mock;
    generateAndStore: jest.Mock;
  };

  it('records the affected groups before deactivating offboarding memberships', async () => {
    const execute = jest.fn().mockResolvedValue({ affected: 1 });
    const builder = {
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      execute,
    };
    const query = jest.fn().mockResolvedValue([]);
    const manager = {
      query,
      getRepository: jest.fn((entity: unknown) => {
        expect(entity).toBe(AccessGroupEmployee);
        return { createQueryBuilder: () => builder };
      }),
    } as unknown as EntityManager;
    await executor.execute(
      OffboardingAccessOperationTypeEnum.REMOVE_ACCESS_GROUP_MEMBERSHIP,
      request,
      manager,
    );
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO access_reconciliation_operations'),
      [10, 501, 'ACTIVE'],
    );
    expect(query.mock.invocationCallOrder[0]).toBeLessThan(
      execute.mock.invocationCallOrder[0],
    );
    expect(builder.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('company_id = :companyId'),
      { companyId: 10 },
    );
  });

  const request = {
    id: 1,
    company_id: 10,
    employee_id: 501,
    last_working_date: '2026-08-31',
    employee: { company_user_id: 90 },
  } as unknown as OffboardingRequest;

  beforeEach(() => {
    employeeAssignmentService = { endAssignmentsForExit: jest.fn() };
    accessControlSyncService = { deleteEmployeeFromDevice: jest.fn() };
    offboardingLetterService = {
      isLetterGenerated: jest.fn().mockResolvedValue(false),
      generateAndStore: jest.fn().mockResolvedValue({ id: 1 }),
    };

    executor = new OffboardingAccessOperationExecutorService(
      { get: jest.fn() } as unknown as ConfigService,
      employeeAssignmentService as unknown as EmployeeAssignmentService,
      accessControlSyncService as unknown as AccessControlSyncService,
      offboardingLetterService as unknown as OffboardingLetterService,
      { log: jest.fn() } as unknown as SecurityEventsService,
    );
  });

  it('deactivates the company membership and clears is_default', async () => {
    const membership = { id: 90, status: 'active', is_default: true };
    const companyUserRepo = {
      find: jest.fn().mockResolvedValue([]),
      createQueryBuilder: () => ({
        setLock: () => ({
          where: () => ({
            andWhere: () => ({
              getOne: () => Promise.resolve(membership),
            }),
          }),
        }),
      }),
      save: jest.fn((entity: typeof membership) => Promise.resolve(entity)),
    };

    const manager = buildManager(
      new Map<unknown, unknown>([
        [CompanyUser, companyUserRepo],
        [Company, { findOneOrFail: jest.fn().mockResolvedValue({ id: 10 }) }],
      ]),
    );

    const result = await executor.execute(
      OffboardingAccessOperationTypeEnum.DEACTIVATE_COMPANY_MEMBERSHIP,
      request,
      manager,
    );

    expect(result.skipped).toBe(false);
    expect(membership.status).toBe('inactive');
    expect(membership.is_default).toBe(false);
    expect(companyUserRepo.save).toHaveBeenCalledWith(membership);
  });

  it('keeps the global user active when another company membership remains active', async () => {
    const membership = { id: 90, user_id: 7, status: 'active' };
    const user = { id: 7, status: 'active' };
    const companyUserRepo = {
      findOne: () => Promise.resolve(membership),
      count: () => Promise.resolve(1),
    };
    const userRepo = {
      createQueryBuilder: () => ({
        setLock: () => ({
          where: () => ({
            getOne: () => Promise.resolve(user),
          }),
        }),
      }),
      save: jest.fn((entity: typeof user) => Promise.resolve(entity)),
    };

    const manager = buildManager(
      new Map<unknown, unknown>([
        [CompanyUser, companyUserRepo],
        [User, userRepo],
      ]),
    );

    const result = await executor.execute(
      OffboardingAccessOperationTypeEnum.DEACTIVATE_GLOBAL_USER_IF_UNUSED,
      request,
      manager,
    );

    expect(result.skipped).toBe(true);
    expect(user.status).toBe('active');
    expect(userRepo.save).not.toHaveBeenCalled();
  });

  it('deactivates the global user once no active memberships remain', async () => {
    const membership = { id: 90, user_id: 7, status: 'inactive' };
    const user = { id: 7, status: 'active' };
    const companyUserRepo = {
      findOne: () => Promise.resolve(membership),
      count: () => Promise.resolve(0),
    };
    const userRepo = {
      createQueryBuilder: () => ({
        setLock: () => ({
          where: () => ({
            getOne: () => Promise.resolve(user),
          }),
        }),
      }),
      save: jest.fn((entity: typeof user) => Promise.resolve(entity)),
    };

    const manager = buildManager(
      new Map<unknown, unknown>([
        [CompanyUser, companyUserRepo],
        [User, userRepo],
      ]),
    );

    const result = await executor.execute(
      OffboardingAccessOperationTypeEnum.DEACTIVATE_GLOBAL_USER_IF_UNUSED,
      request,
      manager,
    );

    expect(result.skipped).toBe(false);
    expect(user.status).toBe('inactive');
    expect(userRepo.save).toHaveBeenCalledWith(user);
  });

  it('fails the operation when a device removal call throws, rather than silently succeeding', async () => {
    accessControlSyncService.deleteEmployeeFromDevice.mockRejectedValue(
      new Error('Hikvision device unreachable'),
    );

    const assignments = [
      {
        deviceId: 55,
        syncStatus: EmployeeDeviceAssignmentSyncStatusEnum.SYNCED,
      },
    ];
    const deviceAssignmentRepo = {
      find: () => Promise.resolve(assignments),
    };

    const manager = buildManager(
      new Map([[EmployeeDeviceAssignment, deviceAssignmentRepo]]),
    );

    await expect(
      executor.execute(
        OffboardingAccessOperationTypeEnum.REMOVE_DEVICE_USER,
        request,
        manager,
      ),
    ).rejects.toThrow(/Hikvision device unreachable/);
  });

  it('treats a device with no remaining assignment as idempotently complete', async () => {
    const deviceAssignmentRepo = { find: () => Promise.resolve([]) };
    const manager = buildManager(
      new Map([[EmployeeDeviceAssignment, deviceAssignmentRepo]]),
    );

    const result = await executor.execute(
      OffboardingAccessOperationTypeEnum.REMOVE_DEVICE_USER,
      request,
      manager,
    );

    expect(result.skipped).toBe(true);
    expect(
      accessControlSyncService.deleteEmployeeFromDevice,
    ).not.toHaveBeenCalled();
  });

  it('delegates org-assignment termination to EmployeeAssignmentService', async () => {
    const manager = buildManager(new Map());

    await executor.execute(
      OffboardingAccessOperationTypeEnum.END_BRANCH_ACCESS,
      request,
      manager,
    );

    expect(
      employeeAssignmentService.endAssignmentsForExit,
    ).toHaveBeenCalledWith(
      request.company_id,
      request.employee_id,
      request.last_working_date,
      expect.anything(),
      manager,
    );
  });
});
