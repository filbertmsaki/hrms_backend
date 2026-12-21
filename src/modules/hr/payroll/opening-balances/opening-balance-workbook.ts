import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import {
  moneyFields,
  validationIssue,
  type Employee,
  type EmployeeInput,
  type Input,
  type Issue,
} from './opening-balance-validation';

const version = 'HRMS-OB-1';
const sampleFreeMarker = 'NO_EXAMPLE_ROW';
const filename = 'Payroll_Opening_Balance_Template.xlsx';
const tabs = [
  'Instructions',
  'Opening_Balances',
  'Loans',
  'Leave',
  'Reconciliation',
  'Settings',
  'Lookups',
] as const;
type InputSheet = 'Opening_Balances' | 'Loans' | 'Leave';
type Column = readonly [field: string, label: string];
const headerMap: Record<InputSheet, readonly Column[]> = {
  Opening_Balances: [
    ['employee_no', 'Employee No *'],
    ['employee_name', 'Employee Name'],
    ['tin', 'TIN'],
    ['pension_fund', 'Pension Fund *'],
    ['pension_member_no', 'Pension Member No'],
    ['months_covered', 'Months Covered *'],
    ['basic', 'Basic Salary YTD *'],
    ['housing_allowance', 'Housing Allowance YTD'],
    ['transport_allowance', 'Transport Allowance YTD'],
    ['other_taxable_allowances', 'Other Taxable Allowances YTD'],
    ['overtime', 'Overtime YTD'],
    ['bonus', 'Bonus / Incentive YTD'],
    ['non_taxable_benefits', 'Non-Taxable Benefits YTD'],
    ['gross', 'Gross Pay YTD'],
    ['pension_employee', 'Pension Employee YTD *'],
    ['taxable_income', 'Taxable Income YTD'],
    ['paye', 'PAYE YTD *'],
    ['heslb_deducted', 'HESLB Deducted YTD'],
    ['loan_deductions', 'Loan Deductions YTD'],
    ['union_dues', 'Union Dues YTD'],
    ['other_deductions', 'Other Deductions YTD'],
    ['net_pay', 'Net Pay YTD'],
    ['pension_employer', 'Pension Employer YTD'],
    ['sdl', 'SDL YTD'],
    ['wcf', 'WCF YTD'],
    ['health_insurance_employer', 'Health Insurance Employer YTD'],
    ['status', 'Status'],
  ],
  Loans: [
    ['employee_no', 'Employee No *'],
    ['employee_name', 'Employee Name (auto)'],
    ['loan_type', 'Loan Type *'],
    ['reference_no', 'Loan Reference No *'],
    ['lender', 'Lender / Institution'],
    ['original_principal', 'Original Principal'],
    ['start_date', 'Start Date'],
    ['repaid_ytd', 'Repaid YTD (to cut-off)'],
    ['outstanding_balance', 'Outstanding Balance at Cut-off *'],
    ['monthly_installment', 'Monthly Installment *'],
    ['months_remaining', 'Months Remaining'],
    ['continue_deducting', 'Continue Deducting? *'],
    ['status', 'Status'],
  ],
  Leave: [
    ['employee_no', 'Employee No *'],
    ['employee_name', 'Employee Name (auto)'],
    ['leave_type', 'Leave Type *'],
    ['annual_entitlement', 'Annual Entitlement (days)'],
    ['carried_forward', 'Carried Forward from Prior Year'],
    ['earned_ytd', 'Earned YTD (days)'],
    ['taken_ytd', 'Taken YTD (days)'],
    ['balance', 'Balance at Cut-off (days)'],
    ['status', 'Status'],
  ],
};
const derived = new Set([
  'employee_name',
  'status',
  'gross',
  'net_pay',
  'taxable_income',
  'months_remaining',
  'balance',
  'tin',
]);
const entrySheets = Object.keys(headerMap) as InputSheet[];
const entryTitles: Record<InputSheet, string> = {
  Opening_Balances: 'Payroll opening balances',
  Loans: 'Loan balances',
  Leave: 'Leave balances',
};
const entryNotes: Record<InputSheet, string> = {
  Opening_Balances:
    'Enter one row per employee. Amounts are in TZS. Fields marked * are required.',
  Loans: 'Enter one row per employee and loan. Amounts are in TZS.',
  Leave: 'Enter one row per employee and leave type. Balances are in days.',
};
const numberFields = new Set([
  ...moneyFields,
  'months_covered',
  'original_principal',
  'repaid_ytd',
  'outstanding_balance',
  'monthly_installment',
  'annual_entitlement',
  'carried_forward',
  'earned_ytd',
  'taken_ytd',
]);

