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
  employerContributions: '135000.00',
  lines: [
    line('BASIC', 'BASIC', 'Basic Salary', '1350000.00'),
    line('ALLOWANCE', 'TRANSPORT', 'Transport Allowance', '70000.11'),
    line('OTHER_EARNING', 'ACTING', 'Acting Allowance', '20000.00'),
    line('OVERTIME', 'OVERTIME', 'Overtime', '7500.25'),
    line('ALLOWANCE', 'TRANSPORT', 'Transport Allowance', '29999.89'),
    line('NON_CASH_BENEFIT', 'MEDICAL', 'Medical Benefit', '50000.00'),
    line('PAYE', 'PAYE', 'Income Tax', '150000.00'),
    line('PENSION', 'NSSF_EE', 'NSSF', '135000.00'),
    line('OTHER_DEDUCTION', 'INSURANCE', 'Insurance Premium', '4500.12'),
    line('OTHER_DEDUCTION', 'BANK_FINANCE', 'Bank Loan Repayment', '5010.23'),
    line('LOAN', 'STAFF_LOAN', 'Staff Loan', '50000.11'),
    line('LOAN', 'STAFF_LOAN', 'Staff Loan', '10000.09'),
    line('SALARY_ADVANCE', 'ADVANCE', 'Salary Advance', '12500.50'),
    line('OTHER_DEDUCTION', 'STUDENT_BOARD', 'Education Board', '19500.25'),
    line('EMPLOYER_CONTRIBUTION', 'NSSF_ER', 'NSSF', '135000.00'),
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

async function loadReport(results: PayrollRunResult[]) {
  const buffer = await buildPayrollRunReport(
    { name: 'November 2026', startDate: '2026-11-01', endDate: '2026-11-30' },
    { id: 12, version: 3, status: 'CALCULATED', results },
    [
      {
        id: 7,
        employee_no: '0007',
        first_name: 'Example',
        middle_name: 'Payroll',
        last_name: 'Employee',
      },
      { id: 8, employee_no: '10', first_name: 'Second', last_name: 'Employee' },
      { id: 9, employee_no: '2', first_name: 'Third', last_name: 'Employee' },
    ],
    {
      printedBy: 'Payroll Operator',
      printedAt: new Date('2026-12-08T22:12:13Z'),
      statutoryLoanCodes: new Set(['STUDENT_BOARD']),
    },
  );
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);
  return workbook;
}

