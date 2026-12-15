import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import type { PayrollArrearsService } from './payroll-arrears.service';
import {
  createPayrollReportSheet,
  payrollReportMoneyFormat,
  stylePayrollReportGrandTotal,
  stylePayrollReportTable,
  stylePayrollReportTitles,
} from './payroll-run-report-layout';
import { excelPayrollAmount } from './payroll-run-report-schedules';
import { PayrollMoney } from './payroll-money.util';

type Records = Awaited<ReturnType<PayrollArrearsService['list']>>;
export const arrearsExportFormats = ['xlsx', 'pdf', 'csv'] as const;

export async function exportArrears(
  records: Records,
  format: (typeof arrearsExportFormats)[number],
  printedBy: string,
  scope: string,
) {
  const headers = [
    'Employee Number',
    'Employee Name',
    'Original Period',
    'Starting Period',
    'Source Module',
    'Source Reference',
    'Component',
    'Currency',
    'Approval Status',
    'Original',
    'Corrected',
    'Previously Paid',
    'Prior Adjustments',
    'Arrears',
    'Posted',
    'Settled',
    'Outstanding',
  ];
  const rows = records.map((row) => [
    row.employee_no,
    row.employee_name,
    row.original_period,
    row.scheduled_period,
    row.source_module,
    row.source_reference,
    row.component_name,
    row.currency,
    row.status,
    row.original,
    row.corrected,
    row.previously_paid,
    row.previously_adjusted,
    row.amount,
    row.posted,
    row.settled,
    row.outstanding,
  ]);
  const time = new Date().toLocaleString('en-GB', {
    timeZone: 'Africa/Dar_es_Salaam',
  });
  if (format === 'csv') {
    const csv = [headers, ...rows]
      .map((row) =>
        row
          .map((value) => {
            const raw = value ?? '';
            const safe = /^[\s]*[=+@-]|^[\r\n\t]/.test(raw) ? "'" + raw : raw;
            return '"' + safe.replace(/"/g, '""') + '"';
          })
          .join(','),
      )
      .join('\r\n');
    return {
      buffer: Buffer.from('\uFEFF' + csv),
      contentType: 'text/csv; charset=utf-8',
    };
  }
  if (format === 'pdf') {
    const doc = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true });
    const chunks: Buffer[] = [];
    const file = new Promise<Buffer>((resolve, reject) => {
      doc.on('data', (chunk: Buffer) => chunks.push(chunk));
      doc.once('end', () => resolve(Buffer.concat(chunks)));
      doc.once('error', reject);
    });
    doc.fontSize(18).text('Arrears Register', { align: 'center' });
    doc.moveDown().fontSize(10).text(`Printed by ${printedBy} · ${time} EAT`);
    doc.text(`Payroll period ${scope}`).moveDown();
    for (const record of records) {
      if (doc.y > 665) doc.addPage();
      doc
        .font('Helvetica-Bold')
        .text(`${record.employee_no}  ${record.employee_name}`);
      doc
        .font('Helvetica')
        .text(
          `${record.component_name}  •  ${record.original_period}  •  ${record.source_reference}`,
        );
      doc
        .text(
          `Arrears ${record.currency} ${record.amount}   Settled ${record.settled}   Outstanding ${record.outstanding}   ${record.status}`,
        )
        .moveDown();
    }
    doc.end();
    return { buffer: await file, contentType: 'application/pdf' };
  }
  const workbook = new ExcelJS.Workbook();
  const sheet = createPayrollReportSheet(workbook, 'Arrears Register');
  sheet.getCell('A1').value = 'Printed By';
  sheet.getCell('B1').value = printedBy;
  sheet.getCell('A2').value = 'Printed Date & Time';
  sheet.getCell('B2').value = `${time} EAT`;
  sheet.getCell('A3').value = 'Payroll Period';
  sheet.getCell('B3').value = scope;
  sheet.getRow(5).values = headers;
  headers.forEach((header, index) => {
    const column = sheet.getColumn(index + 1);
    column.width = Math.max(index === 1 ? 32 : 19, header.length + 2);
    if (index >= 9) column.numFmt = payrollReportMoneyFormat;
  });
  stylePayrollReportTitles(sheet, 3, headers.length, ['Arrears Register']);
  const totals = new Map<string, bigint[]>();
  for (const row of rows) {
    const currency = row[7]!;
    const numbers = row
      .slice(9)
      .map((amount) => (amount === null ? null : PayrollMoney.toCents(amount)));
    const total = totals.get(currency) ?? numbers.map(() => 0n);
    numbers.forEach((value, index) => {
      total[index] += value ?? 0n;
    });
    totals.set(currency, total);
    sheet.addRow([
      ...row.slice(0, 9),
      ...numbers.map((value) =>
        value === null ? null : excelPayrollAmount(value),
      ),
    ]);
  }
  for (const [currency, totalsForCurrency] of totals) {
    const row = sheet.addRow([
      'Grand Total',
      null,
      null,
      null,
      null,
      null,
      null,
      currency,
      null,
      ...totalsForCurrency.map(excelPayrollAmount),
    ]);
    stylePayrollReportGrandTotal(row, headers.length);
  }
  stylePayrollReportTable(sheet, 5);
  return {
    buffer: Buffer.from(await workbook.xlsx.writeBuffer()),
    contentType:
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  };
}
