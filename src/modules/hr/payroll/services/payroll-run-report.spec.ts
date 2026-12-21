import ExcelJS from 'exceljs';
import type { PayrollRunResult } from '../entities/payroll-run.entity';
import type { FinanceSalaryLine } from '../entities/published-payslip.entity';
import { buildPayrollRunReport } from './payroll-run-report';

function line(
  category: FinanceSalaryLine['category'],
  code: string,
  label: string,
  amount: string,
): FinanceSalaryLine {
  return { category, code, label, amount };
}

const result: PayrollRunResult = {
  employeeId: 7,
  enrollmentId: 9,
  compensationVersionId: 11,
  compensationVersionIds: [11],
  currency: 'TZS',
  basicSalary: '1350000.00',
  grossSalary: '1477500.25',
  totalDeductions: '386511.30',
  netSalary: '1090988.95',
  employerContributions: '146500.00',
  lines: [
    line('BASIC', 'BASIC', 'Basic Salary', '1350000.00'),
    line('ALLOWANCE', 'TRANSPORT', 'Transport Allowance', '70000.11'),
    line('OTHER_EARNING', 'ACTING', 'Acting Allowance', '20000.00'),
    line('OVERTIME', 'OVERTIME', 'Overtime', '7500.25'),
    line('ALLOWANCE', 'TRANSPORT', 'Transport Allowance', '29999.89'),
    line('NON_CASH_BENEFIT', 'MEDICAL', 'Medical Benefit', '50000.00'),
    line('PAYE', 'PAYE', 'Income Tax', '150000.00'),
    line('PENSION', 'NSSF_EE', 'National Social Security Fund', '135000.00'),
    line('OTHER_DEDUCTION', 'INSURANCE', 'Insurance Premium', '4500.12'),
    line('OTHER_DEDUCTION', 'BANK_FINANCE', 'Bank Loan Repayment', '5010.23'),
    line('LOAN', 'STAFF_LOAN', 'Staff Loan', '50000.11'),
    line('LOAN', 'STAFF_LOAN', 'Staff Loan', '10000.09'),
    line('SALARY_ADVANCE', 'ADVANCE', 'Salary Advance', '12500.50'),
    line('OTHER_DEDUCTION', 'STUDENT_BOARD', 'Education Board', '19500.25'),
    line(
      'EMPLOYER_CONTRIBUTION',
      'NSSF_ER',
      'National Social Security Fund',
      '135000.00',
    ),
    line(
      'EMPLOYER_CONTRIBUTION',
      'WCF',
      'Workers Compensation Fund',
      '7000.00',
    ),
    line('EMPLOYER_CONTRIBUTION', 'SDL', 'Skills Development Levy', '4500.00'),
  ],
  journal: [],
  recoveries: [],
};
const basicSalaryOnly = (
  employeeId: number,
  currency = 'TZS',
): PayrollRunResult => ({
  ...result,
  employeeId,
  currency,
  basicSalary: '1000000.00',
  grossSalary: '1000000.00',
  totalDeductions: '0.00',
  employerContributions: '0.00',
  netSalary: '1000000.00',
  lines: [line('BASIC', 'BASIC', 'Basic Salary', '1000000.00')],
});

async function loadReport(
  results: PayrollRunResult[],
  options: Partial<Parameters<typeof buildPayrollRunReport>[2]> = {},
) {
  const period = {
    name: 'November 2026',
    startDate: '2026-11-01',
    endDate: '2026-11-30',
    paymentDate: '2026-11-25',
  };
  const buffer = await buildPayrollRunReport(
    period,
    { id: 12, version: 3, status: 'CALCULATED', results },
    {
      printedBy: 'Payroll Operator',
      printedAt: new Date('2026-12-08T22:12:13Z'),
      context: {
        source: 'CURRENT_RECORD_BACKFILL',
        company: 'Example Company',
        calendar: 'Monthly',
        period,
        previousPeriodId: null,
        movements: [],
        excluded: [],
        legacyIdentities: {
          7: { number: '0007', name: 'Example Payroll Employee' },
          8: { number: '10', name: 'Second Employee' },
          9: { number: '2', name: 'Third Employee' },
        },
      },
      previous: null,
      balances: [],
      payslips: [],
      ...options,
    },
  );
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);
  return workbook;
}