export type ParsedWorkbook = {
  rows: EmployeeInput[];
  sheets: { sheet: InputSheet; rows: number }[];
  templateVersion: string;
  settings?: { year: number; cutoff: string };
  issues: Issue[];
};

function plain(
  value: ExcelJS.CellValue,
): string | number | boolean | null | undefined {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (value && typeof value === 'object') {
    if ('richText' in value)
      return value.richText.map(({ text }) => text).join('');
    if ('result' in value) return plain(value.result);
    if ('text' in value) return value.text;
    return null;
  }
  return typeof value === 'string' ? value.trim() : value;
}

function columns(sheet: ExcelJS.Worksheet, name: InputSheet) {
  const expected = new Map(
    headerMap[name].map(([field, label]) => [label.toLowerCase(), field]),
  );
  const found = new Map<string, number>();
  const invalid: string[] = [];
  sheet.getRow(4).eachCell((cell, column) => {
    const label = String(plain(cell.value) ?? '')
      .trim()
      .replace(/\s+/g, ' ');
    if (!label) return;
    const field = expected.get(label.toLowerCase());
    if (!field || found.has(field)) invalid.push(label);
    else found.set(field, column);
  });
  for (const [field, label] of headerMap[name])
    if (!found.has(field)) invalid.push(label);
  return { found, invalid };
}

export async function readOpeningWorkbook(file: Buffer) {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(file as unknown as ArrayBuffer);
    return workbook;
  } catch (error) {
    if (
      !(error instanceof TypeError) ||
      !error.message.includes("reading 'comments'")
    )
      throw error;
  }
  // ExcelJS indexes sheet notes under relative targets. The supplied Excel
  // workbook uses valid package-absolute targets for its notes and drawings.
  const zip = await JSZip.loadAsync(file);
  for (const entry of zip.file(/^xl\/comments\/comment\d+\.xml$/)) {
    const name = entry.name.replace('/comments/comment', '/comments');
    zip.file(name, await entry.async('nodebuffer'));
  }
  for (const entry of zip.file(/^xl\/drawings\/commentsDrawing\d+\.vml$/)) {
    const name = entry.name.replace('commentsDrawing', 'vmlDrawing');
    zip.file(name, await entry.async('nodebuffer'));
  }
  for (const entry of zip.file(
    /^xl\/worksheets\/_rels\/sheet\d+\.xml\.rels$/,
  )) {
    const source = await entry.async('string');
    zip.file(
      entry.name,
      source
        .replace(
          /Target="(?:\/xl\/|\.\.\/)comments\/comment(\d+)\.xml"/g,
          'Target="../comments$1.xml"',
        )
        .replace(
          /Target="(?:\/xl\/|\.\.\/)drawings\/commentsDrawing(\d+)\.vml"/g,
          'Target="../drawings/vmlDrawing$1.vml"',
        ),
    );
  }
  const compatible = new ExcelJS.Workbook();
  await compatible.xlsx.load(await zip.generateAsync({ type: 'arraybuffer' }));
  return compatible;
}

function isExample(name: InputSheet, raw: Input, row: number) {
  if (row !== 5 || raw.employee_no !== 'EMP-0045') return false;
  if (name === 'Loans')
    return (
      raw.reference_no === 'HESLB-S1234/2015' &&
      Number(raw.outstanding_balance) === 4200000 &&
      Number(raw.monthly_installment) === 225000
    );
  if (name === 'Leave')
    return (
      raw.leave_type === 'Annual' &&
      Number(raw.earned_ytd) === 14 &&
      Number(raw.taken_ytd) === 5 &&
      Number(raw.annual_entitlement) === 28
    );
  return raw.employee_name === 'Juma A. Mushi';
}

