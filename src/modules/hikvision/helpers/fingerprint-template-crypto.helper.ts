import { createDecipheriv, createHash } from 'crypto';

/**
 * Reverses the encryption HikvisionPeopleCredentialSyncService applies to
 * fingerprint templates imported from a reader
 * (metadata.hikvision.encrypted_fingerprint_template), so an imported
 * fingerprint can be written back to a reader.
 *
 * Returns null when the template is absent, in another format, or cannot be
 * decrypted with the configured key.
 */
export function decryptStoredFingerprintTemplate(
  stored: unknown,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (!stored || typeof stored !== 'object') return null;
  const { algorithm, iv, authTag, ciphertext } = stored as Record<
    string,
    unknown
  >;
  if (
    algorithm !== 'aes-256-gcm' ||
    typeof iv !== 'string' ||
    typeof authTag !== 'string' ||
    typeof ciphertext !== 'string'
  ) {
    return null;
  }

  const secret = String(
    env.BIOMETRIC_ENCRYPTION_KEY ?? env.APP_KEY ?? '',
  ).trim();
  if (!secret) return null;

  try {
    const key = createHash('sha256').update(secret).digest();
    const decipher = createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(iv, 'base64'),
    );
    decipher.setAuthTag(Buffer.from(authTag, 'base64'));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(ciphertext, 'base64')),
      decipher.final(),
    ]).toString('utf8');
    return plain.trim() || null;
  } catch {
    return null;
  }
}
