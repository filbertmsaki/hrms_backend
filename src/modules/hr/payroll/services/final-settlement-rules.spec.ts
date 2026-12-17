import {
  finalPayDeadline,
  mainlandIncompleteAnnualLeavePay,
  mainlandNoticeMinimum,
  zanzibarRedundancyMinimum,
  zanzibarReviewedLeave,
} from './final-settlement-rules';

describe('dated final-pay rules', () => {
  it('uses the applicable wage basis and preserves the first-month notice minimum', () => {
    for (const basis of ['DAILY', 'WEEKLY', 'MONTHLY'] as const) {
      expect(mainlandNoticeMinimum('2026-01-31', '2026-02-27', basis)).toBe(7);
    }
    expect(mainlandNoticeMinimum('2026-01-31', '2026-02-28', 'DAILY')).toBe(4);
    expect(mainlandNoticeMinimum('2026-01-31', '2026-02-28', 'WEEKLY')).toBe(4);
    expect(mainlandNoticeMinimum('2026-01-31', '2026-02-28', 'MONTHLY')).toBe(
      28,
    );
  });

  it('calculates verified Zanzibar amounts and rejects a conflicting reviewed total', () => {
    expect(finalPayDeadline('2026-12-28', 'TZ_ZANZIBAR')).toBe('2027-01-04');
    expect(
      zanzibarRedundancyMinimum('2022-07-01', '2026-06-30', '50000.00'),
    ).toBe('1050000.00');
    expect(
      zanzibarRedundancyMinimum('2000-01-01', '2026-06-30', '50000.00'),
    ).toBe('3500000.00');
    expect(zanzibarReviewedLeave(undefined, '4.50', '50000.00')).toBe(
      '225000.00',
    );
    expect(() =>
      zanzibarReviewedLeave('220000.00', '4.50', '50000.00'),
    ).toThrow('must match');
  });
});

describe('Mainland incomplete-cycle annual leave pay', () => {
  it('pays one basic wage day for every 13 eligible workdays and accounts for leave already taken or paid', () => {
    expect(mainlandIncompleteAnnualLeavePay('2166500.00', 5, 52, '1.00')).toBe(
      '300000.00',
    );
    expect(mainlandIncompleteAnnualLeavePay('2166500.00', 5, 26, '0.50')).toBe(
      '150000.00',
    );
    expect(mainlandIncompleteAnnualLeavePay('2166500.00', 5, 12, '1.00')).toBe(
      '0.00',
    );
    expect(
      mainlandIncompleteAnnualLeavePay('2166500.00', 5, 26, '4.00', '3.00'),
    ).toBe('100000.00');
  });
});
