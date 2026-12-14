/**
 * Automatic Hikvision verify-mode selection.
 *
 * Employees must be able to authenticate with any ONE of their enrolled
 * credentials (fingerprint, card, or password/PIN). Hikvision "And" modes
 * (fpAndPw, fpAndCard, cardAndPw, fpAndCardAndPw) require every factor at once,
 * so the reader answers "Authentication failed" when only one is presented.
 * They are therefore never chosen automatically; an "And" mode is only written
 * when someone selects it explicitly.
 *
 * Candidates are ordered by preference and filtered against the reader's
 * supported modes by HikvisionUserManagementService.resolveSupportedUserVerifyMode.
 */
export const ANY_CREDENTIAL_USER_VERIFY_MODE = 'cardOrFpOrPw';

export function buildAnyCredentialUserVerifyModeCandidates(
  hasPassword: boolean,
  hasFingerprint: boolean,
  hasCard: boolean,
): string[] {
  const candidates = [ANY_CREDENTIAL_USER_VERIFY_MODE];

  // Fallbacks for readers that do not offer cardOrFpOrPw. They stay "Or"
  // modes, so none of them demands two factors at once.
  if (!hasPassword) {
    candidates.push('fpOrCard');
    if (hasFingerprint && !hasCard) candidates.push('fp');
    if (hasCard && !hasFingerprint) candidates.push('card');
  }

  return candidates;
}

/** Verify modes HRMS lets people choose for a reader user. */
export const SELECTABLE_USER_VERIFY_MODES = [
  'cardOrFpOrPw',
  'fpOrCard',
  'fp',
  'card',
  'fpAndPw',
  'fpAndCard',
  'cardAndPw',
  'fpAndCardAndPw',
] as const;
