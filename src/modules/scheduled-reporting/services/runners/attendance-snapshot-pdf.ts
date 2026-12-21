import PDFDocument from 'pdfkit';
import { AttendanceDaySnapshot } from '../../../hr/attendance/processing/reports/attendance-report-snapshot.types';
import { formatAttendanceTime } from '../../../hr/attendance/processing/reports/attendance-report.utils';

export function attendanceSnapshotPdf(
  snapshot: AttendanceDaySnapshot,
  title: string,
): Promise<Buffer> {
  const document = new PDFDocument({
    size: 'A4',
    layout: 'landscape',
    margin: 35,
  });
  const chunks: Buffer[] = [];
  const content = new Promise<Buffer>((resolve, reject) => {
    document.on('data', (chunk: Buffer) => chunks.push(chunk));
    document.once('end', () => resolve(Buffer.concat(chunks)));
    document.once('error', reject);
  });
  const columns = [
    { name: 'Employee', width: 160 },
    { name: 'Department / branch', width: 145 },
    { name: 'In', width: 68 },
    { name: 'Out', width: 68 },
    { name: 'Attendance', width: 106 },
    { name: 'Record', width: 120 },
    { name: 'Worked', width: 70 },
  ];
  const left = 35;
  let y = 0;
  function header() {
    document
      .font('Helvetica-Bold')
      .fontSize(18)
      .fillColor('#192539')
      .text(title, left, 35);
    document
      .font('Helvetica')
      .fontSize(10)
      .text(
        `${snapshot.reportDate}  |  Expected ${snapshot.totals.expected}  |  Present ${snapshot.totals.present}  |  Absent ${snapshot.totals.absent}  |  Late ${snapshot.totals.late}`,
      );
    y = 88;
    let x = left;
    document.font('Helvetica-Bold').fontSize(9);
    for (const column of columns) {
      document.text(column.name, x, y, {
        width: column.width - 8,
        lineBreak: false,
      });
      x += column.width;
    }
    y += 17;
    document
      .moveTo(left, y)
      .lineTo(document.page.width - left, y)
      .strokeColor('#b8c3d0')
      .stroke();
    y += 6;
  }
  header();
  for (const row of snapshot.rows) {
    const values = [
      `${row.employeeNumber} ${row.employeeName}`,
      [row.departmentName, row.branchName].filter(Boolean).join(' / '),
      formatAttendanceTime(row.checkInAt, row.timezone),
      formatAttendanceTime(row.checkOutAt, row.timezone),
      row.primaryStatusLabel,
      row.punchStatusLabel,
      `${Math.floor(row.workMinutes / 60)}h ${row.workMinutes % 60}m`,
    ];
    document.font('Helvetica').fontSize(9);
    const height =
      Math.max(
        ...values.map((value, index) =>
          document.heightOfString(value, { width: columns[index].width - 8 }),
        ),
      ) + 8;
    if (y + height > document.page.height - 35) {
      document.addPage();
      header();
      document.font('Helvetica').fontSize(9);
    }
    let x = left;
    for (const [index, value] of values.entries()) {
      document.text(value, x, y, { width: columns[index].width - 8 });
      x += columns[index].width;
    }
    y += height;
  }
  document.end();
  return content;
}
