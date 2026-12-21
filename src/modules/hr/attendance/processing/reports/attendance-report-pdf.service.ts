import { PDF_STANDARD_MARGINS } from '../../../../../common/pdf/hr-document-kit';
import { Injectable } from '@nestjs/common';
import PDFDocument from 'pdfkit';
import type { Response } from 'express';
import {
  formatAttendanceDate,
  formatAttendanceTime,
  formatReportMinutes,
} from './attendance-report.utils';
import {
  AttendanceReportContext,
  AttendanceReportRow,
} from './attendance-report.types';

type AttendanceReportBatchReader = (
  writer: (rows: AttendanceReportRow[]) => Promise<void>,
) => Promise<void>;

type PdfColumn = {
  label: string;
  width: number;
};

@Injectable()
export class AttendanceReportPdfService {
  private readonly columns: PdfColumn[] = [
    { label: 'Employee Name', width: 0.12 },
    { label: 'Employee Number', width: 0.07 },
    { label: 'Attendance Date', width: 0.07 },
    { label: 'Check-In', width: 0.06 },
    { label: 'Check-Out', width: 0.06 },
    { label: 'Shift', width: 0.07 },
    { label: 'Timetable', width: 0.07 },
    { label: 'Attendance Status', width: 0.08 },
    { label: 'Record Completeness', width: 0.08 },
    { label: 'Arrival Status', width: 0.07 },
    { label: 'Departure Status', width: 0.07 },
    { label: 'Late Min.', width: 0.04 },
    { label: 'Early Min.', width: 0.04 },
    { label: 'Calc OT', width: 0.04 },
    { label: 'Approved OT', width: 0.05 },
    { label: 'Payable OT', width: 0.05 },
    { label: 'OT Approval?', width: 0.05 },
    { label: 'OT Approval Status', width: 0.08 },
  ];

