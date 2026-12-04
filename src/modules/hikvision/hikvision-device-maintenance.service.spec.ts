import { HikvisionDeviceMaintenanceService } from './hikvision-device-maintenance.service';
import { HikvisionParserHelper } from './helpers/hikvision-parser.helper';

function fixture(
  capabilities: string,
  reply = '<ResponseStatus><statusCode>1</statusCode></ResponseStatus>',
) {
  const devices = {
    findHikvisionDeviceOrFail: jest.fn().mockResolvedValue({
      id: 5,
      companyId: 7,
      branchId: 9,
      ipAddress: '192.0.2.10',
      apiUsername: 'fixture',
      apiPassword: 'fixture',
      protocol: 'http',
      port: 80,
    }),
  };
  const request = jest
    .fn()
    .mockResolvedValueOnce({ ok: true, status: 200, body: capabilities })
    .mockResolvedValueOnce({ ok: true, status: 200, body: reply });
  const logs = {
    create: jest.fn().mockResolvedValue({ id: 23 }),
    markSuccess: jest.fn(),
    markFailed: jest.fn(),
  };
  const lock = {
    run: jest.fn(
      (_company: number, _device: number, work: () => Promise<unknown>) =>
        work(),
    ),
  };
  const service = new HikvisionDeviceMaintenanceService(
    devices as never,
    { request } as never,
    new HikvisionParserHelper(),
    logs as never,
    lock as never,
  );
  return { service, devices, request, logs, lock };
}

describe('device restart', () => {
  it('requires live capability confirmation before sending a restart', async () => {
    const { service, request, logs } = fixture(
      '<SysCap><isSupportReboot>false</isSupportReboot></SysCap>',
    );
    await expect(service.restart(7, 5, 42)).rejects.toThrow(
      'did not advertise',
    );
    expect(request).toHaveBeenCalledTimes(1);
    expect(logs.create).not.toHaveBeenCalled();
  });

  it('records the command for the tenant, device and membership and sends it once', async () => {
    const { service, devices, request, logs, lock } = fixture(
      '<SysCap><RebootConfigurationCap><HTTP>true</HTTP></RebootConfigurationCap></SysCap>',
    );
    await expect(service.restart(7, 5, 42)).resolves.toMatchObject({
      accepted: true,
    });
    expect(lock.run).toHaveBeenCalledWith(7, 5, expect.any(Function));
    expect(devices.findHikvisionDeviceOrFail).toHaveBeenCalledWith(7, 5, true);
    expect(request).toHaveBeenNthCalledWith(
      2,
      expect.any(Object),
      '/ISAPI/System/reboot',
      { method: 'PUT' },
    );
    expect(logs.create).toHaveBeenCalledWith(
      expect.objectContaining({
        company_id: 7,
        device_id: 5,
        created_by_company_user_id: 42,
      }),
    );
    expect(logs.markSuccess).toHaveBeenCalledWith(23, { httpStatus: 200 });
  });

  it('does not report an HTTP success with a device error as an accepted restart', async () => {
    const { service, logs } = fixture(
      '<SysCap><isSupportReboot>true</isSupportReboot></SysCap>',
      '<ResponseStatus><statusCode>2</statusCode></ResponseStatus>',
    );
    await expect(service.restart(7, 5, 42)).rejects.toThrow(
      'Restart could not be confirmed',
    );
    expect(logs.markSuccess).not.toHaveBeenCalled();
    expect(logs.markFailed).toHaveBeenCalledWith(23, expect.any(String), {
      httpStatus: 200,
    });
  });
});
