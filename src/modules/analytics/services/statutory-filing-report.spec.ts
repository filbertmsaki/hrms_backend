import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import {
  PayrollFrequencyEnum,
  StatutoryCalculationBaseEnum,
  StatutorySchemeTypeEnum,
} from '../../hr/payroll/payroll.enums';
import {
  paymentMonthReviewLines,
  validatePaymentMonthAllocations,
} from '../../hr/payroll/services/payroll-payment-month-review';
import type { StatutoryLine } from '../../hr/payroll/services/statutory-calculator';
import { AnalyticsStatutoryReportService } from './analytics-core.services';
import {
  statutoryFilingPeriod,
  statutoryFilingSnapshot,
  type FilingSource,
} from './statutory-filing-report';

const paye: StatutoryLine = {
  scheme_code: 'PAYE',
  scheme_name: 'PAYE',
  scheme_type: StatutorySchemeTypeEnum.INCOME_TAX,
  version_id: 1,
  version_number: 1,
  calculation_base: StatutoryCalculationBaseEnum.TAXABLE_INCOME,
  base_amount: '400.00',
  employee_amount: '20.10',
  employer_amount: '0.00',
  employee_component_code: 'PAYE',
  employer_component_code: null,
  deduct_before_paye: false,
  generates_liability: true,
};
const pension = {
  ...paye,
  scheme_code: 'NSSF',
  scheme_name: 'NSSF',
  scheme_type: StatutorySchemeTypeEnum.PENSION,
  employee_amount: '35.55',
  employer_amount: '45.65',
};
const source: FilingSource = {
  run_id: 5,
  period_id: 4,
  employee_id: 2,
  employee_number: 'E02',
  currency: 'TZS',
  scheduled_payment_date: '2026-12-29',
  payable: '100.00',
  statutory: [paye, pension],
  payments: [{ id: 13, date: '2027-01-03', amount: '100.00' }],
  review_id: null,
  settlement_ids: null,
  allocations: null,
  corrections: null,
};
const january = statutoryFilingPeriod(
  { report_code: 'PAYE_PENSION', tax_year: 2027, month: 1 },
  '2027-02-01',
);

