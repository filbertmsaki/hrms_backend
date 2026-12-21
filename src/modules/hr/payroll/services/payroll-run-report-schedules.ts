import type ExcelJS from 'exceljs';
import { ConflictException } from '@nestjs/common';
import type {
  PayrollReportContext,
  PayrollRun,
  PayrollRunResult,
} from '../entities/payroll-run.entity';
import type {
  FinanceSalaryLine,
  PublishedPayslip,
} from '../entities/published-payslip.entity';
import { StatutorySchemeTypeEnum } from '../payroll.enums';
import { PayrollMoney } from './payroll-money.util';
import {
  createPayrollReportSheet,
  payrollReportFont as font,
  payrollReportMoneyFormat as MONEY,
  payrollReportMoneyWidth,
  stylePayrollReportGrandTotal,
  stylePayrollReportTable,
  stylePayrollReportTitles,
} from './payroll-run-report-layout';
import type { PayrollSettlementService } from './payroll-settlement.service';
import { wagesPayable } from './payroll-wage-adjustments.service';
import type { PayrollAdjustmentReport } from './payroll-adjustment-report';

export type PayrollWorkbookDetails = {
  adjustments?: PayrollAdjustmentReport;
  reference?: string;
  context: PayrollReportContext | null;
  previous: PayrollRun | null;
  balances: Awaited<ReturnType<PayrollSettlementService['balances']>>;
  payslips: Pick<
    PublishedPayslip,
    'employeeId' | 'paymentStatus' | 'paymentReference' | 'paymentDate'
  >[];
};

export type RenderDetails = PayrollWorkbookDetails & {
  runStatus: string;
  printedAt: Date;
  printedBy: string;
};

export type RegisterTotals = Map<
  string,
  { row: number; columnFor: (label: string) => string }
>;

export function reportLineGroup(
  result: PayrollRunResult,
  line: FinanceSalaryLine,
) {
  const group = result.report?.components[line.code]?.group;
  const statutory = result.report?.statutory.find(
    (item) => (item.employee_component_code ?? item.scheme_code) === line.code,
  );
  switch (line.category) {
    case 'BASIC':
      return undefined;
    case 'EMPLOYER_CONTRIBUTION':
      return 'employer';
    case 'NON_CASH_BENEFIT':
      return 'nonCash';
    case 'PAYE':
    case 'PENSION':
    case 'HEALTH_INSURANCE':
    case 'OTHER_STATUTORY':
    case 'OTHER_DEDUCTION':
    case 'LOAN':
    case 'SALARY_ADVANCE':
      if (statutory?.scheme_type === StatutorySchemeTypeEnum.STUDENT_LOAN)
        return 'repayments';
      if (
        statutory ||
        ['PAYE', 'PENSION', 'HEALTH_INSURANCE', 'OTHER_STATUTORY'].includes(
          line.category,
        )
      )
        return 'statutory';
      if (
        group === 'LOAN' ||
        group === 'ADVANCE' ||
        ['LOAN', 'SALARY_ADVANCE'].includes(line.category)
      )
        return 'repayments';
      return 'deductions';
    default:
      return 'earnings';
  }
}

const cents = (value?: string) => PayrollMoney.toCents(value);
export function excelPayrollAmount(value: bigint) {
  if (value > 999_999_999_999_999n || value < -999_999_999_999_999n)
    throw new ConflictException(
      'A payroll amount exceeds Excel’s precision for two decimal places.',
    );
  return Number(PayrollMoney.fromCents(value));
}
const amount = excelPayrollAmount;
const add = (
  records: PayrollRunResult[],
  read: (record: PayrollRunResult) => string | undefined,
) => records.reduce((total, record) => total + cents(read(record)), 0n);
const bold = (row: ExcelJS.Row) => {
  row.font = { ...font, bold: true };
  return row;
};

