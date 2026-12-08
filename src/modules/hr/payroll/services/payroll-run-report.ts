import ExcelJS from 'exceljs';
import type { Employee } from '../../employees/entities/employee.entity';
import type { PayrollPeriod } from '../entities/payroll-calendar.entities';
import type { PayrollRun } from '../entities/payroll-run.entity';
import { PayrollProrationMethodEnum } from '../payroll.enums';
import { PayrollMoney } from './payroll-money.util';

type ReportEmployee = Pick<
  Employee,
  'id' | 'employee_no' | 'first_name' | 'last_name'
>;
type ReportPeriod = Pick<PayrollPeriod, 'name' | 'startDate' | 'endDate'>;
type ReportRun = Pick<PayrollRun, 'id' | 'version' | 'status' | 'results'>;

const MONEY = '#,##0.00;(#,##0.00)';
const DATE = 'dd mmm yyyy';
const HEADER_ROW = 8;
const FONT = { name: 'Helvetica Neue', size: 10, color: { argb: 'FF233B50' } };
const methods: Record<PayrollProrationMethodEnum, string> = {
  CALENDAR_DAYS: 'Calendar days',
  WORKING_DAYS: 'Working days',
  FIXED_30_DAYS: 'Fixed 30 days',
};
const runStatuses = {
  CALCULATED: 'Calculated',
  APPROVED: 'Approved',
  LOCKED: 'Locked',
};

function dateCell(value: string | null | undefined) {
  return value ? new Date(`${value}T00:00:00Z`) : null;
}

function reportSheet(
  workbook: ExcelJS.Workbook,
  name: string,
  period: ReportPeriod,
  run: ReportRun,
  columns: [label: string, width: number, format?: string][],
) {
  const sheet = workbook.addWorksheet(name, {
    views: [
      { state: 'frozen', xSplit: 3, ySplit: HEADER_ROW, showGridLines: false },
    ],
    properties: { defaultRowHeight: 14 },
    pageSetup: {
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      printTitlesRow: `1:${HEADER_ROW}`,
    },
  });
  sheet.getColumn(1).width = 2;
  columns.forEach(([label, width, format], index) => {
    const column = sheet.getColumn(index + 2);
    column.width = width;
    column.font = FONT;
    column.alignment = { vertical: 'middle' };
    if (format) {
      column.numFmt = format;
      column.alignment = {
        vertical: 'middle',
        horizontal: format === '@' ? 'left' : 'right',
      };
    }
    const header = sheet.getCell(HEADER_ROW, index + 2);
    header.value = label;
    header.font = { ...FONT, bold: true };
    header.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFF2F2F2' },
    };
    header.alignment = { vertical: 'middle', horizontal: 'center' };
    sheet.getCell(2, index + 2).border = {
      bottom: { style: 'thin', color: { argb: 'FFB8CDD8' } },
    };
  });
  sheet.getCell('B2').value =
    name === 'Payroll' ? 'Payroll report' : 'Payroll line items';
  sheet.getCell('B2').font = { ...FONT, bold: true, size: 14 };
  sheet.getRow(2).height = 20;
  sheet.getCell('B3').value = name;
  sheet.getCell('B3').font = { ...FONT, italic: true };
  sheet.getCell('B5').value = 'Payroll period';
  sheet.getCell('C5').value = period.name;
  sheet.getCell('B6').value = 'Period start';
  sheet.getCell('C6').value = dateCell(period.startDate);
  sheet.getCell('C6').numFmt = DATE;
  sheet.getCell('D6').value = 'Period end';
  sheet.getCell('E6').value = dateCell(period.endDate);
  sheet.getCell('E6').numFmt = DATE;
  sheet.getCell('B7').value = 'Run status';
  sheet.getCell('C7').value = runStatuses[run.status];
  sheet.getCell('D7').value = 'Run version';
  sheet.getCell('E7').value = run.version;
  sheet.getCell('E7').numFmt = '0';
  sheet.getCell('F7').value = 'Run ID';
  sheet.getCell('G7').value = run.id;
  sheet.getCell('G7').numFmt = '0';
  for (const address of ['B5', 'B6', 'D6', 'B7', 'D7', 'F7']) {
    const cell = sheet.getCell(address);
    cell.font = { ...FONT, bold: true };
    cell.alignment = { horizontal: 'left', vertical: 'middle' };
  }
  for (const address of ['C6', 'E6', 'E7', 'G7']) {
    sheet.getCell(address).alignment = {
      horizontal: 'left',
      vertical: 'middle',
    };
  }
  return sheet;
}