export function parseOpeningWorkbook(
  workbook: ExcelJS.Workbook,
): ParsedWorkbook {
  const issues: Issue[] = [];
  const settings = workbook.getWorksheet('Settings');
  const marker = String(plain(settings?.getCell('E1').value) ?? '');
  const hasExampleRow =
    plain(settings?.getCell('F1').value) !== sampleFreeMarker;
  const missing = tabs.filter((sheet) => !workbook.getWorksheet(sheet));
  if (missing.length || (marker && marker !== version))
    issues.push(
      validationIssue(
        'ERROR',
        'Settings',
        'template',
        'TEMPLATE_VERSION',
        missing.length
          ? `Required sheets are missing: ${missing.join(', ')}.`
          : 'The template version is unsupported.',
        'Download the current payroll opening balance workbook.',
      ),
    );
  const rows: EmployeeInput[] = [];
  const primary = new Map<string, EmployeeInput>();
  const sheets: ParsedWorkbook['sheets'] = [];
  for (const name of entrySheets) {
    const sheet = workbook.getWorksheet(name);
    if (!sheet) continue;
    const { found, invalid } = columns(sheet, name);
    if (invalid.length) {
      issues.push(
        validationIssue(
          'ERROR',
          name,
          'headers',
          'HEADERS',
          `Missing, duplicate or unrecognized headers: ${invalid.join(', ')}.`,
          'Use the original template column names.',
          null,
          4,
        ),
      );
      continue;
    }
    let count = 0;
    sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (rowNumber < 5) return;
      const raw = Object.fromEntries(
        [...found].map(([field, column]) => [
          field,
          plain(row.getCell(column).value),
        ]),
      );
      const input = Object.fromEntries(
        Object.entries(raw).filter(([field]) => !derived.has(field)),
      );
      if (!Object.values(input).some((value) => value != null && value !== ''))
        return;
      if (hasExampleRow && isExample(name, raw, rowNumber)) return;
      count++;
      const employeeNo =
        typeof input.employee_no === 'string' ||
        typeof input.employee_no === 'number'
          ? String(input.employee_no).trim()
          : '';
      if (!employeeNo) {
        issues.push(
          validationIssue(
            'ERROR',
            name,
            'employee_no',
            'REQUIRED_EMPLOYEE',
            'Employee number is required.',
            'Fill in the company employee number.',
            null,
            rowNumber,
          ),
        );
        return;
      }
      for (const [field, value] of Object.entries(input)) {
        if (
          numberFields.has(field) &&
          typeof value === 'number' &&
          Math.abs(value) >= 1e13
        )
          issues.push(
            validationIssue(
              'ERROR',
              name,
              field,
              'EXCEL_PRECISION',
              'Large numeric cells may already have lost precision in Excel.',
              'Enter this amount as text using the exact source value.',
              employeeNo,
              rowNumber,
            ),
          );
      }
      if (name === 'Opening_Balances') {
        const record = {
          employeeNo,
          ytd: { ...input, row: rowNumber },
          loans: [],
          leave: [],
        };
        rows.push(record);
        if (!primary.has(employeeNo)) primary.set(employeeNo, record);
        return;
      }
      const existing = primary.get(employeeNo);
      if (!existing) {
        issues.push(
          validationIssue(
            'ERROR',
            name,
            'employee_no',
            'MISSING_YTD_ROW',
            'This employee has no YTD row in the workbook.',
            'Add this employee on Opening_Balances.',
            employeeNo,
            rowNumber,
          ),
        );
        return;
      }
      (name === 'Loans' ? existing.loans : existing.leave)?.push({
        ...input,
        row: rowNumber,
      });
    });
    sheets.push({ sheet: name, rows: count });
  }
  return {
    rows,
    sheets,
    templateVersion: marker || 'Legacy template',
    issues,
    ...(settings && {
      settings: {
        year: Number(plain(settings.getCell('B6').value)),
        cutoff: String(plain(settings.getCell('B7').value) ?? ''),
      },
    }),
  };
}

type TemplateOptions = {
  employees?: (Employee & { tin?: string | null })[];
  data?: EmployeeInput[];
  company?: string;
  year?: number;
  cutoff?: string;
  goLive?: string;
  leave?: { id: number; name: string }[];
  tolerance?: string;
  filings?: Record<string, string>;
};

function excelMoney(value: string | number): ExcelJS.CellValue {
  const text = String(value).replaceAll(',', '');
  return /^-?\d+(?:\.\d+)?$/.test(text) &&
    text.replace(/[^\d]/g, '').length <= 15
    ? Number(text)
    : text;
}