function reportSheet(
  workbook: ExcelJS.Workbook,
  name: string,
  infoRows: readonly string[],
  headers: [label: string, width: number, format?: string][],
) {
  const sheet = createPayrollReportSheet(workbook, name);
  headers.forEach(([, width, format], index) => {
    const column = sheet.getColumn(index + 1);
    column.width =
      format === MONEY ? Math.max(width, payrollReportMoneyWidth) : width;
    column.font = font;
    if (format) column.numFmt = format;
  });
  stylePayrollReportTitles(sheet, 1, headers.length, infoRows);
  sheet.getRow(infoRows.length + 1).values = headers.map(([label]) => label);
  return sheet;
}

function identity(
  result: PayrollRunResult | undefined,
  context: PayrollReportContext | null | undefined,
  employeeId: number,
) {
  const snap =
    result?.report?.identity ??
    context?.legacyIdentities?.[employeeId] ??
    context?.excluded.find((entry) => entry.employeeId === employeeId)
      ?.identity;
  return [
    snap?.number ?? `#${employeeId}`,
    snap?.name ?? `Employee #${employeeId}`,
  ];
}

function summaryLines(sheet: ExcelJS.Worksheet, rows: PayrollRunResult[]) {
  const groups = new Map<
    string,
    Map<string, { label: string; amounts: Map<number, bigint> }>
  >();
  for (const row of rows) {
    for (const line of row.lines) {
      const group = reportLineGroup(row, line) ?? 'earnings';
      if (group === 'nonCash') continue;
      if (!groups.has(group)) groups.set(group, new Map());
      const codes = groups.get(group)!;
      if (!codes.has(line.code))
        codes.set(line.code, { label: line.label, amounts: new Map() });
      const employee = codes.get(line.code)!.amounts;
      employee.set(
        row.employeeId,
        (employee.get(row.employeeId) ?? 0n) + cents(line.amount),
      );
    }
  }
  const section = (group: string, label: string) => {
    bold(sheet.addRow([label]));
    for (const [code, item] of [...(groups.get(group) ?? [])].sort(
      ([left], [right]) => left.localeCompare(right, 'en', { numeric: true }),
    )) {
      const values = [...item.amounts.values()].filter((value) => value !== 0n);
      sheet.addRow([
        code,
        item.label,
        values.length,
        amount(values.reduce((total, value) => total + value, 0n)),
      ]);
    }
  };
  section('earnings', 'Earnings');
  const gross = add(rows, (row) => row.grossSalary);
  bold(sheet.addRow([null, 'Gross Pay', rows.length, amount(gross)]));
  section('statutory', 'Statutory deductions');
  section('deductions', 'Other deductions');
  section('repayments', 'Loans and advances');
  const deducted = add(rows, (row) => row.totalDeductions);
  bold(sheet.addRow([null, 'Total Deduction', rows.length, amount(deducted)]));
  const net = add(rows, (row) => row.netSalary);
  const netRow = bold(
    sheet.addRow([null, 'Net Pay', rows.length, amount(net)]),
  ).number;
  const totalNetPay = bold(
    sheet.addRow([
      null,
      'Total Net Pay',
      rows.length,
      { formula: `D${netRow}`, result: amount(net) },
    ]),
  );
  stylePayrollReportGrandTotal(totalNetPay, sheet.columnCount);
  section('employer', 'Employer contributions');
  const contributed = add(rows, (row) => row.employerContributions);
  bold(
    sheet.addRow([
      null,
      'Employer Contributions',
      rows.length,
      amount(contributed),
    ]),
  );
}

