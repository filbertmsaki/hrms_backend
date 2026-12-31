import { Workbook } from 'exceljs';
import PDFDocument from 'pdfkit';
import { PDF_PAGE_MARGIN } from '../../common/pdf/hr-document-kit';
import { OrganizationWorkforceExportFormat } from './dtos/organization-workforce-report.dto';
import { csvCell } from './organization-workforce-exports';

type Cell = string | number;
type Table = {
  title: string;
  filename: string;
  metadata: [string, string][];
  heading: string[];
  widths: number[];
  rows: Cell[][];
};

export async function exportOrganizationTable(
  table: Table,
  format: OrganizationWorkforceExportFormat,
) {
  const filename = `${table.filename}.${format}`;
  if (format === OrganizationWorkforceExportFormat.CSV) {
    const lines = [
      [...table.metadata.map(([label]) => label), ...table.heading],
      ...table.rows.map((row) => [
        ...table.metadata.map(([, value]) => value),
        ...row,
      ]),
    ];
    return {
      buffer: Buffer.from(
        lines.map((line) => line.map(csvCell).join(',')).join('\r\n') + '\r\n',
      ),
      filename,
      contentType: 'text/csv; charset=utf-8',
    };
  }
  if (format === OrganizationWorkforceExportFormat.XLSX) {
    const workbook = new Workbook();
    const sheet = workbook.addWorksheet('Report', {
      views: [{ state: 'frozen', ySplit: table.metadata.length + 2 }],
    });
    sheet.columns = table.widths.map((width) => ({
      width: Math.max(12, Math.round(width * 2)),
    }));
    for (const entry of table.metadata) sheet.addRow(entry);
    sheet.addRow([]);
    sheet.addRow(table.heading).font = { bold: true };
    sheet.addRows(table.rows);
    return {
      buffer: Buffer.from(await workbook.xlsx.writeBuffer()),
      filename,
      contentType:
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    };
  }
  return {
    buffer: await tablePdf(table),
    filename,
    contentType: 'application/pdf',
  };
}

function tablePdf(table: Table) {
  const margin = PDF_PAGE_MARGIN;
  const doc = new PDFDocument({ size: 'A3', layout: 'landscape', margin });
  const chunks: Buffer[] = [];
  const result = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.once('end', () => resolve(Buffer.concat(chunks)));
    doc.once('error', reject);
  });
  const available = doc.page.width - 2 * margin;
  const weight = table.widths.reduce((sum, width) => sum + width, 0);
  const widths = table.widths.map((width) => (available * width) / weight);
  const rowHeight = (row: Cell[]) =>
    8 +
    Math.max(
      ...row.map((value, index) =>
        doc.heightOfString(String(value), { width: widths[index] - 10 }),
      ),
    );
  let y = margin;
  const draw = (row: Cell[], height: number) => {
    let x = margin;
    for (const [index, value] of row.entries()) {
      doc.text(String(value), x + 5, y + 4, { width: widths[index] - 10 });
      x += widths[index];
    }
    y += height;
    doc
      .moveTo(margin, y)
      .lineTo(margin + available, y)
      .strokeColor('#d6dde6')
      .stroke();
  };
  const header = () => {
    doc
      .font('Helvetica-Bold')
      .fontSize(18)
      .fillColor('#17304a')
      .text(table.title, margin, margin);
    doc.font('Helvetica').fontSize(10).fillColor('#263342');
    for (const [label, value] of table.metadata) doc.text(`${label}  ${value}`);
    y = doc.y + 14;
    doc.font('Helvetica-Bold').fontSize(9);
    draw(table.heading, rowHeight(table.heading));
    doc.font('Helvetica');
  };
  header();
  for (const row of table.rows) {
    const height = rowHeight(row);
    if (y + height > doc.page.height - margin) {
      doc.addPage();
      header();
    }
    draw(row, height);
  }
  doc.end();
  return result;
}
