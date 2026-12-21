import type { PayrollRunResult } from '../entities/payroll-run.entity';
import type { PayslipPdfContext } from './my-payslip-pdf.service';
import { PayrollMoney } from './payroll-money.util';

export type PayslipReleaseMode = 'ON_LOCK' | 'SCHEDULED' | 'MANUAL';

export type PayslipTemplate = {
  version: number;
  title: string;
  layout: 'DETAILED' | 'COMPACT';
  footer: string | null;
  showPaymentDetails: boolean;
  protectPdf: boolean;
};

export type PayslipPolicy = PayslipTemplate & {
  releaseMode: PayslipReleaseMode;
  releaseDelayDays: number;
  notifyEmail: boolean;
  notifySms: boolean;
};

export const defaultPayslipPolicy: PayslipPolicy = {
  version: 0,
  title: 'Payslip',
  layout: 'DETAILED',
  footer: null,
  showPaymentDetails: true,
  protectPdf: false,
  releaseMode: 'ON_LOCK',
  releaseDelayDays: 0,
  notifyEmail: false,
  notifySms: false,
};

export type PayslipAdjustment = {
  kind: 'Arrears' | 'Recovery';
  label: string;
  amount: string;
  remaining: string;
};

export type PayslipPresentation = Omit<
  PayslipPdfContext,
  'logo' | 'generatedAt'
> & {
  logoDigest: string | null;
  capturedAt: string;
  template: PayslipPolicy;
  adjustments: PayslipAdjustment[];
  gradeVersions?: NonNullable<PayrollRunResult['gradeVersions']>;
};

export type PayslipRunFacts = {
  start: string;
  end: string;
  scheduledPaymentDate: string;
  financialYearStartMonth?: number;
  result: PayrollRunResult;
};

export type PayslipYtd = {
  basis: 'CALENDAR' | 'FINANCIAL';
  from: string;
  through: string;
  statements: number;
  openingEntries?: number;
  gross: string;
  taxable: string | null;
  paye: string;
  employeeContributions: string;
  net: string;
};

export function payslipAdjustments(
  result?: Pick<PayrollRunResult, 'arrears' | 'employeeDeductions' | 'lines'>,
): PayslipAdjustment[] {
  const hidden = new Set(
    result?.lines
      ?.filter(({ hiddenOnPayslip }) => hiddenOnPayslip)
      .map(({ code }) => code),
  );
  const totals = new Map<PayslipAdjustment['kind'], PayslipAdjustment>();
  const items = [
    ...(result?.arrears ?? []).map((item) => ({
      kind: 'Arrears' as const,
      label: `#${item.arrearsId} · ${item.componentName} · ${item.sourcePeriod}`,
      amount: item.amount,
      remaining: item.outstandingAfter,
      code: item.componentCode,
    })),
    ...(result?.employeeDeductions ?? []).flatMap((item) =>
      item.outstandingAfter === undefined
        ? []
        : [
            {
              kind: 'Recovery' as const,
              label: `#${item.deductionId} · ${item.name}`,
              amount: item.amount,
              remaining: item.outstandingAfter,
              code: item.componentCode,
            },
          ],
    ),
  ];
  const visible = items.flatMap(({ code, ...item }) => {
    if (!hidden.has(code)) return [item];
    const previous = totals.get(item.kind);
    totals.set(item.kind, {
      kind: item.kind,
      label: `Other ${item.kind.toLowerCase()} adjustments`,
      amount: PayrollMoney.add(previous?.amount, item.amount),
      remaining: PayrollMoney.add(previous?.remaining, item.remaining),
    });
    return [];
  });
  return [...visible, ...totals.values()];
}
