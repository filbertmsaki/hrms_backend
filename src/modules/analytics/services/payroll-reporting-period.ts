import { BadRequestException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { payrollYear } from '../../hr/payroll/services/payroll-period-settings';
import { payrollBusinessDate } from '../../hr/payroll/services/payroll-setup.helpers';

export const PAYROLL_REGISTER = 'PAYROLL_REGISTER';

export async function readPayrollFinancialYearStart(
  source: Pick<DataSource, 'query'>,
  companyId: number,
): Promise<number> {
  const [settings] = await source.query<
    Array<{ financial_year_start_month: number }>
  >(
    'SELECT financial_year_start_month FROM payroll_settings WHERE company_id = $1',
    [companyId],
  );
  return settings?.financial_year_start_month ?? 1;
}

export function payrollFinancialQuarter(
  financialYear: ReturnType<typeof payrollYear>,
  quarter: number,
) {
  const startMonth = Number(financialYear.from.slice(5, 7)) - 1;
  const offset = (quarter - 1) * 3;
  return {
    dateFrom: new Date(Date.UTC(financialYear.year, startMonth + offset, 1))
      .toISOString()
      .slice(0, 10),
    dateTo: new Date(Date.UTC(financialYear.year, startMonth + offset + 3, 0))
      .toISOString()
      .slice(0, 10),
  };
}

export function payrollReportingPeriod(
  startMonth: number,
  filters: {
    date_from?: string;
    date_to?: string;
    payroll_financial_year?: number;
    year?: number;
    month?: string;
    quarter?: number;
  },
  today = payrollBusinessDate(),
) {
  const explicitFrom = filters.date_from;
  const explicitTo = filters.date_to;
  for (const date of [explicitFrom, explicitTo]) {
    if (date === undefined) continue;
    const parsed = new Date(`${date}T00:00:00Z`);
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(parsed.getTime()) ||
      parsed.toISOString().slice(0, 10) !== date
    ) {
      throw new BadRequestException('Use a valid YYYY-MM-DD payroll date.');
    }
  }

  const requestedYear = filters.payroll_financial_year ?? filters.year;
  const year = requestedYear == null ? null : Number(requestedYear);
  if (year != null && (!Number.isInteger(year) || year < 1900 || year > 9998)) {
    throw new BadRequestException(
      'Use a financial year between 1900 and 9998.',
    );
  }
  const anchor =
    year == null
      ? (explicitFrom ?? explicitTo ?? today)
      : `${year}-${String(startMonth).padStart(2, '0')}-01`;
  const financialYear = payrollYear(anchor, startMonth);
  let dateFrom = financialYear.from;
  let dateTo = financialYear.to;
  let basis: 'FINANCIAL_YEAR' | 'FINANCIAL_QUARTER' | 'CUSTOM' =
    'FINANCIAL_YEAR';
  if (explicitFrom || explicitTo) {
    dateFrom = explicitFrom ?? dateFrom;
    dateTo = explicitTo ?? dateTo;
    basis = 'CUSTOM';
  } else if (filters.month != null) {
    const month = Number(filters.month);
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      throw new BadRequestException('Use a payroll month between 1 and 12.');
    }
    const calendarYear = financialYear.year + (month < startMonth ? 1 : 0);
    dateFrom = `${calendarYear}-${String(month).padStart(2, '0')}-01`;
    dateTo = new Date(Date.UTC(calendarYear, month, 0))
      .toISOString()
      .slice(0, 10);
    basis = 'CUSTOM';
  } else if (filters.quarter != null) {
    const quarter = Number(filters.quarter);
    if (!Number.isInteger(quarter) || quarter < 1 || quarter > 4) {
      throw new BadRequestException('Use a financial quarter between 1 and 4.');
    }
    ({ dateFrom, dateTo } = payrollFinancialQuarter(financialYear, quarter));
    basis = 'FINANCIAL_QUARTER';
  }
  if (dateFrom > dateTo) {
    throw new BadRequestException(
      'Payroll start date must be on or before the end date.',
    );
  }
  const firstYear = payrollYear(dateFrom, startMonth);
  return {
    dateFrom,
    dateTo,
    basis,
    financialYear: dateTo <= firstYear.to ? firstYear : null,
    financialYearStartMonth: startMonth,
    dateBasis: 'PAYROLL_PERIOD_START_DATE' as const,
  };
}

export type PayrollReportingPeriod = ReturnType<typeof payrollReportingPeriod>;