export async function buildPayrollRunReport(
  period: ReportPeriod,
  run: ReportRun,
  employees: ReportEmployee[],
) {
  const workbook = new ExcelJS.Workbook();
  const payroll = reportSheet(workbook, 'Payroll', period, run, [
    ['Employee number', 20, '@'],
    ['Employee name', 34],
    ['Currency', 14],
    ['Monthly basic salary', 22, MONEY],
    ['Basic pay', 18, MONEY],
    ['Gross pay', 19, MONEY],
    ['Deductions', 18, MONEY],
    ['Net pay', 18, MONEY],
    ['Employer contributions', 26, MONEY],
    ['Hire date', 18, DATE],
    ['Payable from', 18, DATE],
    ['Payable to', 18, DATE],
    ['Calendar days', 17, '#,##0'],
    ['Payable days', 17, '#,##0'],
    ['Proration', 15, '0.00%'],
    ['Proration method', 21],
  ]);
  const components = reportSheet(workbook, 'Payroll components', period, run, [
    ['Employee number', 20, '@'],
    ['Employee name', 34],
    ['Currency', 14],
    ['Category', 25],
    ['Component code', 24],
    ['Component', 38],
    ['Amount', 20, MONEY],
  ]);
  const names = new Map(employees.map((employee) => [employee.id, employee]));
  const totals = new Map<string, bigint[]>();
  for (const row of run.results) {
    const employee = names.get(row.employeeId);
    const fullName = [employee?.first_name, employee?.last_name]
      .filter(Boolean)
      .join(' ');
    const identity = [
      employee?.employee_no ?? `#${row.employeeId}`,
      fullName || `Employee #${row.employeeId}`,
      row.currency,
    ];
    const proration = row.proration;
    const amounts = [
      row.basicSalary,
      row.grossSalary,
      row.totalDeductions,
      row.netSalary,
      row.employerContributions,
    ];
    payroll.addRow([
      undefined,
      ...identity,
      proration ? Number(proration.monthlyBasicSalary) : null,
      ...amounts.map(Number),
      dateCell(proration?.hireDate),
      dateCell(proration?.payableFrom),
      dateCell(proration?.payableTo),
      proration?.periodDays,
      proration?.eligibleDays,
      proration ? Number(proration.percentage) / 100 : null,
      proration ? methods[proration.method] : null,
    ]);
    const currencyTotal = totals.get(row.currency) ?? amounts.map(() => 0n);
    totals.set(
      row.currency,
      amounts.map(
        (amount, index) => currencyTotal[index] + PayrollMoney.toCents(amount),
      ),
    );
    for (const line of row.lines) {
      const category =
        line.category === 'PAYE'
          ? 'PAYE'
          : line.category.toLowerCase().replace(/_/g, ' ');
      components.addRow([
        undefined,
        ...identity,
        category[0].toUpperCase() + category.slice(1),
        line.code,
        line.label,
        Number(line.amount),
      ]);
    }
  }
  payroll.autoFilter = `B${HEADER_ROW}:Q${payroll.rowCount}`;
  components.autoFilter = `B${HEADER_ROW}:H${components.rowCount}`;
  payroll.addRow([]);
  for (const [currency, amounts] of totals) {
    const total = payroll.addRow([
      undefined,
      'Total',
      undefined,
      currency,
      undefined,
      ...amounts.map((amount) => Number(PayrollMoney.fromCents(amount))),
    ]);
    for (let column = 2; column <= 10; column++) {
      const cell = total.getCell(column);
      cell.font = { ...FONT, bold: true };
      cell.border = { top: { style: 'thin', color: { argb: 'FFB8CDD8' } } };
    }
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
