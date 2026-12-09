import { ConflictException } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { formatDateInTimeZone } from '../../shared/hr.utils';
import type { PayrollPeriod } from '../entities/payroll-calendar.entities';
import type {
  PayrollRun,
  PayrollRunResult,
} from '../entities/payroll-run.entity';
import { PayrollMoney } from './payroll-money.util';
import {
  addPayrollReportSchedules,
  excelPayrollAmount,
  reportLineGroup,
  reportSheet,
  type PayrollWorkbookDetails,
  type RegisterTotals,
  type RenderDetails,
} from './payroll-run-report-schedules';

type ReportPeriod = Pick<PayrollPeriod, 'name' | 'startDate' | 'endDate'>;
type ReportRun = Pick<PayrollRun, 'id' | 'version' | 'status' | 'results'>;
type ComponentGroup = NonNullable<ReturnType<typeof reportLineGroup>>;
type Component = {
  key: string;
  code: string;
  title: string;
  order: number;
  reportingGroup?: string | null;
};

const cents = (value?: string) => PayrollMoney.toCents(value);
const sum = (values: (bigint | undefined)[]) =>
  values.reduce<bigint>((total, value) => total + (value ?? 0n), 0n);
const order = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
const money = '#,##0.00;(#,##0.00);0.00';
const font = { name: 'Tahoma', size: 9 };
const blue: ExcelJS.FillPattern = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FF1F4E78' },
};
const grid: Partial<ExcelJS.Border> = {
  style: 'thin',
  color: { argb: 'FFD8E2E9' },
};
const border = { bottom: grid, right: grid, left: grid, top: grid };
const first = 6;
const checks = [
  'Gross Difference',
  'Deduction Difference',
  'Net Difference',
  'Employer Difference',
] as const;

function employeeIdentity(
  result: PayrollRunResult,
  details: PayrollWorkbookDetails,
) {
  const identity =
    result.report?.identity ??
    details.context?.legacyIdentities?.[result.employeeId];
  return {
    number: identity?.number ?? `#${result.employeeId}`,
    name: identity?.name || `Employee #${result.employeeId}`,
  };
}

