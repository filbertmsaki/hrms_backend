import { EmployeeDeviceAssignmentsService } from './employee-device-assignments.service';

describe('removing a card from one device', () => {
  it('keeps the shared credential and the other reader’s synchronization status', async () => {
    const credential = {
      id: 17,
      companyId: 3,
      employeeId: 24,
      credentialStatus: 'ACTIVE',
      cardNo: '1234',
      metadata: {
        card: { is_enabled: true, sync_status: 'SYNCED' },
        device_syncs: {
          5: { device_id: 5, sync_status: 'SYNCED' },
          6: { device_id: 6, sync_status: 'SYNCED' },
        },
      },
    };
    const cards = {
      findOne: jest.fn().mockResolvedValue(credential),
      save: jest.fn().mockImplementation((row) => row),
    };
    const deleteCard = jest.fn().mockResolvedValue({ device_response: {} });
    const service: EmployeeDeviceAssignmentsService = Object.assign(
      Object.create(EmployeeDeviceAssignmentsService.prototype),
      {
        findEmployeeOrFail: jest.fn().mockResolvedValue({ id: 24 }),
        findAssignmentByEmployeeOrFail: jest
          .fn()
          .mockResolvedValue({ employeeNo: '001' }),
        findCardCredentialOrFail: jest.fn().mockResolvedValue(credential),
        hikvisionUserManagementService: { deleteCard },
        credentialRepository: {
          manager: {
            transaction: (work: (manager: unknown) => Promise<unknown>) =>
              work({ getRepository: () => cards }),
          },
        },
        logger: { log: jest.fn() },
      },
    );

    await service.deleteCard(3, 24, 5, 17, {}, true);

    expect(deleteCard).toHaveBeenCalledWith(3, 5, 24, '1234');
    expect(cards.findOne).toHaveBeenCalledWith({
      where: { id: 17, companyId: 3, employeeId: 24 },
      lock: { mode: 'pessimistic_write' },
    });
    expect(cards.save).toHaveBeenCalledWith(
      expect.objectContaining({
        credentialStatus: 'ACTIVE',
        metadata: expect.objectContaining({
          card: { is_enabled: true, sync_status: 'SYNCED' },
          device_syncs: {
            5: expect.objectContaining({
              device_id: 5,
              sync_status: 'DELETED',
            }),
            6: { device_id: 6, sync_status: 'SYNCED' },
          },
        }),
      }),
    );
  });
});
