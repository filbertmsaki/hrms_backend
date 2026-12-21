import { ConflictException } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { formatDateInTimeZone } from '../../shared/hr.utils';
import type { PayrollPeriod } from '../entities/payroll-calendar.entities';
import type {
  PayrollRun,
  PayrollRunResult,
} from '../entities/payroll-run.entity';
import { PayrollMoney } from './payroll-money.util';
import { addPayrollAdjustmentReport } from './payroll-adjustment-report';
import { wagesPayable } from './payroll-wage-adjustments.service';
import {
  createPayrollReportSheet,
  payrollReportFont as font,
  payrollReportMoneyFormat as money,
  payrollReportMoneyWidth,
  stylePayrollReportGrandTotal,
  stylePayrollReportTable,
  stylePayrollReportText,
  stylePayrollReportTitles,
} from './payroll-run-report-layout';
import {
  addPayrollReportSchedules,
  excelPayrollAmount,
  reportLineGroup,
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
const headerRow = 5;
const first = headerRow + 1;
const omittedEmployerCodes = new Set(['NSSF', 'NSSF_ER', 'WCF']);
const omittedEmployerTitles = new Set([
  'national social security fund',
  'workers compensation fund',
]);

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
  const detailedArrears = results.some((result) => result.arrears?.length);
  const recoveryCodes = new Set(
    results.flatMap((result) => [
      ...(result.employeeDeductions ?? []).map(
        ({ componentCode }) => componentCode,
      ),
      ...result.lines
        .filter(
          (line) =>
            ['LOAN', 'SALARY_ADVANCE'].includes(line.category) ||
            ['LOAN', 'ADVANCE'].includes(
              result.report?.components[line.code]?.group ?? '',
            ),
        )
        .map(({ code }) => code),
    ]),
  );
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
            title:
              result.arrears?.find(
                ({ componentCode }) => componentCode === line.code,
              )?.componentName ??
              (line.label.trim() || line.code),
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
  const alphabetical = (items: Component[]) =>
    items.sort(
      (a, b) =>
        order.compare(a.title, b.title) || order.compare(a.code, b.code),
    );
  const authorizedDeductions = [
    ...sorted('deductions'),
    ...sorted('repayments'),
  ];
  const recoveries = alphabetical(
    authorizedDeductions.filter(({ code }) => recoveryCodes.has(code)),
  );
  const deductions = [
    ...alphabetical(sorted('statutory')),
    ...alphabetical(
      authorizedDeductions.filter(({ code }) => !recoveryCodes.has(code)),
    ),
    ...recoveries,
  ];
  const nonCash = sorted('nonCash');
  const employerColumns = sorted('employer').filter(
    ({ code, title }) =>
      !omittedEmployerCodes.has(code) &&
      !omittedEmployerTitles.has(title.toLowerCase().replace(/\s+/g, ' ')),
  );
  const fixed = [
    'Period',
    'Employee Number',
    'Employee Full Name',
    detailedArrears ? 'Total Arrears' : 'Salary Arrears',
    'Acting Allowance',
    'Basic Salary',
  ];
  const reserved = [
    ...fixed,
    'Gross Pay',
    'Total Recovery',
    'Total Deduction',
    'Net Pay',
    'Total Net Pay',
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
    ...(detailedArrears
      ? alphabetical(arrears).map((item) => headerFor(item))
      : []),
    'Gross Pay',
    ...deductions.map((item) => headerFor(item)),
    ...(recoveries.length ? ['Total Recovery'] : []),
    'Total Deduction',
    'Net Pay',
    'Total Net Pay',
    ...nonCash.map((item) => headerFor(item, ' (Non-cash)')),
    ...employerColumns.map((item) => headerFor(item, ' (Employer)')),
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
  const sheet = createPayrollReportSheet(workbook, 'Payroll Report', {
    fitToWidth: headings.length > 25 ? 0 : 1,
    printTitlesColumn: 'A:C',
  });
  const currencyColumn = sheet.getColumn(headings.length);
  currencyColumn.hidden = !mixed;
  const lastVisibleColumn = headings.length - (mixed ? 0 : 1);
  const endColumn = sheet.getColumn(lastVisibleColumn).letter;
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
  sheet.getRow(headerRow).values = headings;
  const maxNumber = rows.reduce(
    (longest, row) => Math.max(longest, row.number.length + 1),
    29,
  );
  const maxName = rows.reduce(
    (longest, row) => Math.max(longest, row.name.length + 1),
    30,
  );
  headings.forEach((heading, index) => {
    const column = sheet.getColumn(index + 1);
    column.width =
      [22, Math.min(maxNumber, 52), Math.min(maxName, 65)][index] ??
      (heading === 'Currency'
        ? 12
        : Math.max(payrollReportMoneyWidth, Math.min(27, heading.length + 1)));
  });
  const periodDate = new Date(`${period.startDate}T00:00:00Z`);
  const totals = new Map(
    (currencies.length ? currencies : ['']).map((currency) => [
      currency,
      Array<bigint>(headings.length - 4).fill(0n),
    ]),
  );
  for (const { result, amounts, number, name } of rows) {
    const valuesOf = (components: Component[]) =>
      components.map(({ key }) => amounts.get(key));
    const basic = cents(result.basicSalary);
    const gross = cents(result.grossSalary);
    const deducted = cents(result.totalDeductions);
    const net = cents(result.netSalary);
    const values = [
      sum(valuesOf(arrears)),
      sum(valuesOf(acting)),
      basic,
      ...valuesOf(earnings),
      ...(detailedArrears ? valuesOf(arrears) : []),
      gross,
      ...valuesOf(deductions),
      ...(recoveries.length ? [sum(valuesOf(recoveries))] : []),
      deducted,
      net,
      net,
      ...valuesOf(nonCash),
      ...valuesOf(employerColumns),
    ];
    const totalsForCurrency = totals.get(result.currency)!;
    values.forEach((value, index) => {
      if (value !== undefined) totalsForCurrency[index] += value;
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
    row.eachCell((cell, column) => {
      if (column > 3 && column < headings.length) cell.numFmt = money;
    });
    row.getCell(1).numFmt = 'mmm yyyy';
    row.getCell(2).numFmt = '@';
    const n = row.number;
    sheet.getCell(at('Total Net Pay', n)).value = {
      formula: at('Net Pay', n),
      result: excelPayrollAmount(net),
    };
  }
  const last = first + rows.length - 1;
  const currencyRange = `$${currencyColumn.letter}$${first}:$${currencyColumn.letter}$${last}`;
  const references: RegisterTotals = new Map();
  for (const [currency, totalsForCurrency] of totals) {
    const row = sheet.addRow([
      mixed ? `GRAND TOTAL (${currency})` : 'GRAND TOTAL',
    ]);
    sheet.mergeCells(`A${row.number}:C${row.number}`);
    headings.slice(0, -1).forEach((heading, index) => {
      const cell = row.getCell(index + 1);
      cell.font = { ...font, bold: true, color: { argb: 'FFFFFFFF' } };
      if (index < 3) return;
      const range = `${columnFor(heading)}${first}:${columnFor(heading)}${last}`;
      cell.numFmt = money;
      cell.value = {
        formula: mixed
          ? `SUMIF(${currencyRange},"${currency}",${range})`
          : `SUM(${rows.length ? range : '0'})`,
        result: excelPayrollAmount(totalsForCurrency[index - 3]),
      };
    });
    stylePayrollReportGrandTotal(row, headings.length, true);
    references.set(currency, {
      row: row.number,
      columnFor,
    });
  }
  const payDate = details.context?.period.paymentDate;
  const settings = details.context?.settings;
  stylePayrollReportTitles(sheet, 3, lastVisibleColumn, [
    details.context?.company ?? 'Company name unavailable',
    settings
      ? [
          details.reference,
          `Tax year ${settings.taxYear.year}`,
          `Financial year ${settings.financialYear.from} to ${settings.financialYear.to}`,
        ]
          .filter(Boolean)
          .join(' • ')
      : '',
    `${period.startDate} to ${period.endDate}${payDate ? ` • Pay date ${payDate}` : ''}${settings ? ` • Processing ${settings.processingDate}` : ''}`,
  ]);
  for (let index = 1; index <= 4; index++) {
    const row = sheet.getRow(index);
    for (const column of [1, 2]) {
      const cell = row.getCell(column);
      cell.font = { ...font, bold: column === 1 };
      stylePayrollReportText(cell, row, sheet.getColumn(column).width!);
    }
  }
  stylePayrollReportTable(sheet, headerRow);
  sheet.pageSetup.printArea = `A1:${endColumn}${sheet.rowCount}`;
  return references;
}

function adjustmentSheets(
  workbook: ExcelJS.Workbook,
  period: ReportPeriod,
  results: PayrollRunResult[],
  details: RenderDetails,
) {
  const definitions = [
    {
      name: 'Arrears',
      itemHeaders: ['Original period', 'Source', 'Reference', 'Component'],
      items: (result: PayrollRunResult) =>
        (result.arrears ?? []).map((line) => ({
          values: [
            line.sourcePeriod,
            line.sourceModule,
            line.reference,
            line.componentName,
          ],
          amount: line.amount,
          remaining: line.outstandingAfter,
        })),
    },
    {
      name: 'Recovery',
      itemHeaders: ['Case number', 'Category', 'Component'],
      items: (result: PayrollRunResult) =>
        (result.employeeDeductions ?? []).map((line) => ({
          values: [String(line.deductionId), line.categoryCode, line.name],
          amount: line.amount,
          remaining: line.outstandingAfter,
        })),
    },
  ];
  for (const definition of definitions) {
    const employees = results
      .map((result) => ({ result, items: definition.items(result) }))
      .filter(({ items }) => items.length);
    if (!employees.length) continue;
    for (const summary of [true, false]) {
      const title = `${definition.name} ${summary ? 'Summary' : 'Details'}`;
      const sheet = createPayrollReportSheet(workbook, title);
      const headers = [
        'Employee Number',
        'Employee Full Name',
        'Currency',
        ...(summary ? [] : definition.itemHeaders),
        'Payroll amount',
        'Outstanding after allocation',
        definition.name === 'Arrears' ? 'Paid' : 'Collected',
      ];
      sheet.getCell('A1').value = 'Printed By';
      sheet.getCell('B1').value = details.printedBy;
      sheet.getCell('A2').value = 'Printed Date & Time';
      sheet.getCell('B2').value = `${details.printedAt.toLocaleString('en-GB', {
        timeZone: 'Africa/Dar_es_Salaam',
      })} EAT`;
      sheet.getCell('A3').value = 'Payroll Period';
      sheet.getCell('B3').value = period.name;
      headers.forEach((heading, index) => {
        sheet.getColumn(index + 1).width =
          index === 1 ? 32 : Math.max(16, heading.length + 2);
      });
      stylePayrollReportTitles(sheet, 3, headers.length, [
        title,
        '',
        details.runStatus,
      ]);
      sheet.getRow(headerRow).values = headers;
      const totals = new Map<string, [bigint, bigint, bigint]>();
      for (const { result, items } of employees) {
        const { number, name } = employeeIdentity(result, details);
        const values = summary
          ? [
              {
                values: [],
                amount: PayrollMoney.add(...items.map(({ amount }) => amount)),
                remaining: PayrollMoney.add(
                  ...items.map(({ remaining }) => remaining),
                ),
              },
            ]
          : items;
        const confirmed =
          details.runStatus === 'Locked' &&
          (details.payslips.some(
            (slip) =>
              slip.employeeId === result.employeeId &&
              slip.paymentStatus === 'PAID',
          ) ||
            (definition.name === 'Arrears'
              ? !result.wageAdjustment && cents(result.netSalary) === 0n
              : cents(wagesPayable(result)) === 0n));
        const currencyTotal = totals.get(result.currency) ?? [0n, 0n, 0n];
        totals.set(result.currency, currencyTotal);
        for (const item of values) {
          const amount = cents(item.amount);
          const remaining = cents(item.remaining);
          currencyTotal[0] += amount;
          currencyTotal[1] += remaining;
          const confirmedAmount = confirmed ? amount : 0n;
          currencyTotal[2] += confirmedAmount;
          const row = sheet.addRow([
            number,
            name,
            result.currency,
            ...item.values,
            excelPayrollAmount(amount),
            excelPayrollAmount(remaining),
            excelPayrollAmount(confirmedAmount),
          ]);
          row.getCell(headers.length - 2).numFmt = money;
          row.getCell(headers.length - 1).numFmt = money;
          row.getCell(headers.length).numFmt = money;
        }
      }
      for (const [currency, [amount, remaining, confirmedAmount]] of totals) {
        const row = sheet.addRow(['Grand Total', null, currency]);
        row.getCell(headers.length - 2).value = excelPayrollAmount(amount);
        row.getCell(headers.length - 1).value = excelPayrollAmount(remaining);
        row.getCell(headers.length).value = excelPayrollAmount(confirmedAmount);
        row.getCell(headers.length - 2).numFmt = money;
        row.getCell(headers.length - 1).numFmt = money;
        row.getCell(headers.length).numFmt = money;
        stylePayrollReportGrandTotal(row, headers.length);
      }
      stylePayrollReportTable(sheet, headerRow);
    }
  }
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
    printedAt: options.printedAt ?? new Date(),
    runStatus:
      run.status === 'LOCKED'
        ? 'Locked'
        : `${run.status === 'APPROVED' ? 'Approved' : 'Calculated'} (provisional)`,
  };
  const references = registerSheet(workbook, period, run.results, details);
  addPayrollReportSchedules(workbook, period, run.results, details, references);
  adjustmentSheets(workbook, period, run.results, details);
  const overtimeSources = run.results.flatMap((result) =>
    (result.overtimeSources ?? []).map((source) => ({
      source,
      employee: employeeIdentity(result, details),
      currency: result.currency,
    })),
  );
  if (overtimeSources.length) {
    const sheet = workbook.addWorksheet('Overtime Sources', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    sheet.columns = [
      'Employee Number',
      'Employee Name',
      'Work Date',
      'Source Period ID',
      'Request ID',
      'Minutes',
      'Earning',
      'Rule ID',
      'Original Salary Version',
      'Currency',
      'Amount',
      'Night Supplement',
      'Supplement Amount',
    ].map((header, index) => ({ header, width: index === 1 ? 30 : 19 }));
    for (const { employee, source, currency } of overtimeSources) {
      sheet.addRow([
        employee.number,
        employee.name,
        source.workDate,
        source.sourcePeriodId,
        source.requestId,
        source.minutes,
        source.earningCode,
        source.earningRuleId,
        source.compensationVersionId,
        currency,
        Number(source.amount),
        source.nightSupplement?.earningCode ?? null,
        source.nightSupplement ? Number(source.nightSupplement.amount) : null,
      ]);
    }
    sheet.getColumn(11).numFmt = money;
    sheet.getColumn(13).numFmt = money;
    stylePayrollReportTable(sheet, 1);
  }
  const structureVersions = run.results.flatMap((result) =>
    (result.structureVersions ?? []).map((version) => ({
      ...version,
      employee: employeeIdentity(result, details),
    })),
  );
  if (structureVersions.length) {
    const sheet = workbook.addWorksheet('Salary Structures', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    sheet.columns = [
      'Employee Number',
      'Employee Name',
      'Structure',
      'Version',
      'From',
      'Through',
    ].map((header, index) => ({ header, width: index === 1 ? 30 : 18 }));
    for (const item of structureVersions) {
      sheet.addRow([
        item.employee.number,
        item.employee.name,
        item.code,
        item.versionNumber,
        item.from,
        item.to,
      ]);
    }
    stylePayrollReportTable(sheet, 1);
  }
  const grades = run.results.flatMap((result) =>
    (result.gradeVersions ?? []).map((version) => ({
      ...version,
      employee: employeeIdentity(result, details),
    })),
  );
  if (grades.length) {
    const sheet = workbook.addWorksheet('Salary Grades', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    sheet.columns = [
      'Employee Number',
      'Employee Name',
      'Grade',
      'Version',
      'Step',
      'Step Basic',
      'Currency',
      'From',
      'Through',
    ].map((header, index) => ({ header, width: index === 1 ? 30 : 18 }));
    for (const item of grades) {
      sheet.addRow([
        item.employee.number,
        item.employee.name,
        item.code,
        item.versionNumber,
        item.step,
        item.stepRate === null ? null : Number(item.stepRate),
        item.currency,
        item.from,
        item.to,
      ]);
    }
    sheet.getColumn(6).numFmt = money;
    stylePayrollReportTable(sheet, 1);
  }
  if (details.adjustments)
    addPayrollAdjustmentReport(
      workbook,
      period.name,
      details,
      details.adjustments,
    );
  const allocated = run.results.filter(
    (row) => row.organizationalAllocations?.length,
  );
  if (allocated.length) {
    const sheet = workbook.addWorksheet('Organization allocations', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    sheet.columns = [
      'Employee',
      'Name',
      'From',
      'Through',
      'Branch',
      'Department',
      'Cost centre',
      'Currency',
      'Gross',
      'Employer contributions',
    ].map((header, index) => ({
      header,
      width: [16, 24, 14, 14, 21, 21, 16, 10, 18, 22][index],
    }));
    for (const result of allocated) {
      const identity = employeeIdentity(result, details);
      for (const item of result.organizationalAllocations ?? []) {
        sheet.addRow([
          identity.number,
          identity.name,
          item.from,
          item.to,
          item.branch,
          item.department,
          item.costCentre,
          result.currency,
          Number(item.gross),
          Number(item.employerContributions),
        ]);
      }
    }
    sheet.getColumn(9).numFmt = money;
    sheet.getColumn(10).numFmt = money;
    stylePayrollReportTable(sheet, 1);
  }
  const rewards = run.results.flatMap((result) =>
    (result.rewardAllocations ?? []).map((allocation) => ({
      ...allocation,
      employee: employeeIdentity(result, details),
      status: run.status === 'LOCKED' ? 'Processed' : 'Provisional',
    })),
  );
  if (rewards.length) {
    const sheet = workbook.addWorksheet('Employee Rewards', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    sheet.columns = [
      'Employee No',
      'Employee',
      'Reward case',
      'Allocation',
      'Payroll input',
      'Component',
      'Currency',
      'Amount',
      'Payroll status',
    ].map((header) => ({ header, width: 19 }));
    for (const item of rewards)
      sheet.addRow([
        item.employee.number,
        item.employee.name,
        item.caseId,
        item.recipientId,
        item.inputId,
        item.componentCode,
        item.currency,
        Number(item.amount),
        item.status,
      ]);
    sheet.getColumn(8).numFmt = money;
    stylePayrollReportTable(sheet, 1);
  }
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