function entryRow(sheet: ExcelJS.Worksheet, row: number, last: number) {
  if (row <= 504) return sheet.getRow(row);
  const base = sheet.getRow(6);
  const target = sheet.getRow(row);
  base.eachCell({ includeEmpty: true }, (cell, column) => {
    const next = target.getCell(column);
    next.style = cell.style;
    if (cell.value && typeof cell.value === 'object' && 'formula' in cell.value)
      next.value = {
        formula: cell.value
          .formula!.replace(/\$504\b/g, `$${last}`)
          .replace(/([A-Z]+)6\b/g, `$1${row}`),
      };
  });
  return target;
}

function simplifyOpeningTemplate(book: ExcelJS.Workbook) {
  const instructions = book.getWorksheet('Instructions')!;
  instructions.eachRow((row) => {
    row.values = [];
  });
  instructions.getColumn('A').width = 100;
  [
    'Payroll opening balance instructions',
    '',
    'Confirm the payroll year and cutoff date on Settings.',
    'Enter employee balances from row 5. Include leavers with balances in the payroll year.',
    'Enter zero for a required amount that was zero. Use the employee number from HRMS.',
    'Use Loans and Leave when applicable. Calculated columns fill in automatically.',
    'Keep the sheet names and headers. Upload the .xlsx under Payroll → Opening balances → Import.',
    'Review the validation results in HRMS before saving the draft.',
  ].forEach((line, index) => {
    instructions.getCell(index + 1, 1).value = line || null;
  });

  for (const name of entrySheets) {
    const sheet = book.getWorksheet(name)!;
    const statusColumn = headerMap[name].length;
    sheet.unMergeCells(3, 1, 3, statusColumn);
    sheet.getRow(3).values = [];
    sheet.getRow(4).values = headerMap[name].map(([, label]) => label);
    sheet.getCell('A1').value = entryTitles[name];
    sheet.getCell('A2').value = entryNotes[name];
    sheet.getRow(5).eachCell((cell) => {
      if (!cell.formula) cell.value = null;
    });
    sheet.getColumn(statusColumn).width = 16;
    sheet.getColumn(statusColumn).eachCell((cell, row) => {
      if (row > 4) cell.value = null;
    });
    headerMap[name].forEach(([field], index) => {
      const column = sheet.getColumn(index + 1);
      if (
        ['employee_no', 'tin', 'pension_member_no', 'reference_no'].includes(
          field,
        )
      )
        column.numFmt = '@';
      if (
        numberFields.has(field) ||
        [
          'gross',
          'taxable_income',
          'net_pay',
          'balance',
          'months_remaining',
        ].includes(field)
      )
        column.numFmt = ['months_covered', 'months_remaining'].includes(field)
          ? '0'
          : '#,##0.00';
    });
  }

  const reconciliation = book.getWorksheet('Reconciliation')!;
  reconciliation.getCell('A1').value = 'Payroll reconciliation';
  reconciliation.getCell('A2').value =
    'Enter the totals from the payroll register or filings in column C.';
  reconciliation.getRow(14).values = [];
  reconciliation.getRow(15).values = [];
  for (let row = 5; row <= 13; row++) {
    const status = reconciliation.getCell(`E${row}`);
    status.value = {
      formula: status.formula
        .replace('"ENTER FILED TOTAL"', '""')
        .replace('Settings!$B$17', 'Settings!$B$10'),
    };
  }

  const config = book.getWorksheet('Settings')!;
  config.getCell('A1').value = 'Payroll settings';
  config.getCell('A2').value = null;
  config.getCell('A7').value = 'Cutoff date';
  config.getColumn('C').eachCell((cell) => {
    cell.value = null;
  });
  for (let row = 11; row <= 17; row++) config.getRow(row).values = [];
  config.getCell('A10').value = 'Reconciliation tolerance (TZS)';
  config.getCell('B10').numFmt = '#,##0.00';

  const lookups = book.getWorksheet('Lookups')!;
  lookups.state = 'hidden';
  lookups.getCell('F1').value = null;

  for (const sheet of book.worksheets) {
    sheet.removeConditionalFormatting(undefined);
    delete (sheet.properties as Partial<ExcelJS.WorksheetProperties>).tabColor;
    sheet.views = sheet.views.map((view) => ({ ...view, showGridLines: true }));
    sheet.eachRow((row, index) => {
      row.height =
        index === 1
          ? 19
          : index === 4 && sheet.name !== 'Instructions'
            ? row.height
            : 15;
      row.eachCell({ includeEmpty: true }, (cell) => {
        const header = index === 4 && sheet.name !== 'Instructions';
        const { numFmt, alignment } = cell.style;
        cell.style = {
          numFmt,
          alignment: {
            ...alignment,
            vertical: 'middle',
            ...(header && { horizontal: 'center', wrapText: true }),
          },
          font: {
            name: 'Arial',
            size: index === 1 ? 14 : 10,
            bold: index === 1 || header,
          },
          ...(header &&
            cell.value != null && {
              border: {
                bottom: { style: 'thin', color: { argb: 'FFD0D0D0' } },
              },
            }),
        };
        // Drop the cached values from the old example row and its totals.
        if (cell.formula) cell.value = { formula: cell.formula };
      });
    });
  }
}

