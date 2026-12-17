import type { EntityManager } from 'typeorm';
import type { AuthenticatedUser } from '../../../../common/interfaces/authenticated-user.interface';
import type { PayrollRun } from '../entities/payroll-run.entity';
import {
  PayrollFrequencyEnum,
  StatutoryCalculationBaseEnum,
  StatutorySchemeTypeEnum,
} from '../payroll.enums';
import {
  paymentMonthSpecial,
  validatePaymentMonthAllocations,
} from './payroll-payment-month-review';
import { PayrollSettlementService } from './payroll-settlement.service';
import type { StatutoryLine } from './statutory-calculator';

const original = {
  scheme_code: 'SAMPLE_PAYE',
  scheme_type: StatutorySchemeTypeEnum.INCOME_TAX,
  calculation_base: StatutoryCalculationBaseEnum.TAXABLE_INCOME,
  employee_amount: '1000.00',
  employer_amount: '0.00',
  pay_cycle: {
    frequency: PayrollFrequencyEnum.WEEKLY,
    method: 'MONTH_TO_DATE',
    contribution_month: '2026-06',
    eligible_base: '30000.00',
  },
} as StatutoryLine;

const dates = new Map([
  ['2026-06', '2026-06-26'],
  ['2026-07', '2026-07-02'],
]);
const late = {
  scheme_code: 'SAMPLE_PAYE',
  month: '2026-07',
  eligible_base: '30000',
  employee_amount: '1000',
  employer_amount: '0',
};

describe('cross-month salary payments', () => {
  it('allocates separately assessed earnings and PAYE exactly once across the verified months', () => {
    const special = {
      ...original,
      paye_special: { taxable_base: '700', withholding: '70' },
    };
    const parts = [
      {
        ...late,
        month: '2026-06',
        eligible_base: '10000',
        employee_amount: '300',
        separate_taxable_base: '200',
        separate_paye_withheld: '20',
      },
      {
        ...late,
        eligible_base: '20000',
        employee_amount: '700',
        separate_taxable_base: '500',
        separate_paye_withheld: '50',
      },
    ];
    const validate = () =>
      validatePaymentMonthAllocations([special], parts, dates, new Map(), [
        ...dates.keys(),
      ]);
    expect(validate).not.toThrow();
    expect(paymentMonthSpecial(special, parts[1], false)).toEqual({
      taxable_base: '500.00',
      withholding: '50.00',
    });
    parts[1].separate_paye_withheld = '70';
    expect(validate).toThrow(/full separately assessed/);
  });
  it('records payment evidence and marks the payslip paid on the actual bank date', async () => {
    const query = jest
      .fn()
      .mockImplementation(async (sql: string) =>
        sql.includes('INSERT INTO payroll_settlement_entries')
          ? [{ id: 91 }]
          : [],
      );
    const manager = { query } as unknown as EntityManager;
    const actor = {} as AuthenticatedUser;
    const result = {
      employeeId: 9,
      publishedPayslipId: 41,
      report: { statutory: [original] },
    };
    const run = {
      id: 3,
      companyId: 2,
      results: [result],
    } as unknown as PayrollRun;
    const applyInternalSettlement = jest.fn();
    const service = new PayrollSettlementService(
      { ensureActorMembershipId: () => 17 } as never,
      { log: jest.fn() } as never,
      { applyInternalSettlement } as never,
      { assertPayableAllocations: jest.fn(), reconcile: jest.fn() } as never,
      { onRunPayment: jest.fn() } as never,
      { reconcileReleasePayments: jest.fn() } as never,
      {} as never,
    );
    jest.spyOn(service, 'balances').mockResolvedValue([
      {
        target: 'salary:9',
        label: 'Employee 9',
        currency: 'TZS',
        employeeId: 9,
        due: '29000.00',
        settled: '0.00',
        outstanding: '29000.00',
        status: 'PENDING',
        overdue: false,
        history: [],
      },
    ]);
    await expect(
      service.record(manager, actor, run, {
        target: 'salary:9',
        currency: 'TZS',
        kind: 'SETTLEMENT',
        amount: '29000.00',
        date: '2026-07-02',
        reference: 'BANK-91',
        evidence: 'Statement 4',
      }),
    ).resolves.toEqual({ recorded: true, reviewRequired: true });
    expect(applyInternalSettlement).toHaveBeenCalledWith(
      manager,
      actor,
      run,
      result,
      'PAID',
      '2026-07-02',
      'BANK-91',
    );
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO payroll_settlement_entries'),
      expect.arrayContaining(['2026-07-02']),
    );
  });

  it('accepts split withholding allocations without doubling the booked base or amounts', () => {
    expect(() =>
      validatePaymentMonthAllocations(
        [original],
        [
          {
            ...late,
            month: '2026-06',
            eligible_base: '10000',
            employee_amount: '300',
          },
          { ...late, eligible_base: '20000', employee_amount: '700' },
        ],
        dates,
        new Map(),
        ['2026-06', '2026-07'],
      ),
    ).not.toThrow();
    expect(() =>
      validatePaymentMonthAllocations(
        [original],
        [late, { ...late, month: '2026-06' }],
        dates,
        new Map(),
        ['2026-06', '2026-07'],
      ),
    ).toThrow(/match the booked/);
  });

  it('uses reconciled correction totals and only accepts months backed by recorded dates', () => {
    const corrected = new Map([
      [late.scheme_code, { employee: '1200', employer: '0' }],
    ]);
    expect(() =>
      validatePaymentMonthAllocations(
        [original],
        [{ ...late, employee_amount: '1200' }],
        dates,
        corrected,
        ['2026-07'],
      ),
    ).not.toThrow();
    expect(() =>
      validatePaymentMonthAllocations(
        [original],
        [{ ...late, month: '2026-08' }],
        dates,
        new Map(),
        ['2026-07'],
      ),
    ).toThrow(/recorded payment dates/);
    expect(() =>
      validatePaymentMonthAllocations(
        [original],
        [{ ...late, month: '2026-06' }],
        dates,
        new Map(),
        ['2026-07'],
      ),
    ).toThrow(/verified salary payment/);
  });
});
