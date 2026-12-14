import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';
import { CompanyUser } from '../../../companies/entities/company-user.entity';
import { AttendanceDevice } from '../../../access-control/attendance-devices/entities/attendance-device.entity';
import { Employee } from '../../../hr/employees/entities/employee.entity';
import { EmployeeDeviceIdentity } from '../../../hr/attendance/processing/entities/employee-device-identity.entity';
import { HikvisionAccessControlService } from '../../../hikvision/hikvision-access-control.service';
import { HikvisionUserManagementService } from '../../../hikvision/hikvision-user-management.service';
import { DeviceCommandLogService } from '../../../hikvision/device-command-logs/service/device-command-log.service';
import { buildPaginationMeta } from '../../../hr/shared/hr.utils';
import { EmployeeAccessCredential } from '../../employee-access-credentials/entity/employee-access-credential.entity';
import { EmployeeAccessCredentialSourceEnum } from '../../employee-access-credentials/enum/employee-access-credential-source.enum';
import { EmployeeAccessCredentialStatusEnum } from '../../employee-access-credentials/enum/employee-access-credential-status.enum';
import { EmployeeAccessCredentialTypeEnum } from '../../employee-access-credentials/enum/employee-access-credential-type.enum';
import { EmployeeDeviceAccessActionEnum } from '../../employee-device-access-audit-logs/enum/employee-device-access-action.enum';
import { EmployeeDeviceAccessAuditStatusEnum } from '../../employee-device-access-audit-logs/enum/employee-device-access-audit-status.enum';
import { EmployeeDeviceAccessAuditLogService } from '../../employee-device-access-audit-logs/service/employee-device-access-audit-log.service';
import { EmployeeDeviceAssignment } from '../../employee-device-assignments/entity/employee-device-assignment.entity';
import { CreateBiometricCaptureSessionDto } from '../dto/create-biometric-capture-session.dto';
import { QueryBiometricCaptureSessionDto } from '../dto/query-biometric-capture-session.dto';
import { SaveCapturedFingerprintDto } from '../dto/save-captured-fingerprint.dto';
import { StartFingerprintCaptureDto } from '../dto/start-fingerprint-capture.dto';
import { SyncFingerprintDto } from '../dto/sync-fingerprint.dto';
import { UpdateBiometricCaptureSessionDto } from '../dto/update-biometric-capture-session.dto';
import { EmployeeBiometricCaptureSession } from '../entity/employee-biometric-capture-session.entity';
import { EmployeeBiometricCaptureStatusEnum } from '../enum/employee-biometric-capture-status.enum';
import { EmployeeBiometricCaptureTypeEnum } from '../enum/employee-biometric-capture-type.enum';
import { buildAnyCredentialUserVerifyModeCandidates } from '../../../hikvision/helpers/user-verify-mode.helper';
import { decryptStoredFingerprintTemplate } from '../../../hikvision/helpers/fingerprint-template-crypto.helper';

type FingerprintActor = {
  performedByCompanyUserId?: number;
  performedByUserId?: number;
  ipAddress?: string;
  userAgent?: string;
};

const MAX_FINGERPRINTS_PER_EMPLOYEE = 10;

@Injectable()
export class EmployeeBiometricCaptureSessionService {
  constructor(
    @InjectRepository(EmployeeBiometricCaptureSession)
    private readonly sessionRepository: Repository<EmployeeBiometricCaptureSession>,
    @InjectRepository(Employee)
    private readonly employeeRepository: Repository<Employee>,
    @InjectRepository(AttendanceDevice)
    private readonly deviceRepository: Repository<AttendanceDevice>,
    @InjectRepository(EmployeeAccessCredential)
    private readonly credentialRepository: Repository<EmployeeAccessCredential>,
    @InjectRepository(EmployeeDeviceAssignment)
    private readonly assignmentRepository: Repository<EmployeeDeviceAssignment>,
    @InjectRepository(EmployeeDeviceIdentity)
    private readonly identityRepository: Repository<EmployeeDeviceIdentity>,
    private readonly hikvisionAccessControlService: HikvisionAccessControlService,
    private readonly hikvisionUserManagementService: HikvisionUserManagementService,
    private readonly deviceCommandLogService: DeviceCommandLogService,
    private readonly auditLogService: EmployeeDeviceAccessAuditLogService,
  ) {}

  async create(dto: CreateBiometricCaptureSessionDto) {
    const entity = this.sessionRepository.create({
      companyId: dto.company_id,
      branchId: dto.branch_id ?? null,
      employeeId: dto.employee_id ?? null,
      employeeNo: dto.employee_no,
      employeeName: dto.employee_name ?? null,
      deviceId: dto.device_id,
      captureType: dto.capture_type,
      fingerprintId: dto.fingerprint_id ?? null,
      faceId: dto.face_id ?? null,
      cardReaderNo: dto.card_reader_no ?? null,
      status: dto.status ?? EmployeeBiometricCaptureStatusEnum.PENDING,
      expiresAt: dto.expires_at ? new Date(dto.expires_at) : null,
      captureRequestPayload: this.maskSensitivePayload(
        dto.capture_request_payload ?? null,
      ),
      setupRequestPayload: this.maskSensitivePayload(
        dto.setup_request_payload ?? null,
      ),
      performedByCompanyUserId: dto.performed_by_company_user_id ?? null,
      metadata: this.maskSensitivePayload(dto.metadata ?? null),
    });

    return this.map(await this.sessionRepository.save(entity));
  }

  async captureFingerprintForAssignment(
    companyId: number,
    employeeId: number,
    deviceId: number,
    dto: Omit<StartFingerprintCaptureDto, 'device_id'>,
    actor: FingerprintActor = {},
  ) {
    await this.findAssignmentOrFail(companyId, employeeId, deviceId);
    return this.captureFingerprintOnly(
      companyId,
      employeeId,
      {
        ...dto,
        device_id: deviceId,
      },
      actor,
    );
  }

  async createFingerprintForAssignment(
    companyId: number,
    employeeId: number,
    deviceId: number,
    dto: {
      fingerprint_id: string;
      overwrite?: boolean;
    },
    actor: FingerprintActor = {},
  ) {
    await this.findAssignmentOrFail(companyId, employeeId, deviceId);
    return this.createFingerprintOnDeviceFromStoredRecord(
      companyId,
      employeeId,
      deviceId,
      dto,
      actor,
    );
  }

  async modifyFingerprintForAssignment(
    companyId: number,
    employeeId: number,
    deviceId: number,
    fingerprintId: string,
    dto: Omit<SaveCapturedFingerprintDto, 'device_id' | 'fingerprint_id'>,
    actor: FingerprintActor = {},
  ) {
    await this.findAssignmentOrFail(companyId, employeeId, deviceId);
    return this.saveCapturedFingerprint(
      companyId,
      employeeId,
      {
        ...dto,
        device_id: deviceId,
        fingerprint_id: fingerprintId,
        overwrite: dto.overwrite ?? true,
      },
      actor,
    );
  }

  async syncFingerprintForAssignment(
    companyId: number,
    employeeId: number,
    deviceId: number,
    fingerprintId: string,
    dto: Omit<SyncFingerprintDto, 'device_id'> = {},
    actor: FingerprintActor = {},
  ) {
    await this.findAssignmentOrFail(companyId, employeeId, deviceId);
    return this.syncFingerprintToDevice(
      companyId,
      employeeId,
      fingerprintId,
      {
        ...dto,
        device_id: deviceId,
      },
      actor,
    );
  }

  async enableFingerprintForAssignment(
    companyId: number,
    employeeId: number,
    deviceId: number,
    fingerprintId: string,
    actor: FingerprintActor = {},
  ) {
    await this.findAssignmentOrFail(companyId, employeeId, deviceId);
    return this.setFingerprintEnabledState(
      companyId,
      employeeId,
      deviceId,
      fingerprintId,
      true,
      actor,
    );
  }