export async function generateOpeningWorkbook(options: TemplateOptions = {}) {
  const file = await readFile(join(__dirname, 'assets', filename));
  const book = await readOpeningWorkbook(file);
  simplifyOpeningTemplate(book);
  const config = book.getWorksheet('Settings')!;
  config.getCell('E1').value = version;
  config.getColumn('E').hidden = true;
  config.getCell('F1').value = sampleFreeMarker;
  config.getColumn('F').hidden = true;
  config.getCell('B5').value = options.company ?? null;
  config.getCell('B6').value = options.year ?? null;
  config.getCell('B7').value = options.cutoff
    ? new Date(options.cutoff + 'T00:00:00Z')
    : null;
  config.getCell('B8').value = options.goLive ?? null;
  config.getCell('B10').value = excelMoney(options.tolerance ?? '1000');
  const lookups = book.getWorksheet('Lookups')!;
  const leaveTypes = options.leave ?? [];
  for (
    let row = 2;
    row <= Math.max(lookups.rowCount, leaveTypes.length + 1);
    row++
  )
    lookups.getCell(`C${row}`).value = leaveTypes[row - 2]?.name ?? null;
  const employeeMap = new Map(
    options.employees?.map((employee) => [employee.employee_no, employee]),
  );
  const data =
    options.data ??
    options.employees?.map(({ employee_no }) => ({
      employeeNo: employee_no,
    })) ??
    [];
  const rows: Record<InputSheet, Input[]> = {
    Opening_Balances: [],
    Loans: [],
    Leave: [],
  };
  for (const record of data as EmployeeInput[]) {
    const employee = employeeMap.get(record.employeeNo);
    const name = employee ? `${employee.first_name} ${employee.last_name}` : '';
    rows.Opening_Balances.push({
      ...record.ytd,
      employee_no: record.employeeNo,
      employee_name: name,
      tin: employee?.tin,
      pension_fund: record.ytd?.pension_fund ?? employee?.pension_fund,
      pension_member_no:
        record.ytd?.pension_member_no ?? employee?.pension_member_no,
    });
    for (const loan of record.loans ?? [])
      rows.Loans.push({ ...loan, employee_no: record.employeeNo });
    for (const entry of record.leave ?? [])
      rows.Leave.push({
        ...entry,
        employee_no: record.employeeNo,
        leave_type: options.leave?.find(
          ({ id }) => id === Number(entry.leave_type_id),
        )?.name,
      });
  }
  const last = Math.max(
    504,
    ...entrySheets.map((sheet) => rows[sheet].length + 4),
  );
  for (const name of entrySheets) {
    const sheet = book.getWorksheet(name)!;
    rows[name].forEach((entry, index) => {
      const row = entryRow(sheet, index + 5, last);
      headerMap[name].forEach(([field], column) => {
        if (!['employee_name', 'tin'].includes(field) && derived.has(field))
          return;
        if (name !== 'Opening_Balances' && field === 'employee_name') return;
        const value = entry[field];
        if (
          typeof value !== 'string' &&
          typeof value !== 'number' &&
          typeof value !== 'boolean'
        )
          return;
        const cell = row.getCell(column + 1);
        if (field === 'start_date' && typeof value === 'string')
          cell.value = new Date(value + 'T00:00:00Z');
        else if (field === 'continue_deducting')
          cell.value = value ? 'Yes' : 'No';
        else if (field === 'pension_fund' && value === 'NONE')
          cell.value = 'None';
        else if (field === 'loan_type')
          cell.value =
            (
              {
                BANK: 'Bank Loan',
                SALARY_ADVANCE: 'Salary Advance',
                STAFF_LOAN: 'Staff Loan',
                OTHER: 'Other',
              } as Record<string, string>
            )[String(value)] ?? String(value);
        else
          cell.value =
            numberFields.has(field) &&
            (typeof value === 'string' || typeof value === 'number')
              ? excelMoney(value)
              : String(value);
      });
    });
    if (name === 'Leave')
      for (let row = 5; row <= last; row++)
        sheet.getCell(row, 3).dataValidation = {
          type: 'list',
          allowBlank: true,
          showErrorMessage: leaveTypes.length > 0,
          formulae: [`Lookups!$C$2:$C$${Math.max(2, leaveTypes.length + 1)}`],
        };
    if (last > 504) {
      for (let row = 5; row <= last; row++)
        sheet.getRow(row).eachCell((cell) => {
          if (
            cell.value &&
            typeof cell.value === 'object' &&
            'formula' in cell.value
          )
            cell.value = {
              formula: cell.value.formula!.replace(/\$504\b/g, `$${last}`),
            };
        });
      for (let col = 1; col <= headerMap[name].length; col++) {
        const rule = sheet.getCell(6, col).dataValidation;
        if (rule?.type)
          for (let row = 505; row <= last; row++)
            sheet.getCell(row, col).dataValidation = rule;
      }
    }
  }
  const reconciliation = book.getWorksheet('Reconciliation')!;
  const indicators = [
    'gross',
    'pension_employee',
    'pension_employer',
    'paye',
    'sdl',
    'wcf',
    'heslb_deducted',
    'net_pay',
  ];
  indicators.forEach((field, index) => {
    const value = options.filings?.[field];
    if (value != null)
      reconciliation.getCell(index + 6, 3).value = excelMoney(value);
  });
  if (last > 504)
    reconciliation.eachRow((row) =>
      row.eachCell((cell) => {
        if (
          cell.value &&
          typeof cell.value === 'object' &&
          'formula' in cell.value
        )
          cell.value = {
            formula: cell.value.formula!.replace(/([A-Z])504\b/g, `$1${last}`),
          };
      }),
    );
  book.calcProperties.fullCalcOnLoad = true;
  return Buffer.from(await book.xlsx.writeBuffer());
}

