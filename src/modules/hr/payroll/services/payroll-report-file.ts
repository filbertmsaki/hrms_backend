import { Workbook } from 'exceljs';
import PDFDocument from 'pdfkit';

export async function payrollReportFile(
  format: 'xlsx' | 'pdf',
  title: string,
  rows: Record<string, unknown>[],
): Promise<Buffer> {
  const columns = [...new Set(rows.flatMap(Object.keys))];
  const label = (key: string) => key.replace(/_/g, ' ');
  const value = (v: unknown) =>
    v == null
      ? ''
      : typeof v === 'string'
        ? v
        : typeof v === 'number' ||
            typeof v === 'boolean' ||
            typeof v === 'bigint'
          ? String(v)
          : (JSON.stringify(v) ?? '');
  if (format === 'xlsx') {
    const book = new Workbook();
    const sheet = book.addWorksheet('Payroll', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    sheet.columns = columns.map((key) => ({
      header: label(key),
      key,
      width: Math.min(60, Math.max(18, key.length + 4)),
    }));
    for (const row of rows) {
      sheet.addRow(
        columns.map((key) =>
          typeof row[key] === 'number' ? Number(row[key]) : value(row[key]),
        ),
      );
    }
    if (!rows.length) sheet.addRow(['No matching payroll records']);
    sheet.getRow(1).font = { bold: true };
    book.title = title;
    return Buffer.from(await book.xlsx.writeBuffer());
  }
  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margin: 42,
      info: { Title: title },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('error', reject);
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.fontSize(17).text(title).moveDown(0.5);
    doc
      .fontSize(10)
      .text(rows.length + ' matching payroll records')
      .moveDown();
    rows.forEach((row, i) => {
      if (doc.y > doc.page.height - 110) doc.addPage();
      doc
        .font('Helvetica-Bold')
        .text('Record ' + (i + 1))
        .font('Helvetica');
      for (const key of columns) doc.text(label(key) + ': ' + value(row[key]));
      doc.moveDown();
    });
    doc.end();
  });
}
