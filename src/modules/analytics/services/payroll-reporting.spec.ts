import { ForbiddenException } from '@nestjs/common';
import type { AuthenticatedUser } from '../../../common/interfaces/authenticated-user.interface';
import { ReportScheduleTypeEnum } from '../../scheduled-reporting/enums/report-schedule-type.enum';
import { resolveScheduledPayrollRange } from '../../scheduled-reporting/utils/report-date-range.util';
import {
  AnalyticsDashboardService,
  AnalyticsOperationalReportService,
} from './analytics-core.services';
import { payrollReportingPeriod } from './payroll-reporting-period';

const payrollPermissions = [
  'analytics:dashboards-hr',
  'analytics:reports',
  'analytics:exports',
  'payroll:runs-read',
  'payroll:runs-export',
];

function reportActor(permissions = payrollPermissions, scope = 'company') {
  return {
    id: 4,
    companyId: 9,
    companyMembershipId: 19,
    scope: 'company',
    permissions,
    grants: [{ scopes: [scope], permissions }],
  } as AuthenticatedUser;
}

const companyScope = {
  companyId: 9,
  employeeIds: null,
  employeeId: null,
  departmentId: null,
  branchId: null,
  scopeHash: 'company-9',
};

describe('company payroll reporting', () => {
  it('switches the default year at the configured boundary', () => {
    expect(payrollReportingPeriod(7, {}, '2027-06-30')).toMatchObject({
      dateFrom: '2026-07-01',
      dateTo: '2027-06-30',
      basis: 'FINANCIAL_YEAR',
    });
    expect(payrollReportingPeriod(7, {}, '2027-07-01')).toMatchObject({
      dateFrom: '2027-07-01',
      dateTo: '2028-06-30',
    });
    expect(payrollReportingPeriod(1, {}, '2027-06-30')).toMatchObject({
      dateFrom: '2027-01-01',
      dateTo: '2027-12-31',
    });
  });

  it('honors a custom range across a year boundary and rejects invalid dates', () => {
    expect(
      payrollReportingPeriod(7, {
        date_from: '2027-06-30',
        date_to: '2027-07-02',
      }),
    ).toMatchObject({ basis: 'CUSTOM', financialYear: null });
    expect(payrollReportingPeriod(7, { date_to: '2027-06-30' })).toMatchObject({
      dateFrom: '2026-07-01',
      dateTo: '2027-06-30',
    });
    expect(() => payrollReportingPeriod(7, { date_to: '2027-02-29' })).toThrow(
      'valid YYYY-MM-DD',
    );
  });

  it('uses the fiscal year and quarter for annual and quarterly schedules', async () => {
    const source = {
      query: jest.fn().mockResolvedValue([{ financial_year_start_month: 8 }]),
    };
    const due = new Date('2027-07-31T21:00:00Z');
    await expect(
      resolveScheduledPayrollRange(
        source,
        9,
        null,
        ReportScheduleTypeEnum.ANNUAL,
        due,
        'Africa/Dar_es_Salaam',
        {},
      ),
    ).resolves.toEqual({ dateFrom: '2026-08-01', dateTo: '2027-07-31' });
    await expect(
      resolveScheduledPayrollRange(
        source,
        9,
        null,
        ReportScheduleTypeEnum.QUARTERLY,
        due,
        'Africa/Dar_es_Salaam',
        {},
      ),
    ).resolves.toEqual({ dateFrom: '2027-05-01', dateTo: '2027-07-31' });
  });

  it('uses the same dates and locked ledger for the register preview and download', async () => {
    const dataSource = {
      query: jest
        .fn()
        .mockResolvedValueOnce([{ financial_year_start_month: 7 }])
        .mockResolvedValueOnce([{ total: '1' }])
        .mockResolvedValueOnce([
          { run_no: 'RUN-6', financial_year: 2026, scheduled_tax_year: 2027 },
        ])
        .mockResolvedValueOnce([{ financial_year_start_month: 7 }])
        .mockResolvedValueOnce([
          { run_no: 'RUN-6', financial_year: 2026, scheduled_tax_year: 2027 },
        ]),
    };
    const service = new AnalyticsOperationalReportService(
      { log: jest.fn() } as never,
      { resolveForAction: jest.fn().mockResolvedValue(companyScope) } as never,
      {} as never,
      {} as never,
      {} as never,
      dataSource as never,
    );
    const report = await service.run(reportActor(), 'PAYROLL_REGISTER', {
      payroll_financial_year: 2026,
    });
    expect(report).toMatchObject({
      payroll_period: { dateFrom: '2026-07-01', dateTo: '2027-06-30' },
      rows: [{ financial_year: 2026, scheduled_tax_year: 2027 }],
    });
    const file = await service.export(reportActor(), 'PAYROLL_REGISTER', {
      payroll_financial_year: 2026,
      output_format: 'CSV',
    });
    expect(file.filename).toContain('2026-07-01_to_2027-06-30');
    expect(file.buffer.toString()).toContain('RUN-6,2026,2027');
    for (const call of [
      dataSource.query.mock.calls[2],
      dataSource.query.mock.calls[4],
    ]) {
      expect(call[0]).toContain('FROM analytics.payroll_register');
      expect(call[0]).toContain('EXTRACT(YEAR FROM p.scheduled_payment_date)');
      expect(call[1].slice(0, 3)).toEqual([9, '2026-07-01', '2027-06-30']);
    }
    await expect(
      service.run(
        reportActor(payrollPermissions, 'team'),
        'PAYROLL_REGISTER',
        {},
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.export(
        reportActor(
          payrollPermissions.filter((p) => p !== 'payroll:runs-export'),
        ),
        'PAYROLL_REGISTER',
        {},
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(dataSource.query).toHaveBeenCalledTimes(5);
  });

  it('recomputes payroll from current settings on cached HR dashboard requests', async () => {
    const totals = [
      { all_currencies: 1, locked_runs: '1' },
      {
        all_currencies: 0,
        currency: 'TZS',
        gross_pay: '100.10',
        net_pay: '90.10',
      },
      {
        all_currencies: 0,
        currency: 'USD',
        gross_pay: '20.20',
        net_pay: '15.20',
      },
    ];
    const dataSource = {
      query: jest
        .fn()
        .mockResolvedValueOnce([{ financial_year_start_month: 7 }])
        .mockResolvedValueOnce(totals)
        .mockResolvedValueOnce([{ financial_year_start_month: 1 }])
        .mockResolvedValueOnce(totals),
    };
    const service = new AnalyticsDashboardService(
      dataSource as never,
      {
        resolve: jest.fn().mockResolvedValue(companyScope),
        resolveForAction: jest.fn().mockResolvedValue(companyScope),
      } as never,
      {} as never,
      {
        key: jest.fn(),
        get: jest.fn().mockReturnValue({ workforce: {} }),
      } as never,
      { log: jest.fn() } as never,
      {} as never,
      {} as never,
    );
    const filters = {
      date_from: '2026-12-01',
      date_to: '2026-12-31',
      payroll_financial_year: 2026,
    };
    const first = await service.hrDashboard(reportActor(), filters);
    expect(first).toMatchObject({
      payroll: {
        period: { dateFrom: '2026-07-01' },
        locked_runs: 1,
        totals_by_currency: [{ currency: 'TZS' }, { currency: 'USD' }],
      },
    });
    expect(await service.hrDashboard(reportActor(), filters)).toMatchObject({
      payroll: { period: { dateFrom: '2026-01-01' } },
    });
    expect(
      await service.hrDashboard(
        reportActor(['analytics:dashboards-hr']),
        filters,
      ),
    ).not.toHaveProperty('payroll');
    expect(dataSource.query).toHaveBeenCalledTimes(4);
  });
});
