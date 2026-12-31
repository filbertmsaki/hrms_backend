import {
  PDF_PAGE_MARGIN,
  PDF_STANDARD_MARGINS,
} from '../../../common/pdf/hr-document-kit';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import type { KpiReportDocument } from './kpi-report.service';
import { APP_BRAND, APP_NAME } from '../../../config/app-brand';

function reportDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat('en-GB', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'UTC',
      }).format(date) + ' UTC';
}

function reportScope(report: KpiReportDocument): string[] {
  const labels: Record<string, string> = {
    employeeId: 'Employee',
    departmentId: 'Department',
    branchId: 'Branch',
    cycleId: 'Evaluation cycle',
    status: 'Status',
  };
  return Object.entries(report.filters)
    .filter(([key]) => !['page', 'limit', 'periodId'].includes(key))
    .map(([key, value]) => `${labels[key] ?? key}: ${value}`);
}

function emptySectionText(title: string): string {
  if (title.startsWith('Scorecards'))
    return 'No published scorecards match this report.';
  if (title.startsWith('Assigned KPI'))
    return 'No approved KPI results match this report.';
  if (title.startsWith('Finalized'))
    return 'No finalized evaluations match this report.';
  return 'No records match this report.';
}

/** Excel treats leading operator characters as formulas even in a text field. */
export function safeSpreadsheetText(value: unknown): string {
  const text =
    value == null
      ? ''
      : typeof value === 'object'
        ? JSON.stringify(value)
        : // eslint-disable-next-line @typescript-eslint/no-base-to-string
          String(value);
  return /^\s*[=+@-]/.test(text) ? `'${text}` : text;
}

export function reportCsv(report: KpiReportDocument): string {
  const cell = (value: unknown) =>
    `"${(typeof value === 'number' ? String(value) : safeSpreadsheetText(value)).replaceAll('"', '""')}"`;
  const rows: unknown[][] = [
    [report.title],
    ['Company', report.company],
    ['Period', report.period],
    ['Generated', report.generatedAt],
    ['Page', report.page],
    ['Filters', report.filters],
    ...report.summary.map((line) => [line]),
    [],
  ];
  for (const section of report.sections) {
    rows.push([section.title], section.columns);
    rows.push(
      ...section.rows.map((row) =>
        section.columns.map((column) => row[column]),
      ),
    );
    if (section.note) rows.push([section.note]);
    rows.push([]);
  }
  rows.push(...report.limitations.map((line) => [line]));
  return `\uFEFF${rows.map((row) => row.map(cell).join(',')).join('\r\n')}`;
}

export async function reportXlsx(report: KpiReportDocument): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = `${APP_NAME} KPI Management`;
  const sheet = workbook.addWorksheet('KPI report', {
    views: [{ state: 'frozen', ySplit: 5 }],
  });
  sheet.columns = Array.from(
    {
      length: Math.max(
        2,
        ...report.sections.map((section) => section.columns.length),
      ),
    },
    () => ({ width: 25 }),
  );
  const heading = (value: string) => {
    const row = sheet.addRow([safeSpreadsheetText(value)]);
    row.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    row.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF245A75' },
    };
  };
  heading(report.title);
  sheet.addRow(['Company', safeSpreadsheetText(report.company)]);
  sheet.addRow(['Period', safeSpreadsheetText(report.period)]);
  sheet.addRow(['Generated', reportDate(report.generatedAt)]);
  sheet.addRow([
    'Page',
    `${report.page} · ${report.pageSize} records per page`,
  ]);
  const scope = reportScope(report);
  if (scope.length)
    sheet.addRow([
      'Additional filters',
      safeSpreadsheetText(scope.join(' · ')),
    ]);
  sheet.addRow([]);
  heading('Management summary');
  for (const sentence of report.summary)
    sheet.addRow([safeSpreadsheetText(sentence)]);
  sheet.addRow([]);
  for (const section of report.sections) {
    heading(section.title);
    const headers = sheet.addRow(section.columns);
    headers.font = { bold: true };
    for (const record of section.rows)
      sheet.addRow(
        section.columns.map((column) => {
          const value = record[column];
          return typeof value === 'number' ? value : safeSpreadsheetText(value);
        }),
      );
    if (!section.rows.length) sheet.addRow([emptySectionText(section.title)]);
    if (section.note) sheet.addRow([safeSpreadsheetText(section.note)]);
    sheet.addRow([]);
  }
  if (report.limitations.length) {
    heading('Notes and limitations');
    for (const note of report.limitations)
      sheet.addRow([safeSpreadsheetText(note)]);
  }
  const data = await workbook.xlsx.writeBuffer();
  return Buffer.from(data);
}

/** Space above the 1 inch bottom margin kept for the page footer. */
const KPI_FOOTER_BAND = 20;

