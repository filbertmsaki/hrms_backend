import { PayrollMoney } from './payroll-money.util';
import {
  isPayrollReferenceFormat,
  periodSettings,
  payrollRunReference,
  payrollYear,
} from './payroll-period-settings';

describe('company payroll period settings', () => {
  it('places processing between cutoff and payment, using the actual payment date', () => {
    const period = {
      startDate: '2027-06-01',
      cutoffDate: '2027-06-21',
      paymentDate: '2027-06-24',
    };
    const settings = {
      openingPeriodStart: '2027-07-01',
      processingLeadDays: 6,
      financialYearStartMonth: 7,
    };
    expect(periodSettings(period, settings)).toEqual({
      processingDate: '2027-06-21',
      financialYear: { year: 2026, from: '2026-07-01', to: '2027-06-30' },
      taxYear: { year: 2027, from: '2027-01-01', to: '2027-12-31' },
      beforeOpeningPeriod: true,
    });
    expect(
      periodSettings(period, { ...settings, processingLeadDays: 1 })
        .processingDate,
    ).toBe('2027-06-23');
    expect(payrollYear('2024-02-29', 3)).toEqual({
      year: 2023,
      from: '2023-03-01',
      to: '2024-02-29',
    });
    expect(
      periodSettings(
        { ...period, processingDateOverride: '2027-06-22' },
        settings,
      ).processingDate,
    ).toBe('2027-06-22');
  });

  it('requires a unique run token and preserves the current format as the default', () => {
    expect(isPayrollReferenceFormat('PAY-{company}-{period}-{run}')).toBe(true);
    expect(isPayrollReferenceFormat('PAY-{period}')).toBe(false);
    expect(
      isPayrollReferenceFormat('PAY-{period}-{period}-{period}-{period}-{run}'),
    ).toBe(false);
    expect(isPayrollReferenceFormat('../{run}')).toBe(false);
    expect(
      payrollRunReference(
        'PAY-{company}-{period}-{run}',
        { id: 18, companyId: 3 },
        { code: '2027-01' },
      ),
    ).toBe('PAY-3-2027-01-18');
    expect(
      payrollRunReference(
        undefined,
        { id: 18, companyId: 3 },
        { code: '2027-01' },
      ),
    ).toBe('RUN-18');
  });

  it('supports company earning rounding without changing the two-decimal ledger representation', () => {
    expect(PayrollMoney.round('100.50', 0, 'HALF_UP')).toBe('101.00');
    expect(PayrollMoney.round('100.50', 0, 'HALF_EVEN')).toBe('100.00');
    expect(PayrollMoney.round('101.99', 1, 'DOWN')).toBe('101.90');
    expect(PayrollMoney.add('0.01', '0.05')).toBe('0.06');
  });
});
