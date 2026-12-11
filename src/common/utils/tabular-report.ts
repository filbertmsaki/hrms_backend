import { BadRequestException } from '@nestjs/common';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import type { Response } from 'express';

export type TabularReportFormat = 'csv' | 'xlsx' | 'pdf';

export type TabularReport = {
  title: string;
  columns: Array<{ header: string; key: string; width: number }>;
  rows: Record<string, unknown>[];
};

export async function writeTabularReport(
  response: Response,
  report: TabularReport,
  format: TabularReportFormat,
  filenameBase: string,
): Promise<void> {
  response.setHeader('Cache-Control', 'no-store');
  if (format === 'pdf') {
    if (report.rows.length > 1000)
      throw new BadRequestException('Choose a narrower date range for PDF.');
    response.status(200);
    response.setHeader('Content-Type', 'application/pdf');
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="${filenameBase}.pdf"`,
    );
    const document = new PDFDocument({
      size: 'A4',
      layout: 'landscape',
      margin: 32,
    });
    const bodyWidth = document.page.width - 64;
    const totalWidth = report.columns.reduce(
      (sum, column) => sum + column.width,
      0,
    );
    const draw = (cells: string[], header = false) => {
      const y = document.y;
      let x = 32;
      document.font(header ? 'Helvetica-Bold' : 'Helvetica').fontSize(8);
      report.columns.forEach((column, index) => {
        const width = (bodyWidth * column.width) / totalWidth;
        document.text(cells[index], x, y, {
          width: width - 4,
          height: 13,
          ellipsis: true,
        });
        x += width;
      });
      document.y = y + 16;
    };
    const heading = () => {
      document.font('Helvetica-Bold').fontSize(15).text(report.title, 32);
      document.moveDown(0.6);
      draw(
        report.columns.map(({ header }) => header),
        true,
      );
    };
    document.pipe(response);
    heading();
    for (const row of report.rows) {
      if (document.y > document.page.height - 52) {
        document.addPage();
        heading();
      }
      draw(
        report.columns.map(({ key }) => {
          const value = row[key];
          return typeof value === 'string' ||
            typeof value === 'number' ||
            typeof value === 'boolean' ||
            typeof value === 'bigint' ||
            typeof value === 'symbol'
            ? String(value)
            : '';
        }),
      );
    }
    document.end();
    return;
  }
  if (format === 'csv') {
    const escape = (value: unknown) => {
      const text =
        value === null || value === undefined
          ? ''
          : typeof value === 'object'
            ? JSON.stringify(value)
            : // eslint-disable-next-line @typescript-eslint/no-base-to-string
              String(value);
      // Neutralise spreadsheet formula injection.
      const safe =
        typeof value !== 'number' && /^[\s\uFEFF]*[=+\-@]|^[\t\r\n]/.test(text)
          ? `'${text}`
          : text;
      return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };
    const lines = [
      report.columns.map((column) => escape(column.header)).join(','),
      ...report.rows.map((row) =>
        report.columns.map((column) => escape(row[column.key])).join(','),
      ),
    ];
    response.setHeader('Content-Type', 'text/csv; charset=utf-8');
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="${filenameBase}.csv"`,
    );
    response.status(200).send(`\uFEFF${lines.join('\r\n')}`);
    return;
  }

  response.status(200);
  response.setHeader(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  );
  response.setHeader(
    'Content-Disposition',
    `attachment; filename="${filenameBase}.xlsx"`,
  );
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
    stream: response,
    useStyles: true,
    useSharedStrings: false,
  });
  const sheet = workbook.addWorksheet(report.title.slice(0, 31), {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  sheet.columns = report.columns;
  sheet.getRow(1).font = { bold: true };
  sheet.getRow(1).commit();
  for (const row of report.rows) sheet.addRow(row).commit();
  sheet.commit();
  await workbook.commit();
}
