import { ConflictException, NotFoundException } from '@nestjs/common';
import { Repository } from 'typeorm';
import { EmployeeAccessCredential } from '../entity/employee-access-credential.entity';
import { EmployeeAccessCredentialStatusEnum } from '../enum/employee-access-credential-status.enum';
import { EmployeeAccessCredentialsService } from './employee-access-credentials.service';

describe('device-scoped access credentials', () => {
  const id = 14;
  const companyId = 3;
  const deviceId = 5;
  const secondaryDeviceId = 6;
  let credential: EmployeeAccessCredential;
  let service: EmployeeAccessCredentialsService;
  const findOne = jest.fn();
  const save = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    credential = Object.assign(new EmployeeAccessCredential(), {
      id,
      companyId,
      deviceId,
      employeeNo: '101',
      credentialStatus: EmployeeAccessCredentialStatusEnum.ACTIVE,
      cardNo: '12340194',
      metadata: null,
    });
    findOne.mockImplementation(
      async ({ where }: { where: Partial<EmployeeAccessCredential> }) =>
        Object.entries(where).every(
          ([key, value]) =>
            credential[key as keyof EmployeeAccessCredential] === value,
        )
          ? credential
          : null,
    );
    save.mockImplementation(async (data: EmployeeAccessCredential) => data);
    const repository = {
      findOne,
      save,
      manager: {
        transaction: async (run: (manager: unknown) => Promise<unknown>) =>
          run({ getRepository: () => ({ findOne, save }) }),
      },
    } as unknown as Repository<EmployeeAccessCredential>;
    service = new EmployeeAccessCredentialsService(
      repository,
      undefined as never,
      undefined as never,
      undefined as never,
      undefined as never,
    );
  });

  it('reads a shared credential with the selected reader’s sync state', async () => {
    credential.deviceId = null;
    credential.metadata = {
      device_syncs: {
        [deviceId]: { employee_no: '202', sync_status: 'PENDING' },
        [secondaryDeviceId]: { employee_no: '303', sync_status: 'SYNCED' },
      },
    };

    const result = await service.findById(companyId, id, secondaryDeviceId);

    expect(result).toMatchObject({
      employee_no: '303',
      card_no: '****0194',
      scoped_device_id: secondaryDeviceId,
      device_sync_status: 'SYNCED',
      shared_across_devices: true,
    });
    expect(result.metadata).not.toHaveProperty(`device_syncs.${deviceId}`);
    await expect(service.findById(companyId, id, 90)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      service.findById(45, id, secondaryDeviceId),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('updates a device-bound credential within the selected company and device', async () => {
    const result = await service.disable(
      companyId,
      id,
      { reason: 'Card replacement' },
      deviceId,
    );

    expect(findOne).toHaveBeenCalledWith({
      where: { id, companyId, deviceId },
      lock: { mode: 'pessimistic_write' },
    });
    expect(result.data).toMatchObject({
      scoped_device_id: deviceId,
      credential_status: 'INACTIVE',
      lifecycle_reason: 'Card replacement',
    });
  });

  it('rejects updates for another company or reader', async () => {
    await expect(
      service.disable(companyId, id, {}, secondaryDeviceId),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(service.disable(45, id, {}, deviceId)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(save).not.toHaveBeenCalled();
  });

  it('keeps shared lifecycle actions available through the company inventory', async () => {
    credential.metadata = {
      device_syncs: { [secondaryDeviceId]: { sync_status: 'SYNCED' } },
    };

    await expect(
      service.disable(companyId, id, {}, deviceId),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(save).not.toHaveBeenCalled();

    const result = await service.disable(companyId, id);
    expect(result.data.credential_status).toBe('INACTIVE');
  });

  it('ignores a deleted secondary copy when applying a device-bound action', async () => {
    credential.metadata = {
      device_syncs: { [secondaryDeviceId]: { sync_status: 'DELETED' } },
    };

    await expect(
      service.findById(companyId, id, secondaryDeviceId),
    ).rejects.toBeInstanceOf(NotFoundException);
    const result = await service.disable(companyId, id, {}, deviceId);
    expect(result.data.credential_status).toBe('INACTIVE');
  });
});
