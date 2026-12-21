import {
  ANY_CREDENTIAL_USER_VERIFY_MODE,
  buildAnyCredentialUserVerifyModeCandidates,
} from './user-verify-mode.helper';

describe('buildAnyCredentialUserVerifyModeCandidates', () => {
  const combos = [false, true].flatMap((pw) =>
    [false, true].flatMap((fp) =>
      [false, true].map((card) => [pw, fp, card] as const),
    ),
  );

  it.each(combos)(
    'prefers the any-one mode and never picks an "And" mode (pw=%s fp=%s card=%s)',
    (pw, fp, card) => {
      const candidates = buildAnyCredentialUserVerifyModeCandidates(
        pw,
        fp,
        card,
      );
      expect(candidates[0]).toBe(ANY_CREDENTIAL_USER_VERIFY_MODE);
      expect(candidates.some((mode) => /And/.test(mode))).toBe(false);
    },
  );

  it('keeps a fingerprint+password user on cardOrFpOrPw (was fpAndPw)', () => {
    expect(
      buildAnyCredentialUserVerifyModeCandidates(true, true, false),
    ).toEqual(['cardOrFpOrPw']);
  });

  it('falls back to single-factor "Or" modes for readers without cardOrFpOrPw', () => {
    expect(
      buildAnyCredentialUserVerifyModeCandidates(false, true, false),
    ).toEqual(['cardOrFpOrPw', 'fpOrCard', 'fp']);
    expect(
      buildAnyCredentialUserVerifyModeCandidates(false, false, true),
    ).toEqual(['cardOrFpOrPw', 'fpOrCard', 'card']);
  });
});