  async disableFingerprintForAssignment(
    companyId: number,
    employeeId: number,
    deviceId: number,
    fingerprintId: string,
    actor: FingerprintActor = {},
  ) {
    await this.findAssignmentOrFail(companyId, employeeId, deviceId);
    return this.setFingerprintEnabledState(
      companyId,
      employeeId,
      deviceId,
      fingerprintId,
      false,
      actor,
    );
  }

  async deleteFingerprintForAssignment(
    companyId: number,
    employeeId: number,
    deviceId: number,
    fingerprintId: string,
    cardReaderNo = 1,
    actor: FingerprintActor = {},
  ) {
    await this.findAssignmentOrFail(companyId, employeeId, deviceId);
    return this.deleteFingerprint(
      companyId,
      employeeId,
      fingerprintId,
      deviceId,
      true,
      cardReaderNo,
      actor,
    );
  }

  async startFingerprintCapture(
    companyId: number,
    employeeId: number,
    dto: StartFingerprintCaptureDto,
    actor: FingerprintActor = {},
  ) {
    await this.findAssignmentOrFail(companyId, employeeId, dto.device_id);
    return this.captureFingerprintOnly(companyId, employeeId, dto, actor);
  }

  async captureFingerprintOnly(
    companyId: number,
    employeeId: number,
    dto: StartFingerprintCaptureDto,
    actor: FingerprintActor = {},
  ) {
    const employee = await this.findEmployeeOrFail(companyId, employeeId);
    const device = await this.findDeviceOrFail(companyId, dto.device_id);
    const assignment = await this.findAssignmentOrFail(
      companyId,
      employee.id,
      device.id,
    );
    const fingerprintId = this.normalizeFingerprintId(String(dto.finger_no));
    const deviceEmployeeNo = assignment.employeeNo.trim();
    const cardReaderNo = 1;
    await this.assertFingerprintSlotAvailable(
      companyId,
      employee.id,
      fingerprintId.value,
      false,
    );

    const captureXml = `<?xml version="1.0" encoding="UTF-8"?>
<CaptureFingerPrintCond version="2.0" xmlns="http://www.isapi.org/ver20/XMLSchema">
  <fingerNo>${fingerprintId.value}</fingerNo>
</CaptureFingerPrintCond>`;

    const session = await this.sessionRepository.save(
      this.sessionRepository.create({
        companyId,
        branchId: device.branchId ?? null,
        employeeId: employee.id,
        employeeNo: deviceEmployeeNo,
        employeeName: `${employee.first_name} ${employee.last_name}`.trim(),
        deviceId: device.id,
        captureType: EmployeeBiometricCaptureTypeEnum.FINGERPRINT,
        fingerprintId: fingerprintId.value,
        cardReaderNo,
        status: EmployeeBiometricCaptureStatusEnum.CAPTURING,
        startedAt: new Date(),
        expiresAt: new Date(Date.now() + 2 * 60 * 1000),
        captureRequestPayload: {
          endpoint: '/ISAPI/AccessControl/CaptureFingerPrint',
          payload: captureXml,
        },
        performedByCompanyUserId: actor.performedByCompanyUserId ?? null,
      }),
    );

    const captureResponse =
      await this.hikvisionAccessControlService.captureFingerprint(
        companyId,
        device.id,
        captureXml,
      );
    const capture = this.extractFingerprintCapture(captureResponse.parsed);

    if (!captureResponse.ok || !capture.fingerData) {
      const message = captureResponse.ok
        ? 'Fingerprint capture returned no biometric payload'
        : `Capture failed with status ${captureResponse.status}`;
      await this.markFailed(session.id, message, {
        capture_response_payload: this.toObject(captureResponse.parsed),
      });
      throw new BadRequestException(message);
    }
    const capturedFingerData = capture.fingerData;

    // Capture always stores the fingerprint in the backend first so the backend
    // remains the source of truth even when device synchronization is optional.
    await this.saveFingerprintCredential({
      companyId,
      employee,
      deviceEmployeeNo,
      sourceDeviceId: device.id,
      fingerprintId: fingerprintId.value,
      fingerData: capturedFingerData,
      fingerNo: capture.fingerNo,
      fingerPrintQuality: capture.fingerPrintQuality,
      minQuality: 60,
      sessionId: session.id,
      overwrite: false,
      syncStatus: 'CAPTURED',
      userVerifyMode: assignment.userVerifyMode ?? null,
    });

    await this.markSuccess(session.id, {
      capture_response_payload: this.toObject(captureResponse.parsed),
      metadata: {
        fingerprint_id: fingerprintId.value,
        finger_no: capture.fingerNo,
        finger_print_quality: capture.fingerPrintQuality,
        capture_status: 'CAPTURED',
        sync_status: 'CAPTURED',
      },
    });

    let syncStatus = 'NOT_REQUESTED';
    let syncErrorMessage: string | null = null;

    if (dto.sync_to_device) {
      try {
        const syncResult = await this.syncFingerprintToDevice(
          companyId,
          employeeId,
          fingerprintId.value,
          {
            device_id: device.id,
            card_reader_no: cardReaderNo,
          },
          actor,
        );
        syncStatus = this.toSafeString(syncResult.sync_status ?? 'SYNCED');
      } catch (error) {
        syncStatus = 'FAILED';
        syncErrorMessage = (error as Error).message;
      }

      await this.markSuccess(session.id, {
        metadata: {
          fingerprint_id: fingerprintId.value,
          finger_no: capture.fingerNo,
          finger_print_quality: capture.fingerPrintQuality,
          capture_status: 'CAPTURED',
          sync_status: syncStatus,
          sync_error_message: syncErrorMessage,
        },
      });
    }

    const sessionResult = await this.findOne(companyId, session.id);
    const fingerprint = await this.findFingerprintCredentialOrFail(
      companyId,
      employee.id,
      fingerprintId.value,
    );

    return {
      message: dto.sync_to_device
        ? 'Fingerprint captured successfully and device synchronization was processed'
        : 'Fingerprint captured and stored successfully',
      capture_status: 'CAPTURED',
      sync_status: syncStatus,
      sync_error_message: syncErrorMessage,
      session: sessionResult,
      fingerprint: this.mapFingerprintCredential(fingerprint, device.id),
    };
  }

  async createFingerprintOnDeviceFromStoredRecord(
    companyId: number,
    employeeId: number,
    deviceId: number,
    dto: {
      fingerprint_id: string;
      overwrite?: boolean;
    },
    actor: FingerprintActor = {},
  ) {
    const employee = await this.findEmployeeOrFail(companyId, employeeId);
    const device = await this.findDeviceOrFail(companyId, deviceId);
    const assignment = await this.findAssignmentOrFail(
      companyId,
      employee.id,
      device.id,
    );
    const fingerprintRecord =
      await this.findFingerprintCredentialByRecordIdOrFail(
        companyId,
        employee.id,
        dto.fingerprint_id,
      );
    const metadata = this.toObject(fingerprintRecord.metadata);
    const fingerprint = this.toObject(metadata.fingerprint);
    const storedFingerprintId = this.toNullableString(
      fingerprintRecord.fingerprintId ??
        fingerprintRecord.credentialNo ??
        fingerprint.fingerprint_id,
    );
    const storedFingerData = this.toNullableString(fingerprint.finger_data);

    if (!storedFingerprintId) {
      throw new BadRequestException(
        'Stored fingerprint record is missing fingerprint_id',
      );
    }
    if (!storedFingerData) {
      throw new BadRequestException(
        'Stored fingerprint record is missing finger_data',
      );
    }

    const storedQuality = this.toNullableInteger(
      fingerprint.finger_print_quality,
    );
    const storedMinQuality = this.resolveStoredFingerprintMinQuality(metadata);
    this.validateFingerprintQuality(storedQuality, storedMinQuality);

    const cardReaderNo = this.resolveStoredFingerprintCardReaderNo(
      metadata,
      device.id,
      assignment.metadata,
    );

    const syncResult = await this.syncFingerprintToDevice(
      companyId,
      employee.id,
      storedFingerprintId,
      {
        device_id: device.id,
        card_reader_no: cardReaderNo,
      },
      actor,
    );

    return {
      message: 'Stored fingerprint synchronized to device successfully',
      fingerprint_record_id: fingerprintRecord.id,
      overwrite: Boolean(dto.overwrite),
      sync_result: syncResult,
    };
  }

