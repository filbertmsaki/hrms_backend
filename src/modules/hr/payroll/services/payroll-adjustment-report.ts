import type ExcelJS from 'exceljs';
import type { EntityManager } from 'typeorm';
import type { PayrollPeriod } from '../entities/payroll-calendar.entities';
import { PayrollMoney } from './payroll-money.util';
import {
  createPayrollReportSheet,
  payrollReportMoneyFormat,
  stylePayrollReportGrandTotal,
  stylePayrollReportTable,
  stylePayrollReportTitles,
} from './payroll-run-report-layout';
import {
  excelPayrollAmount,
  type RenderDetails,
} from './payroll-run-report-schedules';
import { payrollBusinessDate } from './payroll-setup.helpers';

type Identity = {
  employee_no: string;
  employee_name: string;
  currency: string;
};
type Outstanding = Identity & {
  id: number;
  reference: string;
  category: string;
  due_on: string;
  days_due: number;
  amount: string;
  outstanding: string;
  reserved: string;
};
type Recovery = Outstanding & {
  payroll: string;
  direct: string;
  status: string;
};
type Schedule = Identity & {
  id: number;
  reference: string;
  period: string;
  due_on: string;
  target: string | null;
  rule: string;
  status: string;
};
type Statutory = Identity & {
  reference: string;
  period: string;
  jurisdiction: string;
  scheme_code: string;
  employee_difference: string;
  employer_difference: string;
  status: string;
  authority_reference: string;
  filing_reference: string | null;
  reconciliation_reference: string | null;
  earning_source_correction_id: number | null;
  final_settlement_reference: string | null;
};

type ReceiptJournal = Identity & {
  reference: string;
  date: string;
  reverses: string | null;
  debit: string;
  credit: string;
  amount: string;
};

