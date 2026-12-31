import { randomInt } from 'crypto';

/**
 * Accounts created by the employee import never receive a verification
 * email. HR hands each employee a temporary password on the import's
 * sign-in sheet instead, and the employee must replace it at first sign-in.
 * `users.email_verification_exempt_reason` records this; `is_email_verified`
 * stays false because the employee never proved the address.
 */
export const EMAIL_VERIFICATION_EXEMPT_EMPLOYEE_IMPORT = 'EMPLOYEE_IMPORT';

export type EmailVerificationExemptReason =
  typeof EMAIL_VERIFICATION_EXEMPT_EMPLOYEE_IMPORT;

export function isEmailVerificationExempt(user: {
  email_verification_exempt_reason?: string | null;
}): boolean {
  return (
    user.email_verification_exempt_reason ===
    EMAIL_VERIFICATION_EXEMPT_EMPLOYEE_IMPORT
  );
}

// No look-alike characters (0/O, 1/l/I) so HR can read it out or copy it by
// hand. Symbols are ones class-validator's IsStrongPassword counts.
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER = 'abcdefghijkmnopqrstuvwxyz';
const DIGITS = '23456789';
const SYMBOLS = '#$%&*+=?@';
const ALL = UPPER + LOWER + DIGITS + SYMBOLS;

/**
 * A random 12-character temporary password from a CSPRNG. It always meets the
 * password rule (upper, lower, number, symbol, 8+ characters).
 */
export function generateTemporaryPassword(length = 12): string {
  const pick = (alphabet: string) => alphabet[randomInt(alphabet.length)];
  const characters = [pick(UPPER), pick(LOWER), pick(DIGITS), pick(SYMBOLS)];
  while (characters.length < length) {
    characters.push(pick(ALL));
  }
  // Fisher–Yates, so the required classes are not always first.
  for (let index = characters.length - 1; index > 0; index -= 1) {
    const swap = randomInt(index + 1);
    [characters[index], characters[swap]] = [
      characters[swap],
      characters[index],
    ];
  }
  return characters.join('');
}