export async function reportPdf(report: KpiReportDocument): Promise<Buffer> {
  // 1 inch frame; the page footer sits in a band inside the bottom margin.
  const pdf = new PDFDocument({
    size: 'A4',
    margins: {
      ...PDF_STANDARD_MARGINS,
      bottom: PDF_PAGE_MARGIN + KPI_FOOTER_BAND,
    },
    bufferPages: true,
  });
  const left = pdf.page.margins.left;
  const width = pdf.page.width - left - pdf.page.margins.right;
  const limit = () => pdf.page.height - pdf.page.margins.bottom;
  const chunks: Buffer[] = [];
  pdf.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
  });
  const heading = (text: string) => {
    // Keep a heading with at least its first lines.
    if (pdf.y > limit() - 60) pdf.addPage();
    pdf
      .moveDown(0.65)
      .font('Helvetica-Bold')
      .fontSize(11)
      .fillColor('#245A75')
      .text(text);
    pdf.moveDown(0.3).font('Helvetica').fontSize(9).fillColor('#1f2937');
  };
  pdf
    .font('Helvetica-Bold')
    .fontSize(18)
    .fillColor('#245A75')
    .text(report.title);
  pdf
    .font('Helvetica')
    .fontSize(9)
    .fillColor('#475569')
    .text(`${report.company}  |  ${report.period}`)
    .text(
      `Generated ${reportDate(report.generatedAt)}  |  Report page ${report.page}`,
    );
  const scope = reportScope(report);
  if (scope.length) pdf.text(scope.join('  |  '));
  heading('Management summary');
  for (const sentence of report.summary) {
    pdf.fillColor('#245A75').text('•', { continued: true });
    pdf.fillColor('#1f2937').text(`  ${sentence}`, { width });
    pdf.moveDown(0.2);
  }
  for (const section of report.sections) {
    heading(section.title);
    if (!section.rows.length)
      pdf
        .fillColor('#64748b')
        .text(emptySectionText(section.title))
        .fillColor('#1f2937');
    else if (section.columns.length === 2) {
      for (const record of section.rows) {
        if (pdf.y > limit() - 30) pdf.addPage();
        const y = pdf.y;
        pdf.font('Helvetica').fontSize(9).fillColor('#1f2937');
        pdf.text(String(record[section.columns[0]] ?? '—'), left, y, {
          width: width - 120,
        });
        pdf
          .font('Helvetica-Bold')
          .text(
            String(record[section.columns[1]] ?? '—'),
            left + width - 100,
            y,
            {
              width: 100,
              align: 'right',
            },
          );
        pdf
          .moveTo(left, Math.max(pdf.y, y + 12) + 3)
          .lineTo(left + width, Math.max(pdf.y, y + 12) + 3)
          .strokeColor('#e2e8f0')
          .lineWidth(0.5)
          .stroke();
        pdf.y = Math.max(pdf.y, y + 12) + 8;
      }
    } else {
      for (const record of section.rows) {
        if (pdf.y > limit() - 60) pdf.addPage();
        pdf
          .font('Helvetica-Bold')
          .fontSize(9)
          .text(String(record[section.columns[0]] ?? 'Record'), {
            continued: false,
          });
        pdf.font('Helvetica').fontSize(8);
        for (const column of section.columns.slice(1))
          pdf.text(`${column}: ${record[column] ?? '—'}`, { width });
        pdf.moveDown(0.35);
      }
      pdf.fontSize(9);
    }
    if (section.note)
      pdf
        .moveDown(0.25)
        .fillColor('#64748b')
        .fontSize(8)
        .text(section.note)
        .fontSize(9)
        .fillColor('#1f2937');
  }
  if (report.limitations.length) {
    heading('Notes and limitations');
    for (const note of report.limitations) pdf.text(`• ${note}`, { width });
  }
  const count = pdf.bufferedPageRange().count;
  for (let page = 0; page < count; page++) {
    pdf.switchToPage(page);
    const savedBottom = pdf.page.margins.bottom;
    pdf.page.margins.bottom = 0;
    // Right-aligned by hand: only the first word of the product name is bold.
    const y = pdf.page.height - PDF_PAGE_MARGIN - 10;
    const rest = ` ${APP_BRAND.secondary} KPI Management  •  ${page + 1} / ${count}`;
    pdf.fontSize(8).fillColor('#64748b').font('Helvetica');
    const restX = left + width - pdf.widthOfString(rest);
    pdf.text(rest, restX, y, { lineBreak: false });
    pdf.font('Helvetica-Bold');
    const brandX = restX - pdf.widthOfString(APP_BRAND.primary);
    pdf.text(APP_BRAND.primary, brandX, y, { lineBreak: false });
    pdf.page.margins.bottom = savedBottom;
  }
  pdf.end();
  return done;
}