export function addPayrollReportSchedules(
  workbook: ExcelJS.Workbook,
  period: { startDate: string; endDate: string },
  results: PayrollRunResult[],
  details: RenderDetails,
  register: RegisterTotals,
) {
  const currencies = [
    ...new Set(
      [...results, ...(details.previous?.results ?? [])].map(
        (row) => row.currency,
      ),
    ),
  ].sort();
  const infoRows = [
    details.context?.company ?? 'Company name unavailable',
    `Printed by ${details.printedBy} • ${details.printedAt.toLocaleString('en-GB', { timeZone: 'Africa/Dar_es_Salaam' })} EAT`,
  ];
  const headerRow = infoRows.length + 1;
  const summary = reportSheet(workbook, 'Payroll Summary', infoRows, [
    ['Head Code', 21, '@'],
    ['Description', 58],
    ['Emp. Count', 16],
    ['Amount', 18, MONEY],
  ]);
  const bridge = reportSheet(workbook, 'Headcount & Salary Bridge', infoRows, [
    ['Details', 64],
    ['Head Count', 16],
    ['Amounts', 18, MONEY],
  ]);
  const movements = reportSheet(workbook, 'Movement Detail', infoRows, [
    ['Movement Type', 26],
    ['Employee Number', 20, '@'],
    ['Employee Full Name', 34],
    ['Currency', 12],
    ['Effective Date', 16],
    ['Previous Basic Salary', 20, MONEY],
    ['Current Basic Salary', 20, MONEY],
    ['Difference', 18, MONEY],
    ['Component Code', 20, '@'],
    ['Component Amount', 19, MONEY],
    ['Reason / Reference', 54],
    ['Previous Gross Pay', 21, MONEY],
    ['Current Gross Pay', 21, MONEY],
    ['Acting Position Salary', 22, MONEY],
    ['Previous Component Amount', 24, MONEY],
    ['Component Difference', 21, MONEY],
  ]);
  const payment = reportSheet(workbook, 'Payment Reconciliation', infoRows, [
    ['Employee Number', 20, '@'],
    ['Employee Full Name', 34],
    ['Currency', 12],
    ['Net Pay Due', 20, MONEY],
    ['Payment Status', 22],
    ['Payment Date', 16],
    ['Payment Reference', 24],
    ['Confirmed Amount', 20, MONEY],
    ['Outstanding Amount', 20, MONEY],
    ['Reconciliation Status', 31],
  ]);
  const remittances = reportSheet(workbook, 'Statutory Remittances', infoRows, [
    ['Scheme Code', 25, '@'],
    ['Authority / Scheme', 36],
    ['Currency', 13],
    ['Due', 19, MONEY],
    ['Confirmed', 19, MONEY],
    ['Outstanding', 19, MONEY],
    ['Due Date', 18],
    ['Status', 20],
    ['Latest Reference', 25],
    ['Legal Reference', 35],
  ]);
  const settlementEntries = details.balances.some((item) => item.history.length)
    ? reportSheet(workbook, 'Settlement Evidence', infoRows, [
        ['Obligation', 38],
        ['Currency', 13],
        ['Entry', 16],
        ['Transaction Date', 18],
        ['Reference', 29],
        ['Amount', 21, MONEY],
        ['Evidence Reference', 50],
        ['Reverses Entry ID', 18],
      ])
    : null;
  const paymentMonthReviews = details.balances.some(
    (item) => item.paymentMonthReview,
  )
    ? reportSheet(workbook, 'Withholding Month Reviews', infoRows, [
        ['Employee', 32],
        ['Currency', 13],
        ['Scheduled Month', 18],
        ['Actual Payment Months', 25],
        ['Review Status', 22],
        ['Statutory Scheme', 24],
        ['Withholding Month', 19],
        ['Eligible Base', 20, MONEY],
        ['Employee Amount', 20, MONEY],
        ['Employer Amount', 20, MONEY],
        ['Evidence Reference', 44],
      ])
    : null;
  const wageAdjustments = results.some((row) => row.wageAdjustment)
    ? reportSheet(workbook, 'Wage Adjustments', infoRows, [
        ['Payroll Number', 20, '@'],
        ['Employee', 38],
        ['Currency', 12],
        ['Period', 24],
        ['Earned Net Pay', 21, MONEY],
        ['Held', 21, MONEY],
        ['Released', 21, MONEY],
        ['Payable', 21, MONEY],
        ['Confirmed Paid', 21, MONEY],
        ['References', 44],
      ])
    : null;
  const deferredDeductions = results.some(
    (row) => row.deferredDeductions?.length,
  )
    ? reportSheet(workbook, 'Deferred Deductions', infoRows, [
        ['Payroll Number', 20, '@'],
        ['Employee', 35],
        ['Source', 24],
        ['Recovery ID', 14],
        ['Component', 22],
        ['Deduction', 32],
        ['Currency', 12],
        ['Requested', 18, MONEY],
        ['In This Run', 18, MONEY],
        ['Deferred', 18, MONEY],
      ])
    : null;
  const currentById = new Map(results.map((row) => [row.employeeId, row]));
  const priorById = new Map(
    details.previous?.results.map((row) => [row.employeeId, row]),
  );
  const paymentById = new Map(
    details.payslips.map((row) => [row.employeeId, row]),
  );
  const balances = new Map(
    details.balances
      .filter((row) => row.employeeId)
      .map((row) => [row.employeeId, row]),
  );
  for (const currency of currencies) {
    const rows = results.filter((row) => row.currency === currency);
    const prior = (details.previous?.results ?? []).filter(
      (row) => row.currency === currency,
    );
    bold(summary.addRow([`Currency: ${currency}`]));
    summaryLines(summary, rows);
    const ref = register.get(currency);
    const registerRef = (column: string) =>
      ref ? `'Payroll Report'!${ref.columnFor(column)}${ref.row}` : '0';

    bold(bridge.addRow([`Currency: ${currency}`]));
    const priorName = details.previous?.reportContext?.period.name;
    const before = new Map(prior.map((row) => [row.employeeId, row]));
    const after = new Map(rows.map((row) => [row.employeeId, row]));
    const joined = rows.filter((row) => !before.has(row.employeeId));
    const removed = prior.filter((row) => !after.has(row.employeeId));
    const retained = rows.filter((row) => before.has(row.employeeId));
    const basic = (row: PayrollRunResult) => row.basicSalary;
    const currentBasic = add(rows, basic);
    if (details.previous) {
      bridge.addRow([
        `Prior gross salary${priorName ? ` • ${priorName}` : ''}`,
        prior.length,
        amount(add(prior, (row) => row.grossSalary)),
      ]);
      const starting = bridge.addRow([
        `Prior basic salary${priorName ? ` • ${priorName}` : ''}`,
        prior.length,
        amount(add(prior, basic)),
      ]).number;
      const change = retained.reduce(
        (total, row) =>
          total +
          cents(row.basicSalary) -
          cents(before.get(row.employeeId)!.basicSalary),
        0n,
      );
      bridge.addRow([
        'Basic salary changes for continuing employees',
        null,
        amount(change),
      ]);
      bridge.addRow([
        'Entered payroll',
        joined.length,
        amount(add(joined, basic)),
      ]);
      bridge.addRow([
        'Left payroll',
        -removed.length,
        amount(-add(removed, basic)),
      ]);
      const ending = bridge.rowCount;
      bold(
        bridge.addRow([
          'Current basic salary from bridge',
          { formula: `SUM(B${starting}:B${ending})`, result: rows.length },
          {
            formula: `SUM(C${starting}:C${ending})`,
            result: amount(currentBasic),
          },
        ]),
      );
      bridge.addRow([
        'Basic salary difference vs register',
        null,
        {
          formula: `ROUND(C${ending + 1}-${registerRef('Basic Salary')},2)`,
          result: 0,
        },
      ]);
    } else {
      bridge.addRow(['No previous comparable locked run']);
      bold(
        bridge.addRow([
          'Current basic salary',
          rows.length,
          amount(currentBasic),
        ]),
      );
    }
    const currentGross = add(rows, (row) => row.grossSalary);
    const earningGroup = (group: string) =>
      rows.reduce(
        (total, row) =>
          total +
          row.lines.reduce(
            (subtotal, line) =>
              subtotal +
              (reportLineGroup(row, line) === 'earnings' &&
              (row.report?.components[line.code]?.group ?? line.code) === group
                ? cents(line.amount)
                : 0n),
            0n,
          ),
        0n,
      );
    const arrears = earningGroup('ARREARS');
    const acting = earningGroup('ACTING');
    bridge.addRow(['Salary arrears', null, amount(arrears)]);
    bridge.addRow(['Acting allowance', null, amount(acting)]);
    bridge.addRow([
      'Other cash earnings',
      null,
      amount(currentGross - currentBasic - arrears - acting),
    ]);
    for (const [label, read] of [
      ['Gross Pay', (row: PayrollRunResult) => row.grossSalary],
      ['Total Deduction', (row: PayrollRunResult) => row.totalDeductions],
      ['Net Pay', (row: PayrollRunResult) => row.netSalary],
    ] as const) {
      const row = bold(
        bridge.addRow([label, rows.length, amount(add(rows, read))]),
      ).number;
      bridge.addRow([
        `${label} vs register`,
        null,
        { formula: `ROUND(C${row}-${registerRef(label)},2)`, result: 0 },
      ]);
    }
    if (details.previous || joined.length) {
      for (const row of [
        ...joined.filter(
          (item) =>
            details.previous ||
            (item.report?.identity.hireDate &&
              item.report.identity.hireDate >= period.startDate &&
              item.report.identity.hireDate <= period.endDate),
        ),
        ...removed,
        ...retained.filter(
          (item) =>
            cents(basic(item)) !== cents(basic(before.get(item.employeeId)!)),
        ),
      ]) {
        const old = before.get(row.employeeId);
        const current = after.get(row.employeeId);
        const snap = current?.report?.identity ?? old?.report?.identity;
        const excluded = details.context?.excluded.find(
          (item) => item.employeeId === row.employeeId,
        );
        const eligibleDate = (date: string | null | undefined) =>
          date && date >= period.startDate && date <= period.endDate
            ? date
            : null;
        const type = !old
          ? eligibleDate(snap?.hireDate)
            ? 'New joiner'
            : 'Entered payroll'
          : !current
            ? eligibleDate(snap?.exitDate)
              ? 'Terminated'
              : excluded?.reason
                ? 'Excluded from payroll'
                : 'Left payroll'
            : current.report &&
                old.report &&
                current.report.identity.monthlyBasic ===
                  old.report.identity.monthlyBasic
              ? 'Proration / payable days'
              : 'Basic pay change';
        movements.addRow([
          type,
          ...identity(
            current ?? old,
            current ? details.context : details.previous?.reportContext,
            row.employeeId,
          ),
          currency,
          !old
            ? eligibleDate(snap?.hireDate)
            : !current
              ? eligibleDate(snap?.exitDate)
              : null,
          old ? Number(old.basicSalary) : null,
          current ? Number(current.basicSalary) : null,
          amount(cents(current?.basicSalary) - cents(old?.basicSalary)),
          null,
          null,
          excluded?.reason ?? (type === 'Terminated' ? snap?.exitReason : null),
          old ? Number(old.grossSalary) : null,
          current ? Number(current.grossSalary) : null,
        ]);
      }
    }
    let due = 0n;
    let confirmed = 0n;
    const first = payment.rowCount + 1;
    for (const row of rows) {
      const legacy = paymentById.get(row.employeeId);
      const balance = balances.get(row.employeeId);
      const last = balance?.history.at(-1);
      const status = balance?.status ?? 'PROVISIONAL';
      const reportedOnly = legacy?.paymentStatus === 'PAID' && !last;
      const payRow = payment.rowCount + 1;
      const payable = wagesPayable(row);
      due += cents(payable);
      confirmed += cents(balance?.settled);
      payment.addRow([
        ...identity(row, details.context, row.employeeId),
        currency,
        Number(payable),
        reportedOnly ? 'Paid (reported)' : status,
        legacy?.paymentDate ?? last?.date,
        legacy?.paymentReference ?? last?.reference,
        last ? Number(balance?.settled) : null,
        {
          formula: `ROUND(D${payRow}-H${payRow},2)`,
          result: Number(balance?.outstanding ?? payable),
        },
        reportedOnly
          ? 'Evidence not captured'
          : status === 'PROVISIONAL'
            ? 'Run not locked'
            : status === 'PAID' || status === 'NOT_DUE'
              ? 'Reconciled'
              : 'Outstanding',
      ]);
      const adjustment = row.wageAdjustment;
      if (adjustment && wageAdjustments) {
        wageAdjustments.addRow([
          ...identity(row, details.context, row.employeeId),
          currency,
          details.context?.period.name,
          amount(cents(row.netSalary)),
          amount(cents(adjustment.hold?.amount)),
          amount(
            adjustment.releases.reduce(
              (total, release) => total + cents(release.amount),
              0n,
            ),
          ),
          amount(cents(payable)),
          balance ? amount(cents(balance.settled)) : null,
          [
            adjustment.hold?.reference,
            ...adjustment.releases.map(
              (release) => `${release.reference} (hold #${release.holdId})`,
            ),
          ]
            .filter(Boolean)
            .join(', '),
        ]);
      }
    }
    const last = payment.rowCount;
    const range = (column: string) =>
      first <= last ? `SUM(${column}${first}:${column}${last})` : '0';
    const totalRow = bold(
      payment.addRow([
        `Total ${currency}`,
        null,
        currency,
        { formula: range('D'), result: amount(due) },
        null,
        null,
        null,
        { formula: range('H'), result: amount(confirmed) },
        { formula: range('I'), result: amount(due - confirmed) },
      ]),
    );
    stylePayrollReportGrandTotal(totalRow, payment.columnCount);
    const check = totalRow.number;
    const netAdjustment = amount(due - add(rows, (row) => row.netSalary));
    const adjustmentFormula = netAdjustment ? `-(${netAdjustment})` : '';
    payment.addRow([
      'Net due vs register',
      null,
      currency,
      {
        formula: `ROUND(D${check}-${registerRef('Net Pay')}${adjustmentFormula},2)`,
        result: 0,
      },
    ]);
    summary.addRow([
      null,
      'Payroll payments outstanding',
      null,
      {
        formula: `'Payment Reconciliation'!I${check}`,
        result: amount(due - confirmed),
      },
    ]);
  }
  for (const row of results) {
    for (const correction of row.report?.corrections ?? []) {
      movements.addRow([
        'Approved period input',
        ...identity(row, details.context, row.employeeId),
        row.currency,
        null,
        null,
        null,
        null,
        correction.code,
        Number(correction.amount),
        [
          correction.reason,
          correction.reference,
          correction.sourcePeriodId &&
            `Source period #${correction.sourcePeriodId}`,
        ]
          .filter(Boolean)
          .join(' • '),
      ]);
    }
    for (const line of row.lines) {
      const group = row.report?.components[line.code]?.group ?? line.code;
      if (group !== 'ARREARS' && group !== 'ACTING') continue;
      movements.addRow([
        group === 'ACTING' ? 'Acting allowance' : 'Arrears',
        ...identity(row, details.context, row.employeeId),
        row.currency,
        null,
        null,
        null,
        null,
        line.code,
        Number(line.amount),
      ]);
    }
  }
  for (const event of details.context?.movements ?? []) {
    const current = currentById.get(event.employeeId);
    const prior = priorById.get(event.employeeId);
    const record = current ?? prior;
    const matchingPrior =
      prior && (!current || current.currency === prior.currency)
        ? prior
        : undefined;
    const group =
      event.type === 'Acting allowance'
        ? 'ACTING'
        : event.type === 'Arrears'
          ? 'ARREARS'
          : undefined;
    const componentAmount = (row?: PayrollRunResult) =>
      !event.componentCode && !group
        ? undefined
        : row?.lines
            .filter((line) =>
              event.componentCode
                ? line.code === event.componentCode
                : (row.report?.components[line.code]?.group ?? line.code) ===
                  group,
            )
            .reduce((total, line) => total + cents(line.amount), 0n);
    const currentComponent = componentAmount(current);
    const previousComponent = componentAmount(matchingPrior);
    movements.addRow([
      event.type,
      ...(event.identity
        ? [event.identity.number, event.identity.name]
        : identity(record, details.context, event.employeeId)),
      record?.currency,
      event.date,
      matchingPrior ? Number(matchingPrior.basicSalary) : null,
      current ? Number(current.basicSalary) : null,
      matchingPrior && current
        ? amount(cents(current.basicSalary) - cents(matchingPrior.basicSalary))
        : null,
      event.componentCode,
      currentComponent === undefined ? null : amount(currentComponent),
      `${event.reason} • ${event.reference}`,
      matchingPrior ? Number(matchingPrior.grossSalary) : null,
      current ? Number(current.grossSalary) : null,
      event.actingPositionSalary
        ? amount(cents(event.actingPositionSalary))
        : null,
      previousComponent === undefined ? null : amount(previousComponent),
      previousComponent !== undefined && currentComponent !== undefined
        ? amount(currentComponent - previousComponent)
        : null,
    ]);
  }
  for (const item of details.context?.excluded ?? []) {
    if (priorById.has(item.employeeId)) continue;
    movements.addRow([
      'Excluded from payroll',
      item.identity.number,
      item.identity.name,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      item.reason,
    ]);
  }
  for (const balance of details.balances.filter((item) => !item.employeeId)) {
    remittances.addRow([
      balance.target.split(':')[1],
      balance.label,
      balance.currency,
      Number(balance.due),
      Number(balance.settled),
      Number(balance.outstanding),
      balance.dueDate ?? 'Not configured',
      balance.overdue ? 'OVERDUE' : balance.status,
      balance.history.at(-1)?.reference,
      balance.legalReference,
    ]);
  }
  if (remittances.rowCount === headerRow)
    remittances.addRow([
      details.runStatus !== 'Locked'
        ? 'Run not locked'
        : results.some((row) => row.report)
          ? 'No statutory liabilities in this run'
          : 'Historical liability details were not captured',
    ]);
  if (settlementEntries) {
    for (const balance of details.balances) {
      for (const entry of balance.history)
        settlementEntries.addRow([
          balance.label,
          balance.currency,
          `${entry.id} • ${entry.kind}`,
          entry.date,
          entry.reference,
          amount(cents(entry.amount)),
          entry.evidence,
          entry.reversesId,
        ]);
    }
  }
  if (paymentMonthReviews) {
    for (const balance of details.balances) {
      const detail = balance.paymentMonthReview;
      if (!detail) continue;
      const values = [
        balance.label,
        balance.currency,
        detail.scheduledMonth,
        detail.actualMonths.join(', '),
      ];
      if (!detail.review) {
        paymentMonthReviews.addRow([...values, 'Pending']);
        continue;
      }
      for (const { line } of detail.review.allocations)
        paymentMonthReviews.addRow([
          ...values,
          'Reviewed',
          line.scheme_code,
          line.pay_cycle?.contribution_month,
          amount(cents(line.pay_cycle?.eligible_base)),
          amount(cents(line.employee_amount)),
          amount(cents(line.employer_amount)),
          detail.review.evidence_reference,
        ]);
    }
  }
  if (deferredDeductions) {
    for (const result of results) {
      for (const item of result.deferredDeductions ?? [])
        deferredDeductions.addRow([
          ...identity(result, details.context, result.employeeId),
          item.source === 'STAFF_FINANCE'
            ? 'Staff Finance'
            : 'Approved recovery',
          item.sourceId,
          item.code,
          item.label,
          result.currency,
          amount(cents(item.requested)),
          amount(cents(item.collected)),
          amount(cents(item.deferred)),
        ]);
    }
  }
  const deductions = new Map<
    string,
    Array<{
      result: PayrollRunResult;
      label: string;
      amount: bigint;
      outstanding: bigint | null;
    }>
  >();
  for (const result of results) {
    const components = new Map<string, { label: string; amount: bigint }>();
    for (const line of result.lines) {
      const group = reportLineGroup(result, line);
      if (
        group !== 'statutory' &&
        group !== 'deductions' &&
        group !== 'repayments'
      )
        continue;
      const component = components.get(line.code);
      components.set(line.code, {
        label: component?.label ?? line.label,
        amount: (component?.amount ?? 0n) + cents(line.amount),
      });
    }
    for (const [code, component] of components) {
      if (component.amount === 0n) continue;
      const allocations =
        result.employeeDeductions?.filter(
          (item) => item.componentCode === code,
        ) ?? [];
      const outstanding =
        allocations.length &&
        allocations.every((item) => item.outstandingAfter !== undefined)
          ? allocations.reduce(
              (total, item) => total + cents(item.outstandingAfter),
              0n,
            )
          : null;
      const rows = deductions.get(code) ?? [];
      rows.push({ result, ...component, outstanding });
      deductions.set(code, rows);
    }
  }
  const deductionSheets = [...deductions.keys()].sort().map((code) => {
    const used = new Set(
      workbook.worksheets.map((sheet) => sheet.name.toLowerCase()),
    );
    const base = `Deduction ${code.replace(/[\\/[\]*?:]/g, '_')}`;
    let name = base.slice(0, 31).replace(/'+$/, '');
    for (let i = 2; used.has(name.toLowerCase()); i++) {
      const suffix = ` ${i}`;
      name = base.slice(0, 31 - suffix.length) + suffix;
    }
    const sheet = reportSheet(workbook, name, infoRows, [
      ['Payroll Number', 20, '@'],
      ['Employee', 42],
      ['Component Code', 24],
      ['Deduction', 35],
      ['Currency', 12],
      ['Amount', 18, MONEY],
      ['Outstanding After Allocation', 33, MONEY],
      ['Department', 30],
      ['Payroll Period', 25],
    ]);
    const totals = new Map<string, bigint>();
    for (const row of deductions.get(code)!) {
      const { currency, employeeId } = row.result;
      const departments = new Set(
        row.result.organizationalAllocations?.flatMap((allocation) =>
          allocation.department ? [allocation.department] : [],
        ),
      );
      sheet.addRow([
        ...identity(row.result, details.context, employeeId),
        code,
        row.label,
        currency,
        amount(row.amount),
        row.outstanding === null ? null : amount(row.outstanding),
        [...departments].join(', ') || null,
        details.context?.period.name ??
          `${period.startDate} to ${period.endDate}`,
      ]);
      totals.set(currency, (totals.get(currency) ?? 0n) + row.amount);
    }
    for (const [currency, total] of totals) {
      stylePayrollReportGrandTotal(
        sheet.addRow([null, 'Total', code, null, currency, amount(total)]),
        9,
        true,
      );
    }
    return sheet;
  });
  for (const sheet of [
    summary,
    bridge,
    movements,
    payment,
    remittances,
    ...(settlementEntries ? [settlementEntries] : []),
    ...(paymentMonthReviews ? [paymentMonthReviews] : []),
    ...(wageAdjustments ? [wageAdjustments] : []),
    ...(deferredDeductions ? [deferredDeductions] : []),
    ...deductionSheets,
  ]) {
    stylePayrollReportTable(sheet, headerRow);
    sheet.pageSetup.printArea = `A1:${sheet.getColumn(sheet.columnCount).letter}${sheet.rowCount}`;
  }
}
