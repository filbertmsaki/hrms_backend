import { NotFoundException } from '@nestjs/common';
import { EmployeeBiometricCaptureSessionService } from './employee-biometric-capture-session.service';

type Lookup = {
  findFingerprintCredentialOrFail: (
    companyId: number,
    employeeId: number,
    fingerprintId: string,
    deviceId?: number,
  ) => Promise<unknown>;
};

describe('fingerprint actions on fingerprints imported from a reader', () => {
  function build(byCredentialNo: unknown, byFingerprintId: unknown) {
    const findFingerprintCredential = jest
      .fn()
      .mockResolvedValue(byCredentialNo);
    const findImportedFingerprintCredential = jest
      .fn()
      .mockResolvedValue(byFingerprintId);
    const service = Object.assign(
      Object.create(EmployeeBiometricCaptureSessionService.prototype),
      { findFingerprintCredential, findImportedFingerprintCredential },
    ) as Lookup;
    return {
      service,
      findFingerprintCredential,
      findImportedFingerprintCredential,
    };
  }

  it('keeps the exact credential number match first', async () => {
    const captured = { id: 1, credentialNo: '2' };
    const { service, findImportedFingerprintCredential } = build(
      captured,
      null,
    );

    await expect(
      service.findFingerprintCredentialOrFail(3, 12, '2', 1),
    ).resolves.toBe(captured);
    expect(findImportedFingerprintCredential).not.toHaveBeenCalled();
  });

  it('finds an imported fingerprint ("2:1") by its finger number on the same reader', async () => {
    const imported = { id: 7, credentialNo: '2:1', fingerprintId: '2' };
    const { service, findImportedFingerprintCredential } = build(
      null,
      imported,
    );

    await expect(
      service.findFingerprintCredentialOrFail(3, 12, '2', 1),
    ).resolves.toBe(imported);
    expect(findImportedFingerprintCredential).toHaveBeenCalledWith(
      3,
      12,
      '2',
      1,
    );
  });

  it('still answers 404 when neither matches', async () => {
    const { service } = build(null, null);

    await expect(
      service.findFingerprintCredentialOrFail(3, 12, '9', 1),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
