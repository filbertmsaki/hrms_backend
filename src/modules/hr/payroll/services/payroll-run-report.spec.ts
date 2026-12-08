import ExcelJS from 'exceljs';
import type { PayrollRunResult } from '../entities/payroll-run.entity';
import { PayrollProrationMethodEnum } from '../payroll.enums';
import { buildPayrollRunReport } from './payroll-run-report';

describe('payroll run Excel report', () => {
  it('exports saved pay amounts, typed proration details, and currency totals', async () => {
    const result: PayrollRunResult = {
      employeeId: 7,
      enrollmentId: 9,
      compensationVersionId: 11,
      compensationVersionIds: [11],
      currency: 'TZS',
      basicSalary: '1350000.00',
      grossSalary: '1450000.00',
      netSalary: '1300000.00',
      totalDeductions: '150000.00',
      employerContributions: '135000.00',
      proration: {
        method: PayrollProrationMethodEnum.CALENDAR_DAYS,
        periodStart: '2026-11-01',
        periodEnd: '2026-11-30',
        hireDate: '2026-11-04',
        payableFrom: '2026-11-04',
        payableTo: '2026-11-30',
        monthlyBasicSalary: '1500000.00',
        periodDays: 30,
        eligibleDays: 27,
        divisor: 30,
        percentage: '90.00',
      },
      lines: [
        {
          category: 'BASIC',
          code: 'BASIC',
          label: 'Basic salary',
          amount: '1350000.00',
        },
        {
          category: 'ALLOWANCE',
          code: 'TRANSPORT',
          label: 'Transport allowance',
          amount: '100000.00',
        },
        {
          category: 'PAYE',
          code: 'PAYE',
          label: 'Income tax',
          amount: '150000.00',
        },
        {
          category: 'EMPLOYER_CONTRIBUTION',
          code: 'NSSF_ER',
          label: 'Employer pension',
          amount: '135000.00',
        },
      ],
      journal: [],
      recoveries: [],
    };
    const buffer = await buildPayrollRunReport(
      { name: 'November 2026', startDate: '2026-11-01', endDate: '2026-11-30' },
      {
        id: 12,
        version: 3,
        status: 'CALCULATED',
        results: [
          result,
          { ...result, employeeId: 8, currency: 'USD', proration: undefined },
        ],
      },
      [
        {
          id: 7,
          employee_no: '0007',
          first_name: 'Example',
          last_name: 'Employee',
        },
      ],
    );
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);
    const payroll = workbook.getWorksheet('Payroll')!;
    const components = workbook.getWorksheet('Payroll components')!;
    expect(payroll.getCell('C5').value).toBe('November 2026');
    expect(payroll.getCell('C7').value).toBe('Calculated');
    expect(
      Array.from(
        { length: 16 },
        (_, index) => payroll.getCell(9, index + 2).value,
      ),
    ).toEqual([
      '0007',
      'Example Employee',
      'TZS',
      1500000,
      1350000,
      1450000,
      150000,
      1300000,
      135000,
      new Date('2026-11-04'),
      new Date('2026-11-04'),
      new Date('2026-11-30'),
      30,
      27,
      0.9,
      'Calendar days',
    ]);
    expect(payroll.getCell('P9').numFmt).toBe('0.00%');
    expect(payroll.getCell('B9').numFmt).toBe('@');
    expect(payroll.getCell('P10').value).toBeNull();
    expect(payroll.getColumn('D').values.slice(12)).toEqual(['TZS', 'USD']);
    expect(payroll.getColumn('I').values.slice(12)).toEqual([1300000, 1300000]);
    expect(components.getCell('E11').value).toBe('PAYE');
    expect(components.getCell('G11').value).toBe('Income tax');
    expect(components.getCell('H11').value).toBe(150000);
    expect(payroll.autoFilter).toBe('B8:Q10');
    expect(components.autoFilter).toBe('B8:H16');
  });
});