export async function openingWorkbookErrorReport(
  file: Buffer,
  issues: Issue[],
) {
  const book = await readOpeningWorkbook(file);
  const group = new Map<string, Issue[]>();
  for (const issue of issues) {
    const key = `${issue.sheet}:${issue.row ?? 1}`;
    const list = group.get(key) ?? [];
    list.push(issue);
    group.set(key, list);
  }
  for (const list of group.values()) {
    const first = list[0];
    const sheet = book.getWorksheet(first.sheet);
    if (!sheet) continue;
    const row = first.row ?? 2;
    const lookup =
      first.sheet === 'Settings'
        ? new Map<string, number>()
        : columns(sheet, first.sheet).found;
    const statusColumn =
      lookup.get('status') ??
      (first.sheet === 'Settings' ? 4 : sheet.columnCount + 1);
    const error = list.some(({ level }) => level === 'ERROR');
    const status = sheet.getCell(row, statusColumn);
    status.value = error ? 'ERROR' : 'WARN';
    status.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: error ? 'FFFECACA' : 'FFFEF3C7' },
    };
    const details = new Map<number, string[]>();
    for (const issue of list) {
      const column = lookup.get(issue.field) ?? statusColumn;
      const notes = details.get(column) ?? [];
      notes.push(`${issue.level}: ${issue.message} ${issue.hint}`);
      details.set(column, notes);
    }
    for (const [column, notes] of details) {
      const cell = sheet.getCell(row, column);
      const original = cell.note;
      const text =
        typeof original === 'string'
          ? original
          : original?.texts?.map((item) => item.text).join('');
      cell.note = [text, ...notes].filter(Boolean).join('\n');
    }
  }
  return Buffer.from(await book.xlsx.writeBuffer());
}