describe('payroll run Excel report', () => {
  it('exports saved payroll amounts, dynamic components and formula totals on the first worksheet', async () => {
    const workbook = await loadReport([basicSalaryOnly(8), result, result]);
    expect(workbook.worksheets.map(({ name }) => name)).toEqual([
      'Payroll Report',
      'Payroll components',
    ]);
    const [report, components] = workbook.worksheets;
    expect(report.getCell('A1').value).toBe('Printed By');
    expect(report.getCell('B1').value).toBe('Payroll Operator');
    expect(report.getCell('A2').value).toBe('Printed Date & Time');
    expect(report.getCell('B2').value).toEqual(
      new Date('2026-12-09T01:12:13Z'),
    );
    expect(report.getCell('B2').numFmt).toContain('"EAT"');
    expect(report.getCell('A3').value).toBe('Payroll Period');
    expect(report.getCell('B3').value).toEqual(
      new Date('2026-11-01T00:00:00Z'),
    );
    expect(report.getCell('B3').numFmt).toBe('mmm yyyy');
    expect(report.getRow(4).hasValues).toBe(false);
    expect(report.getRow(5).values).toEqual([
      undefined,
      'Period',
      'Employee Number',
      'Employee Full Name',
      'Acting Allowance',
      'Basic Salary',
      'Medical Benefit (Non-cash)',
      'Overtime',
      'Transport Allowance',
      'Gross Pay',
      'Income Tax',
      'Insurance Premium',
      'NSSF',
      'Bank Loan Repayment',
      'Education Board',
      'Salary Advance',
      'Staff Loan',
      'Total Deduction',
      'Net Pay',
      'Total Net Pay',
    ]);
    expect(report.getRow(6).values).toEqual([
      undefined,
      new Date('2026-11-01T00:00:00Z'),
      '0007',
      'Example Payroll Employee',
      20000,
      1350000,
      50000,
      7500.25,
      100000,
      1477500.25,
      150000,
      4500.12,
      135000,
      5010.23,
      19500.25,
      12500.5,
      60000.2,
      386511.3,
      1090988.95,
      1090988.95,
    ]);
    expect(report.getRow(7).values).toEqual([
      undefined,
      new Date('2026-11-01T00:00:00Z'),
      '10',
      'Second Employee',
      0,
      1000000,
      0,
      0,
      0,
      1000000,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      1000000,
      1000000,
    ]);
    expect(report.getCell('B6').numFmt).toBe('@');
    expect(report.getCell('A8').value).toBe('GRAND TOTAL');
    expect(report.getCell('C8').master.address).toBe('A8');
    expect(report.getCell('S8').font.bold).toBe(true);
    const totals = [
      20000, 2350000, 50000, 7500.25, 100000, 2477500.25, 150000, 4500.12,
      135000, 5010.23, 19500.25, 12500.5, 60000.2, 386511.3, 2090988.95,
      2090988.95,
    ];
    totals.forEach((result, index) => {
      const column = report.getColumn(index + 4).letter;
      expect(report.getCell(`${column}8`).value).toEqual({
        formula: `SUM(${column}6:${column}7)`,
        result,
      });
    });
    expect(report.getCell('A1').font.bold).toBe(true);
    expect(report.getCell('D6').numFmt).toContain('#,##0.00');
    expect(report.getCell('D6').alignment.horizontal).toBe('right');
    expect(report.getCell('B6').alignment.horizontal).toBe('left');
    expect(report.getCell('D6').fill).not.toEqual(report.getCell('D7').fill);
    expect(report.getCell('D6').border.bottom.style).toBe('thin');
    expect(report.autoFilter).toBe('A5:S7');
    expect(report.views[0]).toMatchObject({
      state: 'frozen',
      xSplit: 3,
      ySplit: 5,
    });
    expect(report.pageSetup).toMatchObject({
      orientation: 'landscape',
      fitToWidth: 1,
      fitToHeight: 0,
      printTitlesRow: '5:5',
      printArea: 'A1:S8',
    });

    expect(components.getCell('B2').value).toBe('Payroll line items');
    expect(components.getCell('C5').value).toBe('November 2026');
    expect(components.getCell('C7').value).toBe('Calculated');
    expect(components.getCell('B9').value).toBe('10');
    expect(components.getCell('C10').value).toBe('Example Employee');
    expect(components.getRow(24).values).toEqual([
      undefined,
      undefined,
      '0007',
      'Example Employee',
      'TZS',
      'Employer contribution',
      'NSSF_ER',
      'NSSF',
      135000,
    ]);
    expect(components.autoFilter).toBe('B8:H39');
  });

  it('keeps amounts and totals separate for interleaved payroll currencies', async () => {
    const workbook = await loadReport([
      basicSalaryOnly(8),
      basicSalaryOnly(7, 'USD'),
      basicSalaryOnly(9),
    ]);
    const [report] = workbook.worksheets;
    expect(report.getColumn('B').values.slice(6, 9)).toEqual([
      '2',
      '0007',
      '10',
    ]);
    expect(report.getCell('D6').value).toBe(0);
    expect(report.getCell('E6').numFmt).toContain('TZS');
    expect(report.getCell('E7').numFmt).toContain('USD');
    expect(report.getColumn('J').hidden).toBe(true);
    expect(report.autoFilter).toBe('A5:J8');
    expect(report.getCell('A9').value).toBe('GRAND TOTAL (TZS)');
    expect(report.getCell('A10').value).toBe('GRAND TOTAL (USD)');
    expect(report.getCell('I9').value).toEqual({
      formula: 'SUMIF($J$6:$J$8,"TZS",I6:I8)',
      result: 2000000,
    });
    expect(report.getCell('I10').value).toEqual({
      formula: 'SUMIF($J$6:$J$8,"USD",I6:I8)',
      result: 1000000,
    });
  });

  it('writes a zero total without a circular reference when the run has no employees', async () => {
    const workbook = await loadReport([]);
    const [report] = workbook.worksheets;
    expect(report.getCell('A6').value).toBe('GRAND TOTAL');
    expect(report.getCell('D6').formula).toBe('SUM(0)');
    expect(report.getCell('D6').result).toBe(0);
    expect(report.autoFilter).toBe('A5:I5');
  });
});
