import type { SalaryComponent } from '../entities/salary-component.entity';
import {
  PayrollRecordStatusEnum,
  SalaryComponentCalculationEnum as Method,
  SalaryComponentCategoryEnum as Category,
  SalaryComponentFrequencyEnum as Frequency,
} from '../payroll.enums';
import {
  acceptsPeriodInput,
  periodInputAmount,
} from './employee-payroll-components.service';

const component = (values: Partial<SalaryComponent>) =>
  ({
    code: 'PER_DIEM',
    name: 'Per Diem',
    status: PayrollRecordStatusEnum.ACTIVE,
    category: Category.EARNING,
    calculationMethod: Method.DAILY_RATE,
    calculationConfig: null,
    frequency: Frequency.MONTHLY,
    includeInGross: true,
    allowEmployeeOverride: false,
    statutorySchemeCode: null,
    ...values,
  }) as SalaryComponent;

const leaveAllowance = component({
  code: 'LEAVE_ALLOWANCE',
  name: 'Leave Allowance',
  calculationMethod: Method.POLICY_BASED,
  frequency: Frequency.ANNUAL,
});

describe('payroll period inputs', () => {
  it('accepts per diem and annual leave allowance', () => {
    expect(acceptsPeriodInput(component({}))).toBe(true);
    expect(acceptsPeriodInput(leaveAllowance)).toBe(true);
  });

  it('leaves attendance, monthly policy and inactive components out', () => {
    for (const values of [
      { code: 'SHIFT_ALLOWANCE' },
      { status: PayrollRecordStatusEnum.INACTIVE },
      { includeInGross: false },
      {
        code: 'MEDICAL',
        calculationMethod: Method.POLICY_BASED,
        category: Category.EMPLOYER_CONTRIBUTION,
      },
      { code: 'TRANSPORT', calculationMethod: Method.FIXED_AMOUNT },
    ])
      expect(acceptsPeriodInput(component(values))).toBe(false);
  });

  it('calculates per diem from days and the daily rate', () => {
    expect(
      periodInputAmount(component({}), { days: '3.5', daily_rate: '120000' }),
    ).toEqual({ amount: '420000.00', quantity: '3.5', rate: '120000.00' });
    expect(() => periodInputAmount(component({}), { days: '3' })).toThrow(
      'Enter the number of days and the daily rate.',
    );
    expect(() =>
      periodInputAmount(component({}), {
        days: '3',
        daily_rate: '100',
        amount: '400',
      }),
    ).toThrow('does not match');
  });

  it('holds the configured rate unless the component allows overrides', () => {
    const calculationConfig = { daily_rate: '90000.00' };
    const fixed = component({ calculationConfig });
    expect(periodInputAmount(fixed, { days: '2' }).amount).toBe('180000.00');
    expect(
      periodInputAmount(fixed, { days: '2', daily_rate: '90000' }).amount,
    ).toBe('180000.00');
    expect(() =>
      periodInputAmount(fixed, { days: '2', daily_rate: '95000' }),
    ).toThrow('configured daily rate');
    expect(
      periodInputAmount(
        component({ calculationConfig, allowEmployeeOverride: true }),
        { days: '2', daily_rate: '95000' },
      ).amount,
    ).toBe('190000.00');
  });

  it('takes a plain amount for other inputs', () => {
    expect(periodInputAmount(leaveAllowance, { amount: '500000' })).toEqual({
      amount: '500000.00',
      quantity: null,
      rate: null,
    });
    expect(() => periodInputAmount(leaveAllowance, {})).toThrow(
      'positive amount',
    );
    expect(() =>
      periodInputAmount(leaveAllowance, { amount: '1', days: '1' }),
    ).toThrow('paid per day');
  });
});
