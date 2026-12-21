import { createCipheriv, createHash, randomBytes } from 'crypto';
import { decryptStoredFingerprintTemplate } from './fingerprint-template-crypto.helper';

// Mirrors HikvisionPeopleCredentialSyncService.encryptFingerprintTemplate.
function encrypt(plain: string, secret: string) {
  const key = createHash('sha256').update(secret).digest();
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([
    cipher.update(plain, 'utf8'),
    cipher.final(),
  ]);
  return {
    algorithm: 'aes-256-gcm',
    iv: iv.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64'),
    ciphertext: ciphertext.toString('base64'),
  };
}

describe('decryptStoredFingerprintTemplate', () => {
  it('reads a template encrypted by the reader import', () => {
    const stored = encrypt('TUlDUk9URU1QTEFURQ==', 'biometric-secret');
    expect(
      decryptStoredFingerprintTemplate(stored, {
        BIOMETRIC_ENCRYPTION_KEY: 'biometric-secret',
      }),
    ).toBe('TUlDUk9URU1QTEFURQ==');
  });

  it('falls back to APP_KEY like the import does', () => {
    const stored = encrypt('template', 'app-key');
    expect(
      decryptStoredFingerprintTemplate(stored, { APP_KEY: 'app-key' }),
    ).toBe('template');
  });

  it('returns null for a wrong key, missing key or unknown format', () => {
    const stored = encrypt('template', 'right');
    expect(
      decryptStoredFingerprintTemplate(stored, {
        BIOMETRIC_ENCRYPTION_KEY: 'wrong',
      }),
    ).toBeNull();
    expect(decryptStoredFingerprintTemplate(stored, {})).toBeNull();
    expect(decryptStoredFingerprintTemplate(null, { APP_KEY: 'x' })).toBeNull();
    expect(
      decryptStoredFingerprintTemplate(
        { ...stored, algorithm: 'other' },
        { APP_KEY: 'right' },
      ),
    ).toBeNull();
  });
});
