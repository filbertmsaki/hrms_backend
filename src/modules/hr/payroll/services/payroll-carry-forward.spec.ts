import type { EntityManager } from 'typeorm';
import type { PayrollPeriod } from '../entities/payroll-calendar.entities';
import {
  PayrollRecordStatusEnum,
  SalaryComponentCalculationEnum,
  SalaryComponentCategoryEnum,
} from '../payroll.enums';
import { EmployeeDeductionsService } from './employee-deductions.service';
import {
  capStaffFinance,
  financeCollectionLimit,
} from './payroll-carry-forward';

const period = {
  companyId: 4,
  id: 55,
  calendarId: 8,
  sequence: 3,
} as PayrollPeriod;
const deduction = {
  id: 5,
  deduction_id: 17,
  code: 'OVERPAYMENT',
  component_code: 'OVERPAYMENT',
  legal_basis: 'WRITTEN_DEBT',
  carry_forward: true,
  remaining: '40000.00',
  installment_amount: '30000.00',
  calculation: 'FIXED',
  protected_net: '0.00',
  period_maximum: '50000.00',
  aggregate_percent: '100',
};
const pay = {
  currency: 'TZS',
  gross: '150000.00',
  net: '100000.00',
  componentCodes: [],
  payableThrough: '2027-03-31',
};

function fixture(
  rows = [deduction],
  method = SalaryComponentCalculationEnum.FIXED_AMOUNT,
) {
  const query = jest.fn().mockResolvedValue(rows);
  const findOneBy = jest.fn().mockResolvedValue({
    code: 'OVERPAYMENT',
    name: 'Approved overpayment',
    category: SalaryComponentCategoryEnum.DEDUCTION,
    status: PayrollRecordStatusEnum.ACTIVE,
    calculationMethod: method,
    showOnPayslip: true,
  });
  const manager = {
    query,
    getRepository: () => ({ findOneBy }),
  } as unknown as EntityManager;
  const service = new EmployeeDeductionsService(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
  return { manager, service, query };
}

describe('payroll recovery carry-forward', () => {
  it('defers only the unfunded part of Staff Finance and leaves other deductions untouched', () => {
    const limit = financeCollectionLimit(
      10000000n,
      7000000n,
      2000000n,
      3000000n,
    );
    const ordinary = { code: 'UNION', name: 'Union dues', amount: '2000.00' };
    const finance = {
      code: 'STAFF_LOAN',
      name: 'Staff loan',
      amount: '70000.00',
      accountId: 2,
    };
    expect(capStaffFinance([ordinary, finance], limit)).toEqual({
      collected: [ordinary, { ...finance, amount: '50000.00' }],
      deferred: [
        {
          source: 'STAFF_FINANCE',
          sourceId: 2,
          code: 'STAFF_LOAN',
          label: 'Staff loan',
          requested: '70000.00',
          collected: '50000.00',
          deferred: '20000.00',
        },
      ],
    });
    expect(finance.amount).toBe('70000.00');
  });

  it('gives an approved carry-forward recovery priority when configured', async () => {
    const { manager, service } = fixture();
    const plan = await service.applications(manager, period, 42, {
      ...pay,
      protectedNet: 2000000n,
      financeAfterPriority: 7000000n,
    });
    expect(plan.applications).toMatchObject([
      { deductionId: 17, amount: '30000.00', outstandingAfter: '10000.00' },
    ]);
    expect(plan.financeLimit).toBe(5000000n);
    expect(plan.deferred).toEqual([]);
  });

  it('retains an approved recovery balance when Staff Finance is collected first', async () => {
    const { manager, service, query } = fixture();
    const plan = await service.applications(manager, period, 42, {
      ...pay,
      net: '30000.00',
      protectedNet: 2000000n,
    });
    expect(plan.applications).toMatchObject([
      { deductionId: 17, amount: '10000.00', outstandingAfter: '30000.00' },
    ]);
    expect(plan.deferred).toMatchObject([
      {
        source: 'APPROVED_RECOVERIES',
        sourceId: 17,
        requested: '30000.00',
        collected: '10000.00',
        deferred: '20000.00',
      },
    ]);
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[0][0]).toContain("d.status = 'APPROVED'");
    expect(query.mock.calls[0][0]).toContain('c.carry_forward');
    expect(query.mock.calls[1][0]).toContain('case_reference');
  });

  it('reports the whole unpaid amount when cash is below the approved installment', async () => {
    const { manager, service } = fixture([
      {
        ...deduction,
        remaining: '70000.00',
        installment_amount: '70000.00',
        period_maximum: '100000.00',
      },
    ]);
    const plan = await service.applications(manager, period, 42, {
      ...pay,
      net: '60000.00',
      protectedNet: 2000000n,
    });
    expect(plan.applications).toMatchObject([
      { amount: '40000.00', outstandingAfter: '30000.00' },
    ]);
    expect(plan.deferred).toMatchObject([
      { requested: '70000.00', collected: '40000.00', deferred: '30000.00' },
    ]);
  });

  it('keeps the category protected net when Staff Finance follows a priority recovery', async () => {
    const { manager, service } = fixture([
      { ...deduction, protected_net: '60000.00' },
    ]);
    const plan = await service.applications(manager, period, 42, {
      ...pay,
      protectedNet: 2000000n,
      financeAfterPriority: 7000000n,
    });
    expect(plan.applications).toMatchObject([{ amount: '30000.00' }]);
    expect(plan.financeLimit).toBe(1000000n);
  });

  it('honors approved recovery terms before deferrable finance in office-first mode', async () => {
    const { manager, service } = fixture([
      { ...deduction, carry_forward: false },
    ]);
    const plan = await service.applications(manager, period, 42, {
      ...pay,
      protectedNet: 2000000n,
      financeAfterPriority: 9500000n,
    });
    expect(plan.financeLimit).toBe(5000000n);
    expect(plan.applications).toMatchObject([{ amount: '30000.00' }]);
    expect(plan.deferred).toEqual([]);
  });

  it('keeps statutory deduction components outside registered carry-forward recoveries', async () => {
    const { manager, service } = fixture(
      [deduction],
      SalaryComponentCalculationEnum.STATUTORY,
    );
    await expect(
      service.applications(manager, period, 42, {
        ...pay,
        protectedNet: 2000000n,
      }),
    ).rejects.toThrow(/active post-tax deduction/);
  });
});