export async function loadPayrollAdjustmentReport(
  manager: EntityManager,
  period: PayrollPeriod,
  printedAt: Date,
) {
  const params = [
    period.companyId,
    period.endDate,
    payrollBusinessDate(printedAt),
  ];
  const [arrears, recovery, schedule, statutory, receipts] = await Promise.all([
    manager.query<(Outstanding & { paid: string; original_period: string })[]>(
      `SELECT a.id, a.source_reference AS reference, component.name AS category, e.employee_no,
          concat_ws(' ',e.first_name,e.last_name) AS employee_name, a.currency, a.amount::text,
          source.name AS original_period, start.payment_date::text AS due_on,
          GREATEST(0,$3::date - start.payment_date) AS days_due,
          COALESCE(ledger.paid,0)::text AS paid, COALESCE(ledger.reserved,0)::text AS reserved,
          (a.amount - COALESCE(ledger.paid,0))::text AS outstanding
       FROM payroll_arrears a
       JOIN employees e ON (e.company_id,e.id) = (a.company_id,a.employee_id)
       JOIN payroll_periods source ON (source.company_id,source.id) = (a.company_id,a.source_period_id)
       JOIN payroll_periods start ON (start.company_id,start.id) = (a.company_id,a.start_period_id)
       JOIN salary_components component ON (component.company_id,component.code) = (a.company_id,a.component_code)
       LEFT JOIN LATERAL (
         SELECT SUM(amount) FILTER (WHERE paid) AS paid, SUM(amount) FILTER (WHERE NOT paid) AS reserved
         FROM payroll_arrears_allocation_status t WHERE (t.company_id,t.arrears_id) = (a.company_id,a.id)
       ) ledger ON true
       WHERE a.company_id = $1 AND source.end_date <= $2 AND a.status = 'APPROVED'
         AND a.amount > COALESCE(ledger.paid,0)
       ORDER BY start.payment_date,e.employee_no,a.id`,
      params,
    ),
    manager.query<Recovery[]>(
      `SELECT d.id, d.reference, c.name AS category, e.employee_no,
          concat_ws(' ',e.first_name,e.last_name) AS employee_name, d.currency, d.amount::text,
          p.payment_date::text AS due_on, GREATEST(0,$3::date - p.payment_date) AS days_due,
          COALESCE(b.payroll,0)::text AS payroll, COALESCE(b.direct,0)::text AS direct,
          COALESCE(b.reserved,0)::text AS reserved, d.status,
          (d.amount - COALESCE(b.payroll,0) - COALESCE(b.direct,0))::text AS outstanding
       FROM payroll_employee_deductions d
       JOIN employees e ON (e.company_id,e.id) = (d.company_id,d.employee_id)
       JOIN payroll_deduction_categories c ON (c.company_id,c.id) = (d.company_id,d.category_id)
       JOIN payroll_periods p ON (p.company_id,p.id) = (d.company_id,d.initial_period_id)
       LEFT JOIN payroll_recovery_balances b ON (b.company_id,b.deduction_id) = (d.company_id,d.id)
       WHERE d.company_id = $1 AND p.end_date <= $2 AND d.status IN ('APPROVED','SUSPENDED','DISPUTED')
         AND d.approved_by IS NOT NULL AND d.amount > COALESCE(b.payroll,0) + COALESCE(b.direct,0)
       ORDER BY p.payment_date,e.employee_no,d.id`,
      params,
    ),
    manager.query<Schedule[]>(
      `SELECT d.id, d.reference, e.employee_no, concat_ws(' ',e.first_name,e.last_name) AS employee_name,
          d.currency, plan.name AS period, plan.payment_date::text AS due_on, plan.target::text, plan.rule, d.status
       FROM payroll_employee_deductions d
       JOIN employees e ON (e.company_id,e.id) = (d.company_id,d.employee_id)
       JOIN payroll_deduction_categories c ON (c.company_id,c.id) = (d.company_id,d.category_id)
       JOIN payroll_periods first_period ON (first_period.company_id,first_period.id) = (d.company_id,d.initial_period_id)
       LEFT JOIN payroll_recovery_balances b ON (b.company_id,b.deduction_id) = (d.company_id,d.id)
       LEFT JOIN LATERAL (
         SELECT id FROM payroll_recovery_schedules s WHERE (s.company_id,s.deduction_id) = (d.company_id,d.id)
         ORDER BY id DESC LIMIT 1
       ) revision ON true
       JOIN LATERAL (
         SELECT p.name, p.payment_date, i.amount AS target, 'Custom installment' AS rule
         FROM payroll_recovery_schedule_items i
         JOIN payroll_periods p ON (p.company_id,p.id) = (i.company_id,i.period_id)
         WHERE (i.company_id,i.schedule_id) = (d.company_id,revision.id)
           AND (p.status IN ('SCHEDULED','OPEN','PROCESSING') OR p.id = $3)
         UNION ALL
         (SELECT p.name, p.payment_date,
            CASE WHEN c.calculation = 'FIXED' THEN LEAST(COALESCE(d.installment_amount,d.amount),c.period_maximum,
                 d.amount - COALESCE(b.allocated,0)) END,
            CASE WHEN c.calculation = 'FIXED' THEN 'Next fixed installment'
                 ELSE concat('Next percentage installment (',c.percentage,'%)') END
          FROM payroll_periods p WHERE revision.id IS NULL AND p.company_id = d.company_id
            AND p.calendar_id = first_period.calendar_id AND p.sequence >= first_period.sequence
            AND p.status IN ('SCHEDULED','OPEN','PROCESSING') AND p.end_date >= $2
            AND p.payment_date >= c.effective_from AND (c.effective_to IS NULL OR p.payment_date <= c.effective_to)
          ORDER BY p.sequence LIMIT 1)
       ) plan ON true
       WHERE d.company_id = $1 AND d.status IN ('APPROVED','SUSPENDED','DISPUTED')
         AND d.approved_by IS NOT NULL AND d.amount > COALESCE(b.allocated,0)
       ORDER BY plan.payment_date,e.employee_no,d.id`,
      [period.companyId, period.startDate, period.id],
    ),
    manager.query<Statutory[]>(
      `SELECT c.reference, e.employee_no, concat_ws(' ',e.first_name,e.last_name) AS employee_name,
          c.currency, p.name AS period, c.jurisdiction, c.scheme_code, c.status, c.authority_reference,
          c.filing_reference, c.reconciliation_reference, c.earning_source_correction_id,
          s.reference AS final_settlement_reference,
          (c.corrected_employee - c.prior_employee)::text AS employee_difference,
          (c.corrected_employer - c.prior_employer)::text AS employer_difference
       FROM payroll_statutory_corrections c
       JOIN employees e ON (e.company_id,e.id) = (c.company_id,c.employee_id)
       LEFT JOIN payroll_runs r ON (r.company_id,r.id) = (c.company_id,c.source_run_id)
       LEFT JOIN payroll_exit_settlements s ON (s.company_id,s.id) = (c.company_id,c.source_settlement_id)
       JOIN payroll_periods p ON (p.company_id,p.id) = (c.company_id,COALESCE(r.period_id,s.period_id))
       WHERE c.company_id = $1 AND p.end_date <= $2 AND c.status IN ('APPROVED','FILED','RECONCILED')
       ORDER BY p.end_date,e.employee_no,c.id`,
      params.slice(0, 2),
    ),
    manager.query<ReceiptJournal[]>(
      `SELECT e.employee_no, concat_ws(' ',e.first_name,e.last_name) AS employee_name, d.currency,
          r.reference, r.paid_on::text AS date, r.amount::text, original.reference AS reverses,
          debit.code AS debit, credit.code AS credit
       FROM payroll_recovery_receipt_journal j
       JOIN payroll_recovery_repayments r ON (r.company_id,r.id) = (j.company_id,j.receipt_id)
       JOIN payroll_employee_deductions d ON (d.company_id,d.id) = (j.company_id,j.deduction_id)
       JOIN employees e ON (e.company_id,e.id) = (d.company_id,d.employee_id)
       JOIN payroll_gl_accounts debit ON (debit.company_id,debit.id) = (j.company_id,j.debit_account_id)
       JOIN payroll_gl_accounts credit ON (credit.company_id,credit.id) = (j.company_id,j.credit_account_id)
       LEFT JOIN payroll_recovery_repayments original ON (original.company_id,original.id) = (r.company_id,r.reverses_id)
       WHERE j.company_id = $1 AND r.paid_on BETWEEN $2::date AND $3::date ORDER BY r.paid_on,r.id`,
      [period.companyId, period.startDate, period.endDate],
    ),
  ]);
  return { arrears, recovery, schedule, statutory, receipts };
}

