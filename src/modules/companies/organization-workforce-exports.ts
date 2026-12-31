import { Workbook } from 'exceljs';
import PDFDocument from 'pdfkit';
import {
  HR_DOC_TOKENS,
  PDF_PAGE_MARGIN,
} from '../../common/pdf/hr-document-kit';
import { escapeCsvCell } from '../hr/attendance/processing/reports/attendance-report.utils';
import { OrganizationWorkforceExportFormat } from './dtos/organization-workforce-report.dto';
import {
  type OrganizationWorkforceReport,
  workforceMetricKeys,
  workforceMetrics,
} from './organization-workforce-report.service';

const heading = [
  'Company',
  ...workforceMetricKeys.map((key) => workforceMetrics[key]),
];
const contentTypes = {
  csv: 'text/csv; charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
};

export async function exportOrganizationWorkforceReport(
  report: OrganizationWorkforceReport,
  format: OrganizationWorkforceExportFormat,
) {
  const { organization, period, generatedAt } = report;
  const metadata = [organization.name, period.from, period.to, generatedAt];
  const rows = report.rows.map((company) => [
    company.legalName,
    ...workforceMetricKeys.map((key) => company[key]),
  ]);
  rows.push([
    'Selected companies total',
    ...workforceMetricKeys.map((key) => report.totals[key]),
  ]);
  let buffer: Buffer;
  switch (format) {
    case OrganizationWorkforceExportFormat.CSV:
      buffer = Buffer.from(
        [
          ['Organization', 'From', 'Through', 'Generated (UTC)', ...heading],
          ...rows.map((row) => [...metadata, ...row]),
        ]
          .map((row) => row.map(csvCell).join(','))
          .join('\r\n') + '\r\n',
      );
      break;
    case OrganizationWorkforceExportFormat.XLSX: {
      const workbook = new Workbook();
      const sheet = workbook.addWorksheet('Workforce', {
        views: [{ state: 'frozen', ySplit: 5 }],
      });
      sheet.columns = [36, 22, 14, 17, 19, 21, 24].map((width) => ({ width }));
      sheet.addRow(['Organization', organization.name]);
      sheet.addRow(['Period', period.from, period.to]);
      sheet.addRow(['Generated (UTC)', generatedAt]);
      sheet.addRow([]);
      sheet.addRow(heading).font = { bold: true };
      for (const row of rows) sheet.addRow(row);
      sheet.lastRow!.font = { bold: true };
      buffer = Buffer.from(await workbook.xlsx.writeBuffer());
      break;
    }
    case OrganizationWorkforceExportFormat.PDF:
      buffer = await workforcePdf(report, rows);
      break;
  }
  return {
    buffer,
    contentType: contentTypes[format],
    filename: `workforce-${organization.id}-${period.from}-${period.to}.${format}`,
  };
}

export function csvCell(value: string | number) {
  // Quoting a formula-looking label does not stop spreadsheet evaluation.
  return escapeCsvCell(
    typeof value === 'string' && /^(?:\s*[=+@-]|[\t\r\n])/.test(value)
      ? "'" + value
      : value,
  );
}

function workforcePdf(
  { organization, period, generatedAt }: OrganizationWorkforceReport,
  rows: (string | number)[][],
) {
  const doc = new PDFDocument({
    size: 'A4',
    layout: 'landscape',
    margin: PDF_PAGE_MARGIN,
  });
  const chunks: Buffer[] = [];
  const finished = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.once('end', () => resolve(Buffer.concat(chunks)));
    doc.once('error', reject);
  });
  const widths = [176, 77, 58, 72, 96, 95, 113];
  const bottom = doc.page.height - PDF_PAGE_MARGIN;
  let y = PDF_PAGE_MARGIN;
  const rowHeight = (row: (string | number)[]) =>
    Math.max(
      ...row.map((value, index) =>
        doc.heightOfString(String(value), { width: widths[index] - 8 }),
      ),
    ) + 10;
  const drawRow = (row: (string | number)[], height: number) => {
    let x = PDF_PAGE_MARGIN;
    for (const [index, value] of row.entries()) {
      doc.text(String(value), x, y + 4, {
        width: widths[index] - 8,
        align: typeof value === 'number' ? 'right' : 'left',
      });
      x += widths[index];
    }
    y += height;
    doc
      .moveTo(PDF_PAGE_MARGIN, y)
      .lineTo(x, y)
      .strokeColor(HR_DOC_TOKENS.border)
      .stroke();
  };
  const header = () => {
    doc
      .font('Helvetica-Bold')
      .fontSize(18)
      .fillColor(HR_DOC_TOKENS.navy)
      .text(
        `${organization.name} workforce report`,
        PDF_PAGE_MARGIN,
        PDF_PAGE_MARGIN,
      );
    doc
      .font('Helvetica')
      .fontSize(10)
      .fillColor(HR_DOC_TOKENS.text)
      .text(
        `${period.from} through ${period.to}   |   Generated ${generatedAt}`,
      );
    y = doc.y + 12;
    doc.font('Helvetica-Bold').fontSize(9);
    drawRow(heading, rowHeight(heading));
  };
  header();
  for (const [index, row] of rows.entries()) {
    const font = index === rows.length - 1 ? 'Helvetica-Bold' : 'Helvetica';
    doc.font(font).fontSize(9);
    if (y + rowHeight(row) > bottom) {
      doc.addPage();
      header();
      doc.font(font).fontSize(9);
    }
    drawRow(row, rowHeight(row));
  }
  doc.end();
  return finished;
}
