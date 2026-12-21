import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { installmentPlan } from './opening-balance-posting.service';
import { validateCutoff } from './opening-balance.service';
import {
  validateOpeningEmployee,
  type EmployeeInput,
  type Rates,
} from './opening-balance-validation';
import {
  generateOpeningWorkbook,
  openingWorkbookErrorReport,
  parseOpeningWorkbook,
  readOpeningWorkbook,
} from './opening-balance-workbook';

const rates: Rates = {
  pension: new Map([['NSSF', '10']]),
  sdl: '3.5',
  wcf: '0.5',
  heslb: '15',
  tolerance: '1000.00',
  bands: [
    { lowerBound: '0', upperBound: '270000', fixedAmount: '0', rate: '0' },
    { lowerBound: '270000', upperBound: '520000', fixedAmount: '0', rate: '8' },
    {
      lowerBound: '520000',
      upperBound: '760000',
      fixedAmount: '20000',
      rate: '20',
    },
    {
      lowerBound: '760000',
      upperBound: '1000000',
      fixedAmount: '68000',
      rate: '25',
    },
    {
      lowerBound: '1000000',
      upperBound: null,
      fixedAmount: '128000',
      rate: '30',
    },
  ],
};
const employee = {
  id: 1,
  employee_no: 'EMP-TEST',
  first_name: 'Test',
  last_name: 'Employee',
  hire_date: '2026-01-01',
  exit_date: null,
};
const context = {
  employee,
  cutoff: '2026-06-30',
  rates,
  leaveTypes: new Map([['annual', 1]]),
  payElements: new Map(),
};
const sample = {
  pension_fund: 'NSSF',
  months_covered: 6,
  basic: '9,000,000',
  pension_employee: '900000',
  paye: '1398000',
  heslb_deducted: '1350000',
  loan_deductions: '600000',
  pension_employer: '900000',
  sdl: '315000',
  wcf: '45000',
};
const input = (ytd: Record<string, unknown> = {}) => ({
  employeeNo: employee.employee_no,
  ytd: { ...sample, ...ytd },
});
const loan = {
  loan_type: 'Staff Loan',
  reference_no: 'LOAN-1',
  original_principal: '100.00',
  outstanding_balance: '85.00',
  monthly_installment: '10.00',
  continue_deducting: 'Yes',
};
const leave = { leave_type: 'Annual', earned_ytd: '5', taken_ytd: '2' };

