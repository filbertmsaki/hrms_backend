import { randomBytes } from 'crypto';

/**
 * Every employee is linked to a user account, and `users.email` is unique and
 * required. Employees imported without an email get a placeholder address on
 * this reserved, non-routable domain (RFC 2606 `.invalid`) instead. The random
 * part keeps it unguessable, so the account cannot be signed in to; identity
 * sync replaces it once HR adds the employee's real email.
 */
export const EMPLOYEE_IMPORT_PLACEHOLDER_EMAIL_DOMAIN = 'no-email.invalid';

export function createEmployeeImportPlaceholderEmail(): string {
  return `employee-${randomBytes(10).toString('hex')}@${EMPLOYEE_IMPORT_PLACEHOLDER_EMAIL_DOMAIN}`;
}

export function isEmployeeImportPlaceholderEmail(
  email: string | null | undefined,
): boolean {
  return (
    typeof email === 'string' &&
    email
      .trim()
      .toLowerCase()
      .endsWith(`@${EMPLOYEE_IMPORT_PLACEHOLDER_EMAIL_DOMAIN}`)
  );
}