function cell(
  sheet: ExcelJS.Worksheet,
  row: number,
  heading: string,
  headerRow = 5,
) {
  const column = sheet.columns.find(
    (candidate) =>
      sheet.getRow(headerRow).getCell(candidate.number).text === heading,
  );
  if (!column) throw new Error('Missing heading ' + heading);
  return sheet.getRow(row).getCell(column.number);
}

describe('payroll run Excel report', () => {
  it('omits the requested columns and summary rows while retaining payroll totals', async () => {
    const workbook = await loadReport([basicSalaryOnly(8), result]);
    expect(workbook.worksheets.map(({ name }) => name)).toEqual([
      'Payroll Report',
      'Payroll Summary',
      'Headcount & Salary Bridge',
      'Movement Detail',
      'Payment Reconciliation',
      'Statutory Remittances',
      'Deduction ADVANCE',
      'Deduction BANK_FINANCE',
      'Deduction INSURANCE',
      'Deduction NSSF_EE',
      'Deduction PAYE',
      'Deduction STAFF_LOAN',
      'Deduction STUDENT_BOARD',
    ]);
    const deductionSheets = workbook.worksheets.filter((sheet) =>
      sheet.name.startsWith('Deduction '),
    );
    expect(deductionSheets.every((sheet) => sheet.rowCount === 5)).toBe(true);
    expect(
      cell(workbook.getWorksheet('Deduction STAFF_LOAN')!, 4, 'Amount', 3)
        .value,
    ).toBe(60000.2);
    expect(
      deductionSheets.reduce(
        (total, sheet) =>
          total + Math.round(Number(cell(sheet, 5, 'Amount', 3).value) * 100),
        0,
      ),
    ).toBe(38_651_130);
    const report = workbook.worksheets[0];
    expect(report.getCell('B1').value).toBe('Payroll Operator');
    expect(report.getCell('B2').value).toEqual(
      new Date('2026-12-09T01:12:13Z'),
    );
    expect(report.getCell('C1').value).toBe('Example Company');
    expect(report.getCell('C2').value).toBeNull();
    expect(report.getCell('C4').value).toBeNull();
    expect(report.getCell('B6').value).toBe('0007');
    expect(report.getCell('C6').value).toBe('Example Payroll Employee');
    expect(cell(report, 6, 'Transport Allowance').value).toBe(100000);
    expect(cell(report, 6, 'Staff Loan').value).toBe(60000.2);
    expect(cell(report, 6, 'Total Recovery').value).toBe(72500.7);
    expect(cell(report, 6, 'Acting Allowance').value).toBe(20000);
    expect(cell(report, 6, 'Medical Benefit (Non-cash)').value).toBe(50000);
    expect(cell(report, 6, 'National Social Security Fund').value).toBe(135000);
    expect(cell(report, 6, 'Skills Development Levy (Employer)').value).toBe(
      4500,
    );
    expect(cell(report, 8, 'Skills Development Levy (Employer)').result).toBe(
      4500,
    );
    expect(cell(report, 6, 'Net Pay').value).toBe(1090988.95);
    expect(cell(report, 6, 'Total Net Pay').result).toBe(1090988.95);
    const omittedHeadings = [
      'National Social Security Fund (Employer)',
      'Workers Compensation Fund (Employer)',
      'Employer Contributions',
      'Gross Difference',
      'Deduction Difference',
      'Net Difference',
      'Employer Difference',
      'Taxable Pay',
    ];
    const headings = report.columns.map(
      (column) => report.getRow(5).getCell(column.number).text,
    );
    for (const heading of omittedHeadings)
      expect(headings).not.toContain(heading);
    expect(cell(report, 8, 'Net Pay').result).toBe(2090988.95);
    const payment = workbook.getWorksheet('Payment Reconciliation')!;
    expect(payment.getCell('I4').formula).toBe('ROUND(D4-H4,2)');
    expect(payment.getCell('I4').result).toBe(1000000);
    expect(payment.getCell('I5').result).toBe(1090988.95);
    const summary = workbook.getWorksheet('Payroll Summary')!;
    const descriptions = summary.getColumn(2).values;
    const summaryLabels = [...summary.getColumn(1).values, ...descriptions];
    for (const label of [
      'Non-cash benefits',
      'Medical Benefit',
      'Taxable Pay',
      'Gross vs earnings',
      'Deductions vs detail',
      'Net pay vs gross less deductions',
      'Employer contributions vs detail',
      'Gross Pay vs register',
      'Total Deduction vs register',
      'Net Pay vs register',
      'Employer Contributions vs register',
      'Employee rows with gross difference',
      'Employee rows with deduction difference',
      'Employee rows with net difference',
      'Employee rows with employer difference',
      'Payroll payments confirmed',
    ])
      expect(summaryLabels).not.toContain(label);
    const employerTotal = descriptions.indexOf('Employer Contributions');
    expect(summary.getCell(`D${employerTotal}`).value).toBe(146500);
    const outstanding = descriptions.indexOf('Payroll payments outstanding');
    expect(summary.getCell(`D${outstanding}`).value).toEqual({
      formula: "'Payment Reconciliation'!I6",
      result: 2090988.95,
    });
  });

  it('fits long text and borders the full report area on every worksheet', async () => {
    const heading =
      'Regional Transport and Cross Department Temporary Housing Reimbursement Allowance';
    const evidence =
      'Approved bank payment confirmation for the statutory contribution. The document includes the settlement reference and the date applicable to the November payroll run.';
    const workbook = await loadReport(
      [
        {
          ...result,
          lines: result.lines.map((item) =>
            item.code === 'TRANSPORT' ? { ...item, label: heading } : item,
          ),
        },
      ],
      {
        balances: [
          {
            target: 'STATUTORY:NSSF',
            label: 'National Social Security Fund',
            currency: 'TZS',
            due: '135000.00',
            settled: '135000.00',
            outstanding: '0.00',
            status: 'PAID',
            overdue: false,
            history: [
              {
                id: 5,
                target: 'STATUTORY:NSSF',
                currency: 'TZS',
                kind: 'SETTLEMENT',
                date: '2026-11-25',
                reference: 'BANK-REFERENCE-0005',
                amount: '135000.00',
                evidence,
                transactionKey: null,
                reversesId: null,
              },
            ],
          },
        ],
      },
    );

    const grandTotalLabels = new Map([
      ['Payroll Report', 'GRAND TOTAL'],
      ['Payroll Summary', 'Total Net Pay'],
      ['Payment Reconciliation', 'Total TZS'],
    ]);
    for (const sheet of workbook.worksheets) {
      const isRegister = sheet.name === 'Payroll Report';
      const headerRow = isRegister ? 5 : 3;
      const title = sheet.getCell(isRegister ? 'C1' : 'A1');
      expect(sheet.autoFilter).toBeUndefined();
      expect(
        sheet.views.every(
          (view) => view.state === 'normal' && view.showGridLines === true,
        ),
      ).toBe(true);
      expect(sheet.pageSetup.showGridLines).not.toBe(true);
      expect(sheet.pageSetup.margins).toEqual({
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        header: 0,
        footer: 0,
      });
      expect(sheet.properties.defaultRowHeight).toBe(15);
      expect(title.text).toBe('Example Company');
      expect(title.isMerged).toBe(true);
      expect(title.alignment).toMatchObject({
        horizontal: 'center',
        vertical: 'middle',
        wrapText: true,
      });
      if (!isRegister) {
        expect(sheet.getCell('A2').text).toMatch(
          /^Printed by Payroll Operator/,
        );
      }
      sheet.getRow(headerRow).eachCell((header) => {
        expect(header.alignment).toMatchObject({
          horizontal: 'center',
          vertical: 'middle',
          wrapText: true,
        });
      });
      const grandTotalLabel = sheet.name.startsWith('Deduction ')
        ? 'Total'
        : grandTotalLabels.get(sheet.name);
      for (let index = 1; index <= sheet.rowCount; index++) {
        const row = sheet.getRow(index);
        const hasGrandTotal =
          row.getCell(1).text === grandTotalLabel ||
          row.getCell(2).text === grandTotalLabel;
        for (let column = 1; column <= sheet.columnCount; column++) {
          const reportCell = row.getCell(column);
          expect(reportCell.text).not.toMatch(
            /Historical identity from available records at migration|Payroll Report •/,
          );
          if (reportCell.isMerged) continue;
          for (const edge of ['top', 'bottom', 'left', 'right'] as const) {
            expect(reportCell.border[edge]?.style).toBe(
              hasGrandTotal ? 'medium' : 'thin',
            );
          }
        }
      }
    }

    const [report] = workbook.worksheets;
    expect(report.getRow(5).height).toBeGreaterThan(15);
    expect(cell(report, 6, heading).value).toBe(100000);
    expect(report.getRow(6).height ?? report.properties.defaultRowHeight).toBe(
      15,
    );
    expect(cell(report, 6, heading).alignment.indent ?? 0).toBe(0);
    expect(report.getCell('C6').alignment.indent ?? 0).toBe(0);
    expect(report.getCell('A7').border.left?.style).toBe('medium');
    expect(report.getCell('B7').border.top?.style).toBe('medium');
    expect(report.getCell('B7').border.left?.style).toBeUndefined();
    expect(report.getCell('C7').border.right?.style).toBe('medium');
    expect(report.getCell('C1').border.left?.style).toBe('thin');
    const settlement = workbook.getWorksheet('Settlement Evidence')!;
    expect(cell(settlement, 4, 'Evidence Reference', 3).value).toBe(evidence);
    expect(
      cell(settlement, 4, 'Evidence Reference', 3).alignment.wrapText,
    ).toBe(true);
    expect(settlement.getRow(4).height).toBeGreaterThan(15);
  });

  it('keeps currency totals separate when employee currencies are interleaved', async () => {
    const workbook = await loadReport([
      basicSalaryOnly(8),
      basicSalaryOnly(9, 'USD'),
      result,
    ]);
    const [report] = workbook.worksheets;
    expect(cell(report, 6, 'Currency').value).toBe('USD');
    expect(cell(report, 7, 'Currency').value).toBe('TZS');
    expect(cell(report, 9, 'Net Pay').formula).toMatch(/^SUMIF/);
    expect(cell(report, 9, 'Net Pay').result).toBe(2090988.95);
    expect(cell(report, 10, 'Net Pay').result).toBe(1000000);
    const summary = workbook.getWorksheet('Payroll Summary')!;
    const descriptions = summary.getColumn(2).values;
    expect(
      summary.getCell(descriptions.indexOf('Total Net Pay'), 4).result,
    ).toBe(2090988.95);
    expect(
      summary.getCell(descriptions.lastIndexOf('Total Net Pay'), 4).result,
    ).toBe(1000000);
  });

  it('writes a zero total without a circular reference for an empty run', async () => {
    const workbook = await loadReport([], { context: null });
    const [report] = workbook.worksheets;
    expect(cell(report, 6, 'Basic Salary').formula).toBe('SUM(0)');
    expect(cell(report, 6, 'Basic Salary').result).toBe(0);
    const remittances = workbook.getWorksheet('Statutory Remittances')!;
    expect(remittances.getCell('A3').value).toBe('Scheme Code');
    expect(remittances.getCell('A4').value).toBe('Run not locked');
  });
});
