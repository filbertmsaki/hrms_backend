import { Injectable } from '@nestjs/common';
import PDFDocument from 'pdfkit';
import type { FinancePayslip } from './published-payslip.service';

type PayslipIdentity = {
  companyName: string;
  employeeName: string;
  employeeNumber: string | null;
};

type AmountRow = { label: string; amount: string; bold?: boolean };

const INK = '#17233C';
const MUTED = '#455571';

function amountText(amount: string, currency: string) {
  const [whole, decimal = '00'] = amount.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${currency} ${grouped}.${decimal.padEnd(2, '0')}`;
}

function categoryText(category: string) {
  const label = category.toLowerCase().replace(/_/g, ' ');
  return label.charAt(0).toUpperCase() + label.slice(1);
}

function amountRows(
  doc: PDFKit.PDFDocument,
  heading: string,
  currency: string,
  rows: AmountRow[],
) {
  function sectionTitle() {
    doc.font('Helvetica-Bold').fontSize(12).fillColor(INK).text(heading);
    doc.moveDown(0.4);
  }

  sectionTitle();
  for (const row of rows) {
    const left = doc.page.margins.left;
    const width = doc.page.width - left - doc.page.margins.right;
    const amountWidth = 150;
    const labelWidth = width - amountWidth - 18;
    const text = amountText(row.amount, currency);
    const font = row.bold ? 'Helvetica-Bold' : 'Helvetica';
    doc.font(font).fontSize(10).fillColor(INK);
    const height = Math.max(
      doc.heightOfString(row.label, { width: labelWidth }),
      doc.heightOfString(text, { width: amountWidth }),
    );
    if (doc.y + height + 10 > doc.page.height - doc.page.margins.bottom) {
      doc.addPage();
      sectionTitle();
      doc.font(font).fontSize(10).fillColor(INK);
    }
    const y = doc.y;
    doc.text(row.label, left, y, { width: labelWidth });
    doc.text(text, left + width - amountWidth, y, {
      width: amountWidth,
      align: 'right',
    });
    doc.x = left;
    doc.y = y + height + 8;
  }
}

/** Builds a private PDF from the published amounts without storing a copy. */
@Injectable()
export class MyPayslipPdfService {
  render(payslip: FinancePayslip, identity: PayslipIdentity): Promise<Buffer> {
    return new Promise<Buffer>((resolve, reject) => {
      const document = new PDFDocument({
        size: 'A4',
        margin: 48,
        info: { Title: `Payslip ${payslip.period}` },
      });
      const chunks: Buffer[] = [];
      document.on('data', (chunk: Buffer) => chunks.push(chunk));
      document.on('error', reject);
      document.on('end', () => resolve(Buffer.concat(chunks)));

      document
        .font('Helvetica-Bold')
        .fontSize(22)
        .fillColor(INK)
        .text('Payslip');
      document
        .fontSize(13)
        .text(identity.companyName)
        .moveDown(0.6)
        .font('Helvetica')
        .fontSize(10)
        .fillColor(MUTED)
        .text(
          identity.employeeNumber
            ? `${identity.employeeName} · ${identity.employeeNumber}`
            : identity.employeeName,
        )
        .text(`Pay period: ${payslip.period}`)
        .text(`Reference: ${payslip.reference}`)
        .text(
          `Payment: ${categoryText(payslip.paymentStatus)}${payslip.paymentDate ? ` · ${payslip.paymentDate}` : ''}`,
        )
        .moveDown();

      const proration = payslip.proration;
      if (proration) {
        document
          .font('Helvetica-Bold')
          .fontSize(12)
          .fillColor(INK)
          .text('Salary proration')
          .moveDown(0.4)
          .font('Helvetica')
          .fontSize(10)
          .text(
            `Payroll period: ${proration.periodStart} to ${proration.periodEnd}`,
          )
          .text(`Hire date: ${proration.hireDate ?? 'Unavailable'}`)
          .text(
            `Eligible dates: ${proration.payableFrom} to ${proration.payableTo}`,
          )
          .text(`Total payroll period days: ${proration.periodDays}`)
          .text(`Eligible payable days: ${proration.eligibleDays}`)
          .text(
            `Proration: ${proration.percentage}% (${categoryText(proration.method)}, divisor ${proration.divisor})`,
          )
          .moveDown();
      }
      amountRows(document, 'Pay summary', payslip.currency, [
        ...(proration
          ? [
              {
                label: 'Full monthly basic salary',
                amount: proration.monthlyBasicSalary,
              },
            ]
          : []),
        {
          label: proration ? 'Prorated basic salary' : 'Basic salary',
          amount: payslip.basicSalary,
        },
        { label: 'Gross salary', amount: payslip.grossSalary },
        { label: 'Total deductions', amount: payslip.totalDeductions },
        {
          label: 'Employer contributions',
          amount: payslip.employerContributions,
        },
        { label: 'Net salary', amount: payslip.netSalary, bold: true },
      ]);
      if (payslip.lines.length) {
        document.moveDown();
        amountRows(
          document,
          'Pay details',
          payslip.currency,
          payslip.lines.map((line) => ({
            label: `${categoryText(line.category)} · ${line.label}`,
            amount: line.amount,
          })),
        );
      }
      document.end();
    });
  }
}
