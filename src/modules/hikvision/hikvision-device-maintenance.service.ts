import {
  BadGatewayException,
  BadRequestException,
  Injectable,
} from '@nestjs/common';
import { AttendanceDevice } from '../access-control/attendance-devices/entities/attendance-device.entity';
import { DeviceCommandHttpMethodEnum } from './device-command-logs/enum/device-command-http-method.enum';
import { DeviceCommandTypeEnum } from './device-command-logs/enum/device-command-type.enum';
import { DeviceCommandLogService } from './device-command-logs/service/device-command-log.service';
import { DeviceAccessWriteLockService } from './device-access-write-lock.service';
import { HikvisionDigestClient } from './helpers/hikvision-digest.client';
import { normalizeHikvisionError } from './helpers/hikvision-error.helper';
import { HikvisionHelperService } from './helpers/hikvision-helper.service';
import { HikvisionParserHelper } from './helpers/hikvision-parser.helper';
import { buildCredentialsFromDevice } from './helpers/hikvision-utils';

const restartPath = '/ISAPI/System/reboot';

@Injectable()
export class HikvisionDeviceMaintenanceService {
  constructor(
    private readonly devices: HikvisionHelperService,
    private readonly client: HikvisionDigestClient,
    private readonly parser: HikvisionParserHelper,
    private readonly commandLogs: DeviceCommandLogService,
    private readonly deviceLock: DeviceAccessWriteLockService,
  ) {}

  async checkRestart(companyId: number, deviceId: number) {
    const device = await this.devices.findHikvisionDeviceOrFail(
      companyId,
      deviceId,
      true,
    );
    return { supported: await this.supportsRestart(device) };
  }

  async restart(
    companyId: number,
    deviceId: number,
    membershipId: number | null,
  ) {
    return this.deviceLock.run(companyId, deviceId, async () => {
      const device = await this.devices.findHikvisionDeviceOrFail(
        companyId,
        deviceId,
        true,
      );
      if (!(await this.supportsRestart(device)))
        throw new BadRequestException(
          'The device did not advertise remote restart support.',
        );

      const log = await this.commandLogs.create({
        company_id: companyId,
        device_id: deviceId,
        branch_id: device.branchId,
        command_type: DeviceCommandTypeEnum.OTHER,
        http_method: DeviceCommandHttpMethodEnum.PUT,
        endpoint: restartPath,
        created_by_company_user_id: membershipId,
      });
      let httpStatus: number | undefined;
      try {
        const response = await this.client.request(
          buildCredentialsFromDevice(device),
          restartPath,
          { method: 'PUT' },
        );
        httpStatus = response.status;
        const statusCode =
          response.ok && response.body.trim()
            ? this.parser.findFirstStringDeep(
                this.parser.parsePayload(response.body),
                ['statusCode'],
              )
            : undefined;
        if (
          !response.ok ||
          (response.status !== 204 && statusCode !== '0' && statusCode !== '1')
        )
          throw new BadGatewayException(
            'The device did not acknowledge the restart. Check its connection before trying again.',
          );
        await this.commandLogs.markSuccess(log.id, { httpStatus });
        return {
          accepted: true,
          message: 'The device accepted the restart command.',
        };
      } catch {
        const message =
          'Restart could not be confirmed. Check the device connection before trying again.';
        await this.commandLogs.markFailed(log.id, message, { httpStatus });
        throw new BadGatewayException(message);
      }
    });
  }

  private async supportsRestart(device: AttendanceDevice) {
    try {
      const response = await this.client.request(
        buildCredentialsFromDevice(device),
        '/ISAPI/System/capabilities',
      );
      if (!response.ok)
        throw new BadGatewayException(
          'Could not read device maintenance capabilities.',
        );
      const parsed = this.parser.parsePayload(response.body);
      const flag = this.parser.findFirstStringDeep(parsed, ['isSupportReboot']);
      if (flag !== undefined) return flag === 'true' || flag === '1';
      const capability = this.parser.findFirstStringDeep(parsed, [
        'RebootConfigurationCap',
        'deviceReboot',
      ]);
      return (
        capability === 'true' ||
        capability === '1' ||
        Boolean(capability?.startsWith('{'))
      );
    } catch (cause) {
      throw normalizeHikvisionError(cause);
    }
  }
}
