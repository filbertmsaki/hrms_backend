import ExcelJS from 'exceljs';
import type { Employee } from '../../employees/entities/employee.entity';
import { formatDateInTimeZone } from '../../shared/hr.utils';
import type { PayrollPeriod } from '../entities/payroll-calendar.entities';
import type {
  PayrollRun,
  PayrollRunResult,
} from '../entities/payroll-run.entity';
import type { FinanceSalaryLine } from '../entities/published-payslip.entity';
import { PayrollMoney } from './payroll-money.util';

type ReportEmployee = Pick<
  Employee,
  'id' | 'employee_no' | 'first_name' | 'last_name'
> &
  Partial<Pick<Employee, 'middle_name'>>;
type ReportPeriod = Pick<PayrollPeriod, 'name' | 'startDate' | 'endDate'>;
type ReportRun = Pick<PayrollRun, 'id' | 'version' | 'status' | 'results'>;
type ReportOptions = {
  printedBy: string;
  printedAt?: Date;
  statutoryLoanCodes?: ReadonlySet<string>;
};
type ComponentGroup = 'earnings' | 'deductions' | 'repayments';
type ReportComponent = { code: string; label: string };

const MONEY = '#,##0.00;(#,##0.00)';
const DATE = 'dd mmm yyyy';
const PERIOD_FORMAT = 'mmm yyyy';
const PRINT_TIME_ZONE = 'Africa/Dar_es_Salaam';
const REPORT_HEADER_ROW = 5;
const COMPONENTS_HEADER_ROW = 8;
const FONT = { name: 'Helvetica Neue', size: 10, color: { argb: 'FF233B50' } };
const BORDER: Partial<ExcelJS.Border> = {
  style: 'thin',
  color: { argb: 'FFD8E2E9' },
};
const GRID = { top: BORDER, bottom: BORDER, left: BORDER, right: BORDER };
const employeeOrder = new Intl.Collator('en', {
  numeric: true,
  sensitivity: 'base',
});
const alphabetical = new Intl.Collator('en', { sensitivity: 'base' });
const displayAmount = new Intl.NumberFormat('en-US', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const runStatuses = {
  CALCULATED: 'Calculated',
  APPROVED: 'Approved',
  LOCKED: 'Locked',
};

function dateCell(value: string | null | undefined) {
  return value ? new Date(`${value}T00:00:00Z`) : null;
}

function fill(argb: string): ExcelJS.FillPattern {
  return { type: 'pattern', pattern: 'solid', fgColor: { argb } };
}

function componentGroup(
  line: FinanceSalaryLine,
  statutoryLoanCodes: ReadonlySet<string>,
): ComponentGroup | undefined {
  switch (line.category) {
    case 'BASIC':
    case 'EMPLOYER_CONTRIBUTION':
      return;
    case 'LOAN':
    case 'SALARY_ADVANCE':
      return 'repayments';
    case 'OTHER_STATUTORY':
    case 'OTHER_DEDUCTION': {
      // The saved run uses OTHER_DEDUCTION for custom deductions and student loans.
      const namesLoan = (name: string) =>
        /\b(?:loans?|advances?)(?: (?:repayments?|deductions?|instal{1,2}ments?))?$/i.test(
          name.replace(/[^\p{L}\p{N}]+/gu, ' ').trim(),
        );
      return statutoryLoanCodes.has(line.code) ||
        namesLoan(line.label) ||
        namesLoan(line.code)
        ? 'repayments'
        : 'deductions';
    }
    case 'PAYE':
    case 'PENSION':
    case 'HEALTH_INSURANCE':
      return 'deductions';
    default:
      return 'earnings';
  }
}

function addPayrollReportSheet(
  workbook: ExcelJS.Workbook,
  period: ReportPeriod,
  results: PayrollRunResult[],
  employees: ReadonlyMap<number, ReportEmployee>,
  {
    printedBy,
    printedAt = new Date(),
    statutoryLoanCodes = new Set<string>(),
  }: ReportOptions,
) {
  const sheet = workbook.addWorksheet('Payroll Report', {
    views: [
      {
        state: 'frozen',
        xSplit: 3,
        ySplit: REPORT_HEADER_ROW,
        showGridLines: false,
      },
    ],
    properties: { defaultRowHeight: 14 },
    pageSetup: {
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      printTitlesRow: `${REPORT_HEADER_ROW}:${REPORT_HEADER_ROW}`,
    },
  });
  const groups = {
    earnings: new Map<string, ReportComponent>(),
    deductions: new Map<string, ReportComponent>(),
    repayments: new Map<string, ReportComponent>(),
  };
  const seen = new Set<number>();
  const rows = results.flatMap((result) => {
    if (seen.has(result.employeeId)) return [];
    seen.add(result.employeeId);
    const employee = employees.get(result.employeeId);
    const employeeNumber = employee?.employee_no ?? `#${result.employeeId}`;
    const employeeName =
      [employee?.first_name, employee?.middle_name, employee?.last_name]
        .map((part) => part?.trim())
        .filter(Boolean)
        .join(' ') || `Employee #${result.employeeId}`;
    const amounts = new Map<string, bigint>();
    for (const line of result.lines) {
      const group = componentGroup(line, statutoryLoanCodes);
      if (!group) continue;
      const { code } = line;
      if (!groups[group].has(code)) {
        const label = line.label.trim() || code;
        groups[group].set(code, {
          code,
          label:
            line.category === 'NON_CASH_BENEFIT'
              ? `${label} (Non-cash)`
              : label,
        });
      }
      amounts.set(
        code,
        (amounts.get(code) ?? 0n) + PayrollMoney.toCents(line.amount),
      );
    }
    return [{ result, employeeNumber, employeeName, amounts }];
  });
  rows.sort(
    (a, b) =>
      employeeOrder.compare(a.employeeNumber, b.employeeNumber) ||
      a.result.employeeId - b.result.employeeId,
  );

  const sorted = (components: Map<string, ReportComponent>) =>
    [...components.values()].sort(
      (a, b) =>
        alphabetical.compare(a.label, b.label) ||
        alphabetical.compare(a.code, b.code),
    );
  const acting =
    groups.earnings.get('ACTING') ??
    sorted(groups.earnings).find(
      (item) => alphabetical.compare(item.label, 'Acting Allowance') === 0,
    );
  if (acting) groups.earnings.delete(acting.code);
  const earnings = sorted(groups.earnings);
  const deductions = sorted(groups.deductions);
  const repayments = sorted(groups.repayments);
  const identifiers = ['Period', 'Employee Number', 'Employee Full Name'];
  const startingAmounts = ['Acting Allowance', 'Basic Salary'];
  const endingAmounts = ['Total Deduction', 'Net Pay', 'Total Net Pay'];
  const usedLabels = new Set(
    [...identifiers, ...startingAmounts, 'Gross Pay', ...endingAmounts].map(
      (label) => label.toLowerCase(),
    ),
  );
  const componentLabel = ({ label, code }: ReportComponent) => {
    let heading = label;
    if (usedLabels.has(heading.toLowerCase())) heading = `${label} (${code})`;
    for (let suffix = 2; usedLabels.has(heading.toLowerCase()); suffix++) {
      heading = `${label} (${code}, ${suffix})`;
    }
    usedLabels.add(heading.toLowerCase());
    return heading;
  };
  const moneyHeaders = [
    ...startingAmounts,
    ...earnings.map(componentLabel),
    'Gross Pay',
    ...deductions.map(componentLabel),
    ...repayments.map(componentLabel),
    ...endingAmounts,
  ];
  const headers = [...identifiers, ...moneyHeaders];
  const currencies = [
    ...new Set(rows.map(({ result }) => result.currency)),
  ].sort();
  const mixed = currencies.length > 1;
  const emptyAmounts = () => moneyHeaders.map(() => 0n);
  const totals = new Map(
    (currencies.length ? currencies : ['']).map((currency) => [
      currency,
      emptyAmounts(),
    ]),
  );
  const lastColumn = sheet.getColumn(headers.length).letter;
  const currencyColumn = mixed
    ? sheet.getColumn(headers.length + 1)
    : undefined;
  if (currencyColumn) currencyColumn.hidden = true;

  const periodDate = dateCell(period.startDate);
  // Excel stores a local wall-clock date without time zone information.
  const printDate = new Date(
    `${formatDateInTimeZone(printedAt, PRINT_TIME_ZONE)}T${printedAt.toLocaleTimeString('en-GB', { timeZone: PRINT_TIME_ZONE })}Z`,
  );
  for (const [label, value, numFmt] of [
    ['Printed By', printedBy, '@'],
    ['Printed Date & Time', printDate, `${DATE} hh:mm:ss "EAT"`],
    ['Payroll Period', periodDate, PERIOD_FORMAT],
  ] as const) {
    const row = sheet.addRow([label, value]);
    row.getCell(1).font = { ...FONT, bold: true };
    row.getCell(2).font = FONT;
    row.getCell(2).alignment = { horizontal: 'left', vertical: 'middle' };
    row.getCell(2).numFmt = numFmt;
  }

  const header = sheet.getRow(REPORT_HEADER_ROW);
  header.values = currencyColumn ? [...headers, 'Currency'] : headers;
  const widths = [
    23,
    29,
    34,
    ...moneyHeaders.map((label) =>
      Math.min(30, Math.max(18, label.length + 4)),
    ),
  ];
  for (const { employeeNumber, employeeName } of rows) {
    widths[1] = Math.max(widths[1], Math.min(50, employeeNumber.length + 3));
    widths[2] = Math.max(widths[2], Math.min(60, employeeName.length + 3));
  }
  const headerLines = headers.map((label, index) =>
    Math.ceil(label.length / (widths[index] - 5)),
  );
  header.height = Math.max(22, 14 * Math.max(...headerLines) + 4);
  headers.forEach((_, index) => {
    const cell = header.getCell(index + 1);
    sheet.getColumn(index + 1).width = widths[index];
    cell.font = { ...FONT, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = fill('FF233B50');
    cell.alignment = {
      horizontal: 'center',
      vertical: 'middle',
      wrapText: true,
    };
    cell.border = GRID;
  });

  const numberAmount = (amount: bigint) =>
    Number(PayrollMoney.fromCents(amount));
  const moneyFormat = (currency: string) =>
    currency ? `"${currency} "#,##0.00;("${currency} "#,##0.00)` : MONEY;
  const styleAmounts = (
    cell: ExcelJS.Cell,
    amount: number,
    currency: string,
  ) => {
    cell.numFmt = moneyFormat(currency);
    const width = displayAmount.format(amount).length + currency.length + 3;
    const column = sheet.getColumn(cell.col);
    column.width = Math.max(column.width ?? 0, width);
  };
  for (const { result, employeeNumber, employeeName, amounts } of rows) {
    const valuesFor = (components: ReportComponent[]) =>
      components.map(({ code }) => amounts.get(code) ?? 0n);
    const net = PayrollMoney.toCents(result.netSalary);
    const values = [
      acting ? (amounts.get(acting.code) ?? 0n) : 0n,
      PayrollMoney.toCents(result.basicSalary),
      ...valuesFor(earnings),
      PayrollMoney.toCents(result.grossSalary),
      ...valuesFor(deductions),
      ...valuesFor(repayments),
      PayrollMoney.toCents(result.totalDeductions),
      net,
      // The run stores one final net salary, including all saved deductions.
      net,
    ];
    const currencyTotal = totals.get(result.currency)!;
    values.forEach((amount, index) => {
      currencyTotal[index] += amount;
    });
    const numbers = values.map(numberAmount);
    const row = sheet.addRow([
      periodDate,
      employeeNumber,
      employeeName,
      ...numbers,
    ]);
    if (currencyColumn)
      row.getCell(currencyColumn.number).value = result.currency;
    const band = fill(row.number % 2 === 0 ? 'FFFFFFFF' : 'FFF2F7FA');
    headers.forEach((_, index) => {
      const cell = row.getCell(index + 1);
      const monetary = index >= identifiers.length;
      cell.font = FONT;
      cell.fill = band;
      cell.border = GRID;
      cell.alignment = {
        horizontal: monetary ? 'right' : 'left',
        vertical: 'middle',
      };
      if (monetary)
        styleAmounts(
          cell,
          numbers[index - identifiers.length],
          result.currency,
        );
    });
    row.getCell(1).numFmt = PERIOD_FORMAT;
    row.getCell(2).numFmt = '@';
  }

  const lastEmployeeRow = REPORT_HEADER_ROW + rows.length;
  const firstEmployeeRow = REPORT_HEADER_ROW + 1;
  sheet.autoFilter = `A${REPORT_HEADER_ROW}:${currencyColumn?.letter ?? lastColumn}${lastEmployeeRow}`;
  const currencyKey = currencyColumn
    ? `$${currencyColumn.letter}$${firstEmployeeRow}:$${currencyColumn.letter}$${lastEmployeeRow}`
    : undefined;
  // Keep the same currency boundaries as the original report. The hidden
  // currency key stays inside the filter range when Excel sorts employee rows.
  for (const [currency, values] of totals) {
    const total = sheet.addRow([
      mixed ? `GRAND TOTAL (${currency})` : 'GRAND TOTAL',
    ]);
    sheet.mergeCells(`A${total.number}:C${total.number}`);
    total.height = 18;
    headers.forEach((_, index) => {
      const cell = total.getCell(index + 1);
      const monetary = index >= identifiers.length;
      cell.border = GRID;
      cell.font = { ...FONT, bold: true };
      cell.fill = fill('FFDBEAF2');
      cell.alignment = {
        horizontal: monetary ? 'right' : 'left',
        vertical: 'middle',
      };
      if (!monetary) return;
      const column = sheet.getColumn(index + 1).letter;
      const range = `${column}${firstEmployeeRow}:${column}${lastEmployeeRow}`;
      const formula = currencyKey
        ? `SUMIF(${currencyKey},"${currency}",${range})`
        : `SUM(${rows.length ? range : '0'})`;
      const result = numberAmount(values[index - identifiers.length]);
      cell.value = { formula, result };
      styleAmounts(cell, result, currency);
    });
  }
  sheet.pageSetup.printArea = `A1:${lastColumn}${sheet.rowCount}`;
}

function componentsSheet(
  workbook: ExcelJS.Workbook,
  name: string,
  period: ReportPeriod,
  run: ReportRun,
  columns: [label: string, width: number, format?: string][],
) {
  const sheet = workbook.addWorksheet(name, {
    views: [
      {
        state: 'frozen',
        xSplit: 3,
        ySplit: COMPONENTS_HEADER_ROW,
        showGridLines: false,
      },
    ],
    properties: { defaultRowHeight: 14 },
    pageSetup: {
      orientation: 'landscape',
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      printTitlesRow: `1:${COMPONENTS_HEADER_ROW}`,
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
    const header = sheet.getCell(COMPONENTS_HEADER_ROW, index + 2);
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
  sheet.getCell('B2').value = 'Payroll line items';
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
  options: ReportOptions,
) {
  const workbook = new ExcelJS.Workbook();
  const names = new Map(employees.map((employee) => [employee.id, employee]));
  addPayrollReportSheet(workbook, period, run.results, names, options);
  const components = componentsSheet(
    workbook,
    'Payroll components',
    period,
    run,
    [
      ['Employee number', 20, '@'],
      ['Employee name', 34],
      ['Currency', 14],
      ['Category', 25],
      ['Component code', 24],
      ['Component', 38],
      ['Amount', 20, MONEY],
    ],
  );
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
  components.autoFilter = `B${COMPONENTS_HEADER_ROW}:H${components.rowCount}`;
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