  async saveCapturedFingerprint(
    companyId: number,
    employeeId: number,
    dto: SaveCapturedFingerprintDto,
    actor: FingerprintActor = {},
  ) {
    const employee = await this.findEmployeeOrFail(companyId, employeeId);
    const device = await this.findDeviceOrFail(companyId, dto.device_id);
    const fingerprintId = this.normalizeFingerprintId(dto.fingerprint_id);
    const deviceEmployeeNo = await this.resolveDeviceEmployeeNo(
      companyId,
      employee.id,
      device.id,
    );
    const resolvedUserVerifyMode = await this.resolveFingerprintUserVerifyMode(
      companyId,
      employee.id,
      device.id,
      dto.user_verify_mode,
    );
    this.validateFingerprintQuality(dto.finger_print_quality, dto.min_quality);

    await this.saveFingerprintCredential({
      companyId,
      employee,
      deviceEmployeeNo,
      sourceDeviceId: device.id,
      fingerprintId: fingerprintId.value,
      fingerData: dto.finger_data,
      fingerNo: dto.finger_no ?? fingerprintId.number,
      fingerPrintQuality: dto.finger_print_quality,
      minQuality: dto.min_quality,
      sessionId: null,
      overwrite: Boolean(dto.overwrite),
      syncStatus: 'SAVED',
      userVerifyMode: resolvedUserVerifyMode,
    });

    await this.auditLogService.create({
      company_id: companyId,
      branch_id: device.branchId ?? null,
      employee_id: employee.id,
      employee_no: deviceEmployeeNo,
      employee_name: `${employee.first_name} ${employee.last_name}`.trim(),
      device_id: device.id,
      action: EmployeeDeviceAccessActionEnum.CAPTURE_FINGERPRINT,
      status: EmployeeDeviceAccessAuditStatusEnum.SUCCESS,
      request_payload: {
        fingerprint_id: fingerprintId.value,
        finger_no: dto.finger_no ?? fingerprintId.number,
        finger_print_quality: dto.finger_print_quality,
      },
      performed_by_company_user_id: actor.performedByCompanyUserId ?? null,
      performed_by_user_id: actor.performedByUserId ?? null,
      ip_address: actor.ipAddress ?? null,
      user_agent: actor.userAgent ?? null,
    });

    if (dto.sync_to_device) {
      await this.syncFingerprintToDevice(
        companyId,
        employeeId,
        fingerprintId.value,
        {
          device_id: device.id,
          card_reader_no: dto.card_reader_no,
        },
        actor,
      );
    }

    return this.findEmployeeFingerprints(companyId, employeeId, device.id);
  }

  async syncFingerprintToDevice(
    companyId: number,
    employeeId: number,
    fingerprintIdRaw: string,
    dto: SyncFingerprintDto,
    actor: FingerprintActor = {},
  ) {
    const employee = await this.findEmployeeOrFail(companyId, employeeId);
    const device = await this.findDeviceOrFail(companyId, dto.device_id);
    const fingerprintId = this.normalizeFingerprintId(fingerprintIdRaw);
    const credential = await this.findFingerprintCredentialOrFail(
      companyId,
      employee.id,
      fingerprintId.value,
      device.id,
    );
    const metadata = this.toObject(credential.metadata);
    const fingerprint = this.toObject(metadata.fingerprint);
    const fingerData =
      this.toSafeString(fingerprint.finger_data ?? '') ||
      // Imported from a reader: the template is kept encrypted.
      (decryptStoredFingerprintTemplate(
        this.toObject(metadata.hikvision).encrypted_fingerprint_template,
      ) ??
        '');
    if (!fingerData) {
      throw new BadRequestException(
        'HRMS has no copy of this fingerprint template (it was imported from the reader without one), so it cannot be sent to a reader. If it no longer works, remove it and capture it again.',
      );
    }

    const assignment = await this.findAssignmentOrFail(
      companyId,
      employee.id,
      device.id,
    );
    const deviceEmployeeNo = assignment.employeeNo.trim();
    const cardReaderNo = this.resolveStoredFingerprintCardReaderNo(
      metadata,
      device.id,
      assignment.metadata,
    );
    const resolvedUserVerifyMode =
      await this.resolveConfiguredFingerprintUserVerifyMode(
        companyId,
        device.id,
        assignment.userVerifyMode ?? null,
        metadata,
      );

    if (resolvedUserVerifyMode) {
      const userModeResponse =
        await this.hikvisionAccessControlService.modifyUserInfo(
          companyId,
          device.id,
          {
            UserInfo: {
              employeeNo: deviceEmployeeNo,
              userVerifyMode: resolvedUserVerifyMode,
            },
          },
        );
      if (!userModeResponse.ok) {
        const errorMessage = this.extractDeviceErrorMessage(
          userModeResponse.parsed,
          `Failed to set user_verify_mode on device ${device.id} before fingerprint sync`,
        );
        await this.markFingerprintSyncFailure(
          companyId,
          employee,
          device,
          credential,
          deviceEmployeeNo,
          cardReaderNo,
          errorMessage,
          actor,
        );
        throw new BadRequestException(errorMessage);
      }
    }

    const setupPayload = this.buildFingerprintSetupPayload(
      deviceEmployeeNo,
      fingerprintId.number,
      fingerData,
      cardReaderNo,
    );

    const setupResponse =
      await this.hikvisionAccessControlService.setupFingerprint(
        companyId,
        device.id,
        setupPayload,
      );
    const setupStatus = this.extractFingerprintSetupStatus(
      setupResponse.parsed,
      cardReaderNo,
    );
    const syncStatus =
      setupResponse.ok && setupStatus.success ? 'SYNCED' : 'FAILED';
    const syncErrorMessage = setupResponse.ok
      ? (setupStatus.reason ?? 'Fingerprint upload failed')
      : `Set fingerprint failed with status ${setupResponse.status}`;
    const updatedMetadata = {
      ...metadata,
      fingerprint: {
        ...fingerprint,
        sync_status: syncStatus,
        last_sync_at: new Date().toISOString(),
      },
      device_syncs: this.updateFingerprintDeviceSync(
        this.toObject(metadata.device_syncs),
        device.id,
        {
          device_id: device.id,
          employee_no: deviceEmployeeNo,
          card_reader_no: cardReaderNo,
          enabled: Boolean(
            this.toObject(
              this.toObject(metadata.device_syncs)[String(device.id)],
            ).enabled ?? true,
          ),
          user_verify_mode: resolvedUserVerifyMode,
          sync_status: syncStatus,
          last_synced_at: new Date().toISOString(),
          last_error_message: syncStatus === 'SYNCED' ? null : syncErrorMessage,
        },
      ),
      hikvision: {
        ...this.toObject(metadata.hikvision),
        user_verify_mode: resolvedUserVerifyMode,
      },
      setup_response: this.maskSensitivePayload(
        this.toObject(setupResponse.parsed),
      ),
    };
    credential.metadata = updatedMetadata;
    credential.lastSyncedAt = new Date();
    const saved = await this.credentialRepository.save(credential);

    await this.auditLogService.create({
      company_id: companyId,
      branch_id: device.branchId ?? null,
      employee_id: employee.id,
      employee_no: deviceEmployeeNo,
      employee_name: `${employee.first_name} ${employee.last_name}`.trim(),
      device_id: device.id,
      action: EmployeeDeviceAccessActionEnum.SET_FINGERPRINT,
      status:
        syncStatus === 'SYNCED'
          ? EmployeeDeviceAccessAuditStatusEnum.SUCCESS
          : EmployeeDeviceAccessAuditStatusEnum.FAILED,
      request_payload: setupPayload,
      response_payload: this.toObject(setupResponse.parsed),
      error_message: syncStatus === 'SYNCED' ? null : syncErrorMessage,
      performed_by_company_user_id: actor.performedByCompanyUserId ?? null,
      performed_by_user_id: actor.performedByUserId ?? null,
      ip_address: actor.ipAddress ?? null,
      user_agent: actor.userAgent ?? null,
    });

    if (syncStatus !== 'SYNCED') {
      throw new BadRequestException(syncErrorMessage);
    }

    return this.mapFingerprintCredential(saved, device.id);
  }

