import type { PayrollPeriod } from '../entities/payroll-calendar.entities';
import type { PayrollSettings } from '../entities/payroll-settings.entity';
import { PayrollPeriodStatusEnum } from '../payroll.enums';

export const DEFAULT_PAYROLL_REFERENCE_FORMAT = 'RUN-{run}';
export const PAYROLL_ROUNDING_MODES = ['HALF_UP', 'HALF_EVEN', 'DOWN'] as const;
export type PayrollRoundingMode = (typeof PAYROLL_ROUNDING_MODES)[number];
export type PayrollEarningsRounding = {
  precision: number;
  mode: PayrollRoundingMode;
};

export function earningsRounding(
  settings?: Pick<PayrollSettings, 'decimalPrecision' | 'roundingMode'> | null,
): PayrollEarningsRounding | undefined {
  return settings?.roundingMode
    ? { precision: settings.decimalPrecision, mode: settings.roundingMode }
    : undefined;
}

const dayMillis = 86_400_000;

export function isPayrollReferenceFormat(value: string): boolean {
  return (
    value.length <= 60 &&
    value.includes('{run}') &&
    /^[A-Za-z0-9_-]+$/.test(
      value.replace(/\{(?:run|period|company)\}/g, '1'),
    ) &&
    value
      .replace(/\{period\}/g, '0'.repeat(20))
      .replace(/\{(?:run|company)\}/g, '0'.repeat(10)).length <= 69
  );
}

export function payrollRunReference(
  format: string | undefined,
  run: { id: number; companyId: number },
  period: Pick<PayrollPeriod, 'code'>,
): string {
  const values = {
    run: String(run.id),
    company: String(run.companyId),
    period: period.code,
  };
  return (format ?? DEFAULT_PAYROLL_REFERENCE_FORMAT).replace(
    /\{(run|period|company)\}/g,
    (_token, name: keyof typeof values) => values[name],
  );
}

export function payrollYear(date: string, startMonth: number) {
  const year =
    Number(date.slice(0, 4)) - (Number(date.slice(5, 7)) < startMonth ? 1 : 0);
  const from = `${year}-${String(startMonth).padStart(2, '0')}-01`;
  const next = Date.UTC(year + 1, startMonth - 1, 1);
  return {
    year,
    from,
    to: new Date(next - dayMillis).toISOString().slice(0, 10),
  };
}

export function statutoryPayrollYear(date: string) {
  return payrollYear(date, 1);
}

export function payrollProcessingDate(
  period: Pick<PayrollPeriod, 'paymentDate' | 'cutoffDate'> &
    Partial<Pick<PayrollPeriod, 'processingDateOverride'>>,
  daysBeforePayment = 0,
) {
  if (period.processingDateOverride) return period.processingDateOverride;
  const payment = Date.parse(`${period.paymentDate}T00:00:00Z`);
  const target = new Date(payment - daysBeforePayment * dayMillis)
    .toISOString()
    .slice(0, 10);
  return target < period.cutoffDate ? period.cutoffDate : target;
}

export function periodSettings(
  period: Pick<PayrollPeriod, 'startDate' | 'cutoffDate' | 'paymentDate'> &
    Partial<
      Pick<
        PayrollPeriod,
        'processingDateOverride' | 'status' | 'readinessSnapshot'
      >
    >,
  settings: Pick<
    PayrollSettings,
    'financialYearStartMonth' | 'openingPeriodStart' | 'processingLeadDays'
  > | null,
) {
  if (
    period.status === PayrollPeriodStatusEnum.LOCKED ||
    period.status === PayrollPeriodStatusEnum.CLOSED
  ) {
    const snapshot = period.readinessSnapshot?.payrollSchedule as
      | {
          processingDate: string;
          financialYear: ReturnType<typeof payrollYear>;
          taxYear: ReturnType<typeof payrollYear>;
        }
      | undefined;
    if (snapshot) return { ...snapshot, beforeOpeningPeriod: false };
    settings = null;
  }
  return {
    processingDate: payrollProcessingDate(period, settings?.processingLeadDays),
    financialYear: payrollYear(
      period.startDate,
      settings?.financialYearStartMonth ?? 1,
    ),
    // The Tanzanian employment income year is a calendar year, independent of the fiscal year.
    taxYear: statutoryPayrollYear(period.paymentDate),
    beforeOpeningPeriod:
      !!settings?.openingPeriodStart &&
      period.startDate < settings.openingPeriodStart,
  };
}