describe('Validation shared by payroll opening balance entry points', () => {
  it('recomputes the sample and accepts thousands separators', () => {
    const result = validateOpeningEmployee(
      input({ gross: '1', net_pay: '1', taxable_income: '1' }),
      context,
    );
    expect(result.status).toBe('OK');
    expect(result.ytd).toMatchObject({
      gross: '9000000.00',
      taxable_income: '8100000.00',
      net_pay: '4752000.00',
      paye: '1398000.00',
      sdl: '315000.00',
      wcf: '45000.00',
    });
  });

  it('rounds to cents and distinguishes zero from an empty required cell', () => {
    const row = input({
      basic: '10.005',
      pension_fund: 'NONE',
      pension_employee: '0',
      paye: '0',
      heslb_deducted: '0',
      loan_deductions: '0',
      sdl: '0',
      wcf: '0',
    });
    expect(validateOpeningEmployee(row, context).ytd).toMatchObject({
      gross: '10.01',
      net_pay: '10.01',
      taxable_income: '10.01',
    });
    for (const field of ['basic', 'pension_employee', 'paye']) {
      expect(
        validateOpeningEmployee(input({ [field]: '' }), context).issues,
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ field, code: 'REQUIRED', level: 'ERROR' }),
        ]),
      );
    }
  });

  it.each([
    ['EMPLOYEE_UNKNOWN', {}, { employee: undefined }],
    ['DUPLICATE_EMPLOYEE', {}, { duplicate: true }],
    ['ALREADY_LOCKED', {}, { locked: true }],
    ['PENSION_FUND', { pension_fund: '' }, {}],
    ['MONTHS_RANGE', { months_covered: 13 }, {}],
    [
      'MONTHS_BEFORE_HIRE',
      {},
      { employee: { ...employee, hire_date: '2026-02-01' } },
    ],
    ['NEGATIVE', { housing_allowance: '-1' }, {}],
    ['NEGATIVE_NET', { other_deductions: '9000000' }, {}],
  ] as const)('reports %s', (code, entry, override) => {
    expect(
      validateOpeningEmployee(input(entry), { ...context, ...override }).issues,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code, level: 'ERROR' }),
      ]),
    );
  });

  it.each([
    ['pension_employee', 'PENSION_VARIANCE', '1'],
    ['sdl', 'EMPLOYER_VARIANCE', '1'],
    ['wcf', 'EMPLOYER_VARIANCE', '1'],
    ['paye', 'PAYE_VARIANCE', '1'],
  ])('warns about %s variance', (field, code, value) => {
    expect(
      validateOpeningEmployee(input({ [field]: value }), context).issues,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code, field, level: 'WARN' }),
      ]),
    );
  });

  it('warns about a leaver’s zero months and blocks zero months for active employees', () => {
    const entry = input({ months_covered: 0 });
    expect(
      validateOpeningEmployee(entry, {
        ...context,
        employee: { ...employee, exit_date: '2026-04-30' },
      }).issues,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'LEAVER_ZERO_MONTHS', level: 'WARN' }),
      ]),
    );
    expect(validateOpeningEmployee(entry, context).issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'MONTHS_RANGE', level: 'ERROR' }),
      ]),
    );
  });

  it.each<[string, Partial<EmployeeInput>, 'ERROR' | 'WARN']>([
    ['DUPLICATE_LOAN', { loans: [loan, loan] }, 'ERROR'],
    [
      'LOAN_ZERO_INSTALLMENT',
      { loans: [{ ...loan, monthly_installment: 0 }] },
      'ERROR',
    ],
    [
      'LOAN_ABOVE_PRINCIPAL',
      { loans: [{ ...loan, outstanding_balance: 101 }] },
      'WARN',
    ],
    ['DUPLICATE_LEAVE', { leave: [leave, leave] }, 'ERROR'],
    ['NEGATIVE_LEAVE', { leave: [{ ...leave, taken_ytd: 6 }] }, 'WARN'],
  ])('reports %s with the correct level', (code, extra, level) => {
    expect(
      validateOpeningEmployee({ ...input(), ...extra }, context).issues,
    ).toEqual(
      expect.arrayContaining([expect.objectContaining({ code, level })]),
    );
  });

  it('requires the day before the live period with no preceding payroll', () => {
    expect(validateCutoff('2026-06-30', '2026-07-01', false)).toEqual([]);
    expect(
      validateCutoff('2026-06-29', '2026-07-01', true).map(({ code }) => code),
    ).toEqual(['CUTOFF_DATE', 'EARLIER_PAYROLL']);
  });

  it('sets the first installment on payroll payday and does not overcollect the last installment', () => {
    expect(installmentPlan('425.00', '200.00', '2027-01-31')).toEqual([
      { number: 1, date: '2027-01-31', amount: '200.00' },
      { number: 2, date: '2027-02-28', amount: '200.00' },
      { number: 3, date: '2027-03-31', amount: '25.00' },
    ]);
  });
});