export type PayrollAdjustmentReport = Awaited<
  ReturnType<typeof loadPayrollAdjustmentReport>
>;

export function addPayrollAdjustmentReport(
  workbook: ExcelJS.Workbook,
  period: string,
  details: RenderDetails,
  report: PayrollAdjustmentReport,
) {
  const cents = (value: string) => PayrollMoney.toCents(value);
  const age = (days: number) =>
    days === 0
      ? 'Current'
      : days <= 30
        ? '1–30'
        : days <= 60
          ? '31–60'
          : days <= 90
            ? '61–90'
            : 'Over 90';
  const identity = (row: Identity) => [
    row.employee_no,
    row.employee_name,
    row.currency,
  ];
  writeSheet(
    workbook,
    period,
    details,
    'Outstanding Arrears',
    [
      'Case',
      'Reference',
      'Component',
      'Original Period',
      'First Due On',
      'Days Past Due',
      'Age Band',
      'Arrears',
      'Paid',
      'Posted Unpaid',
      'Outstanding',
    ],
    report.arrears.map((r) => [
      ...identity(r),
      r.id,
      r.reference,
      r.category,
      r.original_period,
      r.due_on,
      r.days_due,
      age(r.days_due),
      cents(r.amount),
      cents(r.paid),
      cents(r.reserved),
      cents(r.outstanding),
    ]),
  );
  writeSheet(
    workbook,
    period,
    details,
    'Outstanding Recovery',
    [
      'Case',
      'Reference',
      'Category',
      'Status',
      'First Due On',
      'Days Past Due',
      'Age Band',
      'Recoverable',
      'Payroll Collected',
      'Direct Collected',
      'Reserved',
      'Outstanding',
    ],
    report.recovery.map((r) => [
      ...identity(r),
      r.id,
      r.reference,
      r.category,
      r.status,
      r.due_on,
      r.days_due,
      age(r.days_due),
      cents(r.amount),
      cents(r.payroll),
      cents(r.direct),
      cents(r.reserved),
      cents(r.outstanding),
    ]),
  );
  writeSheet(
    workbook,
    period,
    details,
    'Recovery Schedule',
    [
      'Case',
      'Reference',
      'Payroll Period',
      'Payment Date',
      'Rule',
      'Status',
      'Target Installment',
    ],
    report.schedule.map((r) => [
      ...identity(r),
      r.id,
      r.reference,
      r.period,
      r.due_on,
      r.rule,
      r.status,
      r.target === null ? null : cents(r.target),
    ]),
  );
  writeSheet(
    workbook,
    period,
    details,
    'Statutory Adjustments',
    [
      'Reference',
      'Original Period',
      'Jurisdiction',
      'Scheme',
      'Status',
      'Authority',
      'Filing Reference',
      'Reconciliation Reference',
      'Employee Difference',
      'Employer Difference',
      'Earning Source Correction ID',
      'Final Settlement Reference',
    ],
    report.statutory.map((r) => [
      ...identity(r),
      r.reference,
      r.period,
      r.jurisdiction,
      r.scheme_code,
      r.status,
      r.authority_reference,
      r.filing_reference,
      r.reconciliation_reference,
      cents(r.employee_difference),
      cents(r.employer_difference),
      r.earning_source_correction_id,
      r.final_settlement_reference,
    ]),
  );
  writeSheet(
    workbook,
    period,
    details,
    'Direct Recovery Journal',
    [
      'Receipt Reference',
      'Date',
      'Reverses Receipt',
      'Debit Account',
      'Credit Account',
      'Posted Amount',
    ],
    report.receipts.map((r) => [
      ...identity(r),
      r.reference,
      r.date,
      r.reverses,
      r.debit,
      r.credit,
      cents(r.amount),
    ]),
  );
}