  async export(
    response: Response,
    context: AttendanceReportContext,
    readRows: AttendanceReportBatchReader,
  ): Promise<void> {
    response.status(200);
    response.setHeader('Content-Type', 'application/pdf');
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="${context.filename}"`,
    );
    response.setHeader('Cache-Control', 'no-store');

    const document = new PDFDocument({
      margins: PDF_STANDARD_MARGINS,
      size: 'A3',
      layout: 'landscape',
      bufferPages: true,
    });
    const finished = new Promise<void>((resolve, reject) => {
      response.on('finish', () => resolve());
      response.on('error', reject);
    });

    document.pipe(response);

    let cursorY = this.drawPageHeader(document, context, true);
    let rowIndex = 0;

    await readRows((rows) => {
      for (const row of rows) {
        const cellValues = [
          row.employeeName,
          row.employeeNumber,
          formatAttendanceDate(row.attendanceDate),
          formatAttendanceTime(row.checkInAt, row.timezone),
          formatAttendanceTime(row.checkOutAt, row.timezone),
          row.shiftName,
          row.timetableName,
          row.primaryStatusLabel || row.attendanceStatus,
          row.punchStatusLabel ?? '',
          row.arrivalStatusLabel ?? '',
          row.departureStatusLabel ?? '',
          formatReportMinutes(row.lateMinutes),
          formatReportMinutes(row.earlyDepartureMinutes),
          formatReportMinutes(row.overtimeMinutes),
          formatReportMinutes(row.approvedOvertimeMinutes),
          formatReportMinutes(row.payableOvertimeMinutes),
          row.overtimeApprovalRequired ? 'Yes' : 'No',
          row.overtimeApprovalStatus ?? '',
        ];

        const rowHeight = this.calculateRowHeight(document, cellValues);
        if (cursorY + rowHeight > this.maxContentY(document)) {
          document.addPage({
            margins: PDF_STANDARD_MARGINS,
            size: 'A3',
            layout: 'landscape',
          });
          cursorY = this.drawPageHeader(document, context, false);
        }

        this.drawRow(document, cursorY, rowHeight, cellValues, rowIndex);
        cursorY += rowHeight;
        rowIndex += 1;
      }

      return Promise.resolve();
    });

    if (rowIndex === 0) {
      const rowHeight = 28;
      this.drawRow(
        document,
        cursorY,
        rowHeight,
        [
          'No attendance records found for the selected filters.',
          ...this.columns.slice(1).map(() => ''),
        ],
        0,
      );
    }

    this.addPageNumbers(document);
    document.end();

    await finished;
  }

  private drawPageHeader(
    document: PDFKit.PDFDocument,
    context: AttendanceReportContext,
    isFirstPage: boolean,
  ): number {
    const left = document.page.margins.left;
    let cursorY = document.page.margins.top;

    document.font('Helvetica-Bold').fontSize(isFirstPage ? 18 : 14);
    document.text(context.companyName, left, cursorY, {
      width: this.contentWidth(document),
      align: 'left',
    });
    cursorY = document.y + 4;

    document.font('Helvetica-Bold').fontSize(isFirstPage ? 13 : 11);
    document.text('Attendance Report', left, cursorY);
    cursorY = document.y + 2;

    document.font('Helvetica').fontSize(9);
    document.text(
      `Reporting Period: ${context.reportingPeriodLabel}`,
      left,
      cursorY,
    );
    cursorY = document.y + 2;
    document.text(
      `Generated At: ${context.generatedAt.toISOString()}`,
      left,
      cursorY,
    );
    cursorY = document.y + 12;

    return this.drawTableHeader(document, cursorY);
  }

  private drawTableHeader(document: PDFKit.PDFDocument, y: number): number {
    const left = document.page.margins.left;
    const widths = this.resolveColumnWidths(document);
    const headerHeight = 36;

    document.save();
    document
      .rect(left, y, this.contentWidth(document), headerHeight)
      .fill('#e2e8f0');
    document.restore();

    let x = left;
    document.font('Helvetica-Bold').fontSize(8);
    this.columns.forEach((column, index) => {
      document.fillColor('#0f172a').text(column.label, x + 4, y + 7, {
        width: widths[index] - 8,
        align: 'left',
      });
      x += widths[index];
    });

    return y + headerHeight;
  }

  private drawRow(
    document: PDFKit.PDFDocument,
    y: number,
    rowHeight: number,
    values: string[],
    rowIndex: number,
  ): void {
    const left = document.page.margins.left;
    const widths = this.resolveColumnWidths(document);

    document.save();
    document
      .rect(left, y, this.contentWidth(document), rowHeight)
      .fill(rowIndex % 2 === 0 ? '#ffffff' : '#f8fafc');
    document.restore();

    let x = left;
    document.font('Helvetica').fontSize(8).fillColor('#1e293b');

    values.forEach((value, index) => {
      document.rect(x, y, widths[index], rowHeight).stroke('#cbd5e1');
      document.text(value || '', x + 4, y + 6, {
        width: widths[index] - 8,
        height: rowHeight - 8,
        align: 'left',
      });
      x += widths[index];
    });
  }

  private calculateRowHeight(
    document: PDFKit.PDFDocument,
    values: string[],
  ): number {
    const widths = this.resolveColumnWidths(document);
    document.font('Helvetica').fontSize(8);
    const height = values.reduce((max, value, index) => {
      const cellHeight = document.heightOfString(value || '', {
        width: widths[index] - 8,
        align: 'left',
      });
      return Math.max(max, cellHeight + 12);
    }, 22);

    return Math.max(height, 22);
  }

  private addPageNumbers(document: PDFKit.PDFDocument): void {
    const range = document.bufferedPageRange();
    for (let index = 0; index < range.count; index += 1) {
      document.switchToPage(index);
      // Inside the 24 pt band kept above the 1 inch bottom margin (see
      // maxContentY); the margin is lifted so pdfkit never adds a page.
      const savedBottom = document.page.margins.bottom;
      document.page.margins.bottom = 0;
      document.font('Helvetica').fontSize(8).fillColor('#475569');
      document.text(
        `Page ${index + 1} of ${range.count}`,
        document.page.margins.left,
        document.page.height - savedBottom - 11,
        {
          width: this.contentWidth(document),
          align: 'right',
          lineBreak: false,
        },
      );
      document.page.margins.bottom = savedBottom;
    }
  }

  private resolveColumnWidths(document: PDFKit.PDFDocument): number[] {
    const contentWidth = this.contentWidth(document);
    const total = this.columns.reduce((sum, column) => sum + column.width, 0);
    return this.columns.map((column) => (contentWidth * column.width) / total);
  }

  private contentWidth(document: PDFKit.PDFDocument): number {
    return (
      document.page.width -
      document.page.margins.left -
      document.page.margins.right
    );
  }

  private maxContentY(document: PDFKit.PDFDocument): number {
    return document.page.height - document.page.margins.bottom - 24;
  }
}
