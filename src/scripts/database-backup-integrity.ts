import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import * as path from 'node:path';

export function databaseBackupDirectory(): string {
  return path.resolve(
    process.env.DB_BACKUP_BASE_DIR?.trim() || process.cwd(),
    process.env.DB_BACKUP_DIR?.trim() || 'backups/database',
  );
}

export function backupFilePrefix(database: string): string {
  return `${database.replace(/[^A-Za-z0-9._-]+/g, '-')}-`;
}

export async function backupIntegrity(filePath: string) {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(filePath)) {
    const buffer = chunk as Buffer;
    bytes += buffer.length;
    hash.update(buffer);
  }
  if (!bytes) throw new Error('Database backup file is empty.');
  return { bytes, sha256: hash.digest('hex') };
}

export async function verifyBackupIntegrity(filePath: string) {
  let metadata: string;
  try {
    metadata = await readFile(`${filePath}.json`, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return 'unverified-legacy';
    throw error;
  }
  const manifest = JSON.parse(metadata) as {
    integrity?: { bytes: number; sha256: string };
  };
  if (manifest.integrity === undefined) return 'unverified-legacy';
  const { bytes, sha256 } = await backupIntegrity(filePath);
  if (
    manifest.integrity?.bytes !== bytes ||
    manifest.integrity?.sha256 !== sha256
  ) {
    throw new Error(
      'Database backup size or SHA-256 does not match its manifest.',
    );
  }
  return 'verified';
}
