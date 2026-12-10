import type { HikvisionNormalizedUser } from '../../../hikvision/hikvision-user-management.service';
import { EmployeeDeviceAssignmentsService } from './employee-device-assignments.service';
import { compareReaderUser } from './reader-user-verification';

const readback: HikvisionNormalizedUser = {
  employee_no: '00000072',
  name: 'Reader name spelling',
  user_type: 'normal',
  door_right: '2, 1',
  right_plan: [{ door_no: 2, plan_template_no: '3, 1' }],
  password_configured: false,
  user_verify_mode: 'fp',
  valid: {
    enable: true,
    begin_time: '2026-12-10T00:00:00.000',
    end_time: null,
    time_type: 'local',
  },
  local_ui_right: null,
  close_delay_enabled: null,
  max_open_door_time: null,
  open_door_time: null,
  device_id: 1,
  matched_employee_id: null,
  raw: {},
};

const expected = {
  employee_no: '00000072',
  door_right: '1,2',
  right_plan: [{ door_no: 2, plan_template_no: '1,3' }],
  user_verify_mode: 'fp',
  valid: {
    enable: true,
    begin_time: '2026-12-10T00:00:00',
    time_type: 'local',
  },
};

it('rejects a reader number that is already associated with another employee’s attendance history', async () => {
  const assignment = { id: 52, employeeId: null, employeeNo: '00000072' };
  const identityRepository = {
    findOne: jest.fn().mockResolvedValue({ employeeId: 41, isActive: false }),
  };
  const manager = {
    getRepository: jest
      .fn()
      .mockReturnValueOnce({
        findOneOrFail: jest.fn().mockResolvedValue(assignment),
      })
      .mockReturnValueOnce(identityRepository),
  };
  const service = Object.create(EmployeeDeviceAssignmentsService.prototype) as {
    dataSource: {
      transaction: (
        run: (manager: unknown) => Promise<unknown>,
      ) => Promise<unknown>;
    };
    linkExistingLocalDeviceUser: (...args: unknown[]) => Promise<unknown>;
  };
  service.dataSource = { transaction: (run) => run(manager) };
  await expect(
    service.linkExistingLocalDeviceUser(
      3,
      { id: 32 },
      { id: 1 },
      assignment,
      {},
      readback,
    ),
  ).rejects.toThrow('attendance history');
  expect(identityRepository.findOne).toHaveBeenCalledWith({
    where: { companyId: 3, deviceId: 1, employeeNo: '00000072' },
    lock: { mode: 'pessimistic_write' },
  });
});

it('verifies settings returned by the reader, allowing different order for doors and schedules', () => {
  expect(compareReaderUser(expected, readback)).toMatchObject({
    status: 'VERIFIED',
    differences: [],
  });
});

it('identifies differing settings and treats an absent reader record as unverified', () => {
  expect(
    compareReaderUser(expected, {
      ...readback,
      user_verify_mode: 'card',
      door_right: '1',
      right_plan: [],
      valid: { ...readback.valid, enable: false },
    }),
  ).toMatchObject({
    status: 'MISMATCH',
    differences: ['Verify mode', 'Door access', 'Door schedules', 'Validity'],
  });
  expect(compareReaderUser(expected, null)).toMatchObject({
    status: 'MISMATCH',
    differences: ['Device user number'],
  });
});

it('preserves other group grants on enrollment and rejects competing schedules', async () => {
  const resolveAccessGroupContext = jest.fn().mockResolvedValue({
    rightPlan: [
      { doorNo: 1, planTemplateNo: '7' },
      { doorNo: 2, planTemplateNo: '8' },
    ],
  });
  const service = Object.assign(
    Object.create(EmployeeDeviceAssignmentsService.prototype) as {
      includeExistingReaderGroups: (...args: unknown[]) => Promise<void>;
    },
    {
      accessGroupEmployeeRepository: {
        find: jest
          .fn()
          .mockResolvedValue([{ accessGroupId: 4 }, { accessGroupId: 9 }]),
      },
      accessGroupRepository: { find: jest.fn().mockResolvedValue([{ id: 9 }]) },
      accessGroupDoorRepository: { exists: jest.fn().mockResolvedValue(true) },
      groupHasDeviceAssignment: jest.fn().mockResolvedValue(true),
      resolveAccessGroupContext,
    },
  );
  const settings = {
    accessGroupId: 4,
    doorRight: '1',
    rightPlan: [{ doorNo: 1, planTemplateNo: '7' }],
  };
  await service.includeExistingReaderGroups(3, 32, { id: 1 }, settings);
  expect(settings).toMatchObject({
    doorRight: '1,2',
    rightPlan: [
      { doorNo: 1, planTemplateNo: '7' },
      { doorNo: 2, planTemplateNo: '8' },
    ],
  });
  resolveAccessGroupContext.mockResolvedValueOnce({
    rightPlan: [{ doorNo: 1, planTemplateNo: '99' }],
  });
  await expect(
    service.includeExistingReaderGroups(3, 32, { id: 1 }, settings),
  ).rejects.toThrow('Door 1 has conflicting schedules');
});