  async findEmployeeFingerprints(
    companyId: number,
    employeeId: number,
    deviceId?: number,
  ) {
    const employee = await this.findEmployeeOrFail(companyId, employeeId);
    const qb = this.credentialRepository
      .createQueryBuilder('credential')
      .where('credential.company_id = :companyId', { companyId })
      .andWhere('credential.employee_id = :employeeId', {
        employeeId: employee.id,
      })
      .andWhere('credential.credential_type = :type', {
        type: EmployeeAccessCredentialTypeEnum.FINGERPRINT,
      })
      .andWhere('credential.credential_status != :deleted', {
        deleted: EmployeeAccessCredentialStatusEnum.DELETED,
      });

    const rows = await qb.orderBy('credential.created_at', 'DESC').getMany();
    return rows
      .filter((row) => {
        if (!deviceId) {
          return true;
        }

        const metadata = this.toObject(row.metadata);
        const deviceSyncs = this.toObject(metadata.device_syncs);
        return (
          row.deviceId === deviceId || Boolean(deviceSyncs[String(deviceId)])
        );
      })
      .map((row) => this.mapFingerprintCredential(row, deviceId));
  }

  async deleteFingerprint(
    companyId: number,
    employeeId: number,
    fingerprintIdRaw: string,
    deviceId: number,
    deleteFromDevice: boolean,
    cardReaderNo = 1,
    actor: FingerprintActor = {},
  ) {
    const employee = await this.findEmployeeOrFail(companyId, employeeId);
    const device = await this.findDeviceOrFail(companyId, deviceId);
    const fingerprintId = this.normalizeFingerprintId(fingerprintIdRaw);
    const credential = await this.findFingerprintCredentialOrFail(
      companyId,
      employee.id,
      fingerprintId.value,
      device.id,
    );

    let responsePayload: Record<string, unknown> | null = null;
    const deviceEmployeeNo = await this.resolveDeviceEmployeeNo(
      companyId,
      employee.id,
      device.id,
    );
    if (deleteFromDevice) {
      const payload = this.buildFingerprintDeletePayload(
        deviceEmployeeNo,
        fingerprintId.number,
        cardReaderNo,
      );
      const response =
        await this.hikvisionAccessControlService.deleteFingerprint(
          companyId,
          device.id,
          payload,
        );
      responsePayload = this.toObject(response.parsed);
      const deleteStatus = this.extractFingerprintSetupStatus(
        response.parsed,
        cardReaderNo,
      );
      const hasDeviceStatusList = deleteStatus.cardReaderRecvStatus !== null;
      if (!response.ok || (hasDeviceStatusList && !deleteStatus.success)) {
        const reason = response.ok
          ? (deleteStatus.reason ?? 'Delete fingerprint failed')
          : this.extractDeviceErrorMessage(
              response.parsed,
              `Delete fingerprint failed with status ${response.status}`,
            );
        throw new BadRequestException(reason);
      }
    }

    const metadata = this.toObject(credential.metadata);
    const fingerprint = this.toObject(metadata.fingerprint);
    const deviceSyncs = this.toObject(metadata.device_syncs);
    credential.metadata = {
      ...metadata,
      fingerprint: {
        ...fingerprint,
        sync_status: 'DELETED',
        deleted_at: new Date().toISOString(),
        last_updated_at: new Date().toISOString(),
      },
      device_syncs: this.updateFingerprintDeviceSync(deviceSyncs, device.id, {
        device_id: device.id,
        employee_no: deviceEmployeeNo,
        enabled: false,
        sync_status: 'DELETED',
        deleted_at: new Date().toISOString(),
        last_synced_at: new Date().toISOString(),
        card_reader_no: cardReaderNo,
      }),
      delete_response: responsePayload,
    };
    credential.lastSyncedAt = new Date();
    const saved = await this.credentialRepository.save(credential);

    await this.auditLogService.create({
      company_id: companyId,
      branch_id: device.branchId ?? null,
      employee_id: employee.id,
      employee_no: deviceEmployeeNo,
      employee_name: `${employee.first_name} ${employee.last_name}`.trim(),
      device_id: device.id,
      action: EmployeeDeviceAccessActionEnum.DELETE_FINGERPRINT,
      status: EmployeeDeviceAccessAuditStatusEnum.SUCCESS,
      request_payload: {
        fingerprint_id: fingerprintId.value,
        delete_from_device: deleteFromDevice,
        card_reader_no: cardReaderNo,
      },
      response_payload: responsePayload,
      performed_by_company_user_id: actor.performedByCompanyUserId ?? null,
      performed_by_user_id: actor.performedByUserId ?? null,
      ip_address: actor.ipAddress ?? null,
      user_agent: actor.userAgent ?? null,
    });

    return this.mapFingerprintCredential(saved, device.id);
  }