function registerSheet(
  workbook: ExcelJS.Workbook,
  period: ReportPeriod,
  results: PayrollRunResult[],
  details: RenderDetails,
) {
  const groups: Record<ComponentGroup, Map<string, Component>> = {
    earnings: new Map(),
    statutory: new Map(),
    deductions: new Map(),
    repayments: new Map(),
    nonCash: new Map(),
    employer: new Map(),
  };
  const employees = new Set<number>();
  const rows = results
    .map((result) => {
      if (employees.has(result.employeeId))
        throw new ConflictException(
          'The saved run contains duplicate results for an employee.',
        );
      employees.add(result.employeeId);
      const amounts = new Map<string, bigint>();
      for (const line of result.lines) {
        const group = reportLineGroup(result, line);
        if (!group) continue;
        const key = `${group}:${line.code}`;
        const metadata = result.report?.components[line.code];
        if (!groups[group].has(key)) {
          groups[group].set(key, {
            key,
            code: line.code,
            title: line.label.trim() || line.code,
            order: metadata?.order ?? 100,
            reportingGroup: metadata?.group,
          });
        }
        amounts.set(key, (amounts.get(key) ?? 0n) + cents(line.amount));
      }
      return { result, amounts, ...employeeIdentity(result, details) };
    })
    .sort(
      (a, b) =>
        order.compare(a.number, b.number) ||
        a.result.employeeId - b.result.employeeId,
    );

  const sorted = (group: ComponentGroup) =>
    [...groups[group].values()].sort(
      (a, b) => a.order - b.order || order.compare(a.code, b.code),
    );
  const allEarnings = sorted('earnings');
  const arrears = allEarnings.filter(
    (item) => (item.reportingGroup ?? item.code) === 'ARREARS',
  );
  const acting = allEarnings.filter(
    (item) => (item.reportingGroup ?? item.code) === 'ACTING',
  );
  const earnings = allEarnings.filter(
    (item) => !arrears.includes(item) && !acting.includes(item),
  );
  const deductions = [
    ...sorted('statutory'),
    ...sorted('deductions'),
    ...sorted('repayments'),
  ];
  const nonCash = sorted('nonCash');
  const employer = sorted('employer');
  const fixed = [
    'Period',
    'Employee Number',
    'Employee Full Name',
    'Salary Arrears',
    'Acting Allowance',
    'Basic Salary',
  ];
  const reserved = [
    ...fixed,
    'Gross Pay',
    'Total Deduction',
    'Net Pay',
    'Total Net Pay',
    'Taxable Pay',
    'Employer Contributions',
    ...checks,
    'Currency',
  ];
  const used = new Set(reserved.map((heading) => heading.toLowerCase()));
  const headerFor = (item: Component, suffix = '') => {
    const title = item.title + suffix;
    let heading = title;
    if (used.has(heading.toLowerCase())) heading = `${title} (${item.code})`;
    for (let index = 2; used.has(heading.toLowerCase()); index++)
      heading = `${title} (${item.code}, ${index})`;
    used.add(heading.toLowerCase());
    return heading;
  };
  const headings = [
    ...fixed,
    ...earnings.map((item) => headerFor(item)),
    'Gross Pay',
    ...deductions.map((item) => headerFor(item)),
    'Total Deduction',
    'Net Pay',
    'Total Net Pay',
    'Taxable Pay',
    ...nonCash.map((item) => headerFor(item, ' (Non-cash)')),
    ...employer.map((item) => headerFor(item, ' (Employer)')),
    'Employer Contributions',
    ...checks,
    'Currency',
  ];
  const currencies = [
    ...new Set(rows.map(({ result }) => result.currency)),
  ].sort();
  if (currencies.some((value) => !/^[A-Z]{3}$/.test(value)))
    throw new ConflictException(
      'The saved payroll contains an invalid currency code.',
    );
  const mixed = currencies.length > 1;
  const sheet = workbook.addWorksheet('Payroll Report', {
    views: [{ state: 'frozen', xSplit: 3, ySplit: 5, showGridLines: false }],
    properties: { defaultRowHeight: 14.5 },
    pageSetup: {
      orientation: 'landscape',
      paperSize: 9,
      fitToPage: true,
      fitToWidth: headings.length > 25 ? 0 : 1,
      fitToHeight: 0,
      printTitlesRow: '1:5',
      printTitlesColumn: 'A:C',
    },
  });
  const currencyColumn = sheet.getColumn(headings.length);
  currencyColumn.hidden = !mixed;
  const endColumn = sheet.getColumn(headings.length - (mixed ? 0 : 1)).letter;
  const columnFor = (heading: string) =>
    sheet.getColumn(headings.indexOf(heading) + 1).letter;
  const at = (heading: string, row: number) => `${columnFor(heading)}${row}`;
  const timestamp = new Date(
    `${formatDateInTimeZone(details.printedAt, 'Africa/Dar_es_Salaam')}T${details.printedAt.toLocaleTimeString('en-GB', { timeZone: 'Africa/Dar_es_Salaam' })}Z`,
  );
  sheet.getCell('A1').value = 'Printed By';
  sheet.getCell('B1').value = details.printedBy;
  sheet.getCell('A2').value = 'Printed Date & Time';
  sheet.getCell('B2').value = timestamp;
  sheet.getCell('B2').numFmt = 'dd mmm yyyy hh:mm:ss "EAT"';
  sheet.getCell('A3').value = 'Payroll Period';
  sheet.getCell('B3').value = period.name;
  sheet.getCell('A4').value = mixed
    ? 'Multiple currencies'
    : `Currency: ${currencies[0] ?? '—'}`;
  const payDate = details.context?.period.paymentDate;
  [
    details.context?.company ?? 'Company name unavailable',
    `Payroll Report • ${details.context?.calendar ?? period.name} • ${details.runStatus} • Run ${details.runId} v${details.runVersion}`,
    `${period.startDate} to ${period.endDate}${payDate ? ` • Pay date ${payDate}` : ''}`,
    details.context?.source === 'CURRENT_RECORD_BACKFILL'
      ? 'Historical identity from available records at migration.'
      : '',
  ].forEach((value, index) => {
    if (!value) return;
    const row = index + 1;
    sheet.mergeCells(`C${row}:${endColumn}${row}`);
    sheet.getCell(`C${row}`).value = value;
    sheet.getCell(`C${row}`).font = {
      ...font,
      bold: row <= 2,
      size: row === 1 ? 13 : 9,
    };
  });
  const header = sheet.getRow(5);
  header.height = 32;
  header.values = headings;
  const maxNumber = rows.reduce(
    (longest, row) => Math.max(longest, row.number.length + 3),
    28,
  );
  const maxName = rows.reduce(
    (longest, row) => Math.max(longest, row.name.length + 3),
    33,
  );
  headings.forEach((heading, index) => {
    const column = sheet.getColumn(index + 1);
    column.width =
      [23, Math.min(maxNumber, 52), Math.min(maxName, 65)][index] ??
      (heading === 'Currency'
        ? 12
        : Math.max(19, Math.min(32, heading.length + 5)));
    const cell = header.getCell(index + 1);
    cell.fill = blue;
    cell.font = { ...font, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.alignment = {
      horizontal: 'center',
      vertical: 'middle',
      wrapText: true,
    };
    cell.border = border;
  });
  const periodDate = new Date(`${period.startDate}T00:00:00Z`);
  const totals = new Map(
    (currencies.length ? currencies : ['']).map((currency) => [
      currency,
      {
        values: Array<bigint>(headings.length - 4).fill(0n),
        missingTaxable: false,
        failures: new Map<string, number>(),
      },
    ]),
  );
  const widthFmt = new Intl.NumberFormat('en', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  for (const { result, amounts, number, name } of rows) {
    const valuesOf = (components: Component[]) =>
      components.map(({ key }) => amounts.get(key));
    const basic = cents(result.basicSalary);
    const gross = cents(result.grossSalary);
    const deducted = cents(result.totalDeductions);
    const net = cents(result.netSalary);
    const contributions = cents(result.employerContributions);
    const gaps = [
      gross - basic - sum(valuesOf([...arrears, ...acting, ...earnings])),
      deducted - sum(valuesOf(deductions)),
      net - gross + deducted,
      contributions - sum(valuesOf(employer)),
    ];
    const values = [
      sum(valuesOf(arrears)),
      sum(valuesOf(acting)),
      basic,
      ...valuesOf(earnings),
      gross,
      ...valuesOf(deductions),
      deducted,
      net,
      net,
      result.report ? cents(result.report.taxableIncome) : undefined,
      ...valuesOf(nonCash),
      ...valuesOf(employer),
      contributions,
      ...gaps,
    ];
    const currency = totals.get(result.currency)!;
    currency.missingTaxable ||= !result.report;
    values.forEach((value, index) => {
      if (value !== undefined) currency.values[index] += value;
    });
    // An absent component has no amount for this employee. Leaving its cell
    // empty keeps wide registers sparse while Excel's totals still treat it as zero.
    const numeric = values.map((value) =>
      value === undefined ? null : excelPayrollAmount(value),
    );
    const row = sheet.addRow([
      periodDate,
      number,
      name,
      ...numeric,
      result.currency,
    ]);
    const band: ExcelJS.FillPattern = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: row.number % 2 === 0 ? 'FFFFFFFF' : 'FFF2F7FA' },
    };
    row.eachCell((cell, column) => {
      cell.font = font;
      cell.fill = band;
      cell.border = border;
      const value = numeric[column - 4];
      if (column > 3 && column < headings.length && value !== null) {
        cell.numFmt = money;
        const width = widthFmt.format(value).length + 3;
        const definition = sheet.getColumn(column);
        definition.width = Math.max(definition.width ?? 0, width);
      }
    });
    row.getCell(1).numFmt = 'mmm yyyy';
    row.getCell(2).numFmt = '@';
    const n = row.number;
    sheet.getCell(at('Total Net Pay', n)).value = {
      formula: at('Net Pay', n),
      result: excelPayrollAmount(net),
    };
    const rangeSum = (start: number, end: number) =>
      start > end
        ? '0'
        : `SUM(${sheet.getColumn(start).letter}${n}:${sheet.getColumn(end).letter}${n})`;
    const formulas = [
      `${at('Gross Pay', n)}-${rangeSum(4, headings.indexOf('Gross Pay'))}`,
      `${at('Total Deduction', n)}-${rangeSum(headings.indexOf('Gross Pay') + 2, headings.indexOf('Total Deduction'))}`,
      `${at('Net Pay', n)}-${at('Gross Pay', n)}+${at('Total Deduction', n)}`,
      `${at('Employer Contributions', n)}-${rangeSum(headings.indexOf('Taxable Pay') + 2 + nonCash.length, headings.indexOf('Employer Contributions'))}`,
    ];
    checks.forEach((heading, index) => {
      const cell = sheet.getCell(at(heading, n));
      cell.value = {
        formula: `ROUND(${formulas[index]},2)`,
        result: excelPayrollAmount(gaps[index]),
      };
      if (gaps[index]) {
        currency.failures.set(
          heading,
          (currency.failures.get(heading) ?? 0) + 1,
        );
        cell.font = { ...font, bold: true, color: { argb: 'FFB91C1C' } };
      }
    });
  }
  const last = first + rows.length - 1;
  const currencyRange = `$${currencyColumn.letter}$${first}:$${currencyColumn.letter}$${last}`;
  sheet.autoFilter = `A5:${currencyColumn.letter}${last}`;
  const references: RegisterTotals = new Map();
  for (const [currency, totalsForCurrency] of totals) {
    const row = sheet.addRow([
      mixed ? `GRAND TOTAL (${currency})` : 'GRAND TOTAL',
    ]);
    sheet.mergeCells(`A${row.number}:C${row.number}`);
    row.height = 19;
    headings.slice(0, -1).forEach((heading, index) => {
      const cell = row.getCell(index + 1);
      cell.font = { ...font, bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = blue;
      cell.border = border;
      if (
        index < 3 ||
        (heading === 'Taxable Pay' && totalsForCurrency.missingTaxable)
      )
        return;
      const range = `${columnFor(heading)}${first}:${columnFor(heading)}${last}`;
      cell.numFmt = money;
      cell.value = {
        formula: mixed
          ? `SUMIF(${currencyRange},"${currency}",${range})`
          : `SUM(${rows.length ? range : '0'})`,
        result: excelPayrollAmount(totalsForCurrency.values[index - 3]),
      };
    });
    references.set(currency, {
      row: row.number,
      columnFor,
      firstEmployeeRow: first,
      lastEmployeeRow: last,
      currencyColumn: currencyColumn.letter,
      failedRows: Object.fromEntries(totalsForCurrency.failures),
    });
  }
  sheet.pageSetup.printArea = `A1:${endColumn}${sheet.rowCount}`;
  return references;
}

export async function buildPayrollRunReport(
  period: ReportPeriod,
  run: ReportRun,
  options: PayrollWorkbookDetails & {
    printedBy: string;
    printedAt?: Date;
  },
) {
  const workbook = new ExcelJS.Workbook();
  const details: RenderDetails = {
    ...options,
    runId: run.id,
    runVersion: run.version,
    printedAt: options.printedAt ?? new Date(),
    runStatus:
      run.status === 'LOCKED'
        ? 'Locked'
        : `${run.status === 'APPROVED' ? 'Approved' : 'Calculated'} (provisional)`,
  };
  const references = registerSheet(workbook, period, run.results, details);
  addPayrollReportSchedules(workbook, period, run.results, details, references);
  const currencies = [...new Set(run.results.map((row) => row.currency))];
  const components = reportSheet(
    workbook,
    'Payroll Components',
    period.name,
    currencies.length === 1 ? currencies[0] : 'Per row',
    details,
    [
      ['Employee Number', 21, '@'],
      ['Employee Full Name', 34],
      ['Currency', 14],
      ['Category', 25],
      ['Component Code', 24, '@'],
      ['Component Name', 38],
      ['Amount', 21, money],
    ],
  );
  for (const result of run.results) {
    const { number, name } = employeeIdentity(result, details);
    for (const line of result.lines) {
      components.addRow([
        number,
        name,
        result.currency,
        line.category.replace(/_/g, ' '),
        line.code,
        line.label,
        excelPayrollAmount(cents(line.amount)),
      ]);
    }
  }
  components.autoFilter = `A5:G${components.rowCount}`;
  components.pageSetup.printArea = `A1:G${components.rowCount}`;
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
