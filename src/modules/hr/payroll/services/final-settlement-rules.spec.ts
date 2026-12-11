import { mainlandIncompleteAnnualLeavePay } from './final-settlement-rules';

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