  async findAll(companyId: number, query: QueryBiometricCaptureSessionDto) {
    const {
      branchId,
      deviceId,
      employeeId,
      employeeNo,
      captureType,
      status,
      dateFrom,
      dateTo,
      page = 1,
      limit = 20,
    } = query;

    const qb = this.sessionRepository
      .createQueryBuilder('session')
      .where('session.company_id = :companyId', { companyId });

    if (branchId) qb.andWhere('session.branch_id = :branchId', { branchId });
    if (deviceId) qb.andWhere('session.device_id = :deviceId', { deviceId });
    if (employeeId)
      qb.andWhere('session.employee_id = :employeeId', { employeeId });
    if (employeeNo?.trim())
      qb.andWhere('session.employee_no = :employeeNo', {
        employeeNo: employeeNo.trim(),
      });
    if (captureType)
      qb.andWhere('session.capture_type = :captureType', { captureType });
    if (status) qb.andWhere('session.status = :status', { status });
    if (dateFrom)
      qb.andWhere('session.created_at >= :dateFrom', {
        dateFrom: new Date(dateFrom),
      });
    if (dateTo)
      qb.andWhere('session.created_at <= :dateTo', {
        dateTo: new Date(dateTo),
      });

    const [items, total] = await qb
      .orderBy('session.created_at', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();

    return {
      data: items.map((item) => this.map(item)),
      meta: buildPaginationMeta(total, items.length, limit, page),
    };
  }

  async findOne(companyId: number, id: number) {
    const row = await this.sessionRepository.findOne({
      where: { id, companyId },
    });
    if (!row) {
      throw new NotFoundException('Biometric capture session not found');
    }

    return this.map(row);
  }

  async cancel(companyId: number, id: number) {
    const row = await this.sessionRepository.findOne({
      where: { id, companyId },
    });
    if (!row) {
      throw new NotFoundException('Biometric capture session not found');
    }

    if (
      row.status === EmployeeBiometricCaptureStatusEnum.SUCCESS ||
      row.status === EmployeeBiometricCaptureStatusEnum.FAILED
    ) {
      return this.map(row);
    }

    row.status = EmployeeBiometricCaptureStatusEnum.CANCELLED;
    row.completedAt = new Date();
    await this.sessionRepository.save(row);
    return this.map(row);
  }

  async markSuccess(
    id: number,
    input: {
      capture_response_payload?: Record<string, unknown> | null;
      setup_request_payload?: Record<string, unknown> | null;
      setup_response_payload?: Record<string, unknown> | null;
      metadata?: Record<string, unknown> | null;
    } = {},
  ) {
    const row = await this.sessionRepository.findOne({ where: { id } });
    if (!row) {
      throw new NotFoundException('Biometric capture session not found');
    }

    row.status = EmployeeBiometricCaptureStatusEnum.SUCCESS;
    row.completedAt = new Date();
    row.captureResponsePayload = this.maskSensitivePayload(
      input.capture_response_payload ?? row.captureResponsePayload ?? null,
    );
    row.setupRequestPayload = this.maskSensitivePayload(
      input.setup_request_payload ?? row.setupRequestPayload ?? null,
    );
    row.setupResponsePayload = this.maskSensitivePayload(
      input.setup_response_payload ?? row.setupResponsePayload ?? null,
    );
    row.metadata = this.maskSensitivePayload({
      ...(row.metadata ?? {}),
      ...(input.metadata ?? {}),
    });
    row.errorMessage = null;
    await this.sessionRepository.save(row);
    return this.map(row);
  }

  async markFailed(
    id: number,
    errorMessage: string,
    input: {
      capture_response_payload?: Record<string, unknown> | null;
      setup_request_payload?: Record<string, unknown> | null;
      setup_response_payload?: Record<string, unknown> | null;
    } = {},
  ) {
    const row = await this.sessionRepository.findOne({ where: { id } });
    if (!row) {
      throw new NotFoundException('Biometric capture session not found');
    }

    row.status = EmployeeBiometricCaptureStatusEnum.FAILED;
    row.completedAt = new Date();
    row.errorMessage = errorMessage;
    row.captureResponsePayload = this.maskSensitivePayload(
      input.capture_response_payload ?? row.captureResponsePayload ?? null,
    );
    row.setupRequestPayload = this.maskSensitivePayload(
      input.setup_request_payload ?? row.setupRequestPayload ?? null,
    );
    row.setupResponsePayload = this.maskSensitivePayload(
      input.setup_response_payload ?? row.setupResponsePayload ?? null,
    );
    await this.sessionRepository.save(row);
    return this.map(row);
  }

  async update(id: number, dto: UpdateBiometricCaptureSessionDto) {
    const row = await this.sessionRepository.findOne({ where: { id } });
    if (!row) {
      throw new NotFoundException('Biometric capture session not found');
    }

    if (dto.status !== undefined) row.status = dto.status;
    if (dto.capture_response_payload !== undefined) {
      row.captureResponsePayload = this.maskSensitivePayload(
        dto.capture_response_payload ?? null,
      );
    }
    if (dto.setup_response_payload !== undefined) {
      row.setupResponsePayload = this.maskSensitivePayload(
        dto.setup_response_payload ?? null,
      );
    }
    if (dto.error_message !== undefined)
      row.errorMessage = dto.error_message ?? null;
    if (dto.metadata !== undefined) {
      row.metadata = this.maskSensitivePayload({
        ...(row.metadata ?? {}),
        ...(dto.metadata ?? {}),
      });
    }
    await this.sessionRepository.save(row);
    return this.map(row);
  }

  maskSensitivePayload<T>(payload: T): T {
    if (payload === null || payload === undefined) {
      return payload;
    }

    const sensitiveKeys = new Set([
      'api_password',
      'password',
      'pin_password',
      'fingerprint',
      'fingerprintdata',
      'biometricdata',
      'face_data',
      'raw_biometric_data',
      'capturedfingerprint',
      'fingertemplate',
      'fingerdata',
    ]);

    const recurse = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map((item) => recurse(item));
      if (!value || typeof value !== 'object') return value;

      const input = value as Record<string, unknown>;
      const output: Record<string, unknown> = {};
      for (const [key, raw] of Object.entries(input)) {
        const normalized = key.toLowerCase();
        if (sensitiveKeys.has(normalized)) {
          output[key] = '***MASKED***';
          continue;
        }
        output[key] = recurse(raw);
      }
      return output;
    };

    return recurse(payload) as T;
  }

  private async markFingerprintSyncFailure(
    companyId: number,
    employee: Employee,
    device: AttendanceDevice,
    credential: EmployeeAccessCredential,
    deviceEmployeeNo: string,
    cardReaderNo: number,
    errorMessage: string,
    actor: FingerprintActor,
  ) {
    const metadata = this.toObject(credential.metadata);
    const fingerprint = this.toObject(metadata.fingerprint);
    const deviceSyncs = this.toObject(metadata.device_syncs);
    const existingDeviceSync = this.toObject(deviceSyncs[String(device.id)]);
    const effectiveUserVerifyMode =
      this.toNullableString(existingDeviceSync.user_verify_mode) ??
      this.toNullableString(this.toObject(metadata.hikvision).user_verify_mode);

    credential.metadata = {
      ...metadata,
      fingerprint: {
        ...fingerprint,
        sync_status: 'FAILED',
        last_sync_at: new Date().toISOString(),
      },
      device_syncs: this.updateFingerprintDeviceSync(deviceSyncs, device.id, {
        device_id: device.id,
        employee_no: deviceEmployeeNo,
        card_reader_no: cardReaderNo,
        enabled: Boolean(existingDeviceSync.enabled ?? true),
        user_verify_mode: effectiveUserVerifyMode,
        sync_status: 'FAILED',
        last_synced_at: new Date().toISOString(),
        last_error_message: errorMessage,
      }),
    };
    credential.lastSyncedAt = new Date();
    const saved = await this.credentialRepository.save(credential);

    await this.auditLogService.create({
      company_id: companyId,
      branch_id: device.branchId ?? null,
      employee_id: employee.id,
      employee_no: deviceEmployeeNo,
      employee_name: `${employee.first_name} ${employee.last_name}`.trim(),
      device_id: device.id,
      action: EmployeeDeviceAccessActionEnum.SET_FINGERPRINT,
      status: EmployeeDeviceAccessAuditStatusEnum.FAILED,
      request_payload: {
        fingerprint_id: credential.fingerprintId ?? credential.credentialNo,
        card_reader_no: cardReaderNo,
      },
      response_payload: null,
      error_message: errorMessage,
      performed_by_company_user_id: actor.performedByCompanyUserId ?? null,
      performed_by_user_id: actor.performedByUserId ?? null,
      ip_address: actor.ipAddress ?? null,
      user_agent: actor.userAgent ?? null,
    });

    return saved;
  }

  private async resolveConfiguredFingerprintUserVerifyMode(
    companyId: number,
    deviceId: number,
    assignmentUserVerifyMode: string | null,
    metadata: Record<string, unknown>,
    explicitUserVerifyMode?: string | null,
  ): Promise<string | null> {
    const configuredMode =
      this.toNullableString(explicitUserVerifyMode) ??
      this.toNullableString(
        this.toObject(metadata.hikvision).user_verify_mode,
      ) ??
      this.toNullableString(assignmentUserVerifyMode);

    if (!configuredMode) {
      return null;
    }

    return this.hikvisionUserManagementService.resolveSupportedUserVerifyMode(
      companyId,
      deviceId,
      configuredMode,
      [configuredMode],
      'fingerprint synchronization',
    );
  }

  private async linkSuccessfulFingerprintToCredential(
    companyId: number,
    employee: Employee,
    deviceId: number,
    fingerprintId: string,
    sessionId: number,
    setupResponsePayload: Record<string, unknown>,
    fingerData: string,
    fingerPrintQuality: number | null,
    syncStatus: string,
  ) {
    const deviceEmployeeNo = await this.resolveDeviceEmployeeNo(
      companyId,
      employee.id,
      deviceId,
    );
    const credential = await this.saveFingerprintCredential({
      companyId,
      employee,
      deviceEmployeeNo,
      sourceDeviceId: deviceId,
      fingerprintId,
      fingerData,
      fingerNo: Number(fingerprintId),
      fingerPrintQuality,
      minQuality: 60,
      sessionId,
      overwrite: true,
      syncStatus,
      userVerifyMode: null,
    });

    credential.metadata = {
      ...this.toObject(credential.metadata),
      device_syncs: this.updateFingerprintDeviceSync(
        this.toObject(this.toObject(credential.metadata).device_syncs),
        deviceId,
        {
          device_id: deviceId,
          employee_no: deviceEmployeeNo,
          enabled: true,
          sync_status: syncStatus,
          card_reader_no: 1,
          last_synced_at: new Date().toISOString(),
        },
      ),
      setup_response: this.maskSensitivePayload(setupResponsePayload),
    };

    await this.credentialRepository.save(credential);
  }