describe('statutory payroll filing totals', () => {
  it('files an independent settlement only after its late payment month is reviewed', () => {
    const settlement: FilingSource = {
      ...source,
      run_id: null,
      final_settlement_id: 91,
      statutory: [paye],
    };
    expect(statutoryFilingSnapshot([settlement], january).issues).toMatchObject(
      [{ final_settlement_id: 91, reason: 'PAYMENT_MONTH_REVIEW_REQUIRED' }],
    );
    const snapshot = statutoryFilingSnapshot(
      [
        {
          ...settlement,
          review_id: 11,
          settlement_ids: [13],
          allocations: [{ date: '2027-01-03', line: paye }],
        },
      ],
      january,
    );
    expect(snapshot.issues).toEqual([]);
    expect(snapshot.lines).toMatchObject([
      {
        final_settlement_id: 91,
        payment_date: '2027-01-03',
        employee_amount: '20.10',
      },
    ]);
  });

  it('files the original wage liability and only the new liability from a verified settlement transfer', () => {
    const delta = { ...paye, base_amount: '40.00', employee_amount: '2.01' };
    const originalRun = {
      ...source,
      statutory: [paye],
      payments: [{ id: -27, date: '2027-01-03', amount: '100.00' }],
      review_id: 11,
      settlement_ids: [-27],
      allocations: [{ date: '2027-01-03', line: paye }],
    };
    const settlement = {
      ...source,
      run_id: null,
      final_settlement_id: 91,
      statutory: [delta],
      payments: [{ id: 27, date: '2027-01-03', amount: '120.00' }],
      payable: '120.00',
      review_id: 12,
      settlement_ids: [27],
      allocations: [{ date: '2027-01-03', line: delta }],
    };
    const snapshot = statutoryFilingSnapshot(
      [originalRun, settlement],
      january,
    );
    expect(snapshot.issues).toEqual([]);
    expect(snapshot.monthly_totals).toMatchObject([
      { employee_amount: '22.11', employee_count: 1, scheme_code: 'PAYE' },
    ]);
  });
  it('uses the calendar tax year and rejects custom dates across tax years', () => {
    expect(january).toMatchObject({
      taxYear: { year: 2027, from: '2027-01-01', to: '2027-12-31' },
    });
    expect(
      statutoryFilingPeriod({ report_code: 'PAYE', tax_year: 2024, month: 2 })
        .dateTo,
    ).toBe('2024-02-29');
    expect(() =>
      statutoryFilingPeriod({
        report_code: 'PAYE',
        date_from: '2026-12-01',
        date_to: '2027-01-31',
      }),
    ).toThrow('one statutory tax year');
  });

  it('files a December run in January when salary settled in January, by currency and scheme', () => {
    const summary = statutoryFilingSnapshot(
      [source, { ...source, employee_id: 3, currency: 'USD' }],
      january,
    );
    expect(summary.issues).toEqual([]);
    expect(summary.monthly_totals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          payment_month: '2027-01',
          scheme_code: 'PAYE',
          currency: 'TZS',
          total_amount: '20.10',
        }),
        expect.objectContaining({
          payment_month: '2027-01',
          scheme_code: 'NSSF',
          currency: 'TZS',
          employee_amount: '35.55',
          employer_amount: '45.65',
          total_amount: '81.20',
        }),
        expect.objectContaining({
          payment_month: '2027-01',
          scheme_code: 'NSSF',
          currency: 'USD',
          total_amount: '81.20',
        }),
      ]),
    );
    expect(
      statutoryFilingSnapshot(
        [source],
        statutoryFilingPeriod({ report_code: 'PAYE_PENSION', tax_year: 2026 }),
      ).totals,
    ).toEqual([]);
  });

  it('excludes unpaid, partially paid, missing history, and unreviewed cross-month rows', () => {
    const result = statutoryFilingSnapshot(
      [
        { ...source, payments: [] },
        {
          ...source,
          employee_id: 3,
          payments: [{ id: 14, date: '2027-01-03', amount: '40.00' }],
        },
        { ...source, employee_id: 4, statutory: null },
        {
          ...source,
          employee_id: 5,
          payments: [
            { id: 15, date: '2026-12-29', amount: '40.00' },
            { id: 16, date: '2027-01-03', amount: '60.00' },
          ],
        },
      ],
      january,
    );
    expect(result.totals).toEqual([]);
    expect(result.issues.map(({ reason }) => reason)).toEqual([
      'MISSING_PAYMENT',
      'INCOMPLETE_PAYMENT',
      'MISSING_STATUTORY_SNAPSHOT',
      'PAYMENT_MONTH_REVIEW_REQUIRED',
    ]);
  });

  it('uses approved split allocations and flags a later correction that makes the review stale', () => {
    const split = {
      ...source,
      statutory: [paye],
      review_id: 15,
      settlement_ids: [12, 13],
      payments: [
        { id: 12, date: '2026-12-29', amount: '25.00' },
        { id: 13, date: '2027-01-03', amount: '75.00' },
      ],
      allocations: [
        { date: '2026-12-29', line: { ...paye, employee_amount: '6.10' } },
        { date: '2027-01-03', line: { ...paye, employee_amount: '14.00' } },
      ],
    };
    expect(statutoryFilingSnapshot([split], january)).toMatchObject({
      totals: [{ total_amount: '14.00' }],
      lines: [{ review_id: 15, settlement_ids: [13] }],
      issues: [],
    });
    expect(
      statutoryFilingSnapshot(
        [
          {
            ...split,
            corrections: {
              PAYE: { id: 20, employee: '21.10', employer: '0.00' },
            },
          },
        ],
        january,
      ),
    ).toMatchObject({
      totals: [],
      issues: [{ reason: 'PAYMENT_MONTH_REVIEW_OUTDATED' }],
    });
  });

  it('preserves reviewed pension contribution month alongside the actual filing payment date', () => {
    const cycle = {
      frequency: PayrollFrequencyEnum.WEEKLY as const,
      method: 'PER_PAY_RUN' as const,
      contribution_month: '2026-12',
      eligible_base: '300.00',
    };
    const retirement = { ...pension, pay_cycle: cycle };
    const reviewed = {
      ...source,
      statutory: [retirement],
      review_id: 17,
      settlement_ids: [13],
      allocations: [{ date: '2026-12-29', line: retirement }],
    };
    expect(statutoryFilingSnapshot([reviewed], january)).toMatchObject({
      lines: [
        {
          payment_date: '2027-01-03',
          contribution_month: '2026-12',
          review_id: 17,
        },
      ],
      issues: [],
    });
  });

  it('allows monthly split reviews using the locked base and only actual payment months', () => {
    const lines = paymentMonthReviewLines([paye, pension]);
    const allocations = [paye, pension].map((line) => ({
      scheme_code: line.scheme_code,
      month: '2027-01',
      eligible_base: line.base_amount,
      employee_amount: line.employee_amount,
      employer_amount: line.employer_amount,
    }));
    const dates = new Map([
      ['2027-01', '2027-01-03'],
      ['2026-12', '2026-12-29'],
    ]);
    expect(() =>
      validatePaymentMonthAllocations(lines, allocations, dates, new Map(), [
        '2027-01',
      ]),
    ).not.toThrow();
    expect(() =>
      validatePaymentMonthAllocations(
        lines,
        [allocations[0], { ...allocations[1], month: '2026-12' }],
        dates,
        new Map(),
        ['2027-01'],
      ),
    ).toThrow('verified salary payment');
  });

  it('requires company-wide filing and payroll permissions before reading salary evidence', async () => {
    const dataSource = { query: jest.fn() };
    const repository = { find: jest.fn(), findOne: jest.fn() };
    const service = new AnalyticsStatutoryReportService(
      {} as never,
      repository as never,
      dataSource as never,
    );
    for (const scopes of [['team'], ['branch']]) {
      const permissions = ['analytics:statutory-reports', 'payroll:runs-read'];
      const actor = {
        companyId: 9,
        companyMembershipId: 9,
        scope: 'company',
        permissions,
        grants: [{ scopes, permissions }],
      } as AuthenticatedUser;
      await expect(
        service.run(actor, { report_code: 'PAYE' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.history(actor)).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      await expect(service.open(actor, '1')).rejects.toBeInstanceOf(
        ForbiddenException,
      );
    }
    expect(dataSource.query).not.toHaveBeenCalled();
    expect(repository.find).not.toHaveBeenCalled();
    expect(repository.findOne).not.toHaveBeenCalled();
  });

  it('pages company filing history and reopens a saved snapshot without reading live payroll', async () => {
    const permissions = ['analytics:statutory-reports', 'payroll:runs-read'];
    const actor = {
      companyId: 9,
      companyMembershipId: 19,
      scope: 'company',
      permissions,
      grants: [{ permissions, scopes: ['company'] }],
    } as AuthenticatedUser;
    const summaries = Array.from({ length: 21 }, (_, i) => ({
      id: String(81 - i),
    }));
    const saved = {
      id: '65',
      reportCode: 'PAYE',
      snapshot: { issues: [], totals: [], monthly_totals: [] },
    };
    const repository = {
      find: jest.fn().mockResolvedValue(summaries),
      findOne: jest
        .fn()
        .mockResolvedValueOnce(saved)
        .mockResolvedValueOnce(null),
    };
    const audit = { log: jest.fn() };
    const dataSource = { query: jest.fn() };
    const service = new AnalyticsStatutoryReportService(
      audit as never,
      repository as never,
      dataSource as never,
    );

    expect(await service.history(actor, '82')).toEqual({
      items: summaries.slice(0, 20),
      next_cursor: '62',
    });
    expect(repository.find).toHaveBeenCalledWith({
      where: {
        companyId: 9,
        id: expect.objectContaining({ type: 'lessThan', value: '82' }),
        snapshot: expect.objectContaining({
          objectLiteralParameters: {
            sourcePolicies: expect.arrayContaining([
              'LOCKED_PAYROLL_AND_VERIFIED_SALARY_SETTLEMENTS',
              'LOCKED_PAYROLL_CONTRIBUTION_LIABILITIES',
            ]),
          },
        }),
      },
      select: [
        'id',
        'runNo',
        'reportCode',
        'periodFrom',
        'periodTo',
        'status',
        'createdAt',
      ],
      order: { id: 'DESC' },
      take: 21,
    });

    await expect(service.open(actor, '65')).resolves.toBe(saved);
    expect(repository.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: '65', companyId: 9 }),
      }),
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'analytics.statutory_report.opened',
        metadata: { runId: '65' },
      }),
    );
    await expect(service.open(actor, '100')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      service.history(actor, '9223372036854775808'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(audit.log).toHaveBeenCalledTimes(1);
    expect(dataSource.query).not.toHaveBeenCalled();
  });
});
