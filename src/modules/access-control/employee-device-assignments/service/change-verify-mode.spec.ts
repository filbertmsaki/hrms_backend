import { EmployeeDeviceAssignmentsService } from './employee-device-assignments.service';

describe('changing a linked reader user verify mode', () => {
  function build(observedMode: string | null) {
    const assignment = {
      id: 9,
      employeeNo: '00000001',
      userVerifyMode: 'fpAndPw',
      metadata: {
        hikvision: {
          user_verify_mode: 'fpAndPw',
          reader_verification: {
            status: 'MISMATCH',
            checked_at: '2026-12-01T00:00:00.000Z',
            differences: ['Verify mode'],
          },
        },
      },
    };
    const credentials = [
      { id: 1, metadata: { hikvision: { user_verify_mode: 'fpAndPw' } } },
      { id: 2, metadata: { hikvision: { user_verify_mode: 'cardOrFpOrPw' } } },
      { id: 3, metadata: { card: {} } },
    ];
    const updateUserOnDevice = jest.fn().mockResolvedValue({});
    const assignmentRepository = { save: jest.fn((row) => row) };
    const credentialRepository = {
      find: jest.fn().mockResolvedValue(credentials),
      save: jest.fn((rows) => rows),
    };
    const service: EmployeeDeviceAssignmentsService = Object.assign(
      Object.create(EmployeeDeviceAssignmentsService.prototype),
      {
        deviceAccessLock: {
          run: (_c: number, _d: number, work: () => unknown) => work(),
        },
        findEmployeeOrFail: jest.fn().mockResolvedValue({ id: 24 }),
        findHikvisionDeviceOrFail: jest.fn().mockResolvedValue({ id: 5 }),
        findAssignmentByEmployeeOrFail: jest.fn().mockResolvedValue(assignment),
        findAssignmentDetailsOrFail: jest.fn().mockResolvedValue({ id: 9 }),
        hikvisionUserManagementService: {
          updateUserOnDevice,
          getUserByEmployeeNumber: jest.fn().mockResolvedValue({
            user: { employee_no: '00000001', user_verify_mode: observedMode },
          }),
        },
        assignmentRepository,
        credentialRepository,
      },
    );
    return {
      service,
      assignment,
      updateUserOnDevice,
      credentialRepository,
    };
  }

  it('writes only the verify mode and keeps saved credentials in step', async () => {
    const { service, assignment, updateUserOnDevice, credentialRepository } =
      build('cardOrFpOrPw');

    const result = await service.changeUserVerifyMode(3, 24, 5, 'cardOrFpOrPw');

    expect(updateUserOnDevice).toHaveBeenCalledWith(3, 5, {
      employee_no: '00000001',
      user_verify_mode: 'cardOrFpOrPw',
    });
    expect(assignment.userVerifyMode).toBe('cardOrFpOrPw');
    expect(assignment.metadata.hikvision.reader_verification).toEqual(
      expect.objectContaining({ status: 'VERIFIED', differences: [] }),
    );
    expect(credentialRepository.save).toHaveBeenCalledWith([
      expect.objectContaining({
        id: 1,
        metadata: { hikvision: { user_verify_mode: 'cardOrFpOrPw' } },
      }),
    ]);
    expect(result.reader_confirmed).toBe(true);
  });

  it('reports a mismatch when the reader reads back a different mode', async () => {
    const { service, assignment } = build('fp');

    const result = await service.changeUserVerifyMode(3, 24, 5, 'cardOrFpOrPw');

    expect(result.reader_confirmed).toBe(false);
    expect(assignment.metadata.hikvision.reader_verification).toEqual(
      expect.objectContaining({
        status: 'MISMATCH',
        differences: ['Verify mode'],
      }),
    );
  });

  it('does not touch HRMS state when the reader rejects the mode', async () => {
    const { service, assignment, updateUserOnDevice, credentialRepository } =
      build(null);
    updateUserOnDevice.mockRejectedValue(new Error('not supported'));

    await expect(
      service.changeUserVerifyMode(3, 24, 5, 'fpAndCardAndPw'),
    ).rejects.toThrow('not supported');
    expect(assignment.userVerifyMode).toBe('fpAndPw');
    expect(credentialRepository.save).not.toHaveBeenCalled();
  });
});