  private async saveFingerprintCredential(input: {
    companyId: number;
    employee: Employee;
    deviceEmployeeNo: string;
    sourceDeviceId: number;
    fingerprintId: string;
    fingerData: string;
    fingerNo: number | null;
    fingerPrintQuality: number | null;
    minQuality?: number | null;
    sessionId: number | null;
    overwrite: boolean;
    syncStatus: string;
    userVerifyMode: string | null | undefined;
  }) {
    const fingerData = input.fingerData.trim();
    if (!fingerData) {
      throw new BadRequestException('fingerData is required');
    }

    await this.assertFingerprintSlotAvailable(
      input.companyId,
      input.employee.id,
      input.fingerprintId,
      input.overwrite,
    );

    let credential = await this.findFingerprintCredential(
      input.companyId,
      input.employee.id,
      input.fingerprintId,
    );

    if (!credential) {
      credential = this.credentialRepository.create({
        companyId: input.companyId,
        employeeId: input.employee.id,
        employeeNo: input.deviceEmployeeNo,
        deviceId: input.sourceDeviceId,
        credentialType: EmployeeAccessCredentialTypeEnum.FINGERPRINT,
        credentialNo: input.fingerprintId,
        credentialStatus: EmployeeAccessCredentialStatusEnum.ACTIVE,
        source: EmployeeAccessCredentialSourceEnum.DEVICE_SYNC,
      });
    }

    credential.employeeNo = input.deviceEmployeeNo;
    credential.deviceId = credential.deviceId ?? input.sourceDeviceId;
    credential.credentialNo = input.fingerprintId;
    credential.fingerprintId = input.fingerprintId;
    credential.fingerprintCount = 1;
    credential.hasFingerprint = true;
    credential.passwordSet = Boolean(credential.passwordSet);
    credential.lastSyncedAt = new Date();
    credential.credentialStatus = EmployeeAccessCredentialStatusEnum.ACTIVE;
    const existingMetadata = this.toObject(credential.metadata);
    const existingFingerprint = this.toObject(existingMetadata.fingerprint);
    const existingDeviceSyncs = this.toObject(existingMetadata.device_syncs);
    const existingHikvision = this.toObject(existingMetadata.hikvision);
    credential.metadata = {
      ...existingMetadata,
      fingerprint: {
        ...existingFingerprint,
        last_capture_session_id: input.sessionId,
        fingerprint_id: input.fingerprintId,
        finger_no: input.fingerNo,
        finger_print_quality: input.fingerPrintQuality,
        min_quality: input.minQuality ?? existingFingerprint.min_quality ?? 60,
        finger_data: fingerData,
        is_enabled: true,
        sync_status: input.syncStatus,
        last_updated_at: new Date().toISOString(),
      },
      hikvision: {
        ...existingHikvision,
        user_verify_mode:
          this.toNullableString(input.userVerifyMode) ??
          this.toNullableString(existingHikvision.user_verify_mode),
      },
      // One backend fingerprint record can be synchronized to many devices, so
      // device-specific employee numbers and sync states live under device_syncs.
      device_syncs: this.updateFingerprintDeviceSync(
        existingDeviceSyncs,
        input.sourceDeviceId,
        {
          device_id: input.sourceDeviceId,
          employee_no: input.deviceEmployeeNo,
          enabled: true,
          sync_status: input.syncStatus,
          user_verify_mode: this.toNullableString(input.userVerifyMode),
          last_updated_at: new Date().toISOString(),
        },
      ),
    };

    return this.credentialRepository.save(credential);
  }

  private async assertFingerprintSlotAvailable(
    companyId: number,
    employeeId: number,
    fingerprintId: string,
    overwrite: boolean,
  ) {
    const existing = await this.findFingerprintCredential(
      companyId,
      employeeId,
      fingerprintId,
    );

    if (existing && !overwrite) {
      throw new BadRequestException(
        `Fingerprint slot ${fingerprintId} already exists for this employee`,
      );
    }

    if (!existing) {
      const count = await this.countActiveEmployeeFingerprints(
        companyId,
        employeeId,
      );
      if (count >= MAX_FINGERPRINTS_PER_EMPLOYEE) {
        throw new BadRequestException(
          `An employee can have at most ${MAX_FINGERPRINTS_PER_EMPLOYEE} saved fingerprints`,
        );
      }
    }
  }

  private async findFingerprintCredentialOrFail(
    companyId: number,
    employeeId: number,
    fingerprintId: string,
    deviceId?: number,
  ) {
    const credential =
      (await this.findFingerprintCredential(
        companyId,
        employeeId,
        fingerprintId,
      )) ??
      (await this.findImportedFingerprintCredential(
        companyId,
        employeeId,
        fingerprintId,
        deviceId,
      ));

    if (!credential) {
      throw new NotFoundException('Fingerprint credential not found');
    }

    return credential;
  }

  private async findFingerprintCredentialByRecordIdOrFail(
    companyId: number,
    employeeId: number,
    fingerprintRecordId: string,
  ) {
    const parsedId = Number(fingerprintRecordId);
    if (!Number.isInteger(parsedId) || parsedId < 1) {
      throw new BadRequestException(
        'fingerprint_id must be a valid fingerprint record id',
      );
    }

    const credential = await this.credentialRepository.findOne({
      where: {
        id: parsedId,
        companyId,
        employeeId,
        credentialType: EmployeeAccessCredentialTypeEnum.FINGERPRINT,
      },
    });

    if (
      !credential ||
      credential.credentialStatus === EmployeeAccessCredentialStatusEnum.DELETED
    ) {
      throw new NotFoundException('Fingerprint record not found');
    }

    return credential;
  }

  private resolveStoredFingerprintMinQuality(
    metadata: Record<string, unknown>,
  ) {
    const fingerprint = this.toObject(metadata.fingerprint);
    const storedMinQuality = this.toNullableInteger(fingerprint.min_quality);
    return storedMinQuality ?? 60;
  }

  private resolveStoredFingerprintCardReaderNo(
    fingerprintMetadata: Record<string, unknown>,
    deviceId: number,
    assignmentMetadata?: Record<string, unknown> | null,
  ) {
    const deviceSync = this.toObject(
      this.toObject(fingerprintMetadata.device_syncs)[String(deviceId)],
    );
    const assignmentHikvision = this.toObject(
      this.toObject(assignmentMetadata).hikvision,
    );
    const cardReaderNo = this.toNullableInteger(
      deviceSync.card_reader_no ?? assignmentHikvision.card_reader_no,
    );
    return cardReaderNo ?? 1;
  }

  private buildFingerprintSetupPayload(
    employeeNo: string,
    fingerprintId: number,
    fingerData: string,
    cardReaderNo: number,
  ) {
    return {
      FingerPrintCfg: {
        employeeNo,
        enableCardReader: [cardReaderNo],
        fingerPrintID: fingerprintId,
        fingerType: 'normalFP',
        fingerData,
        checkEmployeeNo: true,
      },
    };
  }

  private buildFingerprintDeletePayload(
    employeeNo: string,
    fingerprintId: number,
    cardReaderNo: number,
  ) {
    return {
      FingerPrintDelete: {
        mode: 'byEmployeeNo',
        EmployeeNoDetail: {
          employeeNo,
          enableCardReader: [cardReaderNo],
          fingerPrintID: [fingerprintId],
        },
      },
    };
  }