describe('Payroll opening balance workbooks', () => {
  const fixture = join(
    __dirname,
    'assets',
    'Payroll_Opening_Balance_Template.xlsx',
  );
  it('opens the unchanged reference, skips all three examples, and keeps Juma’s legitimate data in a different row', async () => {
    const book = await readOpeningWorkbook(await readFile(fixture));
    expect(book.worksheets).toHaveLength(7);
    expect(parseOpeningWorkbook(book)).toMatchObject({ rows: [], issues: [] });
    book.getWorksheet('Settings')!.getCell('E1').value = 'HRMS-OB-1';
    expect(parseOpeningWorkbook(book)).toMatchObject({ rows: [], issues: [] });
    const sheet = book.getWorksheet('Opening_Balances')!;
    for (let column = 1; column <= 27; column++)
      sheet.getCell(6, column).value = sheet.getCell(5, column).value;
    const [row] = parseOpeningWorkbook(book).rows;
    expect(row.employeeNo).toBe('EMP-0045');
    expect(
      validateOpeningEmployee(row, {
        ...context,
        employee: { ...employee, employee_no: row.employeeNo },
      }).status,
    ).toBe('OK');
  });

  it('downloads a plain, empty template with live calculations and company dropdowns', async () => {
    const book = await readOpeningWorkbook(
      await generateOpeningWorkbook({
        company: 'Fixture company',
        year: 2026,
        cutoff: '2026-06-30',
        tolerance: '1200',
        leave: [{ id: 1, name: 'Company annual leave' }],
      }),
    );
    const balances = book.getWorksheet('Opening_Balances')!;
    const loans = book.getWorksheet('Loans')!;
    const leave = book.getWorksheet('Leave')!;
    for (const sheet of [balances, loans, leave]) {
      expect(sheet.getCell('A3').value).toBeNull();
      expect(sheet.getCell('A4').fill).toMatchObject({ pattern: 'none' });
      expect(sheet.getCell('A4').note).toBeUndefined();
      expect(sheet.getCell('A5').value).toBeNull();
    }
    expect(balances.getCell('G5').value).toBeNull();
    expect(balances.getCell('N5').formula).toContain('SUM(G5:M5)');
    expect(balances.getCell('AA5').value).toBeNull();
    expect(loans.getCell('K5').formula).toContain('ROUNDUP');
    expect(leave.getCell('H5').formula).toContain('N(E5)+N(F5)-N(G5)');
    expect(balances.getCell('D5').dataValidation.type).toBe('list');
    expect(loans.getCell('C5').dataValidation.type).toBe('list');
    expect(leave.getCell('C5').dataValidation.formulae).toEqual([
      'Lookups!$C$2:$C$2',
    ]);
    expect(book.getWorksheet('Lookups')!.state).toBe('hidden');
    expect(book.getWorksheet('Lookups')!.getCell('C2').value).toBe(
      'Company annual leave',
    );
    expect(book.getWorksheet('Lookups')!.getCell('C3').value).toBeNull();
    expect(book.getWorksheet('Settings')!.getCell('B10').value).toBe(1200);
    expect(
      book.getWorksheet('Reconciliation')!.getCell('E9').formula,
    ).toContain('Settings!$B$10');
    expect(parseOpeningWorkbook(book)).toMatchObject({
      templateVersion: 'HRMS-OB-1',
      rows: [],
      issues: [],
      settings: { year: 2026, cutoff: '2026-06-30' },
    });
  });

  it('imports a real employee matching the former example from the new first row', async () => {
    const employeeNo = 'EMP-0045';
    const book = await readOpeningWorkbook(
      await generateOpeningWorkbook({
        employees: [
          {
            ...employee,
            employee_no: employeeNo,
            first_name: 'Juma A.',
            last_name: 'Mushi',
          },
        ],
        data: [{ employeeNo, ytd: sample }],
      }),
    );
    const sheet = book.getWorksheet('Opening_Balances')!;
    expect(sheet.getCell('A5').value).toBe(employeeNo);
    expect(sheet.getCell('A6').value).toBeNull();
    expect(parseOpeningWorkbook(book)).toMatchObject({
      rows: [{ employeeNo, ytd: { row: 5, basic: 9000000 } }],
      issues: [],
    });
  });

  it('reads headers by name and reports both incompatible headers and workbook versions', async () => {
    const book = await readOpeningWorkbook(await generateOpeningWorkbook());
    const sheet = book.getWorksheet('Opening_Balances')!;
    const [original, tin] = [
      sheet.getCell('A4').value,
      sheet.getCell('C4').value,
    ];
    sheet.getCell('C4').value = original;
    sheet.getCell('A4').value = tin;
    sheet.getCell('C5').value = 'EMP-TEST';
    sheet.getCell('G5').value = '9,000,000';
    expect(parseOpeningWorkbook(book)).toMatchObject({
      issues: [],
      rows: [{ employeeNo: 'EMP-TEST', ytd: { basic: '9,000,000' } }],
    });
    sheet.getCell('A4').value = 'wrong-header';
    book.getWorksheet('Settings')!.getCell('E1').value = 'future-version';
    expect(parseOpeningWorkbook(book).issues.map(({ code }) => code)).toEqual([
      'TEMPLATE_VERSION',
      'HEADERS',
    ]);
  });

  it('retains existing notes and annotates the offending cells', async () => {
    const original = await readFile(fixture);
    const err = await openingWorkbookErrorReport(original, [
      {
        level: 'ERROR',
        sheet: 'Opening_Balances',
        row: 6,
        employeeNo: 'EMP-TEST',
        field: 'basic',
        code: 'REQUIRED',
        message: 'Enter basic pay.',
        hint: 'Check the register.',
      },
    ]);
    const book = await readOpeningWorkbook(err);
    expect(
      book.getWorksheet('Opening_Balances')!.getCell('G6').note,
    ).toBeTruthy();
    expect(book.getWorksheet('Opening_Balances')!.getCell('AA6').value).toBe(
      'ERROR',
    );
  });

  it('generates and reads a 1,000-employee workbook beyond the original 500 rows', async () => {
    const data = Array.from({ length: 1000 }, (_, i) => ({
      employeeNo: `M-${i}`,
      ytd: sample,
    }));
    const book = await readOpeningWorkbook(
      await generateOpeningWorkbook({ data }),
    );
    const parsed = parseOpeningWorkbook(book);
    expect(parsed.rows).toHaveLength(1000);
    expect(parsed.rows.at(-1)).toMatchObject({
      employeeNo: 'M-999',
      ytd: { basic: 9000000 },
    });
    expect(parsed.issues).toEqual([]);
  });
});