function writeSheet(
  workbook: ExcelJS.Workbook,
  period: string,
  details: RenderDetails,
  title: string,
  fields: string[],
  rows: (string | number | bigint | null)[][],
) {
  if (!rows.length) return;
  const headers = [
    'Employee Number',
    'Employee Full Name',
    'Currency',
    ...fields,
  ];
  const sheet = createPayrollReportSheet(workbook, title);
  sheet.getCell('A1').value = 'Printed By';
  sheet.getCell('B1').value = details.printedBy;
  sheet.getCell('A2').value = 'Printed Date & Time';
  sheet.getCell('B2').value =
    `${details.printedAt.toLocaleString('en-GB', { timeZone: 'Africa/Dar_es_Salaam' })} EAT`;
  sheet.getCell('A3').value = 'Payroll Period';
  sheet.getCell('B3').value = period;
  headers.forEach((heading, index) => {
    sheet.getColumn(index + 1).width =
      index === 1 ? 32 : Math.max(16, heading.length + 2);
  });
  stylePayrollReportTitles(sheet, 3, headers.length, [
    title,
    '',
    'Register balances at export time',
  ]);
  sheet.getRow(5).values = headers;
  const totals = new Map<string, Map<number, bigint>>();
  for (const values of rows) {
    const currency = String(values[2]);
    const amounts = totals.get(currency) ?? new Map<number, bigint>();
    totals.set(currency, amounts);
    const row = sheet.addRow(
      values.map((value) =>
        typeof value === 'bigint' ? excelPayrollAmount(value) : value,
      ),
    );
    values.forEach((value, index) => {
      if (typeof value !== 'bigint') return;
      row.getCell(index + 1).numFmt = payrollReportMoneyFormat;
      amounts.set(index + 1, (amounts.get(index + 1) ?? 0n) + value);
    });
  }
  for (const [currency, amounts] of totals) {
    if (!amounts.size) continue;
    const row = sheet.addRow(['Grand Total', null, currency]);
    for (const [column, amount] of amounts) {
      row.getCell(column).value = excelPayrollAmount(amount);
      row.getCell(column).numFmt = payrollReportMoneyFormat;
    }
    stylePayrollReportGrandTotal(row, headers.length);
  }
  stylePayrollReportTable(sheet, 5);
}
