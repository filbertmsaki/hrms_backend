import {
  PDF_PAGE_MARGIN,
  PDF_STANDARD_MARGINS,
} from '../../../common/pdf/hr-document-kit';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import type { KpiReportDocument } from './kpi-report.service';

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
  const cell = (value: unknown) => `"${(typeof value === 'number' ? String(value) : safeSpreadsheetText(value)).replaceAll('"', '""')}"`;
  const rows: unknown[][] = [
    [report.title], ['Company', report.company], ['Period', report.period],
    ['Generated', report.generatedAt], ['Page', report.page],
    ['Filters', report.filters], ...report.summary.map((line) => [line]), [],
  ];
  for (const section of report.sections) {
    rows.push([section.title], section.columns);
    rows.push(...section.rows.map((row) => section.columns.map((column) => row[column])));
    if (section.note) rows.push([section.note]);
    rows.push([]);
  }
  rows.push(...report.limitations.map((line) => [line]));
  return `\uFEFF${rows.map((row) => row.map(cell).join(',')).join('\r\n')}`;
}

export async function reportXlsx(report: KpiReportDocument): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'HRMS KPI Management';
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
  sheet.addRow(['Generated', report.generatedAt]);
  sheet.addRow(['Page', report.page]);
  sheet.addRow([
    'Filters',
    safeSpreadsheetText(JSON.stringify(report.filters)),
  ]);
  sheet.addRow([]);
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
      .moveDown(0.7)
      .font('Helvetica-Bold')
      .fontSize(12)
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
    .text(`Generated ${report.generatedAt}  |  Page ${report.page}`)
    .text(`Filters: ${JSON.stringify(report.filters)}`);
  heading('Management summary');
  for (const sentence of report.summary) pdf.text(`• ${sentence}`, { width });
  for (const section of report.sections) {
    heading(section.title);
    if (!section.rows.length)
      pdf
        .fillColor('#64748b')
        .text('No authorized records for these filters.')
        .fillColor('#1f2937');
    else {
      for (const record of section.rows) {
        if (pdf.y > limit() - 30) pdf.addPage();
        pdf
          .font('Helvetica-Bold')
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
      pdf.fillColor('#64748b').text(section.note).fillColor('#1f2937');
  }
  heading('Notes and limitations');
  for (const note of report.limitations) pdf.text(`• ${note}`, { width });
  const count = pdf.bufferedPageRange().count;
  for (let page = 0; page < count; page++) {
    pdf.switchToPage(page);
    const savedBottom = pdf.page.margins.bottom;
    pdf.page.margins.bottom = 0;
    pdf
      .font('Helvetica')
      .fontSize(8)
      .fillColor('#64748b')
      .text(
        `HRMS KPI Management  •  ${page + 1} / ${count}`,
        left,
        pdf.page.height - PDF_PAGE_MARGIN - 10,
        { width, align: 'right', lineBreak: false },
      );
    pdf.page.margins.bottom = savedBottom;
  }
  pdf.end();
  return done;
}