  private async setFingerprintEnabledState(
    companyId: number,
    employeeId: number,
    deviceId: number,
    fingerprintIdRaw: string,
    enabled: boolean,
    actor: FingerprintActor,
  ) {
    const employee = await this.findEmployeeOrFail(companyId, employeeId);
    const device = await this.findDeviceOrFail(companyId, deviceId);
    const fingerprintId = this.normalizeFingerprintId(fingerprintIdRaw);
    const credential = await this.findFingerprintCredentialOrFail(
      companyId,
      employee.id,
      fingerprintId.value,
      device.id,
    );
    const deviceEmployeeNo = await this.resolveDeviceEmployeeNo(
      companyId,
      employee.id,
      device.id,
    );
    const metadata = this.toObject(credential.metadata);
    const fingerprint = this.toObject(metadata.fingerprint);
    const deviceSyncs = this.toObject(metadata.device_syncs);

    credential.metadata = {
      ...metadata,
      fingerprint: {
        ...fingerprint,
        is_enabled: enabled,
        last_updated_at: new Date().toISOString(),
      },
      device_syncs: this.updateFingerprintDeviceSync(deviceSyncs, device.id, {
        device_id: device.id,
        employee_no: deviceEmployeeNo,
        enabled,
        sync_status: this.toSafeString(
          this.toObject(deviceSyncs[String(device.id)]).sync_status ??
            fingerprint.sync_status ??
            'SAVED',
        ),
        last_updated_at: new Date().toISOString(),
      }),
    };

    const saved = await this.credentialRepository.save(credential);

    await this.auditLogService.create({
      company_id: companyId,
      branch_id: device.branchId ?? null,
      employee_id: employee.id,
      employee_no: deviceEmployeeNo,
      employee_name: `${employee.first_name} ${employee.last_name}`.trim(),
      device_id: device.id,
      action: EmployeeDeviceAccessActionEnum.SET_FINGERPRINT,
      status: EmployeeDeviceAccessAuditStatusEnum.SUCCESS,
      request_payload: {
        fingerprint_id: fingerprintId.value,
        enabled,
      },
      response_payload: null,
      performed_by_company_user_id: actor.performedByCompanyUserId ?? null,
      performed_by_user_id: actor.performedByUserId ?? null,
      ip_address: actor.ipAddress ?? null,
      user_agent: actor.userAgent ?? null,
    });

    return this.mapFingerprintCredential(saved, device.id);
  }

  private async findFingerprintCredential(
    companyId: number,
    employeeId: number,
    fingerprintId: string,
  ) {
    return this.credentialRepository
      .createQueryBuilder('credential')
      .where('credential.company_id = :companyId', { companyId })
      .andWhere('credential.employee_id = :employeeId', { employeeId })
      .andWhere('credential.credential_type = :type', {
        type: EmployeeAccessCredentialTypeEnum.FINGERPRINT,
      })
      .andWhere('credential.credential_no = :fingerprintId', { fingerprintId })
      .andWhere('credential.credential_status != :deleted', {
        deleted: EmployeeAccessCredentialStatusEnum.DELETED,
      })
      .orderBy('credential.created_at', 'ASC')
      .getOne();
  }

  /**
   * Fingerprints imported from a reader are stored with credential_no
   * "<fingerprintId>:<cardReaderNo>" and the finger number in fingerprint_id,
   * so findFingerprintCredential (credential_no only) does not see them.
   */
  private async findImportedFingerprintCredential(
    companyId: number,
    employeeId: number,
    fingerprintId: string,
    deviceId?: number,
  ) {
    const query = this.credentialRepository
      .createQueryBuilder('credential')
      .where('credential.company_id = :companyId', { companyId })
      .andWhere('credential.employee_id = :employeeId', { employeeId })
      .andWhere('credential.credential_type = :type', {
        type: EmployeeAccessCredentialTypeEnum.FINGERPRINT,
      })
      .andWhere('credential.fingerprint_id = :fingerprintId', { fingerprintId })
      .andWhere('credential.credential_status != :deleted', {
        deleted: EmployeeAccessCredentialStatusEnum.DELETED,
      });
    if (deviceId !== undefined) {
      // Prefer the reader the action is for.
      query
        .addSelect(
          'CASE WHEN credential.device_id = :deviceId THEN 0 ELSE 1 END',
          'device_rank',
        )
        .setParameter('deviceId', deviceId)
        .orderBy('device_rank', 'ASC')
        .addOrderBy('credential.created_at', 'ASC');
    } else {
      query.orderBy('credential.created_at', 'ASC');
    }
    return query.getOne();
  }

  private async countActiveEmployeeFingerprints(
    companyId: number,
    employeeId: number,
  ) {
    const raw = await this.credentialRepository
      .createQueryBuilder('credential')
      .select('COUNT(credential.id)', 'count')
      .where('credential.company_id = :companyId', { companyId })
      .andWhere('credential.employee_id = :employeeId', { employeeId })
      .andWhere('credential.credential_type = :type', {
        type: EmployeeAccessCredentialTypeEnum.FINGERPRINT,
      })
      .andWhere('credential.credential_status != :deleted', {
        deleted: EmployeeAccessCredentialStatusEnum.DELETED,
      })
      .getRawOne<{ count?: string }>();

    return Number(raw?.count ?? 0);
  }

  private updateFingerprintDeviceSync(
    existing: Record<string, unknown>,
    deviceId: number,
    patch: Record<string, unknown>,
  ) {
    const key = String(deviceId);
    return {
      ...existing,
      [key]: {
        ...this.toObject(existing[key]),
        ...patch,
      },
    };
  }

  private async findAssignmentOrFail(
    companyId: number,
    employeeId: number,
    deviceId: number,
  ) {
    const assignment = await this.assignmentRepository.findOne({
      where: { companyId, employeeId, deviceId },
      select: ['id', 'employeeNo', 'userVerifyMode'],
    });

    if (!assignment) {
      throw new NotFoundException(
        `Employee ${employeeId} is not assigned to device ${deviceId}`,
      );
    }

    return assignment;
  }

  private async resolveFingerprintUserVerifyMode(
    companyId: number,
    employeeId: number,
    deviceId: number,
    explicitUserVerifyMode?: string | null,
  ): Promise<string> {
    const credentials = await this.credentialRepository.find({
      where: [
        { companyId, employeeId, deviceId },
        { companyId, employeeId, deviceId: IsNull() },
      ],
    });

    const activeCredentials = credentials.filter(
      (credential) =>
        credential.credentialStatus ===
        EmployeeAccessCredentialStatusEnum.ACTIVE,
    );
    const hasPassword = activeCredentials.some(
      (credential) =>
        (credential.credentialType ===
          EmployeeAccessCredentialTypeEnum.PASSWORD ||
          credential.credentialType === EmployeeAccessCredentialTypeEnum.PIN) &&
        Boolean(credential.pinPassword?.trim()),
    );
    const hasCard = activeCredentials.some(
      (credential) =>
        credential.credentialType === EmployeeAccessCredentialTypeEnum.CARD &&
        Boolean(credential.cardNo?.trim()),
    );

    return this.hikvisionUserManagementService.resolveSupportedUserVerifyMode(
      companyId,
      deviceId,
      explicitUserVerifyMode,
      this.buildFingerprintUserVerifyModeCandidates(hasPassword, hasCard),
      'fingerprint synchronization',
    );
  }

  private buildFingerprintUserVerifyModeCandidates(
    hasPassword: boolean,
    hasCard: boolean,
  ): string[] {
    return buildAnyCredentialUserVerifyModeCandidates(
      hasPassword,
      true,
      hasCard,
    );
  }

  private extractFingerprintSetupStatus(
    payload: unknown,
    cardReaderNo: number,
  ) {
    const root = this.toObject(payload);
    const status = this.toObject(root.FingerPrintStatus ?? root);
    const statusList = Array.isArray(status.StatusList)
      ? status.StatusList
      : [];
    const row =
      statusList
        .map((item) => this.toObject(item))
        .find((item) => Number(item.id ?? cardReaderNo) === cardReaderNo) ??
      this.toObject(statusList[0]);
    const rawStatus = row.cardReaderRecvStatus ?? row.status;
    const cardReaderRecvStatus =
      rawStatus === undefined || rawStatus === null ? null : Number(rawStatus);
    const success = cardReaderRecvStatus === 1;

    return {
      success,
      cardReaderRecvStatus,
      reason: success
        ? null
        : `Fingerprint upload failed for card reader ${cardReaderNo} with status ${cardReaderRecvStatus || 'unknown'}`,
    };
  }

  private extractDeviceErrorMessage(payload: unknown, fallback: string) {
    const data = this.toObject(payload);
    const candidates = [
      data.errorMsg,
      data.errorMessage,
      data.statusString,
      data.subStatusCode,
      this.toObject(data.ResponseStatus).statusString,
      this.toObject(data.ResponseStatus).subStatusCode,
    ];
    const detail = candidates
      .filter(
        (item): item is string =>
          typeof item === 'string' && item.trim().length > 0,
      )
      .join(' - ');

    return detail ? `${fallback}: ${detail}` : fallback;
  }

  private normalizeFingerprintId(value?: string | null) {
    const fingerprintId = (value ?? '1').trim() || '1';
    const fingerprintIdNumber = Number(fingerprintId);
    if (!Number.isInteger(fingerprintIdNumber) || fingerprintIdNumber < 1) {
      throw new BadRequestException(
        'fingerprint_id must be a positive integer value',
      );
    }

    return { value: fingerprintId, number: fingerprintIdNumber };
  }

  private validateFingerprintQuality(
    quality: number | null,
    minQuality?: number,
  ) {
    const threshold = minQuality ?? 60;
    if (quality === null || !Number.isFinite(quality)) {
      throw new BadRequestException(
        'Fingerprint quality is missing from capture response',
      );
    }
    if (quality < threshold) {
      throw new BadRequestException(
        `Poor fingerprint quality: ${quality}. Minimum required quality is ${threshold}`,
      );
    }
  }

  private async findDeviceOrFail(companyId: number, deviceId: number) {
    const device = await this.deviceRepository.findOne({
      where: { id: deviceId, companyId },
    });
    if (!device) {
      throw new NotFoundException('Device not found');
    }
    return device;
  }

  private mapFingerprintCredential(
    item: EmployeeAccessCredential,
    deviceId?: number,
  ) {
    const metadata = this.toObject(item.metadata);
    const fingerprint = this.toObject(metadata.fingerprint);
    const deviceSyncs = this.toObject(metadata.device_syncs);
    const scopedDeviceSync = deviceId
      ? this.toObject(deviceSyncs[String(deviceId)])
      : {};
    const activeDeviceSyncs = Object.values(deviceSyncs)
      .map((value) => this.toObject(value))
      .filter((value) => value.sync_status !== 'DELETED');

    return {
      id: item.id,
      company_id: item.companyId,
      employee_id: item.employeeId,
      employee_no:
        this.toSafeString(
          scopedDeviceSync.employee_no ?? item.employeeNo ?? '',
        ) || null,
      device_id: deviceId ?? item.deviceId,
      source_device_id: item.deviceId,
      fingerprint_id: item.fingerprintId ?? item.credentialNo,
      finger_no: fingerprint.finger_no ?? null,
      finger_type: 'normalFP',
      finger_print_quality: fingerprint.finger_print_quality ?? null,
      has_fingerprint: item.hasFingerprint,
      user_verify_mode:
        this.toNullableString(scopedDeviceSync.user_verify_mode) ??
        this.toNullableString(
          this.toObject(metadata.hikvision).user_verify_mode,
        ),
      enabled: Boolean(
        scopedDeviceSync.enabled ?? fingerprint.is_enabled ?? true,
      ),
      sync_status:
        scopedDeviceSync.sync_status ?? fingerprint.sync_status ?? null,
      synced_device_ids: activeDeviceSyncs
        .map((value) => Number(value.device_id))
        .filter((value) => Number.isInteger(value) && value > 0),
      last_synced_at: item.lastSyncedAt,
      created_at: item.createdAt,
      updated_at: item.updatedAt,
    };
  }

  private async findEmployeeOrFail(
    companyId: number,
    employeeId: number,
  ): Promise<Employee> {
    const employee = await this.employeeRepository
      .createQueryBuilder('employee')
      .innerJoin(
        CompanyUser,
        'companyUser',
        'companyUser.id = employee.company_user_id',
      )
      .where('employee.id = :employeeId', { employeeId })
      .andWhere('companyUser.company_id = :companyId', { companyId })
      .getOne();

    if (!employee) {
      throw new NotFoundException('Employee not found for active company');
    }

    return employee;
  }

  private async resolveDeviceEmployeeNo(
    companyId: number,
    employeeId: number,
    deviceId: number,
  ): Promise<string> {
    const assignment = await this.assignmentRepository.findOne({
      where: { companyId, employeeId, deviceId },
      select: ['employeeNo'],
    });

    const assignmentEmployeeNo = assignment?.employeeNo?.trim();
    if (assignmentEmployeeNo) {
      return assignmentEmployeeNo;
    }

    const identity = await this.identityRepository.findOne({
      where: { companyId, employeeId, deviceId, isActive: true },
      select: ['employeeNo'],
      order: { updatedAt: 'DESC' },
    });

    const identityEmployeeNo = identity?.employeeNo?.trim();
    if (identityEmployeeNo) {
      return identityEmployeeNo;
    }

    throw new NotFoundException(
      `Employee ${employeeId} does not have a Hikvision employee number for device ${deviceId}`,
    );
  }

  private extractFingerprintCapture(payload: unknown): {
    fingerData: string | null;
    fingerNo: number | null;
    fingerPrintQuality: number | null;
  } {
    const data = this.toObject(payload);
    const cfg = this.toObject(
      data.CaptureFingerPrint ?? data.CaptureFingerPrintCfg ?? data,
    );
    const direct =
      cfg.fingerData ??
      cfg.fingerprintData ??
      cfg.fingerPrintData ??
      cfg.template;
    let fingerData: string | null = null;
    if (typeof direct === 'string' && direct.trim()) {
      fingerData = direct.trim();
    }

    const nestedCfg = this.toObject(
      cfg.FingerPrintInfo ?? cfg.FingerPrintCfg ?? cfg.fingerprintInfo,
    );
    const nested =
      nestedCfg.fingerData ??
      nestedCfg.fingerprintData ??
      nestedCfg.fingerPrintData;
    if (!fingerData && typeof nested === 'string' && nested.trim()) {
      fingerData = nested.trim();
    }

    const fingerNoValue =
      cfg.fingerNo ??
      nestedCfg.fingerNo ??
      cfg.fingerPrintID ??
      nestedCfg.fingerPrintID;
    const qualityValue =
      cfg.fingerPrintQuality ??
      nestedCfg.fingerPrintQuality ??
      cfg.fingerprintQuality ??
      nestedCfg.fingerprintQuality ??
      cfg.quality ??
      nestedCfg.quality;

    return {
      fingerData,
      fingerNo: this.toNullableInteger(fingerNoValue),
      fingerPrintQuality: this.toNullableInteger(qualityValue),
    };
  }

  private toNullableInteger(value: unknown): number | null {
    const parsed = Number(value);
    return Number.isInteger(parsed) ? parsed : null;
  }

  private toSafeString(value: unknown): string {
    if (value === null || value === undefined) {
      return '';
    }
    if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      typeof value === 'bigint'
    ) {
      return String(value).trim();
    }
    return JSON.stringify(value).trim();
  }

  private toNullableString(value: unknown): string | null {
    if (value === null || value === undefined) {
      return null;
    }

    const normalized = this.toSafeString(value);
    return normalized ? normalized : null;
  }

  private toObject(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return {};
    }
    return value as Record<string, unknown>;
  }

  private map(item: EmployeeBiometricCaptureSession) {
    return {
      id: item.id,
      company_id: item.companyId,
      branch_id: item.branchId,
      employee_id: item.employeeId,
      employee_no: item.employeeNo,
      employee_name: item.employeeName,
      device_id: item.deviceId,
      capture_type: item.captureType,
      fingerprint_id: item.fingerprintId,
      face_id: item.faceId,
      card_reader_no: item.cardReaderNo,
      status: item.status,
      started_at: item.startedAt,
      completed_at: item.completedAt,
      expires_at: item.expiresAt,
      capture_request_payload: this.maskSensitivePayload(
        item.captureRequestPayload,
      ),
      capture_response_payload: this.maskSensitivePayload(
        item.captureResponsePayload,
      ),
      setup_request_payload: this.maskSensitivePayload(
        item.setupRequestPayload,
      ),
      setup_response_payload: this.maskSensitivePayload(
        item.setupResponsePayload,
      ),
      error_message: item.errorMessage,
      performed_by_company_user_id: item.performedByCompanyUserId,
      metadata: this.maskSensitivePayload(item.metadata),
      created_at: item.createdAt,
      updated_at: item.updatedAt,
    };
  }
}
